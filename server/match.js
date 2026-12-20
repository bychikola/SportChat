/* Live Prediction Engine (PLAN-LIVE L2/L3): вероятности матча в моменте.
 * GET /api/match/:id/live → {live, model, pick, confidence, history, scenarios, odds, value}
 *
 * Модель момента:
 *  1) предматчевая линия SStats + форма → калиброванные λ90 (линия — prior);
 *  2) остаток времени (94 мин = 90 + компенсированное) и текущий счёт → Poisson;
 *  3) живая линия Bet365 (/Odds/live/{id}: Fulltime Result, Match Goals 2.5, BTTS) —
 *     главный якорь в моменте (≈78% веса, если линия свежая);
 *  4) Pick — наиболее вероятный исход; confidence = вероятность × поправка на
 *     неопределённость (всегда ≤ вероятности и ниже без live-линии);
 *  5) Live-value считается ТОЛЬКО по живым кэфам (предматчевые в live не идут).
 * История вероятностей копится в data/live-history/{id}.json для графика. */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { loadApiKey } from './sstats.js';
import { fmtStart } from './live.js';
import { demoLiveList, demoLiveDetail } from './demo.js';
import {
  extractOdds, calibrateMatch, devig, probsFromLambdas, liveScoreProbs, parseLiveOdds,
} from './model.js';

const router = express.Router();
const BASE = 'https://api.sstats.net';
const HIST_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'live-history');
const CACHE_TTL = 15_000;

const cache = new Map(); // id -> {at, payload}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function sget(pathUrl, params, apiKey) {
  for (let i = 0; i < 2; i++) {
    try {
      const q = new URLSearchParams({ ...params, apikey: apiKey });
      const r = await fetch(`${BASE}${pathUrl}?${q}`, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i === 1) throw e;
      await sleep(700);
    }
  }
}

const pois = (k, l) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/** L3: сценарии «что должно произойти» — честная аналитика из Poisson-остатка. */
function scenarios(minute, hNow, aNow, lRemH, lRemA, probs) {
  const out = [];
  const nowTotal = hNow + aNow;

  if (nowTotal > 2.5) {
    out.push('Тотал больше 2.5 уже рассчитан: текущий счёт даёт 3+ гола.');
    return out;
  }

  const needTB = Math.max(0, Math.ceil(2.5 - nowTotal)); // сколько голов нужно
  if (needTB === 1) {
    out.push(`Тотал больше 2.5: нужен 1 гол за оставшееся время — вероятность ≈ ${Math.round(probs.tb25 * 100)}%.`);
  } else {
    out.push(`Тотал больше 2.5: нужно ещё ${needTB} гола — вероятность ≈ ${Math.round(probs.tb25 * 100)}%.`);
  }
  if (minute < 60 && nowTotal <= 2) {
    const lAfter60 = (lRemH + lRemA) * ((90 - 60) / Math.max(1, 90 - minute));
    const needAfter60 = Math.max(0, Math.ceil(2.5 - nowTotal));
    const tail = needAfter60 === 1 ? 1 - Math.exp(-lAfter60) : poisSum(lAfter60, needAfter60);
    out.push(`Если к 60-й минуте счёт останется ${hNow}:${aNow}, вероятность ТБ 2.5 снизится до ~${Math.round(tail * 100)}%.`);
  }
  return out;
}

function poisSum(l, need) {
  if (need <= 0) return 1;
  let acc = 0;
  for (let k = 0; k < need; k++) acc += pois(k, l);
  return Math.max(0, 1 - acc);
}

/** История вероятностей для графика. */
function histPath(id) { return path.join(HIST_DIR, `${id}.json`); }
function readHist(id) {
  try { return JSON.parse(fs.readFileSync(histPath(id), 'utf8')); } catch { return []; }
}
function appendHist(id, point) {
  fs.mkdirSync(HIST_DIR, { recursive: true });
  const arr = readHist(id);
  const last = arr[arr.length - 1];
  if (!last || last.m !== point.m) {
    arr.push(point);
    fs.writeFileSync(histPath(id), JSON.stringify(arr.slice(-120)), 'utf8');
  }
  return arr;
}

