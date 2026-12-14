# Changelog

## Unreleased

- `resilient()` sends a value returned by the handler (or by a fallback) with `res.json()` when no
  response was written yet. Previously a fallback value was dropped and the request hung.
- Example: `examples/microservices`, two services + Redis with chaos controls and a load generator.

## 0.1.0

First release.

- Core: `compose`, `createPolicy`, `noop`, typed errors, `ResilienceEvents` metrics hooks.
- Policies: `timeout`, `retry` (exponential backoff with jitter), `circuitBreaker`
  (consecutive or failure-rate tripping, half-open trials, manual isolate/reset), `bulkhead`
  (concurrency limit with FIFO queue), `fallback`.
- Distributed rate limiting: sliding-window and token-bucket algorithms with Redis (ioredis,
  atomic Lua, server clock, Cluster-safe keys) and in-memory stores; `rateLimit` policy.
- Express: `resilient` handler wrapper, `rateLimitMiddleware`, `resilienceErrorHandler`.
