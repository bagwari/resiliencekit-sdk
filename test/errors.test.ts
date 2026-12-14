import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CircuitOpenError, ResilienceError, TimeoutError, isResilienceError } from '../src/index.ts';

describe('errors', () => {
  it('carry a code, policy name and proper class name', () => {
    const error = new TimeoutError('db', 250);
    assert.ok(error instanceof ResilienceError);
    assert.ok(isResilienceError(error));
    assert.equal(error.name, 'TimeoutError');
    assert.equal(error.code, 'ERR_RESILIENCE_TIMEOUT');
    assert.equal(error.policy, 'db');
    assert.equal(error.timeoutMs, 250);
  });

  it('expose retry hints', () => {
    assert.equal(new CircuitOpenError('api', 1000).retryAfterMs, 1000);
    assert.equal(isResilienceError(new Error('plain')), false);
  });
});
