import test from 'node:test';
import assert from 'node:assert/strict';
import { latestFeedRequest } from '../public/js/latest-feed-request.js';

test('changing days aborts the older request; stale completions cannot win even after changing back', () => {
  const flow = latestFeedRequest();
  const first = flow.begin('today');
  assert.equal(first.current(),true);
  assert.equal(flow.begin('today'),null);
  const slowSecond = flow.begin('tomorrow');
  assert.equal(first.signal.aborted,true);
  const newest = flow.begin('today');
  assert.equal(slowSecond.signal.aborted,true);
  assert.equal(first.finish(),false);
  assert.equal(slowSecond.finish(),false);
  assert.equal(newest.current(),true);
  assert.equal(newest.finish(),true);
  assert.equal(flow.begin('today').current(),true);
});
test('closing the match center cancels the active load without disabling a subsequent request', () => {
  const flow = latestFeedRequest();
  const closed = flow.begin('today');
  flow.cancel();
  assert.equal(closed.signal.aborted,true);
  assert.equal(closed.current(),false);
  const reopened = flow.begin('today');
  assert.equal(closed.finish(),false);
  assert.equal(reopened.finish(),true);
});

test('a timed-out date reports the deadline and then allows retry for the same day', async () => {
  const flow = latestFeedRequest({ timeoutMs:10 });
  const slow = flow.begin('today');
  await new Promise(resolve => slow.signal.addEventListener('abort', resolve, { once:true }));
  assert.equal(slow.current(),true);
  assert.equal(slow.timedOut(),true);
  assert.equal(slow.finish(),true);
  const retry = flow.begin('today');
  assert.equal(retry.current(),true);
  assert.equal(retry.timedOut(),false);
  retry.finish();
});

test('switching date cancels a load without reporting a timeout', () => {
  const flow = latestFeedRequest({ timeoutMs:10 });
  const today = flow.begin('today');
  const tomorrow = flow.begin('tomorrow');
  assert.equal(today.signal.aborted,true);
  assert.equal(today.timedOut(),false);
  assert.equal(today.current(),false);
  tomorrow.finish();
});
