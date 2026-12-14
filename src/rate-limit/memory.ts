import {
  slidingWindowStep,
  tokenBucketStep,
  type SlidingWindowState,
  type TokenBucketState,
} from './math.ts';
import { validateAlgorithm, validateCost, type RateLimitAlgorithm, type RateLimiter, type RateLimitResult } from './types.ts';

export interface MemoryRateLimiterOptions {
  readonly algorithm: RateLimitAlgorithm;
  /** Clock override for tests. */
  readonly now?: () => number;
  /** Drop idle keys this often, in ms. Default 60 000. Set 0 to disable. */
  readonly cleanupIntervalMs?: number;
}

/**
 * Single-process limiter with the same behaviour as the Redis one. Use it
 * for local development, tests, or services that run one instance.
 */
export function memoryRateLimiter(options: MemoryRateLimiterOptions): RateLimiter & { dispose(): void } {
  const { algorithm } = options;
  validateAlgorithm(algorithm);
  const now = options.now ?? Date.now;
  const states = new Map<string, { state: SlidingWindowState | TokenBucketState; expiresAt: number }>();
  const ttl =
    algorithm.type === 'sliding-window'
      ? algorithm.windowMs * 2
      : Math.ceil(algorithm.capacity / (algorithm.refillPerSecond / 1000)) + 1_000;

  const interval = options.cleanupIntervalMs ?? 60_000;
  const timer =
    interval > 0
      ? setInterval(() => {
          const t = now();
          for (const [key, entry] of states) if (entry.expiresAt <= t) states.delete(key);
        }, interval)
      : undefined;
  timer?.unref();

  return {
    algorithm,
    async consume(key: string, cost = 1): Promise<RateLimitResult> {
      validateCost(cost, algorithm);
      const t = now();
      const entry = states.get(key);
      const previous = entry && entry.expiresAt > t ? entry.state : undefined;
      const step =
        algorithm.type === 'sliding-window'
          ? slidingWindowStep(algorithm, previous as SlidingWindowState | undefined, t, cost)
          : tokenBucketStep(algorithm, previous as TokenBucketState | undefined, t, cost);
      states.set(key, { state: step.state, expiresAt: t + ttl });
      return step.result;
    },
    async reset(key: string): Promise<void> {
      states.delete(key);
    },
    dispose() {
      if (timer) clearInterval(timer);
      states.clear();
    },
  };
}
