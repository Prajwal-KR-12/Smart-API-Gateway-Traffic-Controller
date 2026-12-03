import http from 'node:http';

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

export function createGateway(routes) {
  return http.createServer((request, response) => {
    const incoming = new URL(request.url, 'http://localhost');
    const route = routes.find(({ path }) => incoming.pathname === path);
    if (!route) {
      json(response, 404, { error: 'Gateway route not found' });
      return;
    }

    // Targets come from our configuration, never from client input.
    const target = new URL(route.target);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const upstream = http.request(target, {
      method: request.method,
      headers: { ...request.headers, host: target.host, connection: 'close' },
    }, (backendResponse) => {
      response.writeHead(backendResponse.statusCode, backendResponse.headers);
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
