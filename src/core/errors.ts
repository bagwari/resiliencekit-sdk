/** Base class for every error this library raises itself. */
export class ResilienceError extends Error {
  readonly code: string;
  /** Name of the policy that raised the error. */
  readonly policy: string;

  constructor(code: string, policy: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.policy = policy;
  }
}

/** The operation did not finish within its time budget. */
export class TimeoutError extends ResilienceError {
  readonly timeoutMs: number;

  constructor(policy: string, timeoutMs: number) {
    super('ERR_RESILIENCE_TIMEOUT', policy, `Operation timed out after ${timeoutMs}ms`);
    this.timeoutMs = timeoutMs;
  }
}

/** The circuit is open, so the call was rejected without being attempted. */
export class CircuitOpenError extends ResilienceError {
  /** Milliseconds until the breaker will allow a trial call. */
  readonly retryAfterMs: number;

  constructor(policy: string, retryAfterMs: number) {
    super('ERR_RESILIENCE_CIRCUIT_OPEN', policy, `Circuit is open; retry after ${retryAfterMs}ms`);
    this.retryAfterMs = retryAfterMs;
  }
}

/** The bulkhead had no free slot and no room in its queue. */
export class BulkheadRejectedError extends ResilienceError {
  readonly maxConcurrent: number;
  readonly maxQueue: number;

  constructor(policy: string, maxConcurrent: number, maxQueue: number) {
    super(
      'ERR_RESILIENCE_BULKHEAD_FULL',
      policy,
      `Bulkhead is full (${maxConcurrent} running, ${maxQueue} queued)`,
    );
    this.maxConcurrent = maxConcurrent;
    this.maxQueue = maxQueue;
  }
}

/** The caller exceeded its rate limit. */
export class RateLimitedError extends ResilienceError {
  readonly key: string;
  /** Milliseconds until the caller may try again. */
  readonly retryAfterMs: number;

  constructor(policy: string, key: string, retryAfterMs: number) {
    super('ERR_RESILIENCE_RATE_LIMITED', policy, `Rate limit exceeded for "${key}"; retry after ${retryAfterMs}ms`);
    this.key = key;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isResilienceError(error: unknown): error is ResilienceError {
  return error instanceof ResilienceError;
}
