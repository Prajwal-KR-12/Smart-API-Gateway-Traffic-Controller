import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createGateway, createSampleApi } from '../src/servers.js';
import { createDashboard } from '../src/dashboard.js';

test('dashboard reports traffic, cache, blocks, failures and live circuit states without counting polls', async (t) => {
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}`;
  }
  const backend = await listen(createSampleApi('products', [], { enableFaultDemo: true }));
  const gateway = createGateway([{ path: '/products', target: backend, cacheTtlMs: 5000 }],
    new Map([['a', 'a']]), { limit: 7, windowMs: 60_000 }, undefined, { timeoutMs: 30 });
  const url = await listen(gateway);
  const dashboard = await listen(createDashboard(gateway));
  async function get(path, key = 'a') {
    const res = await fetch(url + path, { headers: { 'x-api-key': key } });
    await res.text();
    return res.status;
  }
  await get('/products', 'invalid');
  await get('/products');
  await get('/products');
  await get('/products?demo=fail');
  await get('/products?demo=fail');
  assert.equal(await get('/products?demo=slow'), 504);
  assert.equal(await get('/products?demo=fail'), 503);
  await get('/products'); // Cache still works with the circuit open.
  assert.equal(await get('/products'), 429);
  const metrics = await (await fetch(dashboard + '/api/metrics')).json();
  assert.equal(metrics.total.requests, 9);
  assert.equal(metrics.total.unauthorized, 1);
  assert.equal(metrics.total.limited, 1);
  assert.equal(metrics.total.cacheHits, 2);
  assert.equal(metrics.total.upstreamCalls, 4);
  assert.equal(metrics.total.upstreamFailures, 3);
  assert.equal(metrics.total.timeouts, 1);
  assert.equal(metrics.backends[0].state, 'OPEN');
  assert.ok(metrics.total.averageLatencyMs >= 0);
  const html = await fetch(dashboard);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Gateway traffic monitor/);
  assert.equal((await (await fetch(dashboard + '/api/metrics')).json()).total.requests, 9);
  assert.equal((await fetch(dashboard + '/missing')).status, 404);
  assert.equal((await fetch(dashboard, { method: 'POST' })).status, 405);
});
