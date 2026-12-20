/* Демо-данные SportChat для режима без ключа SStats.
 * Формат полностью совпадает с реальными ответами /api/feed, /api/match/now/list
 * и /api/match/:id/live, поэтому интерфейс работает без внешнего API.
 * Все значения детерминированы для выбранной даты (одинаковы при перезагрузке). */

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pois = (k, l) => {
  let p = Math.exp(-l);
  for (let i = 1; i <= k; i++) p *= l / i;
  return p;
};

function marketProbs(lh, la) {
  let p1 = 0, px = 0, p2 = 0, under = 0, both = 0, total = 0;
  for (let h = 0; h <= 9; h++) {
    for (let a = 0; a <= 9; a++) {
      const p = pois(h, lh) * pois(a, la);
      total += p;
      if (h > a) p1 += p;
      else if (h === a) px += p;
      else p2 += p;
      if (h + a <= 2) under += p;
      if (h > 0 && a > 0) both += p;
    }
  }
  const s = total || 1;
  return {
    p1: p1 / s, px: px / s, p2: p2 / s,
    tb25: 1 - under / s, tm25: under / s,
    bttsYes: both / s, bttsNo: 1 - both / s,
  };
}

const LEAGUES = [
  {
    league: 'АПЛ', country: 'Англия',
    teams: ['Арсенал', 'Ливерпуль', 'Манчестер Сити', 'Челси', 'Тоттенхэм', 'Ньюкасл', 'Астон Вилла', 'Манчестер Юнайтед'],
  },
  {
    league: 'Ла Лига', country: 'Испания',
    teams: ['Реал Мадрид', 'Барселона', 'Атлетико Мадрид', 'Севилья', 'Реал Сосьедад', 'Вильярреал', 'Атлетик Бильбао', 'Валенсия'],
  },
  {
    league: 'Серия А', country: 'Италия',
    teams: ['Интер', 'Милан', 'Ювентус', 'Наполи', 'Рома', 'Лацио', 'Аталанта', 'Фиорентина'],
  },
  {
    league: 'Бундеслига', country: 'Германия',
    teams: ['Бавария', 'Боруссия Дортмунд', 'Байер', 'РБ Лейпциг', 'Штутгарт', 'Айнтрахт', 'Вольфсбург', 'Фрайбург'],
  },
  {
    league: 'Лига чемпионов', country: 'Европа',
    teams: ['Реал Мадрид', 'Манчестер Сити', 'Бавария', 'ПСЖ', 'Интер', 'Арсенал', 'Барселона', 'Ливерпуль'],
  },
  {
    league: 'РПЛ', country: 'Россия',
    teams: ['Зенит', 'Спартак', 'ЦСКА', 'Динамо Москва', 'Краснодар', 'Локомотив', 'Ростов', 'Рубин'],
  },
];

function shuffle(arr, rnd) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function mskNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t)?.value || '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: parseInt(get('hour'), 10) * 60 + parseInt(get('minute'), 10),
  };
}

function slotsFor(date) {
  const now = mskNow();
  const isToday = date === now.date;
  const todayGaps = [0, 40, 45, 50, 45, 40, 45, 50, 40, 45, 50, 45, 40, 45, 50];
  const otherGaps = [0, 65, 70, 75, 80, 75, 70, 80, 75, 70, 75, 80, 70, 75, 80, 75];
  const build = (gaps, start) => {
    const res = [];
    for (let i = 0; i < gaps.length; i++) {
      if (i > 0) start += gaps[i];
      if (start > 23 * 60 + 40) break;
      const hh = String(Math.floor(start / 60)).padStart(2, '0');
      const mm = String(start % 60).padStart(2, '0');
      res.push(`${hh}:${mm}`);
    }
    return res;
  };
  if (isToday) {
    const start = Math.max(11 * 60 + 30, Math.ceil((now.minutes + 20) / 10) * 10);
    const today = build(todayGaps, start);
    if (today.length >= 5) return today;
    // поздно вечером — показываем демо-расписание дня, чтобы лента не была пустой
    return build(otherGaps, 12 * 60 + 30);
  }
  return build(otherGaps, 12 * 60 + 30);
}

