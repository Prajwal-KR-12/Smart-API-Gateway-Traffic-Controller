# Smart API Gateway & Traffic Controller

## Stage 1: routing

Requires Node.js 22 or newer. No packages need installing.

```powershell
node src/start.js
```

Keep that terminal open. In another terminal:

```powershell
curl.exe -i http://127.0.0.1:3000/products
curl.exe -i http://127.0.0.1:3000/orders
curl.exe -i http://127.0.0.1:3000/unknown
```

The first two requests return 200 and data from different APIs. The last returns
404 because the gateway has no matching route. Stop the servers with Ctrl+C.

```powershell
node --test
```

## Follow one request

1. The client sends `GET /products` to port 3000.
2. The gateway matches `/products` against its route configuration.
3. It forwards the method, path, query, headers, and body to port 4001.
4. The products API returns JSON.
5. The gateway streams that response back to the client.

`src/start.js` contains sample data and route configuration. `src/servers.js`
contains the server factories. `request.pipe(upstream)` streams the incoming body
to the backend; `backendResponse.pipe(response)` streams the reply back.

## Experiments

- Request port 4001 directly, then request the same path through port 3000.
  Compare the JSON: the gateway forwards the backend response.
- Change a product name, restart, and request it again.
- Request `/orders` on port 4001: that backend only implements `/products`.
- Explain why an unknown gateway route returns 404, while an unavailable backend
  returns 502.

## Scope

This is a local learning stage. Authentication, sliding-window rate limits, safe
caching, timeouts, circuit breakers, metrics, and the dashboard come in later
stages. The sample APIs bind to loopback only. This proxy is not ready for public
deployment; production header handling and resource limits are still required.

