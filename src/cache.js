import { performance } from 'node:perf_hooks';

export function createResponseCache(now = () => performance.now()) {
  const entries = new Map();
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry && entry.expires > now()) return entry;
      entries.delete(key);
    },
    set(key, value, ttlMs) {
      // Bound memory even when clients request many distinct URLs.
      entries.delete(key);
      if (entries.size >= 100) entries.delete(entries.keys().next().value);
      entries.set(key, { ...value, expires: now() + ttlMs });
    },
  };
}

export function cacheKey(request, clientId, route) {
  if (!route.cacheTtlMs || request.method !== 'GET') return;
  const headers = request.headers;
  // Bypass credentials, body-bearing GETs, revalidation, and partial requests.
  if (Object.keys(headers).some((name) =>
    ['cookie', 'authorization', 'cache-control', 'pragma', 'range',
      'content-length', 'transfer-encoding'].includes(name) || name.startsWith('if-'))) return;
  // Include all request header variants, without retaining the secret key.
  const variants = Object.entries(headers).filter(([name]) => name !== 'x-api-key')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([clientId, route.target, request.url, variants]);
}

export function canStore(response) {
  // Conservative policy: bypass responses with any upstream caching policy or Vary.
  return response.statusCode === 200 && !Object.keys(response.headers).some((name) =>
    ['set-cookie', 'cache-control', 'vary', 'age', 'expires', 'pragma'].includes(name));
}
