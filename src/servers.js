import http from 'node:http';
import { createRateLimiter } from './rate-limit.js';
import { createResponseCache, cacheKey, canStore } from './cache.js';
import { createCircuitBreaker } from './circuit-breaker.js';
import { createMetrics } from './metrics.js';

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export function createSampleApi(resource, items, { enableFaultDemo = false } = {}) {
  return http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const path = url.pathname;
    if (request.method === 'GET' && path === `/${resource}`) {
      // Local teaching controls only; never enable on a public backend.
      if (enableFaultDemo && url.searchParams.get('demo') === 'fail') {
        response.setHeader('Cache-Control', 'no-store');
        json(response, 500, { error: 'Simulated backend outage' });
        return;
      }
      if (enableFaultDemo && url.searchParams.get('demo') === 'slow') {
        response.setHeader('Cache-Control', 'no-store');
        const delay = setTimeout(() => json(response, 200, { service: `${resource}-api`, items }), 3000);
        response.on('close', () => clearTimeout(delay));
        return;
      }
      json(response, 200, { service: `${resource}-api`, items });
      return;
    }
    json(response, 404, { error: 'Backend endpoint not found' });
  });
}

export function createGateway(routes, apiKeys, rateLimit = { limit: 5, windowMs: 10_000 }, cache = createResponseCache(), resilience = {}) {
  if (!(apiKeys instanceof Map) || apiKeys.size === 0) {
    throw new Error('Configure at least one API key and client ID');
  }
  const checkLimit = createRateLimiter(rateLimit);
  const timeoutMs = resilience.timeoutMs ?? 2000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('timeoutMs must be a positive safe integer');
  const breakers = new Map();
  const metrics = createMetrics(routes);
  for (const route of routes) {
    const origin = new URL(route.target).origin;
    if (!breakers.has(origin)) breakers.set(origin, createCircuitBreaker(resilience));
    if (route.cacheTtlMs !== undefined && (!Number.isSafeInteger(route.cacheTtlMs) || route.cacheTtlMs < 1)) {
      throw new Error('cacheTtlMs must be a positive safe integer');
    }
  }
  const server = http.createServer((request, response) => {
    const observation = metrics.observe(request, response);
    const clientId = apiKeys.get(request.headers['x-api-key']);
    if (!clientId) {
      response.setHeader('WWW-Authenticate', 'ApiKey realm="gateway"');
      json(response, 401, { error: 'Missing or invalid API key' });
      return;
    }
    request.clientId = clientId;

    // Count all authenticated requests across routes; rejected attempts don't extend the window.
    const allowance = checkLimit(request.clientId);
    response.setHeader('X-RateLimit-Limit', rateLimit.limit);
    response.setHeader('X-RateLimit-Remaining', allowance.remaining);
    if (!allowance.allowed) {
      response.setHeader('Retry-After', allowance.retryAfter);
      json(response, 429, { error: 'Too many requests' });
      return;
    }

    const incoming = new URL(request.url, 'http://localhost');
    const route = routes.find(({ path }) => incoming.pathname === path);
    if (!route) {
      json(response, 404, { error: 'Gateway route not found' });
      return;
    }

    const key = cacheKey(request, clientId, route);
    const cached = key && cache.get(key);
    if (key) observation.cache(Boolean(cached));
    if (cached) {
      response.writeHead(200, { ...cached.headers, 'x-cache': 'HIT' });
      response.end(cached.body);
      return;
    }

    const ticket = breakers.get(new URL(route.target).origin).acquire();
    if (!ticket.allowed) {
      response.setHeader('Retry-After', ticket.retryAfter);
      json(response, 503, { error: 'Backend circuit is open; try again later' });
      return;
    }
    let settled = false;
    let timer;
    let backend;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ticket.finish(outcome === 'timeout' ? 'failure' : outcome);
      observation.upstream(outcome);
    };

    // Targets come from our configuration, never from client input.
    const target = new URL(route.target);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const headers = { ...request.headers, host: target.host, connection: 'close' };
    // The backend does not need the client's gateway credential.
    delete headers['x-api-key'];
    observation.upstream('start');
    const upstream = http.request(target, {
      method: request.method,
      headers,
    }, (backendResponse) => {
      backend = backendResponse;
      backendResponse.on('end', () => finish(backendResponse.statusCode >= 500 ? 'failure' : 'success'));
      backendResponse.on('error', () => { finish('failure'); response.destroy(); });
      response.writeHead(backendResponse.statusCode, {
        ...backendResponse.headers, 'x-cache': key ? 'MISS' : 'BYPASS',
      });
      if (key && canStore(backendResponse)) {
        let chunks = [];
        let size = 0;
        backendResponse.on('data', (chunk) => {
          size += chunk.length;
          if (size <= 1024 * 1024) chunks.push(chunk);
          else chunks = []; // Don't retain bodies larger than 1 MiB.
        });
        backendResponse.on('end', () => {
          if (backendResponse.complete && size <= 1024 * 1024) {
            cache.set(key, { headers: backendResponse.headers, body: Buffer.concat(chunks) }, route.cacheTtlMs);
          }
        });
      }
      backendResponse.pipe(response);
    });

    upstream.on('error', () => {
      if (settled) return;
      finish('failure');
      if (!response.headersSent) {
        json(response, 502, { error: 'Backend unavailable' });
      } else {
        response.destroy();
      }
    });
    // A total deadline also catches backends that trickle bytes indefinitely.
    timer = setTimeout(() => {
      if (settled) return;
      finish('timeout');
      if (!response.headersSent) json(response, 504, { error: 'Backend timed out' });
      else response.destroy(); // A streamed response's status cannot be changed.
      upstream.destroy();
      backend?.destroy();
    }, timeoutMs);
    const cancel = () => {
      finish('cancel');
      upstream.destroy();
      backend?.destroy();
    };
    request.on('error', cancel);
    response.on('close', cancel);
    request.pipe(upstream);
  });
  server.getMetrics = () => ({ ...metrics.snapshot(),
    backends: [...breakers].map(([origin, breaker]) => ({ origin, ...breaker.snapshot() })),
  });
  return server;
}
