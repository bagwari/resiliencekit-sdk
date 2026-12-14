import type { RateLimitResult, SlidingWindowAlgorithm, TokenBucketAlgorithm } from './types.ts';

/*
 * Pure algorithm steps shared by the in-memory limiter. The Redis Lua
 * scripts implement exactly the same maths so both stores agree.
 */

export interface SlidingWindowState {
  window: number;
  current: number;
  previous: number;
}

export function slidingWindowStep(
  algo: SlidingWindowAlgorithm,
  state: SlidingWindowState | undefined,
  now: number,
  cost: number,
): { result: RateLimitResult; state: SlidingWindowState } {
  const { limit, windowMs } = algo;
  const window = Math.floor(now / windowMs);
  let current = 0;
  let previous = 0;
  if (state) {
    if (state.window === window) {
      current = state.current;
      previous = state.previous;
    } else if (state.window === window - 1) {
      previous = state.current;
    }
  }
  const elapsed = now - window * windowMs;
  const untilWindowEnd = windowMs - elapsed;
  const used = (previous * untilWindowEnd) / windowMs + current;

  if (used + cost <= limit) {
    current += cost;
    return {
      result: {
        allowed: true,
        limit,
        remaining: Math.max(0, Math.floor(limit - used - cost)),
        retryAfterMs: 0,
        resetMs: Math.ceil(untilWindowEnd + (current > 0 ? windowMs : 0)),
      },
      state: { window, current, previous },
    };
  }

  let retryAfterMs: number;
  if (current + cost <= limit && previous > 0) {
    // The previous window's weight decays enough before this window ends.
    retryAfterMs = untilWindowEnd - ((limit - current - cost) * windowMs) / previous;
  } else {
    // Wait for the next window, where this window's count becomes "previous".
    const intoNext = current > 0 ? windowMs * (1 - (limit - cost) / current) : 0;
    retryAfterMs = untilWindowEnd + Math.max(0, intoNext);
  }
  return {
    result: {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterMs: Math.max(1, Math.ceil(retryAfterMs)),
      resetMs: Math.ceil(untilWindowEnd + windowMs),
    },
    state: { window, current, previous },
  };
}

export interface TokenBucketState {
  tokens: number;
  updatedAt: number;
}

export function tokenBucketStep(
  algo: TokenBucketAlgorithm,
  state: TokenBucketState | undefined,
  now: number,
  cost: number,
): { result: RateLimitResult; state: TokenBucketState } {
  const { capacity } = algo;
  const perMs = algo.refillPerSecond / 1000;
  let tokens = capacity;
  if (state) {
    tokens = Math.min(capacity, state.tokens + Math.max(0, now - state.updatedAt) * perMs);
  }
  const allowed = tokens >= cost;
  if (allowed) tokens -= cost;
  return {
    result: {
      allowed,
      limit: capacity,
      remaining: Math.floor(tokens),
      retryAfterMs: allowed ? 0 : Math.max(1, Math.ceil((cost - tokens) / perMs)),
      resetMs: Math.ceil((capacity - tokens) / perMs),
    },
    state: { tokens, updatedAt: now },
  };
}
