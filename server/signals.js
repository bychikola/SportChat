/* Трекинг сигналов: прогнозы из полных разборов + честная статистика точности.
 * Хранилище data/signals.json (вне git). Исход сигнала вычисляется автоматически
 * по завершённому матчу (Games/{id}) фоновым циклом. */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { requireUser } from './access.js';
import { DATA_DIR } from './store.js';
import { loadApiKey } from './sstats.js';
import { fetchLiveMap, presumedFor, liveStage } from './live.js';
import { settlementFor } from './settlement.js';

const router = express.Router();
const FILE = path.join(DATA_DIR, 'signals.json');
router.use(requireUser, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const SSTATS_BASE = 'https://api.sstats.net';

const KEY_RE = /^(1|x|2|tb\d+([.,]\d+)?|tm\d+([.,]\d+)?|btts_yes|btts_no)$/i;

function readAll() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return { version: 1, signals: [] };
  }
}
function writeAll(d) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(d, null, 2), { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
}

function parseTs(v) {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** Проверяем «ожидающие» сигналы по завершённым матчам (не больше 8 за раз). */
async function autoCheck(list) {
  const apiKey = loadApiKey();
  if (!apiKey) return;
  const now = Date.now();
  let checked = 0;
  const updated = new Map();
  for (const sig of list.signals) {
    if (sig.status !== 'pending' || checked >= 8) continue;
    const dueMs = sig.matchTs ?? (parseTs(sig.createdAt) ?? 0) + 3 * 3600_000;
    if (now - dueMs < 2.5 * 3600_000) continue; // матч ещё не должен был закончиться
    checked++;
    try {
      const r = await fetch(`${SSTATS_BASE}/Games/${sig.gameId}?apikey=${apiKey}`, { signal: AbortSignal.timeout(12_000) });
      if (!r.ok) continue;
      const j = await r.json();
      const g = j.data?.game || j.data;
      const result = settlementFor(sig.key, g);
      if (result) updated.set(sig.id, result);
    } catch { /* сеть — проверим на следующем тике */ }
  }
  if (!updated.size) return;
  const current = readAll();
  for (const sig of current.signals) {
    const row = updated.get(sig.id);
    if (row && sig.status === 'pending') {
      sig.status = row.status;
      sig.result = { score:row.score, checkedAt:new Date(now).toISOString() };
    }
  }
  writeAll(current);
}

let updating = false;
let liveMap = new Map();
setInterval(async () => {
  if (updating) return;
  const list = readAll();
  if (!list.signals.some(sig => sig.status === 'pending' && sig.userId)) return;
  const apiKey = loadApiKey();
  if (!apiKey) return;
  updating = true;
  try {
    try { liveMap = await fetchLiveMap(apiKey); } catch { /* preserve last data */ }
    await autoCheck(list);
  } catch { console.error('[signals] update failed'); }
  finally { updating = false; }
}, 45_000).unref();

router.get('/', (req, res) => {
  const s = readAll().signals.filter(x => x.userId === req.user.id).map(({ userId, ...x }) => {
    const game = x.status === 'pending' ? liveMap.get(String(x.gameId)) : null;
    return { ...x, live: game ? { ...liveStage(game), presumed: presumedFor(x.key, game) } : null };
  });
  const settled = s.filter((x) => x.status === 'won' || x.status === 'lost');
  const won = settled.filter((x) => x.status === 'won').length;
  const byMarket = Object.create(null);
  for (const x of settled) {
    const m = x.market || 'прочее';
    byMarket[m] = byMarket[m] || { settled: 0, won: 0 };
    byMarket[m].settled++;
    if (x.status === 'won') byMarket[m].won++;
  }
  for (const m of Object.values(byMarket)) m.accuracy = Math.round(m.won / m.settled * 100);
  res.json({
    ok: true,
    stats: {
      total: s.length,
      pending: s.filter((x) => x.status === 'pending').length,
      settled: settled.length,
      won,
      lost: settled.length - won,
      void: s.filter((x) => x.status === 'void').length,
      accuracy: settled.length ? Math.round(won / settled.length * 100) : null,
      byMarket,
    },
    signals: [...s].reverse(), // свежие сверху
  });
});

router.post('/', (req, res) => {
  const b = req.body || {};
  const gameId = String(b.gameId || '').trim();
  if (!/^\d+$/.test(gameId)) return res.status(400).json({ error: 'Нужен числовой gameId' });
  const key = String(b.key || '').trim().toLowerCase().replace(',', '.');
  if (!KEY_RE.test(key)) return res.status(400).json({ error: 'Недопустимый key рынка (1/X/2/tbXX/tmXX/btts_yes/btts_no)' });
  const pick = String(b.pick || '').trim().slice(0, 200);
  if (!pick) return res.status(400).json({ error: 'Нужна формулировка ставки (pick)' });
  const odds = Number(String(b.odds ?? '').replace(',', '.'));
  const list = readAll();
  if (list.signals.some((x) => String(x.gameId) === gameId && x.key === key && x.userId === req.user.id)) {
    return res.status(409).json({ error: 'Сигнал по этому матчу и рынку уже сохранён' });
  }
  const dateStr = String(b.date || '').slice(0, 40);
  list.signals.push({
    id: crypto.randomUUID(),
    gameId, key,
    match: String(b.match || '').slice(0, 200),
    league: String(b.league || '').slice(0, 120),
    market: String(b.market || '').slice(0, 120),
    pick,
    odds: Number.isFinite(odds) && odds > 1 ? odds : null,
    confidence: String(b.confidence || '').slice(0, 40),
    date: dateStr,
    matchTs: parseTs(dateStr),
    userId: req.user.id,
    amount: Number(String(b.amount ?? '').replace(',', '.')) || null,
    status: 'pending',
    createdAt: new Date().toISOString(),
    result: null,
  });
  writeAll(list);
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const list = readAll();
  const before = list.signals.length;
  list.signals = list.signals.filter(x => x.id !== req.params.id || x.userId !== req.user.id);
  if (list.signals.length === before) return res.status(404).json({ error: 'Сигнал не найден' });
  writeAll(list);
  res.json({ ok: true });
});

export default router;
