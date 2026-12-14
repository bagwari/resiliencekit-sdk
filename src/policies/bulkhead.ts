import { BulkheadRejectedError } from '../core/errors.ts';
import { createPolicy } from '../core/policy.ts';
import type { Policy } from '../core/types.ts';
import { assertPositive, extend, resolveBase, type BasePolicyOptions } from './shared.ts';

export interface BulkheadOptions extends BasePolicyOptions {
  /** Calls allowed to run at the same time. Default 10. */
  readonly maxConcurrent?: number;
  /** Calls allowed to wait for a slot. Default 0 (reject immediately when full). */
  readonly maxQueue?: number;
  /** Give up waiting in the queue after this long, in ms. Default: wait forever. */
  readonly queueTimeoutMs?: number;
}

export interface BulkheadPolicy extends Policy {
  /** Calls currently running. */
  readonly active: number;
  /** Calls currently waiting for a slot. */
  readonly queued: number;
}

interface Waiter {
  grant(): void;
}

/**
 * Caps concurrency for one dependency so a slow downstream cannot use up
 * every connection, socket or event-loop slot in the service.
 */
export function bulkhead(options: BulkheadOptions = {}): BulkheadPolicy {
  const { name, bus } = resolveBase(options, 'bulkhead');
  const maxConcurrent = options.maxConcurrent ?? 10;
  const maxQueue = options.maxQueue ?? 0;
  assertPositive(maxConcurrent, 'bulkhead.maxConcurrent');
  assertPositive(maxQueue, 'bulkhead.maxQueue', true);
  if (options.queueTimeoutMs !== undefined) assertPositive(options.queueTimeoutMs, 'bulkhead.queueTimeoutMs');

  let active = 0;
  const queue: Waiter[] = [];

  const release = () => {
    const nextWaiter = queue.shift();
    if (nextWaiter) nextWaiter.grant(); // hand the slot over directly
    else active -= 1;
  };

  const acquire = (signal: AbortSignal): Promise<void> => {
    if (active < maxConcurrent) {
      active += 1;
      return Promise.resolve();
    }
    if (queue.length >= maxQueue) {
      bus.emit({ type: 'bulkhead.rejected', policy: name, active, queued: queue.length });
      return Promise.reject(new BulkheadRejectedError(name, maxConcurrent, maxQueue));
    }
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const leave = () => {
        const index = queue.indexOf(waiter);
        if (index !== -1) queue.splice(index, 1);
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        leave();
        reject(signal.reason);
      };
      const waiter: Waiter = {
        grant() {
          leave();
          resolve();
        },
      };
      if (options.queueTimeoutMs !== undefined) {
        timer = setTimeout(() => {
          leave();
          bus.emit({ type: 'bulkhead.rejected', policy: name, active, queued: queue.length });
          reject(new BulkheadRejectedError(name, maxConcurrent, maxQueue));
        }, options.queueTimeoutMs);
      }
      signal.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
      bus.emit({ type: 'bulkhead.queued', policy: name, active, queued: queue.length });
    });
  };

  const policy = createPolicy(name, async (ctx, next) => {
    await acquire(ctx.signal);
    try {
      return await next(ctx);
    } finally {
      release();
    }
  });

  return extend(policy, {
    get active() {
      return active;
    },
    get queued() {
      return queue.length;
    },
  });
}
