import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadiness } from './health.js';

test('readiness stays false when probes are disabled', async () => {
  const state = createReadiness({ enabled: false });
  await state.refresh();
  assert.equal(state.status().ready, false);
  assert.deepEqual(Object.values(state.status().checks), ['disabled', 'disabled', 'disabled']);
});

test('readiness caches checked status, deduplicates probes and rejects stale results', async () => {
  let time = 0;
  let calls = 0;
  const check = async () => { calls++; return 'ok'; };
  const state = createReadiness({ enabled: true, now: () => time, checks: { database: check, sportsData: check, model: check } });
  assert.equal(state.status().ready, false);
  await Promise.all([state.refresh(), state.refresh()]);
  assert.equal(calls, 3);
  assert.equal(state.status().ready, true);
  time = 10 * 60_000;
  assert.equal(state.status().ready, false);
});

test('readiness reports a sanitized failure without leaking a dependency error', async () => {
  const state = createReadiness({ enabled: true, checks: {
    database: async () => 'ok',
    sportsData: async () => 'not_configured',
    model: async () => { throw new Error('test-secret'); },
  } });
  await state.refresh();
  assert.equal(state.status().ready, false);
  assert.equal(state.status().checks.model, 'unavailable');
  assert.doesNotMatch(JSON.stringify(state.status()), /test-secret/);
});
