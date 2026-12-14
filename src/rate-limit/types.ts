/** Outcome of one `consume` call. */
export interface RateLimitResult {
  /** Whether the request fits within the limit (and was counted). */
  readonly allowed: boolean;
  /** The configured limit (window limit or bucket capacity). */
  readonly limit: number;
  /** Requests still available right now. */
  readonly remaining: number;
  /** When rejected: ms until a request of the same cost would succeed. 0 when allowed. */
  readonly retryAfterMs: number;
  /** Ms until the limiter is fully reset (window ends / bucket is full). */
  readonly resetMs: number;
}

/** Sliding-window counter: at most `limit` units per rolling `windowMs`. */
export interface SlidingWindowAlgorithm {
  readonly type: 'sliding-window';
  readonly limit: number;
  readonly windowMs: number;
}

/** Token bucket: bursts up to `capacity`, refilling `refillPerSecond` tokens per second. */
export interface TokenBucketAlgorithm {
  readonly type: 'token-bucket';
  readonly capacity: number;
  readonly refillPerSecond: number;
}

export type RateLimitAlgorithm = SlidingWindowAlgorithm | TokenBucketAlgorithm;

/** A rate limiter shared by every caller that uses the same backing store. */
export interface RateLimiter {
  readonly algorithm: RateLimitAlgorithm;
  /** Tries to take `cost` units (default 1) for `key`. */
  consume(key: string, cost?: number): Promise<RateLimitResult>;
  /** Forgets all state for `key`. */
  reset(key: string): Promise<void>;
}

export function limitOf(algorithm: RateLimitAlgorithm): number {
  return algorithm.type === 'sliding-window' ? algorithm.limit : algorithm.capacity;
}

export function validateAlgorithm(algorithm: RateLimitAlgorithm): void {
  const check = (value: number, label: string) => {
    if (!(Number.isFinite(value) && value > 0)) throw new RangeError(`${label} must be a positive finite number, got ${value}`);
  };
  if (algorithm.type === 'sliding-window') {
    check(algorithm.limit, 'slidingWindow.limit');
    check(algorithm.windowMs, 'slidingWindow.windowMs');
  } else {
    check(algorithm.capacity, 'tokenBucket.capacity');
    check(algorithm.refillPerSecond, 'tokenBucket.refillPerSecond');
  }
}

export function validateCost(cost: number, algorithm: RateLimitAlgorithm): void {
  if (!(Number.isFinite(cost) && cost > 0)) throw new RangeError(`cost must be a positive finite number, got ${cost}`);
  if (cost > limitOf(algorithm)) {
    throw new RangeError(`cost ${cost} exceeds the limit ${limitOf(algorithm)}; it could never be allowed`);
  }
}
