import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CircuitOpenError,
  ResilienceEvents,
  bulkhead,
  circuitBreaker,
  compose,
  fallback,
  retry,
  sleep,
  timeout,
  type ResilienceEventType,
} from '../src/index.ts';

describe('composed pipeline', () => {
  it('fallback > retry > breaker > bulkhead > timeout works end to end', async () => {
    const events = new ResilienceEvents();
    const seen: ResilienceEventType[] = [];
    events.on((e) => seen.push(e.type));

    const breaker = circuitBreaker({ failureThreshold: 3, resetTimeoutMs: 60_000, events });
    const policy = compose(
      fallback({ fallback: () => 'fallback', events }),
      retry({ maxAttempts: 5, baseDelayMs: 1, events, shouldRetry: (e) => !(e instanceof CircuitOpenError) }),
      breaker,
      bulkhead({ maxConcurrent: 2, events }),
      timeout({ ms: 10, events }),
    );

    let calls = 0;
    const result = await policy.execute(async ({ signal }) => {
      calls += 1;
      await sleep(1_000, signal); // always too slow
      return 'real';
    });

    assert.equal(result, 'fallback');
    assert.equal(calls, 3); // breaker opened after 3 timeouts, 4th attempt failed fast
    assert.equal(breaker.state, 'open');
    assert.deepEqual(
      [...new Set(seen)].sort(),
      ['circuit.rejected', 'circuit.state', 'failure', 'fallback', 'retry', 'timeout'],
    );
  });
});
