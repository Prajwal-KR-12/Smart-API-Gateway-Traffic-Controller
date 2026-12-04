import { performance } from 'node:perf_hooks';

export function createRateLimiter({ limit, windowMs }, now = () => performance.now()) {
  if (!Number.isSafeInteger(limit) || limit < 1 ||
      !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new Error('Rate limit and windowMs must be positive safe integers');
  }
  // shortcut: memory belongs to one process; use shared atomic storage for replicas.
  const clients = new Map();
  return (clientId) => {
    const time = now();
    const recent = (clients.get(clientId) ?? []).filter((stamp) => stamp > time - windowMs);
    if (recent.length >= limit) {
      clients.set(clientId, recent);
      return { allowed: false, remaining: 0,
        retryAfter: Math.ceil((recent[0] + windowMs - time) / 1000) };
    }
    recent.push(time);
    clients.set(clientId, recent);
    return { allowed: true, remaining: limit - recent.length };
  };
}
