/**
 * Context handed to every operation and every policy in a pipeline.
 * `signal` aborts when the caller cancels or an enclosing policy (for
 * example a timeout) gives up, so operations should pass it on to I/O.
 */
export interface PolicyContext {
  readonly signal: AbortSignal;
}

/** The unit of work protected by a policy. */
export type Operation<T> = (context: PolicyContext) => T | Promise<T>;

/** Calls the next layer of the pipeline (the next policy, or the operation itself). */
export type Next<T> = (context: PolicyContext) => Promise<T>;

/**
 * Express-style middleware: receives the context and `next`, and decides
 * whether, when and how often to call `next`. Every built-in pattern is
 * one of these, and you can write your own.
 */
export type PolicyMiddleware = <T>(context: PolicyContext, next: Next<T>) => Promise<T>;

export interface ExecuteOptions {
  /** Abort the whole execution from the outside. */
  readonly signal?: AbortSignal;
}

/** A named, reusable resilience policy. */
export interface Policy {
  readonly name: string;
  /** The middleware this policy contributes when composed with others. */
  readonly middleware: PolicyMiddleware;
  /** Runs `operation` under this policy. */
  execute<T>(operation: Operation<T>, options?: ExecuteOptions): Promise<T>;
}
