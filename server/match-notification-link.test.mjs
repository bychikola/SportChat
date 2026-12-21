import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMatchNotification } from '../public/js/match-notification-link.js';

const now = Date.parse('2026-12-21T11:00:00+03:00');
const item = start => ({ id:123, startsAt:new Date(start).toISOString() });
const target = (opts = {}) => ({ id:'123', now, ...opts });

test('an upcoming fixture opens the card without a live call', async () => {
  const match = item(now + 600_000);
  let liveCalls = 0;
  const result = await resolveMatchNotification(target({
    feed:{ matches:[match] }, readLive:async () => { liveCalls++; },
  }));
  assert.deepEqual(result,{ view:'preview', match });
  assert.equal(liveCalls,0);
});
test('a started fixture uses the exact ID in a real current live list', async () => {
  const readLive = async () => ({ games:[{ id:9 }, { id:123 }] });
  assert.deepEqual(await resolveMatchNotification(target({ feed:{ matches:[item(now - 1000)] }, readLive })),{view:'live',id:'123'});
  assert.deepEqual(await resolveMatchNotification(target({ readLive })),{view:'live',id:'123'});
  assert.deepEqual(await resolveMatchNotification(target({ readLive:async () => ({ games:[{ id:1234 }] }) })),{view:'missing'});
  assert.deepEqual(await resolveMatchNotification(target({
    feed:{ demo:true,matches:[item(now + 600_000)] }, readLive:async () => ({ demo:true,games:[{ id:123 }] }),
  })),{view:'unavailable'});
});
test('a late live response cannot take the user back to an abandoned link', async () => {
  const request = new AbortController();
  const task = resolveMatchNotification(target({
    signal:request.signal, readLive: async ({ signal }) => {
      assert.equal(signal,request.signal);
      request.abort();
      return { games:[{ id:123 }] };
    },
  }));
  assert.deepEqual(await task,{ view:'cancelled' });
  assert.deepEqual(await resolveMatchNotification(target({ readLive:async () => { throw Error('provider offline'); } })),{ view:'unavailable' });
});
