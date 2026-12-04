import { performance } from 'node:perf_hooks';

export function createMetrics(routes) {
  const make = () => ({ requests: 0, completed: 0, aborted: 0, unauthorized: 0,
    limited: 0, cacheHits: 0, cacheMisses: 0, latencyTotalMs: 0,
    upstreamCalls: 0, upstreamFailures: 0, timeouts: 0, lastOutcome: 'No traffic' });
  const total = make();
  const rows = new Map(routes.map(({ path }) => [path, make()]));
  rows.set('(unmatched)', make());
  return {
    observe(request, response) {
      const row = rows.get(new URL(request.url, 'http://localhost').pathname) ?? rows.get('(unmatched)');
      const started = performance.now();
      for (const item of [total, row]) item.requests++;
      let recorded = false;
      const done = (aborted) => {
        if (recorded) return;
        recorded = true;
        for (const item of [total, row]) {
          item.completed++;
          item.latencyTotalMs += performance.now() - started;
          if (aborted) item.aborted++;
          else {
            if (response.statusCode === 401) item.unauthorized++;
            if (response.statusCode === 429) item.limited++;
          }
        }
      };
      response.on('finish', () => done(false));
      response.on('close', () => done(!response.writableFinished));
      return {
        cache(hit) { for (const item of [total, row]) item[hit ? 'cacheHits' : 'cacheMisses']++; },
        upstream(outcome) {
          for (const item of [total, row]) {
            if (outcome === 'start') item.upstreamCalls++;
            else {
              item.lastOutcome = outcome;
              if (outcome === 'failure' || outcome === 'timeout') item.upstreamFailures++;
              if (outcome === 'timeout') item.timeouts++;
            }
          }
        },
      };
    },
    snapshot() {
      const format = (item) => ({ ...item,
        averageLatencyMs: item.completed ? Math.round(item.latencyTotalMs / item.completed * 10) / 10 : 0 });
      return { total: format(total), routes: [...rows].map(([path, item]) => ({ path, ...format(item) })) };
    },
  };
}
