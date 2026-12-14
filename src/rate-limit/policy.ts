import { RateLimitedError } from '../core/errors.ts';
import { createPolicy } from '../core/policy.ts';
import type { Policy } from '../core/types.ts';
import { resolveBase, type BasePolicyOptions } from '../policies/shared.ts';
import type { RateLimiter, RateLimitResult } from './types.ts';

export interface RateLimitOptions extends BasePolicyOptions {
  readonly limiter: RateLimiter;
  /** Bucket to charge. A function is called once per execution. Default `"global"`. */
  readonly key?: string | (() => string);
  /** Units charged per execution. Default 1. */
  readonly cost?: number;
  /**
   * What to do when the store fails (e.g. Redis is down). `true` (default)
   * lets the call through, `false` rejects it with the store error.
   */
  readonly failOpen?: boolean;
}

/**
 * Checks the limiter before running the call and rejects with
 * `RateLimitedError` (carrying `retryAfterMs`) when the limit is used up.
 * Use it to protect a downstream API with a shared quota.
 */
export function rateLimit(options: RateLimitOptions): Policy {
  const { name, bus } = resolveBase(options, 'rate-limit');
  const failOpen = options.failOpen ?? true;

  return createPolicy(name, async (ctx, next) => {
    const key = typeof options.key === 'function' ? options.key() : (options.key ?? 'global');
    let result: RateLimitResult | undefined;
    try {
      result = await options.limiter.consume(key, options.cost ?? 1);
    } catch (error) {
      if (error instanceof RangeError) throw error;
      bus.emit({ type: 'ratelimit.error', policy: name, key, error, allowed: failOpen });
      if (!failOpen) throw error;
    }
    if (result && !result.allowed) {
      bus.emit({ type: 'ratelimit.rejected', policy: name, key, retryAfterMs: result.retryAfterMs });
      throw new RateLimitedError(name, key, result.retryAfterMs);
    }
    return next(ctx);
  });
}
