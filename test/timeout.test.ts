import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ResilienceEvents, TimeoutError, sleep, timeout } from '../src/index.ts';

describe('timeout', () => {
  it('returns the result when the operation is fast enough', async () => {
    assert.equal(await timeout(100).execute(async () => 'ok'), 'ok');
  });

  it('rejects with TimeoutError and aborts the inner signal', async () => {
    const events = new ResilienceEvents();
    const seen: number[] = [];
    events.on('timeout', (e) => seen.push(e.timeoutMs));
    let innerSignal: AbortSignal | undefined;

    await assert.rejects(
      timeout({ ms: 20, events, name: 'slow-api' }).execute(async ({ signal }) => {
        innerSignal = signal;
        await sleep(1_000, signal);
      }),
      (error: unknown) => error instanceof TimeoutError && error.policy === 'slow-api' && error.timeoutMs === 20,
    );
    assert.equal(innerSignal?.aborted, true);
    assert.ok(innerSignal?.reason instanceof TimeoutError);
    assert.deepEqual(seen, [20]);
  });

  it('passes operation errors through untouched', async () => {
    await assert.rejects(timeout(100).execute(() => { throw new Error('db down'); }), /db down/);
  });

  it('follows the caller signal', async () => {
    const controller = new AbortController();
    const run = timeout(1_000).execute(({ signal }) => sleep(500, signal), { signal: controller.signal });
    controller.abort(new Error('caller gave up'));
    await assert.rejects(run, /caller gave up/);
  });

  it('validates options', () => {
    assert.throws(() => timeout(0), RangeError);
  });
});
