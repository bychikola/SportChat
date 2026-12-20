/* Единая калиброванная модель прогнозов SportChat.
 *
 * Главный принцип: линия букмекера — сильнейший доступный прогноз силы команд
 * (в ней учтены уровень лиги, класс соперников, составы и мотивация). Сырая
 * статистика последних 10 матчей (голы/xG) — лишь слабая поправка к линии:
 *   p_final = p_рынка + w · (p_статистики − p_рынка),
 * где вес w экспоненциально падает при расхождении статистики с рынком.
 * Если статистика говорит «58% на победу», а линия 1.02 — 93%, это ошибка
 * модели (разные уровни лиг), и приоритет отдаётся линии, а не фантазии.
 *
 * Дополнительно:
 *  - маржа букмекера снимается power-методом (срезает favorite-longshot bias);
 *  - тоталы считаются по реально предложенным линиям (2.5, 3.5, 4.5…),
 *    а не «2.5» на матче с линией 4.5;
 *  - лонгшоты (кэф > 4.5) и «value» > 40% не могут быть главным прогнозом
 *    или value-идеей — это почти всегда ошибка модели, а не край букмекера.
 */

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const MAX_GOALS = 11;

function pmf(l, n = MAX_GOALS) {
  const arr = new Array(n + 1);
  let e = Math.exp(-l);
  arr[0] = e;
  for (let k = 1; k <= n; k++) {
    e *= l / k;
    arr[k] = e;
  }
  return arr;
}

/** Вероятности исходов, тоталов (по линиям) и ОЗ из λ хозяев/гостей. */
export function probsFromLambdas(lh, la, lines = []) {
  const H = pmf(lh);
  const A = pmf(la);
  let p1 = 0, px = 0, p2 = 0, both = 0, total = 0;
  const over = Object.fromEntries(lines.map((L) => [L, 0]));
  for (let h = 0; h <= MAX_GOALS; h++) {
    for (let a = 0; a <= MAX_GOALS; a++) {
      const p = H[h] * A[a];
      total += p;
      if (h > a) p1 += p;
      else if (h === a) px += p;
      else p2 += p;
      if (h > 0 && a > 0) both += p;
      for (const L of lines) if (h + a > L) over[L] += p;
    }
  }
  const s = total || 1;
  const totals = {};
  for (const L of lines) totals[L] = over[L] / s;
  return {
    p1: p1 / s, px: px / s, p2: p2 / s,
    bttsYes: both / s, bttsNo: 1 - both / s,
    totals,
  };
}

/**
 * Снятие маржи: power-метод (p_i ∝ (1/o_i)^k, sum p_i = 1, k ≥ 1).
 * В отличие от пропорционального нормирования сильнее срезает вероятности
 * лонгшотов — там букмекеры закладывают повышенную маржу.
 */
export function devig(oddsList) {
  const q = oddsList.map((o) => {
    const v = num(o);
    return v != null && v > 1 ? 1 / v : NaN;
  });
  if (q.some((x) => !Number.isFinite(x))) return null;
  const sum = q.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  if (sum <= 1) return q.map((x) => x / sum); // «щедрая» линия — просто нормируем
  const f = (k) => q.reduce((acc, x) => acc + Math.pow(x, k), 0) - 1;
  let lo = 1, hi = 2;
  let guard = 0;
  while (f(hi) > 0 && guard++ < 12) hi *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid; else hi = mid;
  }
  const k = (lo + hi) / 2;
  return q.map((x) => Math.pow(x, k));
}

