import { performance } from 'node:perf_hooks';

export function createCircuitBreaker({ threshold = 3, cooldownMs = 10_000 } = {}, now = () => performance.now()) {
  if (![threshold, cooldownMs].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Circuit threshold and cooldownMs must be positive safe integers');
  }
  let state = 'CLOSED';
  let failures = 0;
  let openedAt = 0;
  let generation = 0;
  return {
    snapshot() {
      return { state: state === 'PROBING' || (state === 'OPEN' && now() - openedAt >= cooldownMs)
        ? 'HALF-OPEN' : state, failures };
    },
    acquire() {
      if (state === 'OPEN' && now() - openedAt >= cooldownMs) state = 'HALF-OPEN';
      if (state === 'OPEN' || state === 'PROBING') {
        return { allowed: false, retryAfter: state === 'OPEN'
          ? Math.max(1, Math.ceil((cooldownMs - (now() - openedAt)) / 1000)) : 1 };
      }
      const probe = state === 'HALF-OPEN';
      if (probe) state = 'PROBING';
      const version = generation;
      let finished = false;
      return {
        allowed: true,
        finish(outcome) {
          if (finished || version !== generation) return;
          finished = true;
          if (outcome === 'cancel') {
            if (probe) state = 'HALF-OPEN';
            return;
          }
          if (outcome === 'failure') {
            failures++;
            if (probe || failures >= threshold) {
              state = 'OPEN';
              openedAt = now();
              generation++; // Older in-flight calls cannot close a newly opened circuit.
            }
          } else {
            failures = 0;
            if (probe) { state = 'CLOSED'; generation++; }
          }
        },
      };
    },
  };
}
