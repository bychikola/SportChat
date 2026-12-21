import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionHistory } from '../public/js/session-history.js';

function setup() {
  const ui = { rows:[], status:null };
  const requests = [];
  const refresh = createSessionHistory({
    replace: rows => { ui.rows = rows; },
    status: (kind, hasRows) => { ui.status = [kind, hasRows]; },
    request: signal => new Promise((resolve, reject) => requests.push({ signal, resolve, reject })),
  });
  return { refresh, requests, ui };
}

test('history retains the last confirmed rows during a failure and recovers on refresh', async () => {
  const { refresh, requests, ui } = setup();
  const first = refresh();
  requests[0].resolve([{ id:'existing' }]);
  await first;
  const offline = refresh();
  requests[1].reject(new Error('offline'));
  await offline;
  assert.deepEqual(ui, { rows:[{ id:'existing' }], status:['error', true] });
  const recovery = refresh();
  requests[2].resolve([]);
  await recovery;
  assert.deepEqual(ui, { rows:[], status:['empty', false] });
});

test('history ignores an aborted response and clears rows when access expires', async () => {
  const { refresh, requests, ui } = setup();
  const old = refresh();
  const current = refresh();
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve([{ id:'latest' }]);
  await current;
  requests[0].resolve([{ id:'stale' }]);
  await old;
  assert.deepEqual(ui.rows, [{ id:'latest' }]);
  const expired = refresh();
  requests[2].reject(Object.assign(new Error('unauthorized'), { status:401 }));
  await expired;
  assert.deepEqual(ui, { rows:[], status:['signed-out', false] });
});

test('a failed or malformed first response is not described as an empty history', async () => {
  const { refresh, requests, ui } = setup();
  const first = refresh();
  requests[0].resolve({ unavailable:true });
  await first;
  assert.deepEqual(ui, { rows:[], status:['error', false] });
});


test('a stalled history request times out without clearing confirmed rows, then allows a retry', async () => {
  const ui = { rows:[], status:null };
  let call = 0;
  const refresh = createSessionHistory({
    timeoutMs:10,
    replace:rows => { ui.rows = rows; },
    status:(kind, hasRows) => { ui.status = [kind, hasRows]; },
    request:signal => {
      if (++call !== 2) return Promise.resolve([{ id:call === 1 ? 'confirmed' : 'new' }]);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once:true }));
    },
  });
  await refresh();
  await Promise.all([refresh(), wait(30)]);
  assert.deepEqual(ui, { rows:[{ id:'confirmed' }], status:['timeout', true] });
  await refresh();
  assert.deepEqual(ui, { rows:[{ id:'new' }], status:['ready', true] });
});