/** Достаём все рынки из Games/list (1X2, двойной шанс, тоталы по линиям, ОЗ). */
export function extractOdds(game) {
  const out = {
    h: null, x: null, a: null,
    dc1x: null, dc12: null, dcx2: null,
    bttsYes: null, bttsNo: null,
    totals: new Map(), // line -> { over, under }
    over25: null, under25: null, // legacy: только реальная линия 2.5
  };
  for (const m of Array.isArray(game?.odds) ? game.odds : []) {
    const mName = String(m.marketName || '');
    for (const o of m.odds || []) {
      const n = String(o.name || '').trim();
      const v = num(o.value);
      if (v == null || v <= 1) continue;
      if (m.marketId === 1) {
        if (n === 'Home') out.h = v;
        else if (n === 'Draw') out.x = v;
        else if (n === 'Away') out.a = v;
      } else if (m.marketId === 12 || /double chance/i.test(mName)) {
        if (n === 'Home/Draw') out.dc1x = v;
        else if (n === 'Home/Away') out.dc12 = v;
        else if (n === 'Draw/Away') out.dcx2 = v;
      } else if (m.marketId === 5 || /goals over\/under/i.test(mName)) {
        const mm = /^(over|under)\s+(\d+(?:[.,]\d+)?)$/i.exec(n);
        if (!mm) continue;
        const line = parseFloat(mm[2].replace(',', '.'));
        if (!Number.isFinite(line)) continue;
        const rec = out.totals.get(line) || {};
        if (/^over$/i.test(mm[1])) rec.over = v; else rec.under = v;
        out.totals.set(line, rec);
      } else if (m.marketId === 8 || /both teams/i.test(mName)) {
        if (/^yes$/i.test(n)) out.bttsYes = v;
        else if (/^no$/i.test(n)) out.bttsNo = v;
      }
    }
  }
  const t25 = out.totals.get(2.5);
  if (t25) {
    out.over25 = t25.over ?? null;
    out.under25 = t25.under ?? null;
  }
  return out;
}

/** Полные линии тоталов, где есть и Over, и Under. */
export function completeTotalLines(odds) {
  const lines = [];
  for (const [line, rec] of odds?.totals || []) {
    if (rec?.over && rec?.under && Number.isFinite(line)) lines.push(line);
  }
  return lines.sort((a, b) => a - b);
}

/** Статистика формы (последние N матчей) → λ голов. */
export function expectedGoalsStats(stats) {
  if (!stats?.home || !stats?.away) return null;
  const mix = (ownXg, ownGoals, rivalConc, fallback) => {
    const vals = [num(ownXg), num(ownGoals), num(rivalConc)].filter((v) => v != null);
    if (!vals.length) return fallback;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  };
  const lh = clamp(mix(stats.home.avgOddsXg, stats.home.avgScore, stats.away.avgConceded, 1.4), 0.2, 4.5);
  const la = clamp(mix(stats.away.avgOddsXg, stats.away.avgScore, stats.home.avgConceded, 1.05), 0.2, 4.5);
  const xg = num(stats.home.avgOddsXg) != null && num(stats.away.avgOddsXg) != null;
  return { lh, la, xg };
}

/**
 * Подгоняем λ хозяев/гостей под вероятности рынка (1X2 + все линии тоталов).
 * Координатный спуск по небольшой сетке шагов — быстро и устойчиво.
 */
function fitMarketLambdas(market, overTargets, statsLambda) {
  const lines = [...overTargets.keys()];
  const loss = (lh, la) => {
    const p = probsFromLambdas(lh, la, lines);
    let e = 3 * ((p.p1 - market.p1) ** 2 + (p.px - market.px) ** 2 + (p.p2 - market.p2) ** 2);
    for (const [L, target] of overTargets) e += (p.totals[L] - target) ** 2;
    // слабая регуляризация от вырожденных λ
    e += 0.002 * ((lh - 1.4) ** 2 + (la - 1.1) ** 2);
    return e;
  };
  const descend = (lh0, la0) => {
    let best = { lh: clamp(lh0, 0.15, 5), la: clamp(la0, 0.15, 5) };
    best.e = loss(best.lh, best.la);
    for (const step of [0.6, 0.3, 0.15, 0.08, 0.04, 0.02, 0.01, 0.005]) {
      let improved = true, guard = 0;
      while (improved && guard++ < 30) {
        improved = false;
        const moves = [
          [step, 0], [-step, 0], [0, step], [0, -step],
          [step, step], [-step, -step], [step, -step], [-step, step],
        ];
        for (const [dl, da] of moves) {
          const lh = clamp(best.lh + dl, 0.15, 5);
          const la = clamp(best.la + da, 0.15, 5);
          const e = loss(lh, la);
          if (e < best.e - 1e-10) {
            best = { lh, la, e };
            improved = true;
          }
        }
      }
    }
    return best;
  };
  const starts = [[1.4, 1.1], [2.0, 1.6], [1.0, 0.8]];
  if (statsLambda) starts.push([statsLambda.lh, statsLambda.la]);
  let best = null;
  for (const [lh, la] of starts) {
    const cur = descend(lh, la);
    if (!best || cur.e < best.e) best = cur;
  }
  return {
    lh: best.lh,
    la: best.la,
    probs: probsFromLambdas(best.lh, best.la, lines),
  };
}

