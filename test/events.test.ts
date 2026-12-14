import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ResilienceEvents, type ResilienceEvent } from '../src/index.ts';

describe('ResilienceEvents', () => {
  it('delivers events to catch-all and typed listeners with a timestamp', () => {
    const bus = new ResilienceEvents();
    const all: ResilienceEvent[] = [];
    const retries: number[] = [];
    bus.on((e) => all.push(e));
    bus.on('retry', (e) => retries.push(e.attempt));

    bus.emit({ type: 'retry', policy: 'r', attempt: 2, delayMs: 100, error: new Error('x') });
    bus.emit({ type: 'success', policy: 'r', durationMs: 5 });

    assert.equal(all.length, 2);
    assert.deepEqual(retries, [2]);
    assert.equal(typeof all[0]?.timestamp, 'number');
  });

  it('unsubscribes', () => {
    const bus = new ResilienceEvents();
    let count = 0;
    const off = bus.on('success', () => { count += 1; });
    bus.emit({ type: 'success', policy: 'p', durationMs: 1 });
    off();
    bus.emit({ type: 'success', policy: 'p', durationMs: 1 });
    assert.equal(count, 1);
  });

  it('never lets a throwing listener break emit', () => {
    const errors: unknown[] = [];
    const bus = new ResilienceEvents({ onListenerError: (e) => errors.push(e) });
    let reached = false;
    bus.on(() => { throw new Error('bad listener'); });
    bus.on(() => { reached = true; });
    assert.doesNotThrow(() => bus.emit({ type: 'fallback', policy: 'f', error: null }));
    assert.equal(reached, true);
    assert.equal(errors.length, 1);
  });
});