const FORM_CHARS = ['П', 'Н', 'В'];

function makeForm(rnd, strength) {
  // strength 0..1 → больше вероятности побед
  const out = [];
  for (let i = 0; i < 5; i++) {
    const r = rnd();
    if (r < 0.22 + strength * 0.32) out.push('В');
    else if (r < 0.47 + strength * 0.18) out.push('Н');
    else out.push('П');
  }
  return out;
}

function round2(v) { return Math.round(v * 100) / 100; }

function bookmakerOdds(odds, rnd) {
  const jitter = (v) => Math.max(1.05, Math.round(v * (0.96 + rnd() * 0.09) * 100) / 100);
  return [
    { name: 'Fonbet', h: jitter(odds.h), x: jitter(odds.x), a: jitter(odds.a) },
    { name: 'BetBoom', h: jitter(odds.h), x: jitter(odds.x), a: jitter(odds.a) },
    { name: 'Winline', h: jitter(odds.h), x: jitter(odds.x), a: jitter(odds.a) },
  ];
}

function buildMatch(league, country, home, away, slot, id, rnd, dateStr) {
  const sh = 0.35 + rnd() * 0.55;
  const sa = 0.25 + rnd() * 0.5;
  const lh = clamp(1.05 + sh * 0.95 + 0.22, 0.55, 3.2);
  const la = clamp(0.78 + sa * 0.85, 0.45, 2.7);
  const p = marketProbs(lh, la);
  const conf = Math.round(clamp(68 + rnd() * 20, 68, 90));

  const rawMarkets = [
    ['1', 'Исход 1', p.p1],
    ['X', 'Ничья', p.px],
    ['2', 'Исход 2', p.p2],
    ['tb25', 'Тотал больше 2.5', p.tb25],
    ['tm25', 'Тотал меньше 2.5', p.tm25],
    ['btts_yes', 'Обе забьют — да', p.bttsYes],
    ['btts_no', 'Обе забьют — нет', p.bttsNo],
    ['1x', 'Двойной шанс 1X', p.p1 + p.px],
    ['12', 'Двойной шанс 12', p.p1 + p.p2],
    ['x2', 'Двойной шанс X2', p.px + p.p2],
  ];
  // «Линия» с шумом: часть рынков даёт положительный value относительно модели.
  const oddsArr = rawMarkets.map(([, , prob]) => Math.max(1.05, round2((1 / Math.max(0.01, prob)) * (0.94 + rnd() * 0.13))));
  const valueIdx = rawMarkets.map((r, i) => (r[2] >= 0.4 && r[2] <= 0.82 ? i : -1)).filter((i) => i >= 0);
  if (valueIdx.length) {
    const vi = valueIdx[Math.floor(rnd() * valueIdx.length)];
    oddsArr[vi] = Math.max(1.05, round2((1 / rawMarkets[vi][2]) * (1.07 + rnd() * 0.06)));
  }
  const odds = Object.fromEntries(rawMarkets.map((r, i) => [r[0], oddsArr[i]]));

  const variantsRaw = rawMarkets.map(([market, name, prob], i) => ({
    market, name, p: prob, odds: oddsArr[i],
    fair: +(1 / prob).toFixed(2),
    value: prob * oddsArr[i] - 1,
    conf,
  })).filter((v) => v.odds >= 1.15 && v.p >= 0.18);

  if (!variantsRaw.length) {
    variantsRaw.push({
      market: '1', name: 'Исход 1', p: p.p1, odds: odds.h,
      fair: +(1 / p.p1).toFixed(2), value: p.p1 * odds.h - 1, conf,
    });
  }
  variantsRaw.sort((a, b) => b.value - a.value);
  const best = variantsRaw[0];
  const tag = best.value >= 0.045 && conf >= 74 && best.odds <= 2.65 ? 'banker' : 'ai';

  const startLabel = slot;
  const dayLabel = new Date(`${dateStr}T12:00:00+03:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'Europe/Moscow' }).replace('.', '');
  return {
    id,
    time: startLabel,
    day: dayLabel,
    home,
    away,
    league,
    country,
    p1: Math.round(p.p1 * 100),
    px: Math.round(p.px * 100),
    p2: Math.round(p.p2 * 100),
    market: best.name,
    marketKey: best.market,
    odds: best.odds,
    fair: +best.fair.toFixed(2),
    value: Math.round(best.value * 100),
    confidence: conf,
    tag,
    pMarket: Math.round(best.p * 100),
    odds1x2: { h: odds['1'], x: odds['X'], a: odds['2'] },
    variants: variantsRaw.slice(0, 6).map((v) => ({
      market: v.market, name: v.name, p: Math.round(v.p * 100), odds: v.odds,
      fair: +v.fair.toFixed(2), value: Math.round(v.value * 100),
    })),
    bookmakers: bookmakerOdds({ h: odds['1'], x: odds['X'], a: odds['2'] }, rnd),
    form: {
      home: makeForm(rnd, sh),
      away: makeForm(rnd, sa),
    },
    xg: {
      home: +(lh * 0.82).toFixed(2),
      away: +(la * 0.82).toFixed(2),
    },
    avgGoals: {
      home: { for: +(0.85 + sh * 1.35).toFixed(1), against: +(0.6 + (1 - sa) * 0.85).toFixed(1) },
      away: { for: +(0.65 + sa * 1.25).toFixed(1), against: +(0.65 + (1 - sh) * 0.9).toFixed(1) },
    },
    _variantsRaw: variantsRaw,
    _p: p,
  };
}

/** Демо-лента прогнозов на дату YYYY-MM-DD. */
export function demoFeed(date) {
  const now = mskNow();
  const daySeed = hashStr(`sportchat-demo-${date}`);
  const rnd = mulberry32(daySeed);
  const slots = slotsFor(date);
  const matches = [];
  const usedIds = new Set();
  let idx = 0;

  const pairPool = [];
  for (const lg of LEAGUES) {
    const teams = shuffle(lg.teams, mulberry32(hashStr(`${date}-${lg.league}`)));
    pairPool.push({ ...lg, home: teams[0], away: teams[1] });
    pairPool.push({ ...lg, home: teams[2], away: teams[3] });
  }
  // перемешиваем пары, чтобы топ-лиги были впереди не строго блоком
  const ordered = shuffle(pairPool, mulberry32(daySeed ^ 0x9e3779b9));
  for (const pair of ordered) {
    if (idx >= slots.length) break;
    const baseId = 900000000 + (daySeed % 70000000) * 10 + idx + 1;
    let id = baseId;
    while (usedIds.has(id)) id++;
    usedIds.add(id);
    const m = buildMatch(pair.league, pair.country, pair.home, pair.away, slots[idx], id, rnd, date);
    matches.push(m);
    idx++;
  }

  // Гарантируем минимум 2 Bankers
  const bankers = matches.filter((m) => m.tag === 'banker');
  if (bankers.length < 2) {
    const candidates = matches
      .filter((m) => m.tag !== 'banker' && m.odds <= 3.4)
      .sort((a, b) => b.value - a.value || b.confidence - a.confidence);
    for (const m of candidates.slice(0, 2 - bankers.length)) m.tag = 'banker';
  }
  matches.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

  // Без реальной линии и формы экспресс не публикуем.
  const express = null;

  // убираем служебные поля
  const cleanMatches = matches.map(({ _variantsRaw, _p, ...rest }) => rest);
  const bankerCount = cleanMatches.filter((m) => m.tag === 'banker').length;
  const topConf = [...cleanMatches].sort((a, b) => b.confidence - a.confidence).slice(0, 10);
  const confidence = topConf.length ? Math.round(topConf.reduce((a, m) => a + m.confidence, 0) / topConf.length) : 0;

  return {
    status: 'OK',
    demo: true,
    demoMessage: 'Демо-режим: ключ SStats не настроен, показаны демонстрационные матчи и прогнозы модели.',
    date: date || now.date,
    generatedAt: new Date().toISOString(),
    total: cleanMatches.length,
    hero: {
      bankers: bankerCount,
      expressOdds: express?.odds ?? 0,
      expressEv: express?.ev ?? 0,
      confidence,
    },
    express,
    matches: cleanMatches,
  };
}

/* ── Live-матчи и события (демо) ── */

const LIVE_GAMES = [
  {
    id: 900101, minute: 67, stage: '2-й тайм', statusName: '2-й тайм',
    home: 'Арсенал', away: 'Ливерпуль', league: 'АПЛ', country: 'Англия',
    start: 'сегодня, 13:30',
    score: '2:1', homeResult: 2, awayResult: 1, odds1: 1.72, odds2: 4.9,
    events: [
      { minute: 18, type: 'goal', team: 'home', player: 'Букайо Сака', text: 'Гол! 1:0', score: '1:0' },
      { minute: 34, type: 'yellow', team: 'away', player: 'Алексис Мак Аллистер', text: 'Жёлтая карточка' },
      { minute: 41, type: 'goal', team: 'away', player: 'Мохамед Салах', text: 'Гол! 1:1', score: '1:1' },
      { minute: 58, type: 'goal', team: 'home', player: 'Мартин Эдегор', text: 'Гол! 2:1', score: '2:1' },
      { minute: 64, type: 'sub', team: 'away', player: 'Дарвин Нуньес', text: 'Замена: вышел Нуньес' },
    ],
    shots: '12:8',
  },
  {
    id: 900102, minute: 33, stage: '1-й тайм', statusName: '1-й тайм',
    home: 'Реал Мадрид', away: 'Барселона', league: 'Ла Лига', country: 'Испания',
    start: 'сегодня, 14:00',
    score: '0:0', homeResult: 0, awayResult: 0, odds1: 2.15, odds2: 3.1,
    events: [
      { minute: 12, type: 'yellow', team: 'away', player: 'Гави', text: 'Жёлтая карточка' },
      { minute: 27, type: 'yellow', team: 'home', player: 'Орельен Чуамени', text: 'Жёлтая карточка' },
      { minute: 31, type: 'var', team: 'home', player: 'VAR', text: 'Проверка: гол отменён (вне игры)' },
    ],
    shots: '6:4',
  },
  {
    id: 900103, minute: 78, stage: '2-й тайм', statusName: '2-й тайм',
    home: 'Интер', away: 'Милан', league: 'Серия А', country: 'Италия',
    start: 'сегодня, 12:45',
    score: '1:1', homeResult: 1, awayResult: 1, odds1: 2.4, odds2: 3.6,
    events: [
      { minute: 22, type: 'goal', team: 'home', player: 'Лаутаро Мартинес', text: 'Гол! 1:0', score: '1:0' },
      { minute: 49, type: 'goal', team: 'away', player: 'Рафаэл Леау', text: 'Гол! 1:1', score: '1:1' },
      { minute: 61, type: 'yellow', team: 'home', player: 'Николо Барелла', text: 'Жёлтая карточка' },
      { minute: 74, type: 'sub', team: 'away', player: 'Оливье Жиру', text: 'Замена: вышел Жиру' },
    ],
    shots: '11:9',
  },
];

function liveOddsValue(o, p) {
  return Math.round((p * o - 1) * 100);
}

export function demoLiveList() {
  const games = LIVE_GAMES.map((g) => ({
    id: g.id,
    minute: g.minute,
    stage: g.stage,
    score: g.score,
    home: g.home,
    away: g.away,
    league: g.league,
    country: g.country,
    odds1: g.odds1,
    odds2: g.odds2,
    events: g.events.map((e) => ({ ...e, gameId: g.id, match: `${g.home} — ${g.away}` })),
  }));
  const events = games.flatMap((g) => g.events.map((e) => ({
    ...e, gameId: g.id, home: g.home, away: g.away, league: g.league, scoreNow: g.score, minuteNow: g.minute,
  }))).sort((a, b) => b.minute - a.minute);
  return { status: 'OK', demo: true, count: games.length, games, events };
}

export function demoLiveDetail(id) {
  const g = LIVE_GAMES.find((x) => String(x.id) === String(id));
  if (!g) return null;
  const minute = g.minute;
  const rem = clamp((90 - minute) / 90, 0.04, 0.97);
  const lhRem = clamp(1.55 * rem, 0.03, 2.5);
  const laRem = clamp(1.25 * rem, 0.03, 2.5);
  let p1 = 0, px = 0, p2 = 0, under = 0, total = 0;
  for (let h = 0; h <= 7; h++) {
    for (let a = 0; a <= 7; a++) {
      const p = pois(h, lhRem) * pois(a, laRem);
      total += p;
      const fh = g.homeResult + h, fa = g.awayResult + a;
      if (fh > fa) p1 += p;
      else if (fh === fa) px += p;
      else p2 += p;
      if (fh + fa <= 2) under += p;
    }
  }
  const s = total || 1;
  const probs = { p1: p1 / s, px: px / s, p2: p2 / s, tb25: 1 - under / s, tm25: under / s };
  const model = {
    p1: Math.round(probs.p1 * 100), px: Math.round(probs.px * 100), p2: Math.round(probs.p2 * 100),
    tb25: Math.round(probs.tb25 * 100), tm25: Math.round(probs.tm25 * 100),
  };
  const value = [
    { market: '1', name: 'Исход 1', p: model.p1, odds: g.odds1, value: liveOddsValue(g.odds1, probs.p1), source: 'Демо-линия' },
    { market: '2', name: 'Исход 2', p: model.p2, odds: g.odds2, value: liveOddsValue(g.odds2, probs.p2), source: 'Демо-линия' },
  ].sort((a, b) => b.value - a.value);
  const history = [];
  for (let i = 5; i >= 0; i--) {
    const m = clamp(minute - i * 7, 0, 90);
    const wobble = (i - 3) * 0.012;
    history.push({
      m,
      p1: +clamp(probs.p1 + wobble, 0.02, 0.96).toFixed(3),
      px: +clamp(probs.px - wobble * 0.4, 0.02, 0.9).toFixed(3),
      p2: +clamp(probs.p2 - wobble * 0.6, 0.02, 0.96).toFixed(3),
      tb25: +clamp(probs.tb25 + wobble * 0.5, 0.05, 0.95).toFixed(3),
    });
  }
  const scenarios = [];
  if (g.homeResult + g.awayResult <= 2) {
    scenarios.push(`🎯 Условия для ТБ 2.5: нужен ${3 - (g.homeResult + g.awayResult)} гол(а). P ≈ ${model.tb25}%.`);
  } else {
    scenarios.push('🎯 Тотал больше 2.5 — уже рассчитан по текущему счёту.');
  }
  scenarios.push(`📊 Модель момента: П1 ${model.p1}% · X ${model.px}% · П2 ${model.p2}% (осталось ~${90 - minute} мин).`);
  return {
    status: 'OK',
    demo: true,
    match: {
      id: g.id, home: g.home, away: g.away, league: g.league,
      start: g.start || 'сегодня', stage: g.stage, status: 3,
      score: g.score, minute,
    },
    live: true,
    model,
    confidence: Math.round(clamp(62 + Math.abs(g.odds1 - g.odds2) * 2 + minute * 0.12, 62, 88)),
    odds: { h: g.odds1, x: null, a: g.odds2 },
    value,
    scenarios,
    history,
    events: g.events,
    pressure: { shots: g.shots, source: 'Статистика (демо)' },
    hasForm: true,
  };
}