/** Телевизионное расстояние между двумя распределениями 1X2 (0..1). */
function tvDist(a, b) {
  return 0.5 * (Math.abs(a.p1 - b.p1) + Math.abs(a.px - b.px) + Math.abs(a.p2 - b.p2));
}

function normalize1x2(p1, px, p2) {
  const s = p1 + px + p2 || 1;
  return { p1: p1 / s, px: px / s, p2: p2 / s };
}

/** Вероятности в live-моменте: текущий счёт + λ на остаток времени (0..9 голов). */
export function liveScoreProbs(hNow, aNow, lRemH, lRemA) {
  const H = pmf(lRemH, 9);
  const A = pmf(lRemA, 9);
  let p1 = 0, px = 0, p2 = 0, under25 = 0, both = 0, total = 0;
  for (let h = 0; h <= 9; h++) {
    for (let a = 0; a <= 9; a++) {
      const p = H[h] * A[a];
      total += p;
      const fh = hNow + h, fa = aNow + a;
      if (fh > fa) p1 += p;
      else if (fh === fa) px += p;
      else p2 += p;
      if (fh + fa <= 2) under25 += p;
      if (fh > 0 && fa > 0) both += p;
    }
  }
  const s = total || 1;
  return {
    p1: p1 / s, px: px / s, p2: p2 / s,
    tb25: 1 - under25 / s, tm25: under25 / s,
    bttsYes: both / s, bttsNo: 1 - both / s,
  };
}

/**
 * Разбор live-линии Bet365 (/Odds/live/{gameId}):
 * Fulltime Result (id 59), Match Goals 2.5 (id 25), Both Teams to Score (id 69).
 */
export function parseLiveOdds(payload) {
  const d = payload?.data ?? payload;
  if (!d || !Array.isArray(d.odds) || !d.odds.length) return null;
  const markets = d.odds;
  const mName = (m) => String(m?.marketName || '').trim();
  const findM = (id, re) => markets.find((m) => Number(m.marketId) === id && re.test(mName(m)))
    || markets.find((m) => re.test(mName(m)) && !/half|extra|minute|1st|2nd|corner|card|player/i.test(mName(m)));
  const val = (m, name) => {
    const o = (m?.odds || []).find((x) => String(x.name || '').trim().toLowerCase() === name.toLowerCase());
    const v = o ? Number(o.value) : NaN;
    return Number.isFinite(v) && v > 1 ? v : null;
  };
  const ft = findM(59, /^fulltime result$/i);
  const goals = findM(25, /^match goals$/i);
  const btts = findM(69, /^both teams to score$/i);
  let over25 = null, under25 = null;
  for (const o of goals?.odds || []) {
    const mm = /^(over|under)\s+2\.5$/i.exec(String(o.name || '').trim());
    if (!mm) continue;
    const v = Number(o.value);
    if (!Number.isFinite(v) || v <= 1) continue;
    if (/^over$/i.test(mm[1])) over25 = v; else under25 = v;
  }
  const out = {
    source: 'Bet365 Live',
    h: val(ft, 'Home'), x: val(ft, 'Draw'), a: val(ft, 'Away'),
    over25, under25,
    bttsYes: val(btts, 'Yes'), bttsNo: val(btts, 'No'),
    lastUpdate: d.lastUpdate || null,
    ageSec: (() => {
      const t = d.lastUpdate ? Date.parse(d.lastUpdate) : NaN;
      return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 1000)) : null;
    })(),
    finished: !!d.finished || !!d.stopped,
  };
  return (out.h && out.x && out.a) || out.over25 || out.bttsYes ? out : null;
}

/**
 * Главная функция: статистика команды + линия → откалиброванные вероятности.
 * Возвращает вероятности 1X2, тоталов по предложенным линиям, ОЗ, λ для xG,
 * а также диагностику (market, divergence, weight) для confidence и текста.
 */
