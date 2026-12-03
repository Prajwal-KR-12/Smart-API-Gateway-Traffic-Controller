import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createGateway, createSampleApi } from '../src/servers.js';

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
  ]), t);

  for (const resource of ['products', 'orders']) {
    const response = await fetch(`${gateway}/${resource}?page=1`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).service, `${resource}-api`);
  }
  assert.equal((await fetch(`${gateway}/unknown`)).status, 404);
  assert.equal((await fetch(`${gateway}/products`, { method: 'POST' })).status, 404);
});

test('gateway returns 502 when a backend is unavailable', async (t) => {
  const backend = createSampleApi('products', []);
  const target = await listen(backend, t);
  await new Promise((resolve) => backend.close(resolve));
  const gateway = await listen(createGateway([{ path: '/products', target }]), t);
  const response = await fetch(`${gateway}/products`);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'Backend unavailable' });
});
