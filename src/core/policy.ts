import type { ExecuteOptions, Operation, Policy, PolicyContext, PolicyMiddleware } from './types.ts';

const NEVER_ABORTED = new AbortController().signal;

function toContext(options?: ExecuteOptions): PolicyContext {
  return { signal: options?.signal ?? NEVER_ABORTED };
}

/** Invokes the operation, turning sync throws and values into a promise. */
export async function invoke<T>(operation: Operation<T>, context: PolicyContext): Promise<T> {
  return operation(context);
}

/** Builds a `Policy` from a name and an Express-style middleware. */
export function createPolicy(name: string, middleware: PolicyMiddleware): Policy {
  return {
    name,
    middleware,
    execute<T>(operation: Operation<T>, options?: ExecuteOptions): Promise<T> {
      const context = toContext(options);
      if (context.signal.aborted) return Promise.reject(context.signal.reason);
      return middleware(context, (ctx) => invoke(operation, ctx));
    },
  };
}

/**
 * Chains policies like Express middleware: the first policy is the
 * outermost layer and sees the final result of everything inside it.
 *
 * @example
 * const policy = compose(fallback(...), retry(...), circuitBreaker(...), timeout(...));
 * await policy.execute(({ signal }) => fetch(url, { signal }));
 */
export function compose(...policies: Policy[]): Policy {
  const name = policies.map((p) => p.name).join(' > ') || 'noop';
  const middleware: PolicyMiddleware = <T>(context: PolicyContext, next: (ctx: PolicyContext) => Promise<T>) => {
    const dispatch = (index: number, ctx: PolicyContext): Promise<T> => {
      const policy = policies[index];
      if (!policy) return next(ctx);
      return policy.middleware(ctx, (inner) => dispatch(index + 1, inner));
    };
    return dispatch(0, context);
  };
  return createPolicy(name, middleware);
}

/** A policy that does nothing; handy as a default or in tests. */
export function noop(name = 'noop'): Policy {
  return createPolicy(name, (context, next) => next(context));
}
