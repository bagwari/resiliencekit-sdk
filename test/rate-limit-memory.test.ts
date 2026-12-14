import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { memoryRateLimiter } from '../src/index.ts';

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe('memoryRateLimiter: sliding window', () => {
  it('allows up to the limit then rejects with a retry hint', async () => {
    const c = clock(10_000); // aligned to the start of a window
    const rl = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 3, windowMs: 1_000 }, now: c.now, cleanupIntervalMs: 0 });
    const remaining = [];
    for (let i = 0; i < 3; i++) remaining.push((await rl.consume('u')).remaining);
    assert.deepEqual(remaining, [2, 1, 0]);
    const rejected = await rl.consume('u');
    assert.equal(rejected.allowed, false);
    assert.ok(rejected.retryAfterMs > 0 && rejected.retryAfterMs <= 2_000);
  });

  it('keeps keys independent', async () => {
    const c = clock(10_000);
    const rl = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 1, windowMs: 1_000 }, now: c.now, cleanupIntervalMs: 0 });
    assert.equal((await rl.consume('a')).allowed, true);
    assert.equal((await rl.consume('b')).allowed, true);
    assert.equal((await rl.consume('a')).allowed, false);
  });

  it('weights the previous window so limits roll smoothly', async () => {
    const c = clock(10_000);
    const rl = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 10, windowMs: 1_000 }, now: c.now, cleanupIntervalMs: 0 });
    for (let i = 0; i < 10; i++) await rl.consume('u');
    c.advance(1_500); // half way through the next window: previous counts 10 * 0.5 = 5
    let allowed = 0;
    while ((await rl.consume('u')).allowed) allowed += 1;
    assert.equal(allowed, 5);
  });

  it('retryAfterMs is accurate: waiting exactly that long succeeds', async () => {
    const c = clock(10_000);
    const rl = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 4, windowMs: 1_000 }, now: c.now, cleanupIntervalMs: 0 });
    for (let i = 0; i < 4; i++) await rl.consume('u');
    c.advance(1_200);
    while ((await rl.consume('u')).allowed);
    const { retryAfterMs } = await rl.consume('u');
    c.advance(retryAfterMs - 1);
    assert.equal((await rl.consume('u')).allowed, false);
    c.advance(1);
    assert.equal((await rl.consume('u')).allowed, true);
  });

  it('charges cost and refuses impossible costs', async () => {
    const rl = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 5, windowMs: 1_000 }, cleanupIntervalMs: 0 });
    assert.equal((await rl.consume('u', 5)).remaining, 0);
    await assert.rejects(rl.consume('u', 6), RangeError);
  });

  it('reset clears a key', async () => {
    const rl = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 1, windowMs: 60_000 }, cleanupIntervalMs: 0 });
    await rl.consume('u');
    await rl.reset('u');
    assert.equal((await rl.consume('u')).allowed, true);
  });
});

describe('memoryRateLimiter: token bucket', () => {
  it('allows a burst up to capacity then refills over time', async () => {
    const c = clock();
    const rl = memoryRateLimiter({ algorithm: { type: 'token-bucket', capacity: 5, refillPerSecond: 10 }, now: c.now, cleanupIntervalMs: 0 });
    for (let i = 0; i < 5; i++) assert.equal((await rl.consume('u')).allowed, true);
    const rejected = await rl.consume('u');
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.retryAfterMs, 100); // 1 token at 10/s
    c.advance(100);
    assert.equal((await rl.consume('u')).allowed, true);
  });

  it('never refills past capacity', async () => {
    const c = clock();
    const rl = memoryRateLimiter({ algorithm: { type: 'token-bucket', capacity: 2, refillPerSecond: 1 }, now: c.now, cleanupIntervalMs: 0 });
    await rl.consume('u');
    c.advance(60_000);
    assert.equal((await rl.consume('u')).remaining, 1);
  });

  it('validates the algorithm', () => {
    assert.throws(() => memoryRateLimiter({ algorithm: { type: 'token-bucket', capacity: 0, refillPerSecond: 1 } }), RangeError);
  });
});
