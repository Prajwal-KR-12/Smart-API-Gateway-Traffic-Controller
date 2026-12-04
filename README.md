# Smart API Gateway & Traffic Controller

## Stages 1–4: routing, authentication, rate limiting, and caching

Requires Node.js 22 or newer. No packages need installing.

```powershell
node src/start.js
```

Keep that terminal open. In another terminal:

```powershell
curl.exe -i -H "x-api-key: student-key-a" http://127.0.0.1:3000/products
curl.exe -i -H "x-api-key: student-key-b" http://127.0.0.1:3000/orders
curl.exe -i -H "x-api-key: student-key-a" http://127.0.0.1:3000/unknown
```

The first two requests return 200 and data from different APIs. The last returns
404 because the gateway has no matching route. Stop the servers with Ctrl+C.

```powershell
node --test
```

## Follow one request

1. The client sends `GET /products` with an `x-api-key` header to port 3000.
2. The gateway looks up the key in its Map and attaches the client ID to the request.
3. It matches the route and forwards to port 4001, removing the API-key header.
4. The products API returns JSON.
5. The gateway streams that response back to the client.

`src/start.js` contains sample data and route configuration. `src/servers.js`
contains the server factories. `request.pipe(upstream)` streams the incoming body
to the backend; `backendResponse.pipe(response)` streams the reply back.

## Authentication experiments

Restart the servers after code changes. The local demo keys in `src/start.js` are
`student-key-a` (client-a) and `student-key-b` (client-b). Both can access both routes.
The key is a credential; the client ID identifies its owner for later rate limits.

```powershell
# Missing key: 401 Unauthorized
curl.exe -i http://127.0.0.1:3000/products
# Incorrect key: 401 Unauthorized
curl.exe -i -H "x-api-key: wrong-key" http://127.0.0.1:3000/products
# Valid key: 200 OK
curl.exe -i -H "x-api-key: student-key-a" http://127.0.0.1:3000/products
```

Authentication runs before route lookup, so even unknown paths require a valid
key. Unauthorized requests never contact a backend. Opening a URL in the browser
address bar does not supply this custom header, so use the terminal commands.

## Experiments

- Request port 4001 directly, then request the same path through port 3000.
  Compare the JSON: the gateway forwards the backend response.
- Change a product name, restart, and request it again.
- Request `/orders` on port 4001: that backend only implements `/products`.
- Explain why an unknown gateway route returns 404, while an unavailable backend
  returns 502.

## Scope

This is a local learning stage. JWT authentication,
timeouts, circuit breakers, metrics, and the dashboard come in later
stages. The sample APIs bind to loopback only. This proxy is not ready for public
deployment; production header handling and resource limits are still required.
Demo keys are public examples, not production secrets. Deployment requires secret
configuration and HTTPS. Direct backend access currently bypasses gateway checks;
production backends must be reachable only through trusted infrastructure.

## Stage 3: per-client sliding-window rate limits

The policy in `src/start.js` permits 5 requests per client in any rolling 10 seconds,
shared across all routes. Authentication runs first. Every authenticated request
consumes a slot, including requests that later return 404 or 502. Rejected requests
return 429 and do not consume another slot. Multiple keys mapped to the same client
share the same allowance.

`src/rate-limit.js` stores admitted request timestamps per client. On each request,
it removes timestamps at least 10 seconds old, checks the remaining count, and
records the request only if there is capacity. Each timestamp expires individually;
there is no scheduled reset at a fixed clock boundary.

Restart the servers, then run in PowerShell:

```powershell
1..7 | ForEach-Object {
  curl.exe -s -o NUL -w "%{http_code}\n" -H "x-api-key: student-key-a" http://127.0.0.1:3000/products
}
curl.exe -i -H "x-api-key: student-key-b" http://127.0.0.1:3000/products
```

With a fresh allowance and the loop completed within 10 seconds, A gets five 200s
and two 429s. B still gets 200. A 429 includes `Retry-After` in seconds until the
oldest admitted request expires. Wait that long before retrying. Responses include
`X-RateLimit-Limit` and `X-RateLimit-Remaining` headers.

Tests check exact expiration boundaries with a controlled clock, concurrent floods,
separate client allowances, and shared allowances across routes and keys. This
proves policy isolation in the local test; it does not prove capacity under a
production denial-of-service attack. State is in one process, is bounded by the
configured client population and limit, and resets on restart. Multiple gateway
replicas require shared atomic storage to enforce one combined limit.

## Stage 4: response caching

Only `/products` enables caching, through `cacheTtlMs: 5000` in `src/start.js`.
Restart the servers and run this command twice within five seconds:

```powershell
curl.exe -i -H "x-api-key: student-key-a" http://127.0.0.1:3000/products
```

The first response has `X-Cache: MISS`; the second has `X-Cache: HIT`. Wait more
than five seconds and try again for a MISS. Changing the client key to B or adding
`?page=2` gives a separate entry. Each request still consumes a rate-limit slot;
if you receive 429, wait for that allowance to recover before continuing.

`src/cache.js` stores response headers and body in memory. Keys include client ID,
target, exact URL (including query), and request header variants, excluding the API
key itself. Cached entries expire five seconds after the complete response arrives.
The cache holds at most 100 entries and only stores bodies up to 1 MiB; eviction
removes the oldest inserted entry. Larger bodies continue streaming without storage.

Only complete 200 GET responses can be stored. Requests with cookies, Authorization,
conditional/range headers, a body, or cache-control directives bypass caching.
Responses with Set-Cookie, Vary, Cache-Control (including private/no-store), Age,
Expires, or Pragma are never stored. This conservative stage bypasses all upstream
cache policies rather than implementing full HTTP cache semantics. `MISS` means
there was no cached entry for an eligible request; the response may still be unsafe
to store. `BYPASS` means the request or route was ineligible.

Caching is explicitly enabled only for our read-only sample products endpoint.
Do not enable it on mutable APIs until invalidation is implemented. Cache state
resets on restart and is separate in each gateway process. No stale responses are
served after expiry. The automated tests use a controlled cache clock to check
expiry without waiting, and count actual backend calls to verify cache behavior.

