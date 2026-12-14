import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  CircuitOpenError,
  RateLimitedError,
  TimeoutError,
  fallback,
  httpStatusFor,
  noop,
  resilienceErrorHandler,
  resilient,
  sleep,
  timeout,
} from '../src/index.ts';

class FakeRes {
  headersSent = false;
  writableFinished = false;
  statusCode = 200;
  headers: Record<string, string | number> = {};
  body: unknown;
  status(code: number) { this.statusCode = code; return this; }
  setHeader(name: string, value: string | number) { this.headers[name] = value; }
  json(body: unknown) { this.body = body; this.headersSent = true; this.writableFinished = true; }
}

describe('resilient (Express adapter)', () => {
  it('runs the handler under the policy', async () => {
    const req = new EventEmitter();
    const res = new FakeRes();
    const errors: unknown[] = [];
    await resilient(noop(), (_req, r: FakeRes) => r.json({ hello: 'world' }))(req, res, (e) => errors.push(e));
    assert.deepEqual(res.body, { hello: 'world' });
    assert.equal(errors.length, 0);
  });

  it('sends a returned value as JSON, so a fallback can answer', async () => {
    const res = new FakeRes();
    const policy = fallback(() => ({ cached: true }));
    await resilient(policy, () => { throw new Error('down'); })(new EventEmitter(), res, () => assert.fail());
    assert.deepEqual(res.body, { cached: true });
  });

  it('does not send twice when the handler already responded', async () => {
    const res = new FakeRes();
    let jsonCalls = 0;
    const json = res.json.bind(res);
    res.json = (b: unknown) => { jsonCalls += 1; json(b); };
    await resilient(noop(), (_q, r: FakeRes) => { r.json({ a: 1 }); return 'ignored'; })(new EventEmitter(), res, () => {});
    assert.equal(jsonCalls, 1);
  });

  it('forwards policy errors to next()', async () => {
    const req = new EventEmitter();
    const errors: unknown[] = [];
    const handler = resilient(timeout(10), (_q, _r, { signal }) => sleep(1_000, signal));
    await handler(req, new FakeRes(), (e) => errors.push(e));
    assert.ok(errors[0] instanceof TimeoutError);
  });

  it('aborts the handler when the client disconnects', async () => {
    const req = new EventEmitter();
    const errors: unknown[] = [];
    let signal: AbortSignal | undefined;
    const run = resilient(noop(), async (_q, _r, ctx) => {
      signal = ctx.signal;
      await sleep(1_000, ctx.signal);
    })(req, new FakeRes(), (e) => errors.push(e));
    req.emit('close');
    await run;
    assert.equal(signal?.aborted, true);
    assert.equal(errors.length, 0); // nobody to answer
  });
});

describe('resilienceErrorHandler', () => {
  it('maps resilience errors to HTTP responses', () => {
    const res = new FakeRes();
    resilienceErrorHandler()(new RateLimitedError('api', 'user:1', 1_500), {}, res, () => assert.fail());
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers['Retry-After'], 2);
    assert.deepEqual(res.body, {
      error: { code: 'ERR_RESILIENCE_RATE_LIMITED', message: 'Rate limit exceeded for "user:1"; retry after 1500ms', policy: 'api' },
    });
  });

  it('passes other errors on', () => {
    const passed: unknown[] = [];
    const boom = new Error('boom');
    resilienceErrorHandler()(boom, {}, new FakeRes(), (e) => passed.push(e));
    assert.deepEqual(passed, [boom]);
  });

  it('httpStatusFor covers each error', () => {
    assert.deepEqual(httpStatusFor(new CircuitOpenError('a', 3_000)), { status: 503, retryAfterSeconds: 3 });
    assert.deepEqual(httpStatusFor(new TimeoutError('a', 1)), { status: 504 });
    assert.equal(httpStatusFor(new Error('x')), undefined);
  });
});
