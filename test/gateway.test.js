import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { createGateway, createSampleApi } from '../src/servers.js';

const apiKeys = new Map([['test-key-a', 'client-a'], ['test-key-b', 'client-b']]);
const headers = { 'x-api-key': 'test-key-a' };

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('gateway routes to distinct APIs and returns 404 for unknown paths', async (t) => {
  const products = await listen(createSampleApi('products', [{ id: 1 }]), t);
  const orders = await listen(createSampleApi('orders', [{ id: 101 }]), t);
  const gateway = await listen(createGateway([
    { path: '/products', target: products },
    { path: '/orders', target: orders },
  ], apiKeys), t);

  for (const resource of ['products', 'orders']) {
    const response = await fetch(`${gateway}/${resource}?page=1`, { headers });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).service, `${resource}-api`);
  }
  assert.equal((await fetch(`${gateway}/unknown`, { headers })).status, 404);
  assert.equal((await fetch(`${gateway}/products`, { method: 'POST', headers })).status, 404);
});

test('gateway returns 502 when a backend is unavailable', async (t) => {
  const backend = createSampleApi('products', []);
  const target = await listen(backend, t);
  await new Promise((resolve) => backend.close(resolve));
  const gateway = await listen(createGateway([{ path: '/products', target }], apiKeys), t);
  const response = await fetch(`${gateway}/products`, { headers });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'Backend unavailable' });
});

test('authentication blocks unauthorized requests before contacting a backend', async (t) => {
  let backendCalls = 0;
  const backend = http.createServer((request, response) => {
    backendCalls++;
    assert.equal(request.headers['x-api-key'], undefined);
    response.end('Allowed');
  });
  const target = await listen(backend, t);
  const gateway = await listen(createGateway([{ path: '/products', target }], apiKeys), t);
  for (const key of [undefined, '', 'wrong-key', 'test-key-a, test-key-b']) {
    const response = await fetch(`${gateway}/products`, {
      headers: key === undefined ? {} : { 'x-api-key': key },
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Missing or invalid API key' });
  }
  assert.equal(backendCalls, 0);
  for (const key of apiKeys.keys()) {
    const response = await fetch(`${gateway}/products`, { headers: { 'x-api-key': key } });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'Allowed');
  }
  assert.equal(backendCalls, 2);
});

test('gateway refuses to start without configured API keys', () => {
  assert.throws(() => createGateway([], new Map()), /Configure at least one API key/);
  assert.throws(() => createGateway([]), /Configure at least one API key/);
});

test('a concurrent flood is limited while another client succeeds', async (t) => {
  let backendCalls = 0;
  const backend = http.createServer((request, response) => {
    backendCalls++;
    response.end('OK');
  });
  const target = await listen(backend, t);
  const keys = new Map([...apiKeys, ['another-key-a', 'client-a']]);
  const gateway = await listen(createGateway([
    { path: '/products', target }, { path: '/orders', target },
  ], keys, { limit: 5, windowMs: 60_000 }), t);
  // Invalid credentials do not consume a client's allowance.
  assert.equal((await fetch(`${gateway}/products`)).status, 401);
  const responses = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    fetch(`${gateway}/${i % 2 ? 'orders' : 'products'}`, {
      headers: { 'x-api-key': i % 2 ? 'test-key-a' : 'another-key-a' },
    })));
  assert.equal(responses.filter((r) => r.status === 200).length, 5);
  assert.equal(responses.filter((r) => r.status === 429).length, 15);
  const blocked = responses.find((r) => r.status === 429);
  assert.equal(blocked.headers.get('x-ratelimit-remaining'), '0');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  const healthy = await fetch(`${gateway}/orders`, {
    headers: { 'x-api-key': 'test-key-b' },
  });
  assert.equal(healthy.status, 200);
  assert.equal(healthy.headers.get('x-ratelimit-remaining'), '4');
  assert.equal(backendCalls, 6);
  await Promise.all([...responses, healthy].map((r) => r.text()));
});
