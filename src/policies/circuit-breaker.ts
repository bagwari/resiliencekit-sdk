import { CircuitOpenError } from '../core/errors.ts';
import type { CircuitState } from '../core/events.ts';
import { createPolicy } from '../core/policy.ts';
import type { Policy } from '../core/types.ts';
import { assertPositive, extend, resolveBase, type BasePolicyOptions } from './shared.ts';

export interface FailureRateOptions {
  /** Open when failures / calls in the window reaches this ratio (0..1]. */
  readonly threshold: number;
  /** Ignore the rate until at least this many calls are in the window. Default 10. */
  readonly minimumCalls?: number;
  /** Sliding window length in ms. Default 10 000. */
  readonly windowMs?: number;
}

export interface CircuitBreakerOptions extends BasePolicyOptions {
  /** Open after this many consecutive failures. Default 5. Ignored when `failureRate` is set. */
  readonly failureThreshold?: number;
  /** Open on a failure ratio over a sliding time window instead of a consecutive count. */
  readonly failureRate?: FailureRateOptions;
  /** How long to stay open before allowing trial calls, in ms. Default 30 000. */
  readonly resetTimeoutMs?: number;
  /** Concurrent trial calls allowed while half-open. Default 1. */
  readonly halfOpenMaxCalls?: number;
  /** Successful trials needed to close again. Default 1. */
  readonly successThreshold?: number;
  /** Decide which errors count as failures. Default: all of them. */
  readonly isFailure?: (error: unknown) => boolean;
  /** Clock override for tests. */
  readonly now?: () => number;
}

export interface CircuitBreakerPolicy extends Policy {
  readonly state: CircuitState;
  /** Force the circuit open until `reset()` is called (manual kill switch). */
  isolate(): void;
  /** Force the circuit closed and clear all counters. */
  reset(): void;
}

/**
 * Stops calling a failing dependency for a while so it can recover, and
 * fails fast with `CircuitOpenError` in the meantime.
 */
export function circuitBreaker(options: CircuitBreakerOptions = {}): CircuitBreakerPolicy {
  const { name, bus } = resolveBase(options, 'circuit-breaker');
  const failureThreshold = options.failureThreshold ?? 5;
  const resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
  const halfOpenMaxCalls = options.halfOpenMaxCalls ?? 1;
  const successThreshold = options.successThreshold ?? 1;
  const isFailure = options.isFailure ?? (() => true);
  const now = options.now ?? Date.now;
  const rate = options.failureRate;
  const windowMs = rate?.windowMs ?? 10_000;
  const minimumCalls = rate?.minimumCalls ?? 10;

  assertPositive(failureThreshold, 'circuitBreaker.failureThreshold');
  assertPositive(resetTimeoutMs, 'circuitBreaker.resetTimeoutMs');
  assertPositive(halfOpenMaxCalls, 'circuitBreaker.halfOpenMaxCalls');
  assertPositive(successThreshold, 'circuitBreaker.successThreshold');
  if (rate && !(rate.threshold > 0 && rate.threshold <= 1)) {
    throw new RangeError(`circuitBreaker.failureRate.threshold must be in (0, 1], got ${rate.threshold}`);
  }

  let state: CircuitState = 'closed';
  let isolated = false;
  let openedAt = 0;
  let consecutiveFailures = 0;
  let halfOpenInFlight = 0;
  let halfOpenSuccesses = 0;
  let outcomes: { at: number; failed: boolean }[] = [];

  const transition = (to: CircuitState) => {
    if (state === to) return;
    const from = state;
    state = to;
    if (to === 'open') openedAt = now();
    if (to === 'half-open') {
      halfOpenInFlight = 0;
      halfOpenSuccesses = 0;
    }
    if (to === 'closed') {
      consecutiveFailures = 0;
      outcomes = [];
    }
    bus.emit({ type: 'circuit.state', policy: name, from, to });
  };

  const currentState = (): CircuitState => {
    if (state === 'open' && !isolated && now() - openedAt >= resetTimeoutMs) transition('half-open');
    return state;
  };

  const shouldTrip = (): boolean => {
    if (!rate) return consecutiveFailures >= failureThreshold;
    const cutoff = now() - windowMs;
    outcomes = outcomes.filter((o) => o.at > cutoff);
    if (outcomes.length < minimumCalls) return false;
    const failures = outcomes.filter((o) => o.failed).length;
    return failures / outcomes.length >= rate.threshold;
  };

  const record = (failed: boolean, trial: boolean) => {
    if (trial) {
      halfOpenInFlight -= 1;
      if (state !== 'half-open') return;
      if (failed) {
        transition('open');
      } else if (++halfOpenSuccesses >= successThreshold) {
        transition('closed');
      }
      return;
    }
    if (state !== 'closed') return;
    consecutiveFailures = failed ? consecutiveFailures + 1 : 0;
    if (rate) outcomes.push({ at: now(), failed });
    if (failed && shouldTrip()) transition('open');
  };

  const policy = createPolicy(name, async (ctx, next) => {
    const s = currentState();
    const trial = s === 'half-open';
    if (s === 'open' || (trial && halfOpenInFlight >= halfOpenMaxCalls)) {
      const retryAfterMs = isolated || trial ? resetTimeoutMs : Math.max(0, openedAt + resetTimeoutMs - now());
      bus.emit({ type: 'circuit.rejected', policy: name, retryAfterMs });
      throw new CircuitOpenError(name, retryAfterMs);
    }
    if (trial) halfOpenInFlight += 1;

    const started = now();
    try {
      const result = await next(ctx);
      bus.emit({ type: 'success', policy: name, durationMs: now() - started });
      record(false, trial);
      return result;
    } catch (error) {
      bus.emit({ type: 'failure', policy: name, durationMs: now() - started, error });
      record(isFailure(error), trial);
      throw error;
    }
  });

  return extend(policy, {
    get state() {
      return currentState();
    },
    isolate() {
      isolated = true;
      transition('open');
    },
    reset() {
      isolated = false;
      transition('closed');
    },
  });
}
