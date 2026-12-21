/* Лента прогнозов (PLAN-REDESIGN Фаза 3): sstats upcoming + форма команд
 * → калиброванная модель (server/model.js): линия букмекера как prior,
 * статистика/xG — поправка → P1/X/P2, тоталы по предложенным линиям → fair
 * odds → value → confidence. Классификация: Bankers / Фаворит / Модель.
 * Кэш ленты 60с, кэш формы 10 мин; запросы к API — через очередь с ретраями. */
import express from 'express';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { loadApiKey } from './sstats.js';
import { eligibleLegs } from './express-picks.js';
import { checkMatch, reviewPairs } from './express-context.js';
import { demoFeed } from './demo.js';
import {
  extractOdds, completeTotalLines, calibrateMatch, selectPicks, modelConfidence,
} from './model.js';

const router = express.Router();
const BASE = 'https://api.sstats.net';

const FEED_TTL = 60_000;
const PREVIEW_TTL = 10 * 60_000;
const CANDIDATES = 26; // сколько матчей углубляем формой (лимит нагрузки на API)

const feedInFlight = new Map();
const feedCache = new Map();    // date -> { at, payload }
const previewCache = new Map(); // gameId -> { at, data }

function scrub(s) {
  return String(s ?? '').replace(/([?&]apikey=)[^&\s"']+/g, '$1***');
}

/* ── очередь запросов к API: gap + ретраи (как в MCP) ── */
let chain = Promise.resolve();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|HTTP 429|HTTP 5\d\d/i;

async function sget(path, params, apiKey, optional = false) {
  const attempt = async () => {
    const q = new URLSearchParams({ ...params, apikey: apiKey });
    const r = await fetch(`${BASE}${path}?${q}`, { signal: AbortSignal.timeout(optional ? 2500 : 15_000) });
    const t = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${scrub(t).slice(0, 120)}`);
    return JSON.parse(t);
  };
  const run = async () => {
    let lastErr;
    for (let i = 0; i < 3; i++) {
      try {
        return await attempt();
      } catch (e) {
        lastErr = e;
        if (!optional && i < 2 && RETRYABLE.test(String(e?.message))) await sleep(350 * 2 ** i);
        else break;
      }
    }
    throw lastErr;
  };
  const queued = chain.then(async () => {
    const gap = 70 - (Date.now() - last);
    if (gap > 0) await sleep(gap);
    last = Date.now();
    return run();
  }, run);
  chain = queued.catch(() => {});
  return queued;
}
let last = 0;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

const LEAGUE_PRIORITY = /nations league|premier league|la liga|laliga|serie a|bundesliga|ligue 1|champions league|europa league|conference league|afcon|world cup|world cup qual|qualifiers|mls|brasileir|liga profesional|j1 league|j-league|k league|saudi|eredivisie|liga mx|primeira liga|championship|super lig|superliga|leagues cup|asian cup|u21|u23|women/i;

/** Приоритет кандидата: топ-лиги и осмысленные кэфы важнее экзотики. */
function candidateScore(g, odds) {
  const league = g.season?.league?.name || '';
  let s = LEAGUE_PRIORITY.test(league) ? 10 : 0;
  const mid = [odds.h, odds.a].filter((v) => v >= 1.25 && v <= 3.4).length;
  s += mid * 2;
  if (odds.totals.size) s += 1;
  return s;
}

const isHalfLine = (L) => Number.isFinite(L) && Math.abs(L * 2 - Math.round(L * 2)) < 1e-9;
const fmtLine = (L) => (Number.isInteger(L) ? `${L}.0` : String(L));
const lineKey = (L) => String(L).replace('.', '');

function round1x2(p1, px, p2) {
  const pcts = [p1, px, p2].map((x) => Math.round(x * 100));
  const diff = 100 - (pcts[0] + pcts[1] + pcts[2]);
  if (diff !== 0) {
    const idx = pcts.indexOf(Math.max(...pcts));
    pcts[idx] += diff;
  }
  return { p1: pcts[0], px: pcts[1], p2: pcts[2] };
}

const signedPct = (fraction) => {
  const n = Math.round(fraction * 100);
  return `${n > 0 ? '+' : ''}${n}%`;
};

function teamFormLine(name, s) {
  const parts = [];
  if (s.gamesCount) parts.push(`${s.wins ?? 0}В-${s.draws ?? 0}Н-${s.loses ?? 0}П (${s.gamesCount} матчей)`);
  if (Number.isFinite(s.avgScore)) {
    parts.push(`${Number(s.avgScore).toFixed(2)} забито${Number.isFinite(s.avgConceded) ? `, ${Number(s.avgConceded).toFixed(2)} пропущено` : ''}`);
  }
  if (Number.isFinite(s.avgOddsXg)) parts.push(`xG ${Number(s.avgOddsXg).toFixed(2)}`);
  return parts.length ? `${name}: ${parts.join(', ')}` : '';
}

async function buildFeed(date, apiKey) {
  // 1. предстоящие матчи дня
  const list = await sget('/Games/list', { Upcoming: 'true', Date: date, Limit: 1000, Order: '1', TimeZone: 3 }, apiKey);
  const games = Array.isArray(list.data) ? list.data : [];

  // 2. кандидаты с полной линией 1X2
  const withOdds = games
    .map((g) => ({ g, odds: extractOdds(g) }))
    .filter((x) => x.odds.h && x.odds.a && x.odds.x);
  withOdds.sort((a, b) => candidateScore(b.g, b.odds) - candidateScore(a.g, a.odds));
  const candidates = withOdds.slice(0, CANDIDATES);

  // 3. форма команд → пул по 4, кэш 10 мин
  const enriched = [];
  let idx = 0;
  async function worker() {
    while (idx < candidates.length) {
      const cur = candidates[idx++];
      const gid = cur.g.id;
      let stats = previewCache.get(gid);
      if (!stats || Date.now() - stats.at > PREVIEW_TTL) {
        try {
          const j = await sget('/Games/last-games-stats', { gameId: gid, limit: 10, homeAway: 'true' }, apiKey);
          // last-games-stats отдаёт {home, away} без обёртки ApiResponse
          const d = j?.data ?? j;
          stats = { at: Date.now(), data: d && (d.home || d.away) ? d : null };
        } catch (e) {
          if (previewCache.size < 3) console.error(`[feed] preview ${gid} FAIL:`, scrub(e.message).slice(0, 160));
          stats = { at: Date.now(), data: null };
        }
        previewCache.set(gid, stats);
        if (previewCache.size > 300) previewCache.delete(previewCache.keys().next().value);
      }
      enriched.push({ ...cur, stats: stats.data });
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);

  // 4. калиброванная модель → рынки → отбор прогноза и value
  const matches = [];
  const legsPool = [];
  const valueIdeasPool = [];
  for (const { g, odds, stats } of enriched) {
    if (!stats?.home || !stats?.away) continue;
    const cal = calibrateMatch(stats, odds);
    const lines = completeTotalLines(odds).filter(isHalfLine);

    // Сырые варианты (вероятности — доли 0..1)
    const rawVariants = [];
    const addV = (market, name, p, odd) => {
      if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(odd) || odd <= 1.001) return;
      rawVariants.push({ market, name, p, odds: odd, fair: +(1 / p).toFixed(2), value: p * odd - 1 });
    };
    addV('1', 'Исход 1', cal.p1, odds.h);
    addV('X', 'Ничья', cal.px, odds.x);
    addV('2', 'Исход 2', cal.p2, odds.a);
    if (odds.dc1x) addV('1x', 'Двойной шанс 1X', cal.p1 + cal.px, odds.dc1x);
    if (odds.dc12) addV('12', 'Двойной шанс 12', cal.p1 + cal.p2, odds.dc12);
    if (odds.dcx2) addV('x2', 'Двойной шанс X2', cal.px + cal.p2, odds.dcx2);
    for (const L of lines) {
      const t = cal.totals[L];
      const oo = odds.totals.get(L);
      if (!t || !oo) continue;
      const ls = fmtLine(L);
      addV(`tb${lineKey(L)}`, `Тотал больше ${ls}`, t.over, oo.over);
      addV(`tm${lineKey(L)}`, `Тотал меньше ${ls}`, t.under, oo.under);
    }
    if (cal.btts && odds.bttsYes && odds.bttsNo) {
      addV('btts_yes', 'Обе забьют — да', cal.btts.yes, odds.bttsYes);
      addV('btts_no', 'Обе забьют — нет', cal.btts.no, odds.bttsNo);
    }
    if (!rawVariants.length) continue;

    const { headline, tag, bestValue } = selectPicks(rawVariants);
    if (!headline) continue;
    const confidence = modelConfidence(cal, headline);
    const finalTag = tag === 'banker' && confidence < 70 ? 'ai' : tag;
    const r = round1x2(cal.p1, cal.px, cal.p2);

    const start = new Date(g.date);
    if (!Number.isFinite(start.getTime())) continue;
    const time = start.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
    const dayLabel = start.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'Europe/Moscow' });

    const homeName = g.homeTeam?.name || '';
    const awayName = g.awayTeam?.name || '';
    let note = null;
    if (finalTag === 'favorite') {
      const who = headline.market === '1' ? homeName : headline.market === '2' ? awayName : 'ничья';
      note = `Явный фаворит — ${who}: кэф ${headline.odds} не даёт ценности (value ${signedPct(headline.value)}).`;
      note += bestValue
        ? ` Есть value-вариант: ${bestValue.name} @ ${bestValue.odds} (${Math.round(bestValue.p * 100)}%, value ${signedPct(bestValue.value)}).`
        : ' Явных value-ставок по матчу нет.';
    } else if (bestValue && bestValue.market !== headline.market) {
      note = `Лучший value-вариант: ${bestValue.name} @ ${bestValue.odds} (${Math.round(bestValue.p * 100)}%, value ${signedPct(bestValue.value)}).`;
    }

    // Текст «Открыть анализ»: форма, линия, модель, вывод — без выдумок
    const insights = [];
    const fl = [teamFormLine(homeName, stats.home), teamFormLine(awayName, stats.away)].filter(Boolean);
    if (fl.length) insights.push(`Форма — ${fl.join('; ')}.`);
    if (cal.market) {
      insights.push(`Линия 1X2: ${odds.h} / ${odds.x} / ${odds.a} → вероятность рынка без маржи ${Math.round(cal.market.p1 * 100)}% / ${Math.round(cal.market.px * 100)}% / ${Math.round(cal.market.p2 * 100)}%.`);
    }
    const weakStats = cal.weight < 0.05 && cal.divergence != null && cal.divergence > 0.15;
    insights.push(`Модель: ${r.p1}% / ${r.px}% / ${r.p2}% (xG ${cal.lambda.lh.toFixed(2)} : ${cal.lambda.la.toFixed(2)}); поправка по форме ${(cal.weight * 100).toFixed(0)}%${weakStats ? ' — статистика расходится с линией, приоритет у линии' : ''}.`);
    if (note) insights.push(`Вывод: ${note}`);

    // Варианты для таблицы в модалке: по вероятности, главный прогноз помечен
    const sortedVariants = [...rawVariants].sort((a, b) => b.p - a.p || b.value - a.value);
    const topVariants = sortedVariants.slice(0, 14);
    if (!topVariants.some((v) => v.market === headline.market)) {
      topVariants[topVariants.length - 1] = headline;
    }
    const variantsOut = topVariants.map((v) => ({
      market: v.market, name: v.name,
      p: Math.round(v.p * 100), odds: v.odds, fair: +v.fair.toFixed(2),
      value: Math.round(v.value * 100), conf: confidence,
      isPick: v.market === headline.market,
    }));

    // Рейтинг для героя дня: уверенность + реальная value-идея + топ-лига,
    // явные фавориты с кэфом <1.25 героями не становятся
    const leagueTop = LEAGUE_PRIORITY.test(g.season?.league?.name || '') ? 1 : 0;
    let rating = confidence * 0.5 + leagueTop * 8;
    if (bestValue) rating += clamp(bestValue.value, 0, 0.2) * 180 + bestValue.p * 18;
    if (headline.odds < 1.25) rating -= 35;
    if (headline.p < 0.4) rating -= 8;

    const match = {
      id: g.id,
      time,
      startsAt: start.toISOString(),
      formGames: { home: Number(stats.home.gamesCount) || 0, away: Number(stats.away.gamesCount) || 0 },
      day: dayLabel,
      home: homeName,
      away: awayName,
      homeId: g.homeTeam?.id, awayId: g.awayTeam?.id,
      league: g.season?.league?.name || '',
      country: g.season?.league?.country?.name || '',
      p1: r.p1, px: r.px, p2: r.p2,
      market: headline.name,
      marketKey: headline.market,
      odds: headline.odds,
      fair: +headline.fair.toFixed(2),
      value: Math.round(headline.value * 100),
      confidence,
      tag: finalTag,
      pMarket: Math.round(headline.p * 100),
      odds1x2: { h: odds.h, x: odds.x, a: odds.a },
      bestValue: bestValue ? {
        market: bestValue.market, name: bestValue.name,
        p: Math.round(bestValue.p * 100), odds: bestValue.odds,
        fair: +bestValue.fair.toFixed(2), value: Math.round(bestValue.value * 100), confidence: modelConfidence(cal, bestValue),
      } : null,
      note,
      insights,
      rating: Math.round(rating * 10) / 10,
      xg: { home: +cal.lambda.lh.toFixed(2), away: +cal.lambda.la.toFixed(2) },
      avgGoals: Number.isFinite(stats.home.avgScore) && Number.isFinite(stats.away.avgScore) ? {
        home: { for: +Number(stats.home.avgScore).toFixed(2), against: +Number(stats.home.avgConceded ?? 0).toFixed(2) },
        away: { for: +Number(stats.away.avgScore).toFixed(2), against: +Number(stats.away.avgConceded ?? 0).toFixed(2) },
      } : undefined,
      variants: variantsOut,
    };
    matches.push(match);

    legsPool.push(...eligibleLegs(g, stats, cal, odds, rawVariants, `${time} · ${dayLabel}`));
    if (bestValue) {
      valueIdeasPool.push({
        id: g.id, home: homeName, away: awayName,
        league: g.season?.league?.name || '', country: g.season?.league?.country?.name || '',
        market: bestValue.name, marketKey: bestValue.market,
        odds: bestValue.odds, p: Math.round(bestValue.p * 100),
        value: Math.round(bestValue.value * 100), _score: bestValue.vScore,
      });
    }
  }

  matches.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  console.error(`[feed] ${date}: games=${games.length} withOdds=${withOdds.length} candidates=${candidates.length} enriched=${enriched.length} matches=${matches.length}`);

  // 5. Сравнение пар и проверка выбранных матчей перед публикацией.
  const getContext = (path, params) => sget(path, params, apiKey, true);
  const { express, expressReview } = await reviewPairs(legsPool, leg => checkMatch(leg, getContext));

  // 6. value-идеи дня (только реальные: кэфы 1.20–4.50, P≥25%, value 2–40%)
  valueIdeasPool.sort((a, b) => b._score - a._score);
  const valueIdeas = valueIdeasPool.slice(0, 4).map(({ _score, ...x }) => x);

  // 7. hero-агрегаты
  const bankers = matches.filter((m) => m.tag === 'banker').length;
  const topConf = [...matches].sort((a, b) => b.confidence - a.confidence).slice(0, 10);
  const confidence = topConf.length ? Math.round(topConf.reduce((a, m) => a + m.confidence, 0) / topConf.length) : 0;

  return {
    status: 'OK',
    date,
    generatedAt: new Date().toISOString(),
    total: games.length,
    hero: { bankers, expressOdds: express?.odds ?? 0, expressEv: express?.ev ?? 0, confidence },
    express, expressReview,
    valueIdeas,
    matches,
  };
}

const validDate = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? s : null);

export async function getFeed(date, { refresh = false, demo = true } = {}) {
  const apiKey = loadApiKey();
  if (!apiKey) return demo ? demoFeed(date) : null;
  const hit = feedCache.get(date);
  if (!refresh && hit && Date.now() - hit.at < FEED_TTL &&
      (!hit.payload.express || hit.payload.express.expiresAt > Date.now())) return hit.payload;
  if (feedInFlight.has(date)) return feedInFlight.get(date);
  const started = buildFeed(date, apiKey).then(payload => {
    feedCache.set(date, { at: Date.now(), payload });
    if (feedCache.size > 20) feedCache.delete(feedCache.keys().next().value);
    return payload;
  }).finally(() => feedInFlight.delete(date));
  feedInFlight.set(date, started);
  return started;
}
router.get('/', async (req, res) => {
  const date = validDate(req.query.date) || new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
  try {
    res.json(await getFeed(date, { refresh: req.query.refresh === '1' }));
  } catch (e) {
    res.status(502).json({ error: scrub(e.message) });
  }
});
export default router;
