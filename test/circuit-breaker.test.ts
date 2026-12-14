import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CircuitOpenError, ResilienceEvents, circuitBreaker, type CircuitState } from '../src/index.ts';

const fail = () => { throw new Error('downstream error'); };
const ok = () => 'ok';

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe('circuitBreaker', () => {
  it('opens after consecutive failures and fails fast', async () => {
    const c = clock();
    const breaker = circuitBreaker({ failureThreshold: 3, resetTimeoutMs: 1_000, now: c.now });
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail), /downstream/);
    assert.equal(breaker.state, 'open');

    let called = false;
    await assert.rejects(
      breaker.execute(() => { called = true; }),
      (e: unknown) => e instanceof CircuitOpenError && e.retryAfterMs === 1_000,
    );
    assert.equal(called, false);
  });

  it('resets the consecutive count on success', async () => {
    const breaker = circuitBreaker({ failureThreshold: 2 });
    await assert.rejects(breaker.execute(fail));
    await breaker.execute(ok);
    await assert.rejects(breaker.execute(fail));
    assert.equal(breaker.state, 'closed');
  });

  it('half-opens after resetTimeoutMs and closes on a successful trial', async () => {
    const c = clock();
    const events = new ResilienceEvents();
    const transitions: string[] = [];
    events.on('circuit.state', (e) => transitions.push(`${e.from}->${e.to}`));
    const breaker = circuitBreaker({ failureThreshold: 1, resetTimeoutMs: 500, now: c.now, events });

    await assert.rejects(breaker.execute(fail));
    c.advance(499);
    assert.equal(breaker.state, 'open');
    c.advance(1);
    assert.equal(breaker.state, 'half-open');
    assert.equal(await breaker.execute(ok), 'ok');
    assert.equal(breaker.state, 'closed');
    assert.deepEqual(transitions, ['closed->open', 'open->half-open', 'half-open->closed']);
  });

  it('re-opens when the trial fails', async () => {
    const c = clock();
    const breaker = circuitBreaker({ failureThreshold: 1, resetTimeoutMs: 100, now: c.now });
    await assert.rejects(breaker.execute(fail));
    c.advance(100);
    await assert.rejects(breaker.execute(fail), /downstream/);
    assert.equal(breaker.state, 'open');
  });

  it('limits concurrent trial calls while half-open', async () => {
    const c = clock();
    const breaker = circuitBreaker({ failureThreshold: 1, resetTimeoutMs: 100, now: c.now, halfOpenMaxCalls: 1 });
    await assert.rejects(breaker.execute(fail));
    c.advance(100);
    let release!: () => void;
    const trial = breaker.execute(() => new Promise<string>((r) => { release = () => r('trial'); }));
    await assert.rejects(breaker.execute(ok), CircuitOpenError);
    release();
    assert.equal(await trial, 'trial');
    assert.equal(breaker.state, 'closed');
  });

  it('trips on failure rate over a sliding window', async () => {
    const c = clock();
    const breaker = circuitBreaker({
      failureRate: { threshold: 0.5, minimumCalls: 4, windowMs: 1_000 },
      now: c.now,
    });
    await breaker.execute(ok);
    await assert.rejects(breaker.execute(fail));
    await breaker.execute(ok);
    assert.equal(breaker.state, 'closed'); // only 3 calls so far
    await assert.rejects(breaker.execute(fail)); // 2/4 = 50%
    assert.equal(breaker.state, 'open');
  });

  it('forgets outcomes that leave the window', async () => {
    const c = clock();
    const breaker = circuitBreaker({ failureRate: { threshold: 0.5, minimumCalls: 2, windowMs: 1_000 }, now: c.now });
    await breaker.execute(ok);
    c.advance(2_000);
    await breaker.execute(ok);
    await assert.rejects(breaker.execute(fail)); // 1/2 in window
    assert.equal(breaker.state, 'open');
  });

  it('ignores errors that isFailure rejects', async () => {
    const breaker = circuitBreaker({ failureThreshold: 1, isFailure: (e) => !(e instanceof TypeError) });
    await assert.rejects(breaker.execute(() => { throw new TypeError('client bug'); }));
    assert.equal(breaker.state, 'closed');
  });

  it('supports manual isolate and reset', async () => {
    const c = clock();
    const breaker = circuitBreaker({ resetTimeoutMs: 10, now: c.now });
    breaker.isolate();
    c.advance(1_000);
    const s: CircuitState = breaker.state;
    assert.equal(s, 'open');
    await assert.rejects(breaker.execute(ok), CircuitOpenError);
    breaker.reset();
    assert.equal(await breaker.execute(ok), 'ok');
  });
});
