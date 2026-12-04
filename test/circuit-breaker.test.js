import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createCircuitBreaker } from '../src/circuit-breaker.js';
import { createGateway } from '../src/servers.js';

test('breaker opens, permits one probe, reopens on failure and recovers', () => {
  let time = 0;
  const breaker = createCircuitBreaker({ threshold: 3, cooldownMs: 1000 }, () => time);
  breaker.acquire().finish('failure');
  breaker.acquire().finish('success'); // Resets consecutive failure count.
  const stale = breaker.acquire();
  for (let i = 0; i < 3; i++) breaker.acquire().finish('failure');
  stale.finish('success');
  assert.equal(breaker.acquire().allowed, false);
  time = 1000;
  const probe = breaker.acquire();
  assert.equal(probe.allowed, true);
  assert.equal(breaker.acquire().allowed, false);
  probe.finish('failure');
  assert.equal(breaker.acquire().allowed, false);
  time = 2000;
  breaker.acquire().finish('cancel');
  breaker.acquire().finish('success');
  assert.equal(breaker.acquire().allowed, true);
});

test('gateway handles outage, deadline, recovery, and separate backend circuits', async (t) => {
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}`;
  }
  let mode = 'fail';
  let calls = 0;
  const target = await listen(http.createServer((req, res) => {
    calls++;
    if (mode === 'slow') return;
    res.statusCode = mode === 'fail' ? 500 : mode === 'missing' ? 404 : 200;
    res.end(mode);
  }));
  const healthy = await listen(http.createServer((req, res) => res.end('healthy')));
  const gateway = await listen(createGateway([
    { path: '/products', target }, { path: '/same-backend', target },
    { path: '/orders', target: healthy },
  ], new Map([['a', 'a']]), { limit: 100, windowMs: 1000 }, undefined,
  { timeoutMs: 100, cooldownMs: 40 }));
  async function get(path = '/products') {
    const res = await fetch(gateway + path, { headers: { 'x-api-key': 'a' } });
    await res.text();
    return res.status;
  }
  for (let i = 0; i < 3; i++) assert.equal(await get(), 500);
  assert.equal(await get('/same-backend'), 503);
  assert.equal(calls, 3);
  assert.equal(await get('/orders'), 200);
  mode = 'ok';
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(await get(), 200);
  mode = 'missing';
  for (let i = 0; i < 4; i++) assert.equal(await get(), 404);
  mode = 'slow';
  for (let i = 0; i < 3; i++) assert.equal(await get(), 504);
  assert.equal(await get(), 503);
});