export function calibrateMatch(stats, odds) {
  const lines = completeTotalLines(odds);
  const statsLambda = expectedGoalsStats(stats);
  const baseStats = statsLambda ? { lh: statsLambda.lh, la: statsLambda.la } : { lh: 1.4, la: 1.1 };
  const statsRaw = probsFromLambdas(baseStats.lh, baseStats.la, lines);

  const hasOdds = !!(odds?.h && odds?.x && odds?.a);
  const dev1x2 = hasOdds ? devig([odds.h, odds.x, odds.a]) : null;
  const market = dev1x2 ? { p1: dev1x2[0], px: dev1x2[1], p2: dev1x2[2] } : null;

  const overTargets = new Map();
  if (market) {
    for (const L of lines) {
      const t = odds.totals.get(L);
      const dev = devig([t.over, t.under]);
      if (dev) overTargets.set(L, dev[0]);
    }
  }

  if (!market) {
    // Линии нет — работаем по статистике, но прижимаем к среднему (меньше самоуверенности)
    const lh = clamp(0.65 * baseStats.lh + 0.35 * 1.4, 0.2, 4.2);
    const la = clamp(0.65 * baseStats.la + 0.35 * 1.05, 0.2, 4.2);
    const p = probsFromLambdas(lh, la, lines);
    const totals = {};
    for (const L of lines) totals[L] = { over: p.totals[L], under: 1 - p.totals[L] };
    return {
      p1: p.p1, px: p.px, p2: p.p2,
      totals,
      btts: { yes: p.bttsYes, no: p.bttsNo },
      lambda: { lh, la },
      statsLambda,
      market: null,
      marketTotals: new Map(),
      divergence: null,
      weight: 0,
      hasStats: !!statsLambda,
      hasOdds: false,
      xg: !!statsLambda?.xg,
    };
  }

  const fit = fitMarketLambdas(market, overTargets, statsLambda);

  // Вес статистики: до 42% (с xG) / 32% (без xG), пока статистика и линия
  // согласуются в целом (расхождение ≤ 18 п.п.), и линейно падает до нуля
  // к расхождению 35 п.п. Спор «линия 93% vs статистика 58%» (D=0.39) → вес 0:
  // это ошибка модели (разные уровни лиг), приоритет у линии.
  const baseW = statsLambda ? (statsLambda.xg ? 0.42 : 0.32) : 0;
  const D = statsLambda ? tvDist(statsRaw, market) : 1;
  const trust = (d) => clamp((0.35 - d) / (0.35 - 0.18), 0, 1);
  const w = baseW * trust(D);

  const blended = statsLambda
    ? normalize1x2(
        market.p1 + w * (statsRaw.p1 - market.p1),
        market.px + w * (statsRaw.px - market.px),
        market.p2 + w * (statsRaw.p2 - market.p2),
      )
    : normalize1x2(market.p1, market.px, market.p2);

  const totals = {};
  for (const L of lines) {
    const pOverM = overTargets.get(L);
    const pOverS = statsRaw.totals[L];
    const dT = Math.abs(pOverS - pOverM);
    const wT = statsLambda ? baseW * trust(dT) : 0;
    const over = clamp(pOverM + wT * (pOverS - pOverM), 0.02, 0.98);
    totals[L] = { over, under: 1 - over };
  }

  // Обе забьют — если рынок его предлагает
  let btts = null;
  if (odds.bttsYes && odds.bttsNo) {
    const dev = devig([odds.bttsYes, odds.bttsNo]);
    if (dev) {
      const pYesM = dev[0];
      const pYesS = statsRaw.bttsYes;
      const dB = Math.abs(pYesS - pYesM);
      const wB = statsLambda ? baseW * trust(dB) : 0;
      const yes = clamp(pYesM + wB * (pYesS - pYesM), 0.02, 0.98);
      btts = { yes, no: 1 - yes };
    }
  } else if (statsLambda) {
    btts = { yes: statsRaw.bttsYes, no: statsRaw.bttsNo };
  }

  const lambda = statsLambda
    ? {
        lh: clamp((1 - w) * fit.lh + w * statsLambda.lh, 0.15, 5),
        la: clamp((1 - w) * fit.la + w * statsLambda.la, 0.15, 5),
      }
    : { lh: fit.lh, la: fit.la };

  return {
    p1: blended.p1, px: blended.px, p2: blended.p2,
    totals,
    btts,
    lambda,
    statsLambda,
    market,
    marketTotals: overTargets,
    form: statsLambda ? statsRaw : null,
    divergence: statsLambda ? D : null,
    weight: w,
    hasStats: !!statsLambda,
    hasOdds: true,
    xg: !!statsLambda?.xg,
  };
}