/* ── К5+: live-линия Pari (второй источник) ── */
let pariMtCache = { at: 0, arr: [] };
let pariLiveCache = { at: 0, map: new Map() };

async function pariMarketTypes(apiKey) {
  if (Date.now() - pariMtCache.at < 60 * 60_000) return pariMtCache.arr;
  try {
    const j = await sget('/Pari/odds/market-types', {}, apiKey);
    pariMtCache = { at: Date.now(), arr: Array.isArray(j.data) ? j.data : [] };
  } catch { pariMtCache = { at: Date.now(), arr: pariMtCache.arr }; }
  return pariMtCache.arr;
}

async function pariLiveMap(apiKey) {
  if (Date.now() - pariLiveCache.at < 20_000) return pariLiveCache.map;
  const j = await sget('/Pari/matches', { live: 'true', includeOdds: 'true', limit: 1000 }, apiKey);
  const map = [];
  for (const m of Array.isArray(j.data) ? j.data : []) {
    const mi = m.matchInfo || {};
    map.push({ m, pHome: teamNorm(mi.homeTeam?.name), pAway: teamNorm(mi.awayTeam?.name) });
  }
  pariLiveCache = { at: Date.now(), map };
  return map;
}

const teamNorm = (s) => String(s || '').toLowerCase().replace(/[^a-zа-я0-9]/gi, '');
/** Значимые токены названия: ≥4 символа, без квалификаторов (U23, II, W…) */
const teamTokens = (name) => teamNorm(name).split(/[^a-zа-я0-9]+/).filter((t) => t.length >= 4 && !/^(u23|u21|u19|ii|iii|iv|fc|sk|fk|kk)$/.test(t));

/** Pari live-кэфы для матча sstats: сопоставление по названиям команд. */
async function pariLiveOdds(hName, aName, apiKey) {
  try {
    const [mt, liveMap] = await Promise.all([pariMarketTypes(apiKey), pariLiveMap(apiKey)]);
    const occ = new Map();
    for (const mkt of mt) {
      for (const oc of mkt.outcomes || []) {
        if (oc.period !== 'FullTime') continue;
        occ.set(oc.id, { outcome: oc.name || '', param: oc.parameter ?? null });
      }
    }
    let pariMatch = null;
    const hTok = teamTokens(hName), aTok = teamTokens(aName);
    if (!hTok.length || !aTok.length) return null;
    for (const { m, pHome, pAway } of liveMap) {
      if (hTok.some((t) => pHome.includes(t)) && aTok.some((t) => pAway.includes(t))) { pariMatch = m; break; }
    }
    if (!pariMatch) return null;
    const byId = new Map((pariMatch.currentOdds || []).map((o) => [o.id, o.value]));
    const out = { source: 'Pari Live', h: null, x: null, a: null, over25: null, under25: null };
    for (const [oid, value] of byId) {
      const info = occ.get(oid);
      if (!info) continue;
      const o = info.outcome, param = info.param;
      if (o === 'Home' && param == null && out.h == null) out.h = value;
      if (o === 'Draw' && param == null && out.x == null) out.x = value;
      if (o === 'Away' && param == null && out.a == null) out.a = value;
      if (o === 'Over' && parseFloat(param) === 2.5 && out.over25 == null) out.over25 = value;
      if (o === 'Under' && parseFloat(param) === 2.5 && out.under25 == null) out.under25 = value;
    }
    return (out.h || out.a || out.over25) ? out : null;
  } catch { return null; }
}

/** Live-линия Bet365 (Fulltime Result / Match Goals 2.5 / BTTS). */
async function fetchLiveOdds(id, apiKey) {
  try {
    const j = await sget(`/Odds/live/${id}`, {}, apiKey);
    return parseLiveOdds(j);
  } catch { return null; }
}

/** Округление 1X2 для live: сумма ровно 100, положительные вероятности не показываем как 0%. */
function roundLive1x2(p1, px, p2) {
  const src = [p1, px, p2];
  const r = src.map((x) => {
    const v = Math.round(x * 100);
    return v === 0 && x > 0.0005 ? 1 : v;
  });
  let diff = 100 - (r[0] + r[1] + r[2]);
  if (diff !== 0) {
    const idx = r.indexOf(Math.max(...r));
    r[idx] = Math.max(0, r[idx] + diff);
  }
  return { p1: r[0], px: r[1], p2: r[2] };
}

