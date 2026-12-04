import { createGateway, createSampleApi } from './servers.js';
import { createDashboard } from './dashboard.js';

const products = createSampleApi('products', [
  { id: 1, name: 'Keyboard', price: 1500 },
  { id: 2, name: 'Mouse', price: 500 },
], { enableFaultDemo: true });
const orders = createSampleApi('orders', [
  { id: 101, productId: 1, quantity: 2 },
]);
// Demo credentials for local learning only. Use secret configuration before deployment.
const apiKeys = new Map([
  ['student-key-a', 'client-a'],
  ['student-key-b', 'client-b'],
]);
const gateway = createGateway([
  { path: '/products', target: 'http://127.0.0.1:4001', cacheTtlMs: 5000 },
  { path: '/orders', target: 'http://127.0.0.1:4002' },
], apiKeys, { limit: 5, windowMs: 10_000 });

// Monitoring is local-only and does not consume client rate allowances.
const dashboard = createDashboard(gateway);
const servers = [[products, 4001], [orders, 4002], [gateway, 3000], [dashboard, 3001]];
for (const [server, port] of servers) {
  server.on('error', (error) => {
    console.error(`Server on port ${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Listening at http://127.0.0.1:${port}`);
  });
}

process.on('SIGINT', () => {
  for (const [server] of servers) server.close();
});
