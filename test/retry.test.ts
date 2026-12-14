import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ResilienceEvents, computeBackoff, retry } from '../src/index.ts';

describe('computeBackoff', () => {
  it('grows exponentially and respects maxDelayMs without jitter', () => {
    const opts = { baseDelayMs: 100, factor: 2, maxDelayMs: 1_000, jitter: 'none' as const };
    assert.deepEqual([1, 2, 3, 4, 5].map((a) => computeBackoff(a, opts)), [100, 200, 400, 800, 1_000]);
  });

  it('applies full and equal jitter', () => {
    assert.equal(computeBackoff(3, { baseDelayMs: 100, jitter: 'full', random: () => 0.5 }), 200);
    assert.equal(computeBackoff(3, { baseDelayMs: 100, jitter: 'equal', random: () => 0 }), 200);
    assert.equal(computeBackoff(3, { baseDelayMs: 100, jitter: 'equal', random: () => 0.999 }) < 400, true);
  });
});

describe('retry', () => {
  it('retries until the operation succeeds', async () => {
    const events = new ResilienceEvents();
    const attempts: number[] = [];
    events.on('retry', (e) => attempts.push(e.attempt));
    let calls = 0;
    const result = await retry({ maxAttempts: 4, baseDelayMs: 1, events }).execute(() => {
      calls += 1;
      if (calls < 3) throw new Error(`fail ${calls}`);
      return 'done';
    });
    assert.equal(result, 'done');
    assert.equal(calls, 3);
    assert.deepEqual(attempts, [1, 2]);
  });

  it('rethrows the last error after maxAttempts', async () => {
    let calls = 0;
    await assert.rejects(
      retry({ maxAttempts: 3, baseDelayMs: 1 }).execute(() => {
        calls += 1;
        throw new Error(`fail ${calls}`);
      }),
      /fail 3/,
    );
    assert.equal(calls, 3);
  });

  it('stops when shouldRetry returns false', async () => {
    let calls = 0;
    await assert.rejects(
      retry({ maxAttempts: 5, baseDelayMs: 1, shouldRetry: (e) => !(e instanceof TypeError) }).execute(() => {
        calls += 1;
        throw new TypeError('bad input');
      }),
      TypeError,
    );
    assert.equal(calls, 1);
  });

  it('cancels the backoff wait when the caller aborts', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const run = retry({ maxAttempts: 3, baseDelayMs: 5_000, jitter: 'none' }).execute(
      () => { throw new Error('nope'); },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(new Error('shutdown')), 10);
    await assert.rejects(run, /shutdown/);
    assert.ok(Date.now() - started < 1_000);
  });

  it('validates options', () => {
    assert.throws(() => retry({ maxAttempts: 0 }), RangeError);
  });
});
