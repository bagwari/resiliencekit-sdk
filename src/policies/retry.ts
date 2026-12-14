import { createPolicy } from '../core/policy.ts';
import { sleep } from '../core/time.ts';
import type { Policy } from '../core/types.ts';
import { assertPositive, resolveBase, type BasePolicyOptions } from './shared.ts';

export type Jitter = 'full' | 'equal' | 'none';

export interface RetryOptions extends BasePolicyOptions {
  /** Total attempts including the first one. Default 3. */
  readonly maxAttempts?: number;
  /** Delay before the first retry, in ms. Default 100. */
  readonly baseDelayMs?: number;
  /** Upper bound for any single delay, in ms. Default 10 000. */
  readonly maxDelayMs?: number;
  /** Growth factor between retries. Default 2. */
  readonly factor?: number;
  /**
   * Randomisation to avoid thundering herds. Default `'full'`
   * (AWS "full jitter": random between 0 and the exponential delay).
   */
  readonly jitter?: Jitter;
  /** Return false to stop retrying for this error. Default: retry everything. */
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Random source in [0, 1); override for deterministic tests. */
  readonly random?: () => number;
}

/** Computes the delay before retry number `attempt` (1 = first retry). */
export function computeBackoff(
  attempt: number,
  options: Pick<RetryOptions, 'baseDelayMs' | 'maxDelayMs' | 'factor' | 'jitter' | 'random'> = {},
): number {
  const base = options.baseDelayMs ?? 100;
  const max = options.maxDelayMs ?? 10_000;
  const factor = options.factor ?? 2;
  const random = options.random ?? Math.random;
  const exponential = Math.min(max, base * factor ** (attempt - 1));
  switch (options.jitter ?? 'full') {
    case 'none':
      return exponential;
    case 'equal':
      return exponential / 2 + random() * (exponential / 2);
    case 'full':
      return random() * exponential;
  }
}

/**
 * Retries failed calls with exponential backoff and jitter. Waiting is
 * cancelled as soon as the context signal aborts, and the last error is
 * rethrown when attempts run out.
 */
export function retry(options: RetryOptions = {}): Policy {
  const maxAttempts = options.maxAttempts ?? 3;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`retry.maxAttempts must be an integer >= 1, got ${maxAttempts}`);
  }
  assertPositive(options.baseDelayMs ?? 100, 'retry.baseDelayMs', true);
  assertPositive(options.maxDelayMs ?? 10_000, 'retry.maxDelayMs', true);
  assertPositive(options.factor ?? 2, 'retry.factor');
  const { name, bus } = resolveBase(options, 'retry');
  const shouldRetry = options.shouldRetry ?? (() => true);

  return createPolicy(name, async (ctx, next) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await next(ctx);
      } catch (error) {
        if (attempt >= maxAttempts || ctx.signal.aborted || !shouldRetry(error, attempt)) throw error;
        const delayMs = computeBackoff(attempt, options);
        bus.emit({ type: 'retry', policy: name, attempt, delayMs, error });
        await sleep(delayMs, ctx.signal);
      }
    }
  });
}