async function buildLive(id, apiKey) {
  const game = await sget(`/Games/${id}`, {}, apiKey);
  const g = game?.data?.game ?? game?.data ?? game;
  if (!g) throw new Error('Матч не найден в SStats');
  const status = Number(g.status || 0);
  const minute = Number(g.elapsed || 0) + Number(g.extraMinutes || 0);
  const hNow = Number(g.homeResult ?? 0), aNow = Number(g.awayResult ?? 0);
  const isLive = status >= 3 && status <= 7;

  // 1. Форма + предматчевая линия из Games/{id} (в live-матче SStats отдаёт её же)
  //    + живая линия Bet365 /Odds/live/{id}
  let statsData = null;
  const [pv, liveOddsRes] = await Promise.all([
    sget('/Games/last-games-stats', { gameId: id, limit: 10, homeAway: 'true' }, apiKey).catch(() => null),
    isLive ? fetchLiveOdds(id, apiKey) : Promise.resolve(null),
  ]);
  {
    const d = pv?.data ?? pv;
    if (d && (d.home || d.away)) statsData = d;
  }
  const oddsX = extractOdds(g);
  const hasPreOdds = !!(oddsX.h && oddsX.x && oddsX.a);
  const cal = calibrateMatch(statsData, oddsX);
  const hasForm = !!cal.hasStats;
  const lh90 = clamp(cal.lambda?.lh ?? 1.35, 0.25, 4.2);
  const la90 = clamp(cal.lambda?.la ?? 1.1, 0.25, 4.2);

  // 2. Модель момента: остаток времени (94 = 90 + ~4 мин компенсированного) и счёт
  const totalMin = 94;
  const remShare = isLive ? clamp((totalMin - minute) / totalMin, 0.03, 1) : 1;
  let stateH = 1, stateA = 1;
  if (isLive && hNow !== aNow) {
    const lead = clamp(Math.abs(hNow - aNow) * 0.04, 0.04, 0.12);
    if (hNow > aNow) { stateH = 1 - lead; stateA = 1 + lead; }
    else { stateH = 1 + lead; stateA = 1 - lead; }
  }
  const lRemH = clamp(lh90 * remShare * stateH, 0.02, 3.5);
  const lRemA = clamp(la90 * remShare * stateA, 0.02, 3.5);
  const modelProbs = liveScoreProbs(hNow, aNow, lRemH, lRemA);

  let probs;
  let liveWeight = 0;
  let liveSource = 'форма + предматчевая линия';
  let liveMarket = null;
  let pari = null;

  if (!isLive) {
    const t25 = cal.totals[2.5]?.over;
    const fb = probsFromLambdas(cal.lambda.lh, cal.lambda.la, [2.5]);
    const over25 = t25 ?? fb.totals[2.5];
    probs = {
      p1: cal.p1, px: cal.px, p2: cal.p2,
      tb25: over25, tm25: 1 - over25,
      bttsYes: cal.btts?.yes ?? fb.bttsYes,
      bttsNo: cal.btts?.no ?? fb.bttsNo,
    };
  } else {
    probs = { ...modelProbs };

    // 3. Живая линия Bet365 — главный якорь момента (свежесть по lastUpdate)
    const lo = liveOddsRes;
    if (lo && !lo.finished) {
      const fresh = lo.ageSec == null || lo.ageSec <= 300;
      const usable = lo.ageSec == null || lo.ageSec <= 900;
      if (usable) {
        const wBase = fresh ? 0.78 : 0.58;
        if (lo.h && lo.x && lo.a) {
          const dev = devig([lo.h, lo.x, lo.a]);
          if (dev) {
            liveMarket = { p1: dev[0], px: dev[1], p2: dev[2] };
            liveWeight = wBase;
            liveSource = lo.source;
            probs.p1 = wBase * liveMarket.p1 + (1 - wBase) * probs.p1;
            probs.px = wBase * liveMarket.px + (1 - wBase) * probs.px;
            probs.p2 = wBase * liveMarket.p2 + (1 - wBase) * probs.p2;
            const s = probs.p1 + probs.px + probs.p2 || 1;
            probs.p1 /= s; probs.px /= s; probs.p2 /= s;
          }
        }
        if (lo.over25 && lo.under25) {
          const dev = devig([lo.over25, lo.under25]);
          if (dev) {
            const wT = Math.min(wBase, 0.72);
            const tb = clamp(wT * dev[0] + (1 - wT) * probs.tb25, 0.01, 0.99);
            probs.tb25 = tb; probs.tm25 = 1 - tb;
          }
        }
        if (lo.bttsYes && lo.bttsNo) {
          const dev = devig([lo.bttsYes, lo.bttsNo]);
          if (dev) {
            const wB = Math.min(wBase, 0.70);
            const yes = clamp(wB * dev[0] + (1 - wB) * probs.bttsYes, 0.01, 0.99);
            probs.bttsYes = yes; probs.bttsNo = 1 - yes;
          }
        }
      }
    }

    // 4. Pari live — второй live-источник (линия / дополнительные кэфы для value)
    try {
      pari = await pariLiveOdds(g.homeTeam?.name, g.awayTeam?.name, apiKey);
      if (pari && pari.h && pari.x && pari.a) {
        const dev = devig([pari.h, pari.x, pari.a]);
        if (dev) {
          if (!liveMarket) {
            liveMarket = { p1: dev[0], px: dev[1], p2: dev[2] };
            liveWeight = 0.62;
            liveSource = 'Pari Live';
            probs.p1 = 0.62 * liveMarket.p1 + 0.38 * probs.p1;
            probs.px = 0.62 * liveMarket.px + 0.38 * probs.px;
            probs.p2 = 0.62 * liveMarket.p2 + 0.38 * probs.p2;
            const s = probs.p1 + probs.px + probs.p2 || 1;
            probs.p1 /= s; probs.px /= s; probs.p2 /= s;
            if (pari.over25 && pari.under25) {
              const dt = devig([pari.over25, pari.under25]);
              if (dt) {
                probs.tb25 = clamp(0.6 * dt[0] + 0.4 * probs.tb25, 0.01, 0.99);
                probs.tm25 = 1 - probs.tb25;
              }
            }
          }
        }
      }
    } catch { /* без Pari */ }
  }

  // Коэффициенты и прогноз должны относиться к одной и той же доступной линии.
  const line = liveMarket && liveSource === 'Pari Live' ? pari : liveMarket ? liveOddsRes : null;
  if (isLive && hNow + aNow >= 3) { probs.tb25 = 1; probs.tm25 = 0; }
  if (isLive && hNow && aNow) { probs.bttsYes = 1; probs.bttsNo = 0; }

  // 5. Live-value — ТОЛЬКО по живым линиям (предматчевые кэфы в live не участвуют)
  const value = [];
  const pushV = (market, name, prob, odd, source) => {
    if (!odd || !Number.isFinite(prob) || prob >= 1) return;
    if (odd < 1.15 || odd > 6 || prob < 0.08) return;
    const val = prob * odd - 1;
    if (val < 0.015 || val > 0.20) return; // только реальный положительный край, без мусора
    if (value.some((v) => v.market === market && v.source === source)) return;
    value.push({ market, name, p: prob, odds: odd, value: val, source });
  };
  if (isLive) {
    const lo = liveOddsRes;
    if (lo && !lo.finished && (lo.ageSec == null || lo.ageSec <= 900)) {
      pushV('1', 'Исход 1', probs.p1, lo.h, lo.source);
      pushV('X', 'Ничья', probs.px, lo.x, lo.source);
      pushV('2', 'Исход 2', probs.p2, lo.a, lo.source);
      pushV('tb25', 'Тотал больше 2.5', probs.tb25, lo.over25, lo.source);
      pushV('tm25', 'Тотал меньше 2.5', probs.tm25, lo.under25, lo.source);
      pushV('btts_yes', 'Обе забьют — да', probs.bttsYes, lo.bttsYes, lo.source);
      pushV('btts_no', 'Обе забьют — нет', probs.bttsNo, lo.bttsNo, lo.source);
    }
    if (pari) {
      pushV('1', 'Исход 1', probs.p1, pari.h, 'Pari Live');
      pushV('X', 'Ничья', probs.px, pari.x, 'Pari Live');
      pushV('2', 'Исход 2', probs.p2, pari.a, 'Pari Live');
      pushV('tb25', 'Тотал больше 2.5', probs.tb25, pari.over25, 'Pari Live');
      pushV('tm25', 'Тотал меньше 2.5', probs.tm25, pari.under25, 'Pari Live');
    }
  } else {
    pushV('1', 'Исход 1', probs.p1, oddsX.h, 'SStats');
    pushV('X', 'Ничья', probs.px, oddsX.x, 'SStats');
    pushV('2', 'Исход 2', probs.p2, oddsX.a, 'SStats');
    const t25 = oddsX.totals.get(2.5);
    pushV('tb25', 'Тотал больше 2.5', probs.tb25, t25?.over, 'SStats');
    pushV('tm25', 'Тотал меньше 2.5', probs.tm25, t25?.under, 'SStats');
    pushV('btts_yes', 'Обе забьют — да', probs.bttsYes, oddsX.bttsYes, 'SStats');
    pushV('btts_no', 'Обе забьют — нет', probs.bttsNo, oddsX.bttsNo, 'SStats');
  }
  value.sort((a, b) => b.value - a.value);

  // 6. Честные вероятности, прогноз момента и уверенность
  const pct = roundLive1x2(probs.p1, probs.px, probs.p2);
  const options = [
    { market: '1', name: 'Победа хозяев', short: 'Исход 1', p: probs.p1, rp: pct.p1, odd: liveMarket ? (line?.h ?? null) : (!isLive ? oddsX.h : null) },
    { market: 'X', name: 'Ничья', short: 'Ничья', p: probs.px, rp: pct.px, odd: liveMarket ? (line?.x ?? null) : (!isLive ? oddsX.x : null) },
    { market: '2', name: 'Победа гостей', short: 'Исход 2', p: probs.p2, rp: pct.p2, odd: liveMarket ? (line?.a ?? null) : (!isLive ? oddsX.a : null) },
  ];
  const top = [...options].sort((a, b) => b.p - a.p)[0];
  const freshLive = !!(liveOddsRes && !liveOddsRes.finished && (liveOddsRes.ageSec == null || liveOddsRes.ageSec <= 300));
  const haircut = liveMarket ? (freshLive ? 0.92 : 0.88) : (hasForm ? 0.80 : 0.72);
  const confidence = Math.round(clamp(top.p * 100 * haircut, 15, 90));
  const pick = {
    market: top.market, name: top.name, short: top.short,
    p: top.rp,
    odds: top.odd != null ? Number(top.odd) : null,
    fair: +(1 / Math.max(top.p, 0.005)).toFixed(2),
    confidence,
    source: liveMarket ? liveSource : (hasPreOdds ? 'предматчевая линия + форма' : 'только форма'),
    label: top.p >= 0.60 ? 'явный фаворит момента' : top.p >= 0.45 ? 'умеренное преимущество' : 'без явного фаворита',
  };

  // 7. История + сценарии
  const point = { m: minute, p1: +probs.p1.toFixed(3), px: +probs.px.toFixed(3), p2: +probs.p2.toFixed(3), tb25: +probs.tb25.toFixed(3) };
  const history = appendHist(id, point);
  const scen = isLive ? scenarios(minute, hNow, aNow, lRemH, lRemA, probs) : [];

  return {
    status: 'OK',
    match: {
      id: g.id,
      homeId: g.homeTeam?.id, awayId: g.awayTeam?.id,
      home: g.homeTeam?.name || '', away: g.awayTeam?.name || '',
      league: g.season?.league?.name || '',
      start: fmtStart(g.date),
      stage: g.statusName || '', status,
      score: `${hNow}:${aNow}`,
      minute,
    },
    live: isLive,
    model: {
      p1: pct.p1, px: pct.px, p2: pct.p2,
      over25Probability: probs.tb25, // до округления для сортировки близких прогнозов
      tb25: Math.round(probs.tb25 * 100), tm25: 100 - Math.round(probs.tb25 * 100),
      bttsYes: Math.round(probs.bttsYes * 100), bttsNo: 100 - Math.round(probs.bttsYes * 100),
      lambda: isLive
        ? { remH: +lRemH.toFixed(2), remA: +lRemA.toFixed(2) }
        : { remH: +cal.lambda.lh.toFixed(2), remA: +cal.lambda.la.toFixed(2) },
      hasForm,
      liveOdds: !!liveMarket,
      liveSource,
      marketWeight: +liveWeight.toFixed(2),
      liveOddsAgeSec: line?.ageSec ?? null,
    },
    confidence,
    pick,
    odds: {
      h: line?.h ?? null, x: line?.x ?? null, a: line?.a ?? null,
      over25: line?.over25 ?? null, under25: line?.under25 ?? null,
      bttsYes: line?.bttsYes ?? null, bttsNo: line?.bttsNo ?? null,
    },
    statistics: game.data?.statistics ?? null,
    events: (game.data?.events || []).map(e => ({
      minute: e.elapsed, extra: e.extra, text: e.name, player: e.player?.name,
      team: e.teamId == null ? null : e.teamId === g.homeTeam?.id ? 'home'
        : e.teamId === g.awayTeam?.id ? 'away' : null,
    })),
    value: value.slice(0, 8).map((v) => ({
      market: v.market, name: v.name, p: Math.round(v.p * 100), odds: v.odds, value: Math.round(v.value * 100), source: v.source,
    })),
    scenarios: scen,
    history: history.slice(-40),
    pressure: null,
  };
}

