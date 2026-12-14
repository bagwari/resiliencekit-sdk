import { createPolicy } from '../core/policy.ts';
import type { Policy, PolicyContext } from '../core/types.ts';
import { resolveBase, type BasePolicyOptions } from './shared.ts';

export type FallbackHandler<R> = (error: unknown, context: PolicyContext) => R | Promise<R>;

export interface FallbackOptions<R> extends BasePolicyOptions {
  /** Value to return, or a function computing it from the error. */
  readonly fallback: FallbackHandler<R>;
  /** Return false to let an error through untouched. Default: handle everything. */
  readonly shouldFallback?: (error: unknown) => boolean;
}

/**
 * Returns a substitute result (cached data, a default, a degraded response)
 * when the inner pipeline fails. Put it outermost so it also covers
 * `CircuitOpenError`, `BulkheadRejectedError` and timeouts.
 *
 * The policy is not tied to one result type: make sure the fallback value
 * matches what the operations you run under it return.
 */
export function fallback<R>(options: FallbackOptions<R> | FallbackHandler<R>): Policy {
  const opts: FallbackOptions<R> = typeof options === 'function' ? { fallback: options } : options;
  const { name, bus } = resolveBase(opts, 'fallback');
  const shouldFallback = opts.shouldFallback ?? (() => true);

  return createPolicy(name, async <T>(ctx: PolicyContext, next: (c: PolicyContext) => Promise<T>): Promise<T> => {
    try {
      return await next(ctx);
    } catch (error) {
      if (!shouldFallback(error)) throw error;
      bus.emit({ type: 'fallback', policy: name, error });
      return (await opts.fallback(error, ctx)) as unknown as T;
    }
  });
}
