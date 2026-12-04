import http from 'node:http';
import { createRateLimiter } from './rate-limit.js';
import { createResponseCache, cacheKey, canStore } from './cache.js';

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export function createSampleApi(resource, items) {
  return http.createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (request.method === 'GET' && path === `/${resource}`) {
      json(response, 200, { service: `${resource}-api`, items });
      return;
    }
    json(response, 404, { error: 'Backend endpoint not found' });
  });
}

export function createGateway(routes, apiKeys, rateLimit = { limit: 5, windowMs: 10_000 }, cache = createResponseCache()) {
  if (!(apiKeys instanceof Map) || apiKeys.size === 0) {
    throw new Error('Configure at least one API key and client ID');
  }
  const checkLimit = createRateLimiter(rateLimit);
  for (const route of routes) {
    if (route.cacheTtlMs !== undefined && (!Number.isSafeInteger(route.cacheTtlMs) || route.cacheTtlMs < 1)) {
      throw new Error('cacheTtlMs must be a positive safe integer');
    }
  }
  return http.createServer((request, response) => {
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
    if (cached) {
      response.writeHead(200, { ...cached.headers, 'x-cache': 'HIT' });
      response.end(cached.body);
      return;
    }

    // Targets come from our configuration, never from client input.
    const target = new URL(route.target);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const headers = { ...request.headers, host: target.host, connection: 'close' };
    // The backend does not need the client's gateway credential.
    delete headers['x-api-key'];
    const upstream = http.request(target, {
      method: request.method,
      headers,
    }, (backendResponse) => {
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
      backendResponse.on('error', () => response.destroy());
    });

    upstream.on('error', () => {
      if (!response.headersSent) {
        json(response, 502, { error: 'Backend unavailable' });
      } else {
        response.destroy();
      }
    });
    request.on('error', () => upstream.destroy());
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });
}
