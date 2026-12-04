import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createGateway } from '../src/servers.js';
import { createResponseCache } from '../src/cache.js';

test('cache isolates clients, URLs and headers, expires, and keeps auth and limits', async (t) => {
  let calls = 0;
  let time = 0;
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}`;
  }
  const backend = await listen(http.createServer((req, res) => {
    calls++;
    const kind = new URL(req.url, 'http://localhost').searchParams.get('kind');
    if (kind === 'private') res.setHeader('Cache-Control', 'private');
    if (kind === 'no-store') res.setHeader('Cache-Control', 'no-store');
    if (kind === 'cookie') res.setHeader('Set-Cookie', 'session=secret');
    if (kind === 'vary') res.setHeader('Vary', 'Accept-Language');
    if (kind === 'error') res.statusCode = 500;
    if (kind === 'large') { res.end('x'.repeat(1024 * 1024 + 1)); return; }
    res.end(String(calls));
  }));
  const gateway = await listen(createGateway([
    { path: '/products', target: backend, cacheTtlMs: 5000 },
    { path: '/orders', target: backend },
  ], new Map([['a', 'a'], ['b', 'b']]), { limit: 100, windowMs: 60_000 },
  createResponseCache(() => time)));
  async function get(path = '/products', key = 'a', extra = {}, method = 'GET') {
    const res = await fetch(gateway + path, {
      method, headers: { 'x-api-key': key, ...extra },
    });
    return { status: res.status, cache: res.headers.get('x-cache'), body: await res.text() };
  }
  const first = await get();
  assert.equal(first.cache, 'MISS');
  assert.deepEqual(await get(), { ...first, cache: 'HIT' });
  assert.equal(calls, 1);
  assert.equal((await get('/products', 'invalid')).status, 401);
  assert.equal(calls, 1);
  assert.equal((await get('/products', 'b')).cache, 'MISS');
  assert.equal((await get('/products?page=2')).cache, 'MISS');
  assert.equal((await get('/products', 'a', { 'accept-language': 'fr' })).cache, 'MISS');
  time = 5000;
  assert.equal((await get()).cache, 'MISS');
  for (const kind of ['private', 'no-store', 'cookie', 'vary', 'error', 'large']) {
    const before = calls;
    await get(`/products?kind=${kind}`);
    await get(`/products?kind=${kind}`);
    assert.equal(calls, before + 2, kind);
  }
  for (const extra of [{ cookie: 'session=a' }, { authorization: 'Bearer a' },
    { 'cache-control': 'no-cache' }, { range: 'bytes=0-1' }, { 'if-none-match': 'abc' }]) {
    assert.equal((await get('/products', 'a', extra)).cache, 'BYPASS');
  }
  assert.equal((await get('/orders')).cache, 'BYPASS');
  assert.equal((await get('/products', 'a', {}, 'POST')).cache, 'BYPASS');

  // The same cached response still consumes each client's request allowance.
  const limited = await listen(createGateway([
    { path: '/products', target: backend, cacheTtlMs: 5000 },
  ], new Map([['a', 'a']]), { limit: 2, windowMs: 60_000 }));
  const before = calls;
  const statuses = [];
  for (let i = 0; i < 3; i++) {
    const res = await fetch(limited + '/products', { headers: { 'x-api-key': 'a' } });
    statuses.push(res.status);
    await res.text();
  }
  assert.deepEqual(statuses, [200, 200, 429]);
  assert.equal(calls, before + 1);
});

test('cache evicts oldest entries at its capacity', () => {
  const cache = createResponseCache(() => 0);
  for (let i = 0; i < 101; i++) cache.set(String(i), { body: 'test' }, 5000);
  assert.equal(cache.get('0'), undefined);
  assert.equal(cache.get('100').body, 'test');
});
