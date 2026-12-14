import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  RateLimitedError,
  ResilienceEvents,
  memoryRateLimiter,
  rateLimit,
  rateLimitMiddleware,
  resilienceErrorHandler,
  type RateLimiter,
} from '../src/index.ts';

const brokenLimiter: RateLimiter = {
  algorithm: { type: 'sliding-window', limit: 1, windowMs: 1_000 },
  consume: () => Promise.reject(new Error('ECONNREFUSED')),
  reset: () => Promise.resolve(),
};

describe('rateLimit policy', () => {
  it('rejects with RateLimitedError once the quota is used', async () => {
    const limiter = memoryRateLimiter({ algorithm: { type: 'sliding-window', limit: 2, windowMs: 60_000 }, cleanupIntervalMs: 0 });
    const policy = rateLimit({ limiter, key: 'partner-api' });
    assert.equal(await policy.execute(() => 1), 1);
    assert.equal(await policy.execute(() => 2), 2);
    let called = false;
    await assert.rejects(
      policy.execute(() => { called = true; }),
      (e: unknown) => e instanceof RateLimitedError && e.key === 'partner-api' && e.retryAfterMs > 0,
    );
    assert.equal(called, false);
  });

  it('fails open by default when the store is down, and can fail closed', async () => {
    const events = new ResilienceEvents();
    const errors: boolean[] = [];
    events.on('ratelimit.error', (e) => errors.push(e.allowed));
    assert.equal(await rateLimit({ limiter: brokenLimiter, events }).execute(() => 'through'), 'through');
    await assert.rejects(rateLimit({ limiter: brokenLimiter, failOpen: false, events }).execute(() => 'x'), /ECONNREFUSED/);
    assert.deepEqual(errors, [true, false]);
  });
});

class FakeRes {
  headersSent = false;
  statusCode = 200;
  headers: Record<string, string | number> = {};
  body: unknown;
  status(code: number) { this.statusCode = code; return this; }
  setHeader(name: string, value: string | number) { this.headers[name] = value; }
  json(body: unknown) { this.body = body; this.headersSent = true; }
}

describe('rateLimitMiddleware', () => {
  it('sets headers, then rejects with a 429 through the error handler', async () => {
    const limiter = memoryRateLimiter({ algorithm: { type: 'token-bucket', capacity: 1, refillPerSecond: 1 }, cleanupIntervalMs: 0 });
    const mw = rateLimitMiddleware<{ ip: string }>({ limiter, key: (req) => req.ip });
    const req = Object.assign(new EventEmitter(), { ip: '10.0.0.1' });

    const first = new FakeRes();
    const nextArgs: unknown[] = [];
    await mw(req, first, (e) => nextArgs.push(e));
    assert.deepEqual(nextArgs, [undefined]);
    assert.equal(first.headers['RateLimit-Limit'], 1);
    assert.equal(first.headers['RateLimit-Remaining'], 0);

    const second = new FakeRes();
    let error: unknown;
    await mw(req, second, (e) => { error = e; });
    assert.ok(error instanceof RateLimitedError);
    resilienceErrorHandler()(error, req, second, () => assert.fail('should handle'));
    assert.equal(second.statusCode, 429);
    assert.equal(second.headers['Retry-After'], 1);
  });

  it('fails open when the store errors', async () => {
    const mw = rateLimitMiddleware({ limiter: brokenLimiter, key: () => 'k' });
    const nextArgs: unknown[] = [];
    await mw({}, new FakeRes(), (e) => nextArgs.push(e));
    assert.deepEqual(nextArgs, [undefined]);
  });
});
