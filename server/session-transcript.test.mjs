import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranscriptReader, transcriptErrorText } from '../public/js/session-transcript.js';

function setup() {
  const requests = [];
  const applied = [];
  const errors = [];
  const reader = createTranscriptReader({
    request: (id, signal) => new Promise((resolve, reject) => requests.push({ id, signal, resolve, reject })),
    apply: (...args) => applied.push(args),
    onError: err => errors.push(transcriptErrorText(err)),
  });
  return { reader, requests, applied, errors };
}
const items = [{ role:'user', text:'Вопрос' }, { role:'ai', text:'Ответ', tools:[] }];

test('a failed or malformed transcript leaves the current chat in place and can be reopened', async () => {
  const { reader, requests, applied, errors } = setup();
  const session = { id:'match-analysis' };
  const broken = reader.open(session, () => true);
  requests[0].resolve({ items:[{ role:'ai' }] });
  await broken;
  assert.deepEqual(applied, []);
  assert.match(errors[0], /ещё раз/);
  const retry = reader.open(session, () => true);
  requests[1].resolve({ items });
  await retry;
  assert.deepEqual(applied, [[session, items]]);
});

test('superseded transcripts and transcripts after navigation cannot replace the current chat', async () => {
  const { reader, requests, applied, errors } = setup();
  let active = true;
  const old = reader.open({ id:'old' }, () => true);
  const next = reader.open({ id:'next' }, () => active);
  assert.equal(requests[0].signal.aborted, true);
  active = false;
  requests[0].reject(new Error('aborted'));
  requests[1].resolve({ items });
  await Promise.all([old, next]);
  assert.deepEqual(applied, []);
  assert.deepEqual(errors, []);
});

test('transcript failures give actionable status without exposing the raw response', () => {
  assert.match(transcriptErrorText({ status:401 }), /Войди/);
  assert.match(transcriptErrorText({ status:404 }), /Обновляю список/);
  assert.equal(transcriptErrorText(new Error('internal detail')).includes('internal detail'), false);
});


test('a stalled transcript leaves the current chat in place and can be reopened', async () => {
  const applied = [], errors = [];
  let call = 0;
  const reader = createTranscriptReader({
    timeoutMs:10,
    apply:(...args) => applied.push(args),
    onError:error => errors.push(transcriptErrorText(error)),
    request:(_id, signal) => ++call > 1 ? Promise.resolve({ items }) :
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once:true })),
  });
  const session = { id:'same-session' };
  await Promise.all([reader.open(session, () => true), wait(30)]);
  assert.deepEqual(applied, []);
  assert.match(errors[0], /не загрузился вовремя/);
  await reader.open(session, () => true);
  assert.deepEqual(applied, [[session, items]]);
});
