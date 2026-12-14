import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BulkheadRejectedError, bulkhead } from '../src/index.ts';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('bulkhead', () => {
  it('rejects immediately when full and there is no queue', async () => {
    const gate = deferred();
    const bh = bulkhead({ maxConcurrent: 1 });
    const first = bh.execute(() => gate.promise);
    assert.equal(bh.active, 1);
    await assert.rejects(bh.execute(() => 'second'), BulkheadRejectedError);
    gate.resolve();
    await first;
    assert.equal(bh.active, 0);
  });

  it('queues callers in FIFO order and hands slots over', async () => {
    const bh = bulkhead({ maxConcurrent: 1, maxQueue: 2 });
    const order: number[] = [];
    const gate = deferred();
    const a = bh.execute(async () => { await gate.promise; order.push(1); });
    const b = bh.execute(() => { order.push(2); });
    const c = bh.execute(() => { order.push(3); });
    assert.equal(bh.queued, 2);
    await assert.rejects(bh.execute(() => 4), BulkheadRejectedError);
    gate.resolve();
    await Promise.all([a, b, c]);
    assert.deepEqual(order, [1, 2, 3]);
    assert.equal(bh.active, 0);
    assert.equal(bh.queued, 0);
  });

  it('never exceeds maxConcurrent', async () => {
    const bh = bulkhead({ maxConcurrent: 3, maxQueue: 100 });
    let running = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        bh.execute(async () => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 2));
          running -= 1;
        }),
      ),
    );
    assert.equal(peak, 3);
  });

  it('releases the slot when the operation fails', async () => {
    const bh = bulkhead({ maxConcurrent: 1 });
    await assert.rejects(bh.execute(() => { throw new Error('x'); }));
    assert.equal(await bh.execute(() => 'free again'), 'free again');
  });

  it('times out queued callers', async () => {
    const gate = deferred();
    const bh = bulkhead({ maxConcurrent: 1, maxQueue: 1, queueTimeoutMs: 10 });
    const first = bh.execute(() => gate.promise);
    await assert.rejects(bh.execute(() => 'late'), BulkheadRejectedError);
    assert.equal(bh.queued, 0);
    gate.resolve();
    await first;
  });

  it('removes aborted callers from the queue', async () => {
    const gate = deferred();
    const bh = bulkhead({ maxConcurrent: 1, maxQueue: 1 });
    const first = bh.execute(() => gate.promise);
    const controller = new AbortController();
    const waiting = bh.execute(() => 'never', { signal: controller.signal });
    controller.abort(new Error('client left'));
    await assert.rejects(waiting, /client left/);
    assert.equal(bh.queued, 0);
    gate.resolve();
    await first;
  });
});
