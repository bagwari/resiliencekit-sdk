import { TimeoutError } from '../core/errors.ts';
import { createPolicy } from '../core/policy.ts';
import type { Policy } from '../core/types.ts';
import { assertPositive, resolveBase, type BasePolicyOptions } from './shared.ts';

export interface TimeoutOptions extends BasePolicyOptions {
  /** Time budget for one pass through the inner pipeline, in milliseconds. */
  readonly ms: number;
}

/**
 * Fails with `TimeoutError` when the inner pipeline takes longer than `ms`.
 * The context signal passed inward is aborted on timeout, so operations
 * that honour it (fetch, ioredis, pg, ...) actually stop their work.
 */
export function timeout(options: TimeoutOptions | number): Policy {
  const opts: TimeoutOptions = typeof options === 'number' ? { ms: options } : options;
  assertPositive(opts.ms, 'timeout.ms');
  const { name, bus } = resolveBase(opts, 'timeout');

  return createPolicy(name, (ctx, next) => {
    const controller = new AbortController();
    const signal = AbortSignal.any([ctx.signal, controller.signal]);

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => {
        settled = true;
        clearTimeout(timer);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        finish();
        const error = new TimeoutError(name, opts.ms);
        controller.abort(error);
        bus.emit({ type: 'timeout', policy: name, timeoutMs: opts.ms });
        reject(error);
      }, opts.ms);

      next({ ...ctx, signal }).then(
        (value) => {
          if (settled) return;
          finish();
          resolve(value);
        },
        (error: unknown) => {
          if (settled) return;
          finish();
          reject(error);
        },
      );
    });
  });
}
