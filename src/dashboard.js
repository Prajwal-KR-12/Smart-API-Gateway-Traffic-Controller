import http from 'node:http';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/dashboard.html', import.meta.url));
export function createDashboard(gateway) {
  return http.createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    const path = new URL(request.url, 'http://localhost').pathname;
    if (request.method !== 'GET') { response.writeHead(405, { Allow: 'GET' }); response.end(); return; }
    if (path === '/api/metrics') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(gateway.getMetrics()));
    } else if (path === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html);
    } else { response.writeHead(404); response.end('Not found'); }
  });
}