const inFlight = new Map();
export async function liveSnapshot(id, apiKey, refresh = false) {
  const hit = cache.get(id);
  if (!refresh && hit && Date.now() - hit.at < CACHE_TTL) return hit.payload;
  if (!inFlight.has(id)) {
    inFlight.set(id, buildLive(id, apiKey).finally(() => inFlight.delete(id)));
  }
  const payload = await inFlight.get(id);
  cache.set(id, { at: Date.now(), payload });
  if (cache.size > 100) cache.delete(cache.keys().next().value);
  return payload;
}

router.get('/:id/live', async (req, res) => {
  const apiKey = loadApiKey();
  if (!apiKey) {
    const demo = demoLiveDetail(req.params.id);
    if (demo) return res.json(demo);
    return res.status(501).json({ error: 'Ключ SStats не настроен' });
  }
  const id = String(req.params.id || '').replace(/[^\d]/g, '');
  if (!id) return res.status(400).json({ error: 'Нужен числовой id матча' });
  try {
    res.json(await liveSnapshot(id, apiKey));
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e).slice(0, 200) });
  }
});

/** Краткий список live-матчей для блока «Live сейчас» в ленте и модалки «Все live-матчи». */
router.get('/now/list', async (req, res) => {
  const apiKey = loadApiKey();
  if (!apiKey) return res.json(demoLiveList());
  try {
    const j = await sget('/Games/list', { Live: 'true', Limit: 1000, Order: '1' }, apiKey);
    const games = (j.data || []).map((g) => ({
      id: g.id,
      minute: Number(g.elapsed || 0) + Number(g.extraMinutes || 0),
      stage: g.statusName || '',
      score: `${g.homeResult}:${g.awayResult}`,
      homeId: g.homeTeam?.id, awayId: g.awayTeam?.id,
      home: g.homeTeam?.name || '', away: g.awayTeam?.name || '',
      league: g.season?.league?.name || '',
      country: g.season?.league?.country?.name || '',
      odds1: (g.odds || []).find((m) => m.marketId === 1)?.odds?.find((o) => o.name === 'Home')?.value ?? null,
      odds2: (g.odds || []).find((m) => m.marketId === 1)?.odds?.find((o) => o.name === 'Away')?.value ?? null,
    }));
    res.json({ status: 'OK', count: games.length, games });
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e).slice(0, 160) });
  }
});

export default router;
