/*
 * Runs against a real Redis. Set REDIS_URL (e.g. redis://localhost:6379)
 * to enable; skipped otherwise.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Redis } from 'ioredis';
import { memoryRateLimiter, rateLimit, redisRateLimiter, RateLimitedError } from '../src/index.ts';

const url = process.env.REDIS_URL;

describe('redisRateLimiter', { skip: url ? false : 'REDIS_URL not set' }, () => {
  let redis: Redis;
  let other: Redis;
  const prefix = `rk:test:${process.pid}:${Date.now()}:`;

  before(async () => {
    // Fail fast instead of hanging when REDIS_URL points at nothing.
    const connect = async () => {
      const client = new Redis(url!, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null });
      await client.connect();
      return client;
    };
    redis = await connect();
    other = await connect(); // a second "service instance"
  });
  after(async () => {
    if (redis?.status === 'ready') {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length) await redis.del(...keys);
    }
    redis?.disconnect();
    other?.disconnect();
  });

  it('enforces one sliding-window limit across several clients', async () => {
    const algorithm = { type: 'sliding-window', limit: 5, windowMs: 60_000 } as const;
    const a = redisRateLimiter({ redis, algorithm, prefix });
    const b = redisRateLimiter({ redis: other, algorithm, prefix });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).consume('shared')));
    assert.equal(results.filter((r) => r.allowed).length, 5);
    const rejected = results.find((r) => !r.allowed)!;
    assert.ok(rejected.retryAfterMs > 0);
    assert.equal(rejected.limit, 5);
  });

  it('is atomic under heavy concurrency', async () => {
    const limiter = redisRateLimiter({ redis, algorithm: { type: 'token-bucket', capacity: 50, refillPerSecond: 0.001 }, prefix });
    const results = await Promise.all(Array.from({ length: 200 }, () => limiter.consume('burst')));
    assert.equal(results.filter((r) => r.allowed).length, 50);
  });

  it('refills a token bucket over time', async () => {
    const limiter = redisRateLimiter({ redis, algorithm: { type: 'token-bucket', capacity: 2, refillPerSecond: 20 }, prefix });
    await limiter.consume('refill');
    await limiter.consume('refill');
    const rejected = await limiter.consume('refill');
    assert.equal(rejected.allowed, false);
    await new Promise((r) => setTimeout(r, rejected.retryAfterMs + 20));
    assert.equal((await limiter.consume('refill')).allowed, true);
  });

  it('recovers from a flushed script cache (NOSCRIPT)', async () => {
    const limiter = redisRateLimiter({ redis, algorithm: { type: 'sliding-window', limit: 3, windowMs: 1_000 }, prefix });
    await limiter.consume('noscript');
    await redis.script('FLUSH');
    assert.equal((await limiter.consume('noscript')).allowed, true);
  });

  it('reset removes the key', async () => {
    const limiter = redisRateLimiter({ redis, algorithm: { type: 'sliding-window', limit: 1, windowMs: 60_000 }, prefix });
    await limiter.consume('r');
    assert.equal((await limiter.consume('r')).allowed, false);
    await limiter.reset('r');
    assert.equal((await limiter.consume('r')).allowed, true);
  });

  it('agrees with the in-memory limiter on the same sequence', async () => {
    const algorithm = { type: 'sliding-window', limit: 7, windowMs: 60_000 } as const;
    const remote = redisRateLimiter({ redis, algorithm, prefix });
    const local = memoryRateLimiter({ algorithm, cleanupIntervalMs: 0 });
    for (let i = 0; i < 9; i++) {
      const [r, l] = await Promise.all([remote.consume('parity'), local.consume('parity')]);
      assert.equal(r.allowed, l.allowed, `call ${i}`);
      assert.equal(r.remaining, l.remaining, `call ${i}`);
    }
  });

  it('works as a policy', async () => {
    const policy = rateLimit({ limiter: redisRateLimiter({ redis, algorithm: { type: 'sliding-window', limit: 1, windowMs: 60_000 }, prefix }), key: 'p' });
    await policy.execute(() => 'ok');
    await assert.rejects(policy.execute(() => 'no'), RateLimitedError);
  });
});
