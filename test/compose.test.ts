import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compose, createPolicy, noop, type Policy } from '../src/index.ts';

function tracer(label: string, log: string[]): Policy {
  return createPolicy(label, async (ctx, next) => {
    log.push(`${label}:before`);
    const result = await next(ctx);
    log.push(`${label}:after`);
    return result;
  });
}

describe('createPolicy', () => {
  it('runs the operation and returns its value', async () => {
    assert.equal(await noop().execute(() => 42), 42);
  });

  it('turns synchronous throws into rejections', async () => {
    await assert.rejects(noop().execute(() => { throw new Error('boom'); }), /boom/);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    let called = false;
    await assert.rejects(
      noop().execute(() => { called = true; }, { signal: controller.signal }),
      /cancelled/,
    );
    assert.equal(called, false);
  });

  it('passes the caller signal to the operation', async () => {
    const controller = new AbortController();
    const seen = await noop().execute(({ signal }) => signal, { signal: controller.signal });
    assert.equal(seen, controller.signal);
  });
});

describe('compose', () => {
  it('runs policies outermost first, like Express middleware', async () => {
    const log: string[] = [];
    const policy = compose(tracer('a', log), tracer('b', log), tracer('c', log));
    const result = await policy.execute(() => {
      log.push('op');
      return 'ok';
    });
    assert.equal(result, 'ok');
    assert.deepEqual(log, ['a:before', 'b:before', 'c:before', 'op', 'c:after', 'b:after', 'a:after']);
  });

  it('lets an outer policy call next more than once', async () => {
    let calls = 0;
    const twice = createPolicy('twice', async (ctx, next) => {
      try {
        return await next(ctx);
      } catch {
        return next(ctx);
      }
    });
    const result = await compose(twice, noop()).execute(() => {
      calls += 1;
      if (calls === 1) throw new Error('first');
      return calls;
    });
    assert.equal(result, 2);
  });

  it('lets a policy replace the context signal for inner layers', async () => {
    const inner = new AbortController();
    const swap = createPolicy('swap', (_ctx, next) => next({ signal: inner.signal }));
    const seen = await compose(noop(), swap).execute(({ signal }) => signal);
    assert.equal(seen, inner.signal);
  });

  it('nests composed policies', async () => {
    const log: string[] = [];
    const policy = compose(tracer('a', log), compose(tracer('b', log), tracer('c', log)));
    await policy.execute(() => undefined);
    assert.deepEqual(log, ['a:before', 'b:before', 'c:before', 'c:after', 'b:after', 'a:after']);
    assert.equal(policy.name, 'a > b > c');
  });

  it('with no policies just runs the operation', async () => {
    assert.equal(await compose().execute(() => 'bare'), 'bare');
  });
});
