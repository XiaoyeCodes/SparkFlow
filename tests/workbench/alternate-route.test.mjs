import test from 'node:test';
import assert from 'node:assert/strict';
import { alternateRoute } from '../../server/alternateRoute.ts';

test('a successful primary does not issue an alternate request', async () => {
  let attempts = 0;
  assert.equal(await alternateRoute(async () => 'primary', async () => { attempts++; }, 5), 'primary');
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(attempts, 0);
});

test('failed validation releases the alternate immediately and preserves both failures', async () => {
  const fail = async () => { throw new Error('invalid payload'); };
  assert.equal(await alternateRoute(fail, async () => 'valid', 60_000), 'valid');
  await assert.rejects(alternateRoute(fail, fail, 60_000), error =>
    error instanceof AggregateError && error.errors.length === 2);
});

test('a slow primary is cancelled when a validated alternate wins', async () => {
  let aborted = 0;
  const slow = signal => new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
    aborted++;
    reject(signal.reason);
  }, { once: true }));
  assert.equal(await alternateRoute(slow, async () => 'alternate', 5), 'alternate');
  assert.equal(aborted, 1);
});

test('the primary can still finish if the alternate fails first', async () => {
  let complete;
  const first = new Promise(resolve => { complete = resolve; });
  const value = await alternateRoute(() => first, async () => {
    complete('slow but valid');
    throw new Error('network unavailable');
  }, 1);
  assert.equal(value, 'slow but valid');
});