/** Уверенность модели: вероятность выбранного исхода + качество данных,
 *  согласие с рынком; подозрительно большой «край» снижает уверенность. */
export function modelConfidence(cal, pick) {
  const p = pick?.p ?? 0;
  const base = 30 + (cal.hasStats ? 5 : 0) + (cal.xg ? 5 : 0) + (cal.hasOdds ? 5 : 0);
  const probPart = clamp((p - 0.3) * 70, 0, 46);
  const agree = cal.divergence != null ? clamp(1 - cal.divergence / 0.35, 0, 1) * 6 : 0;
  const v = pick?.value ?? 0;
  const edgePen = v > 0.25 ? 12 : v > 0.15 ? 5 : 0;
  return Math.round(clamp(base + probPart + agree - edgePen, 35, 92));
}

/**
 * Отбор рынков для рекомендаций:
 *  - главный прогноз: при явном фаворите (P≥62%, кэф≤1.30) — его победа,
 *    иначе лучший баланс вероятности и value среди адекватных кэфов;
 *  - value-идеи: только кэфы 1.20–4.50, P≥25%, value 2–40% (лонгшоты и
 *    «края» >40% — почти всегда ошибка модели, а не подарок букмекера).
 */
export function selectPicks(variants) {
  const fav = ['1', 'X', '2']
    .map((k) => variants.find((v) => v.market === k))
    .filter(Boolean)
    .sort((a, b) => b.p - a.p)[0] || null;

  // Value-идеи: только адекватные кэфы 1.25–3.20, P≥30%, value 2–30%.
  // Это отсекает лонгшоты и «края», которые почти всегда являются ошибкой модели.
  const valueCandidates = variants
    .filter((v) => v.odds >= 1.25 && v.odds <= 3.2 && v.p >= 0.30 && v.value >= 0.02 && v.value <= 0.3)
    .map((v) => ({ ...v, vScore: v.value * Math.sqrt(v.p) }))
    .sort((a, b) => b.vScore - a.vScore);
  const bestValue = valueCandidates[0] || null;

  let headline = null;
  let tag = 'ai';
  if (fav && fav.p >= 0.62 && fav.odds <= 1.15) {
    // Явный фаворит (кэф ≤1.15): прогноз — его победа, без выдуманного value
    headline = fav;
    tag = 'favorite';
  } else if (bestValue) {
    // Есть реальный край у линии — он и есть прогноз модели
    const bv = variants.find((v) => v.market === bestValue.market) || bestValue;
    headline = { ...bv };
  } else {
    // Края нет: прогноз = наиболее вероятный исход из основных рынков (1X2),
    // а не экзотика с отрицательным value
    const main = ['1', 'X', '2']
      .map((k) => variants.find((v) => v.market === k))
      .filter((v) => v && v.odds >= 1.2 && v.odds <= 3.5)
      .sort((a, b) => b.p - a.p)[0];
    if (main) headline = main;
    else {
      const candidates = variants.filter((v) => v.odds >= 1.2 && v.odds <= 4.5 && v.p >= 0.25 && v.value <= 0.4);
      headline = candidates.length
        ? [...candidates].sort((a, b) => b.p - a.p)[0]
        : (fav || [...variants].sort((a, b) => b.p - a.p)[0] || null);
    }
  }
  if (headline && tag !== 'favorite' && headline.odds >= 1.25 && headline.odds <= 1.95 && headline.p >= 0.58
      && headline.value >= 0.03 && headline.value <= 0.3) {
    tag = 'banker';
  }

  return { headline, tag, bestValue, favorite: fav, valueCandidates };
}
