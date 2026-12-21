import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotificationRead } from '../public/js/notifications.js';

function setup() {
  const calls = [], values = [], errors = [];
  const reader = createNotificationRead(signal => new Promise((resolve, reject) => {
    calls.push({ signal, resolve, reject });
  }), { received:data => values.push(data), failed:error => errors.push(error.message) });
  return { reader, calls, values, errors };
}

test('notification reads share one request and can retry after a transient failure', async () => {
  const { reader, calls, values, errors } = setup();
  const first = reader.load();
  assert.equal(first, reader.load());
  await Promise.resolve();
  calls[0].reject(new Error('offline'));
  await assert.rejects(first, /offline/);
  assert.deepEqual(errors, ['offline']);
  assert.deepEqual(values, []);
  const retry = reader.load();
  await Promise.resolve();
  calls[1].resolve({ items:[] });
  await retry;
  assert.deepEqual(values, [{ items:[] }]);
});

test('an invalidated read cannot replace or mark a fresher notification response as failed', async () => {
  const { reader, calls, values, errors } = setup();
  const first = reader.load();
  await Promise.resolve();
  reader.invalidate();
  assert.equal(calls[0].signal.aborted, true);
  const retry = reader.load();
  await Promise.resolve();
  calls[1].resolve({ items:[{ id:'unread' }] });
  await retry;
  calls[0].reject(new Error('cancelled'));
  await first;
  assert.deepEqual(errors, []);
  assert.deepEqual(values, [{ items:[{ id:'unread' }] }]);
});
