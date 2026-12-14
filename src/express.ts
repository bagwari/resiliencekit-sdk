import {
  BulkheadRejectedError,
  CircuitOpenError,
  RateLimitedError,
  ResilienceError,
  TimeoutError,
} from './core/errors.ts';
import type { Policy, PolicyContext } from './core/types.ts';

/*
 * Minimal structural types so the SDK works with Express 4/5 (and anything
 * Express-compatible) without depending on it.
 */
export interface HttpRequestLike {
  on(event: 'close', listener: () => void): unknown;
  off?(event: 'close', listener: () => void): unknown;
}
export interface HttpResponseLike {
  readonly headersSent: boolean;
  readonly writableFinished?: boolean;
  status(code: number): this;
  setHeader(name: string, value: string | number): unknown;
  json(body: unknown): unknown;
}
export type NextFunctionLike = (error?: unknown) => void;

export type ResilientHandler<Req, Res> = (req: Req, res: Res, context: PolicyContext) => unknown;

/**
 * Wraps a route handler so it runs under `policy`. The handler gets a
 * `context.signal` that aborts when the policy gives up (e.g. timeout) or
 * the client disconnects. Errors go to `next(err)`.
 *
 * If the handler resolves with a value and has not written a response,
 * the value is sent with `res.json()`. Returning data instead of writing
 * it is what lets a `fallback` policy answer the request.
 *
 * Annotate `req` and `res` (e.g. with Express's `Request`/`Response`)
 * to get their full types inside the handler.
 *
 * Only retry handlers that have not written to `res` yet: a retry after
 * headers were sent cannot be undone.
 */
// Defaults are `any` so unannotated handlers passed straight to app.get()
// behave like plain Express handlers; annotate req/res for full typing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function resilient<Req extends HttpRequestLike = any, Res extends HttpResponseLike = any>(
  policy: Policy,
  handler: ResilientHandler<Req, Res>,
): (req: Req, res: Res, next: NextFunctionLike) => Promise<void> {
  return async (req, res, next) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) controller.abort(new Error('Client closed the connection'));
    };
    req.on('close', onClose);
    try {
      const result = await policy.execute((ctx) => handler(req, res, ctx), { signal: controller.signal });
      // A handler (or a fallback) may return data instead of writing it.
      if (result !== undefined && !res.headersSent && !controller.signal.aborted) res.json(result);
    } catch (error) {
      if (!controller.signal.aborted) next(error);
    } finally {
      req.off?.('close', onClose);
    }
  };
}

/** Maps a resilience error to an HTTP status (and Retry-After seconds), or undefined. */
export function httpStatusFor(error: unknown): { status: number; retryAfterSeconds?: number } | undefined {
  if (error instanceof RateLimitedError) return { status: 429, retryAfterSeconds: Math.ceil(error.retryAfterMs / 1000) };
  if (error instanceof CircuitOpenError) return { status: 503, retryAfterSeconds: Math.ceil(error.retryAfterMs / 1000) };
  if (error instanceof BulkheadRejectedError) return { status: 503 };
  if (error instanceof TimeoutError) return { status: 504 };
  return undefined;
}

/**
 * Express error-handling middleware that turns resilience errors into
 * 429 / 503 / 504 JSON responses with `Retry-After`. Other errors are
 * passed on unchanged.
 */
export function resilienceErrorHandler() {
  return (error: unknown, _req: unknown, res: HttpResponseLike, next: NextFunctionLike): void => {
    const mapped = httpStatusFor(error);
    if (!mapped || res.headersSent || !(error instanceof ResilienceError)) {
      next(error);
      return;
    }
    if (mapped.retryAfterSeconds !== undefined) res.setHeader('Retry-After', mapped.retryAfterSeconds);
    res.status(mapped.status).json({ error: { code: error.code, message: error.message, policy: error.policy } });
  };
}
