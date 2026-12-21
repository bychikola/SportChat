import { db, isConfigured } from './db.js';
import { loadApiKey } from './sstats.js';
import { providerConfig } from './provider-runtime.js';
import { tierIds } from './model-tiers.js';

const intervalMs = 5 * 60_000;
const timeoutMs = 5000;
const names = ['database', 'sportsData', 'model'];

async function databaseProbe() {
  if (!isConfigured()) return 'not_configured';
  const client = db();
  const results = await Promise.all(['users', 'auth_sessions', 'favorites', 'signals'].map(table =>
    client.from(table).select(table === 'auth_sessions' ? 'user_id' : '*').limit(0).abortSignal(AbortSignal.timeout(timeoutMs))));
  return results.every(r => !r.error) ? 'ok' : 'unavailable';
}

async function sportsProbe(fetcher) {
  const key = loadApiKey();
  if (!key) return 'not_configured';
  const url = new URL('https://api.sstats.net/Games/list');
  url.searchParams.set('apikey', key);
  url.searchParams.set('Limit', '1');
  url.searchParams.set('Date', new Date().toISOString().slice(0, 10));
  const result = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!result.ok) return 'unavailable';
  const json = await result.json();
  return Array.isArray(json?.data) && (!json.status || json.status === 'OK') ? 'ok' : 'unavailable';
}

async function modelProbe(fetcher) {
  const unique = new Map(tierIds.map(id => {
    const p = providerConfig(process.env, id);
    return [JSON.stringify({ baseURL:p.baseURL, model:p.model, token:p.token, key:p.key }), p];
  }));
  if ([...unique.values()].some(p => !(p.model && p.baseURL && (p.token || p.key)))) return 'not_configured';
  const checks = await Promise.all([...unique.values()].map(async p => {
    const { baseURL, model, token, key } = p;
    const base = new URL(baseURL);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return false;
    const url = new URL(base.href.replace(/\/+$/, '') + '/v1/messages');
    const response = await fetcher(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'content-type': 'application/json', 'anthropic-version': '2023-06-01',
        ...(token ? { authorization: `Bearer ${token}` } : { 'x-api-key': key }),
      },
      // Check the configured model and credentials here, not the reasoning budget.
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'Ping' }] }),
    });
    if (!response.ok) return false;
    const payload = await response.json();
    return payload?.type === 'message' && Array.isArray(payload.content);
  }));
  return checks.every(Boolean) ? 'ok' : 'unavailable';
}

export function createReadiness({
  enabled = process.env.SPORTCHAT_READINESS_PROBES === '1', now = Date.now, fetcher = fetch,
  checks = { database: databaseProbe, sportsData: () => sportsProbe(fetcher), model: () => modelProbe(fetcher) },
} = {}) {
  let checkedAt = null;
  let results = Object.fromEntries(names.map(name => [name, enabled ? 'pending' : 'disabled']));
  let inFlight;
  return {
    refresh() {
      if (!enabled) return Promise.resolve();
      if (!inFlight) inFlight = Promise.all(names.map(async name => {
        try {
          const status = await checks[name]();
          return [name, ['ok', 'not_configured'].includes(status) ? status : 'unavailable'];
        } catch { return [name, 'unavailable']; }
      })).then(entries => {
        results = Object.fromEntries(entries);
        checkedAt = now();
      }).finally(() => { inFlight = null; });
      return inFlight;
    },
    status() {
      const fresh = checkedAt !== null && now() - checkedAt < 2 * intervalMs;
      return { ready: enabled && fresh && names.every(name => results[name] === 'ok'),
        checkedAt: checkedAt === null ? null : new Date(checkedAt).toISOString(),
        checks: { ...results } };
    },
  };
}

export function startReadiness() {
  const state = createReadiness();
  void state.refresh();
  setInterval(() => { void state.refresh(); }, intervalMs).unref();
  return state;
}
