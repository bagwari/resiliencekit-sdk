import { RateLimitedError } from '../core/errors.ts';
import { events as defaultEvents, type ResilienceEvents } from '../core/events.ts';
import type { HttpResponseLike, NextFunctionLike } from '../express.ts';
import type { RateLimiter, RateLimitResult } from './types.ts';

export interface RateLimitMiddlewareOptions<Req> {
  readonly limiter: RateLimiter;
  /** Who to limit, e.g. `(req) => req.ip` or an API key. */
  readonly key: (req: Req) => string | Promise<string>;
  /** Units charged per request. Default 1. */
  readonly cost?: number | ((req: Req) => number);
  /** Send `RateLimit-*` and `Retry-After` headers. Default true. */
  readonly headers?: boolean;
  /** Let requests through when the store fails. Default true. */
  readonly failOpen?: boolean;
  readonly name?: string;
  readonly events?: ResilienceEvents;
}

/**
 * Express middleware for distributed rate limiting. Rejected requests go
 * to `next(RateLimitedError)`; pair it with `resilienceErrorHandler()` for
 * a 429 response.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rateLimitMiddleware<Req = any>(options: RateLimitMiddlewareOptions<Req>) {
  const name = options.name ?? 'rate-limit';
  const bus = options.events ?? defaultEvents;
  const sendHeaders = options.headers ?? true;
  const failOpen = options.failOpen ?? true;

  return async (req: Req, res: HttpResponseLike, next: NextFunctionLike): Promise<void> => {
    let key = '';
    let result: RateLimitResult;
    try {
      key = await options.key(req);
      const cost = typeof options.cost === 'function' ? options.cost(req) : (options.cost ?? 1);
      result = await options.limiter.consume(key, cost);
    } catch (error) {
      bus.emit({ type: 'ratelimit.error', policy: name, key, error, allowed: failOpen });
      next(failOpen ? undefined : error);
      return;
    }
    if (sendHeaders) {
      res.setHeader('RateLimit-Limit', result.limit);
      res.setHeader('RateLimit-Remaining', result.remaining);
      res.setHeader('RateLimit-Reset', Math.ceil(result.resetMs / 1000));
    }
    if (result.allowed) {
      next();
      return;
    }
    bus.emit({ type: 'ratelimit.rejected', policy: name, key, retryAfterMs: result.retryAfterMs });
    next(new RateLimitedError(name, key, result.retryAfterMs));
  };
}
