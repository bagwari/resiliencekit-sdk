# resiliencekit-sdk

Injectable resilience patterns for Node.js 24+ microservices, written in TypeScript:
circuit breaker, retry with exponential backoff, bulkhead, timeout, fallback and
Redis-backed distributed rate limiting.

```sh
npm install resiliencekit-sdk
# optional, only for distributed rate limiting
npm install ioredis
```

Requires Node.js 24+. Ships ESM and CommonJS builds with TypeScript types. No runtime dependencies.

## Quick start

```ts
import express from 'express';
import {
  bulkhead, circuitBreaker, compose, events, fallback, resilient,
  resilienceErrorHandler, retry, timeout, CircuitOpenError,
} from 'resiliencekit-sdk';

// Outermost first, like app.use(): fallback sees everything, timeout wraps each attempt.
const inventoryPolicy = compose(
  fallback({ fallback: () => ({ items: [], degraded: true }) }),
  retry({ maxAttempts: 3, baseDelayMs: 100, shouldRetry: (e) => !(e instanceof CircuitOpenError) }),
  circuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 }),
  bulkhead({ maxConcurrent: 20, maxQueue: 50 }),
  timeout(2_000),
);

// Use it anywhere...
const data = await inventoryPolicy.execute(({ signal }) => fetch('http://inventory/items', { signal }).then((r) => r.json()));

// ...or around an Express route. `signal` aborts on timeout or client disconnect.
const app = express();
app.get('/items', resilient(inventoryPolicy, async (req, res, { signal }) => {
  const r = await fetch('http://inventory/items', { signal });
  res.json(await r.json());
}));
app.use(resilienceErrorHandler()); // 429 / 503 / 504 with Retry-After

// Metrics hooks
events.on('circuit.state', (e) => console.log(`${e.policy}: ${e.from} -> ${e.to}`));
events.on('retry', (e) => console.log(`${e.policy} retry #${e.attempt} in ${Math.round(e.delayMs)}ms`));
```

A handler wrapped with `resilient()` can also simply **return** its data: if nothing was written to
`res`, the returned value is sent with `res.json()`. That is what lets a `fallback` answer the request.

See [`examples/microservices`](examples/microservices) for a two-service Docker Compose setup with a
chaos switch and a load generator that shows every pattern working under failure.

## Patterns

| Policy | What it does | Key options |
| --- | --- | --- |
| `timeout(ms)` | Fails with `TimeoutError` and aborts `ctx.signal` when the budget runs out | `ms` |
| `retry()` | Exponential backoff with full / equal / no jitter; waits are cancellable | `maxAttempts`, `baseDelayMs`, `maxDelayMs`, `factor`, `jitter`, `shouldRetry` |
| `circuitBreaker()` | Closed / open / half-open; trips on consecutive failures or a failure rate over a sliding window | `failureThreshold`, `failureRate`, `resetTimeoutMs`, `halfOpenMaxCalls`, `successThreshold`, `isFailure`; `.state`, `.isolate()`, `.reset()` |
| `bulkhead()` | Caps concurrency with an optional FIFO queue | `maxConcurrent`, `maxQueue`, `queueTimeoutMs`; `.active`, `.queued` |
| `fallback(fn)` | Returns a substitute result on failure | `fallback`, `shouldFallback` |
| `createPolicy(name, mw)` | Your own Express-style `(ctx, next) => Promise<T>` middleware | |

Every policy takes `name` (used in errors and events) and `events` (a custom `ResilienceEvents` bus).

## Distributed rate limiting

Two algorithms, each with a Redis store (shared across every instance of a service) and an
in-memory store with identical behaviour for local development and tests.

- **Sliding window** `{ type: 'sliding-window', limit, windowMs }`: at most `limit` units per
  rolling window, using the weighted two-window counter (O(1) memory per key).
- **Token bucket** `{ type: 'token-bucket', capacity, refillPerSecond }`: bursts up to `capacity`,
  then a steady refill rate.

Each Redis check is one atomic Lua script that uses the Redis server clock, so instances with
drifting clocks still agree. Keys use a `{hash tag}`, so Redis Cluster works too.

```ts
import { Redis } from 'ioredis';
import { rateLimit, rateLimitMiddleware, redisRateLimiter, resilienceErrorHandler } from 'resiliencekit-sdk';

const redis = new Redis(process.env.REDIS_URL);

// Per-client limit on incoming requests (sets RateLimit-* headers, 429 via the error handler)
const perClient = redisRateLimiter({ redis, algorithm: { type: 'sliding-window', limit: 100, windowMs: 60_000 } });
app.use(rateLimitMiddleware({ limiter: perClient, key: (req) => req.ip }));
app.use(resilienceErrorHandler());

// Shared quota for an outgoing partner API, as a composable policy
const partnerQuota = rateLimit({
  limiter: redisRateLimiter({ redis, algorithm: { type: 'token-bucket', capacity: 20, refillPerSecond: 10 } }),
  key: 'partner-api',
});
await compose(partnerQuota, retry(), timeout(1_000)).execute(({ signal }) => callPartner(signal));
```

If Redis is unreachable, both `rateLimit` and `rateLimitMiddleware` let calls through by default
(`failOpen: true`) and emit a `ratelimit.error` event. Set `failOpen: false` to reject instead.
You can also call `limiter.consume(key, cost)` directly.

### Events

`success`, `failure`, `retry`, `timeout`, `circuit.state`, `circuit.rejected`, `bulkhead.queued`,
`bulkhead.rejected`, `fallback`, `ratelimit.rejected`, `ratelimit.error`. Listener errors never affect the call.

## Development

```sh
npm install
npm run typecheck
npm test          # node:test, runs the .ts files directly

# Redis integration tests (skipped unless REDIS_URL is set)
docker run -d --name rk-redis -p 6379:6379 redis:7
REDIS_URL=redis://localhost:6379 npm test
npm run build     # ESM + CJS builds in dist/
```
