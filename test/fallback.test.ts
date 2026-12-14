import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CircuitOpenError, ResilienceEvents, fallback } from '../src/index.ts';

describe('fallback', () => {
  it('returns the operation result when it succeeds', async () => {
    assert.equal(await fallback(() => 'cached').execute(() => 'fresh'), 'fresh');
  });

  it('returns the fallback value on failure and emits an event', async () => {
    const events = new ResilienceEvents();
    let emitted = 0;
    events.on('fallback', () => { emitted += 1; });
    const policy = fallback({ fallback: (error) => `cached (${(error as Error).message})`, events });
    assert.equal(await policy.execute(() => { throw new Error('down'); }), 'cached (down)');
    assert.equal(emitted, 1);
  });

  it('supports async fallbacks', async () => {
    assert.deepEqual(await fallback(async () => []).execute(() => Promise.reject(new Error('x'))), []);
  });

  it('only handles errors that shouldFallback accepts', async () => {
    const policy = fallback({ fallback: () => 'degraded', shouldFallback: (e) => e instanceof CircuitOpenError });
    assert.equal(await policy.execute(() => { throw new CircuitOpenError('api', 100); }), 'degraded');
    await assert.rejects(policy.execute(() => { throw new Error('other'); }), /other/);
  });
});
