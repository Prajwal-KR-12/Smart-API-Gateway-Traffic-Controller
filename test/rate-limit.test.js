import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../src/rate-limit.js';

test('rolling window expires individual requests and blocked attempts do not extend it', () => {
  let time = 0;
  const check = createRateLimiter({ limit: 2, windowMs: 10_000 }, () => time);
  assert.equal(check('a').allowed, true);
  time = 4000;
  assert.equal(check('a').remaining, 0);
  time = 9999;
  assert.deepEqual(check('a'), { allowed: false, remaining: 0, retryAfter: 1 });
  assert.equal(check('b').allowed, true);
  time = 10_000;
  assert.equal(check('a').allowed, true);
  assert.equal(check('a').allowed, false);
  time = 14_000;
  assert.equal(check('a').allowed, true);
});

test('invalid policies are rejected', () => {
  for (const limit of [0, -1, 1.5, Infinity]) {
    assert.throws(() => createRateLimiter({ limit, windowMs: 1000 }));
  }
  assert.throws(() => createRateLimiter({ limit: 2, windowMs: 0 }));
});
