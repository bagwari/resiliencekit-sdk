import { createHash } from 'node:crypto';
import { validateAlgorithm, validateCost, type RateLimitAlgorithm, type RateLimiter, type RateLimitResult } from './types.ts';

/**
 * The subset of an ioredis client (`Redis` or `Cluster`) this module uses.
 * Declared structurally so ioredis stays an optional peer dependency.
 */
export interface RedisLike {
  evalsha(sha: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
}

export interface RedisRateLimiterOptions {
  /** An ioredis `Redis` or `Cluster` instance. */
  readonly redis: RedisLike;
  readonly algorithm: RateLimitAlgorithm;
  /** Prefix for every key. Default `"rk:rl:"`. */
  readonly prefix?: string;
}

// Both scripts read the Redis server clock, so every service instance
// shares one notion of "now" regardless of local clock drift.
const NOW_MS = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
`;

export const SLIDING_WINDOW_SCRIPT = `${NOW_MS}
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local window = math.floor(now / windowMs)
local data = redis.call('HMGET', KEYS[1], 'w', 'c', 'p')
local w = tonumber(data[1])
local current = 0
local previous = 0
if w == window then
  current = tonumber(data[2]) or 0
  previous = tonumber(data[3]) or 0
elseif w == window - 1 then
  previous = tonumber(data[2]) or 0
end
local untilEnd = windowMs - (now - window * windowMs)
local used = previous * untilEnd / windowMs + current
if used + cost <= limit then
  current = current + cost
  redis.call('HSET', KEYS[1], 'w', window, 'c', current, 'p', previous)
  redis.call('PEXPIRE', KEYS[1], windowMs * 2)
  local reset = untilEnd
  if current > 0 then reset = untilEnd + windowMs end
  return {1, math.max(0, math.floor(limit - used - cost)), 0, math.ceil(reset)}
end
local retry
if current + cost <= limit and previous > 0 then
  retry = untilEnd - (limit - current - cost) * windowMs / previous
else
  local intoNext = 0
  if current > 0 then intoNext = windowMs * (1 - (limit - cost) / current) end
  retry = untilEnd + math.max(0, intoNext)
end
return {0, 0, math.max(1, math.ceil(retry)), math.ceil(untilEnd + windowMs)}
`;

export const TOKEN_BUCKET_SCRIPT = `${NOW_MS}
local capacity = tonumber(ARGV[1])
local perMs = tonumber(ARGV[2]) / 1000
local cost = tonumber(ARGV[3])
local data = redis.call('HMGET', KEYS[1], 'tk', 'ts')
local tokens = capacity
if data[1] then
  tokens = math.min(capacity, tonumber(data[1]) + math.max(0, now - tonumber(data[2])) * perMs)
end
local allowed = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tk', string.format('%.6f', tokens), 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / perMs) + 1000)
local retry = 0
if allowed == 0 then retry = math.max(1, math.ceil((cost - tokens) / perMs)) end
return {allowed, math.floor(tokens), retry, math.ceil((capacity - tokens) / perMs)}
`;

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

/**
 * Distributed limiter backed by Redis. Each check is one atomic Lua script
 * (EVALSHA, falling back to EVAL when the script is not cached yet), so
 * limits hold across every instance of a service.
 *
 * Keys are wrapped in a `{hash tag}` so they work on Redis Cluster.
 */
export function redisRateLimiter(options: RedisRateLimiterOptions): RateLimiter {
  const { redis, algorithm } = options;
  validateAlgorithm(algorithm);
  const prefix = options.prefix ?? 'rk:rl:';
  const script = algorithm.type === 'sliding-window' ? SLIDING_WINDOW_SCRIPT : TOKEN_BUCKET_SCRIPT;
  const sha = sha1(script);
  const params =
    algorithm.type === 'sliding-window'
      ? [algorithm.limit, algorithm.windowMs]
      : [algorithm.capacity, algorithm.refillPerSecond];
  const limit = params[0] as number;
  const keyFor = (key: string) => `${prefix}${algorithm.type}:{${key}}`;

  const run = async (key: string, cost: number): Promise<unknown> => {
    const args = [keyFor(key), ...params, cost];
    try {
      return await redis.evalsha(sha, 1, ...args);
    } catch (error) {
      if (error instanceof Error && error.message.includes('NOSCRIPT')) return redis.eval(script, 1, ...args);
      throw error;
    }
  };

  return {
    algorithm,
    async consume(key: string, cost = 1): Promise<RateLimitResult> {
      validateCost(cost, algorithm);
      const reply = await run(key, cost);
      if (!Array.isArray(reply) || reply.length !== 4) {
        throw new Error(`Unexpected reply from rate-limit script: ${JSON.stringify(reply)}`);
      }
      const [allowed, remaining, retryAfterMs, resetMs] = reply.map(Number) as [number, number, number, number];
      return { allowed: allowed === 1, limit, remaining, retryAfterMs, resetMs };
    },
    async reset(key: string): Promise<void> {
      await redis.del(keyFor(key));
    },
  };
}
