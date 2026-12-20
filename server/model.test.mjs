import assert from 'node:assert/strict';
import {
  devig, extractOdds, completeTotalLines, calibrateMatch, selectPicks, modelConfidence, probsFromLambdas,
  liveScoreProbs, parseLiveOdds,
} from './model.js';

/* 1. devig: вероятности нормированы и сумма = 1 */
{
  const p = devig([1.02, 21, 41]);
  assert.ok(p);
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(p[0] > 0.9, 'фаворит 1.02 должен быть >90%');
  assert.ok(p[2] < 0.05, 'аутсайдер 41 не может иметь заметную вероятность');
}

/* 2. extractOdds: линия 4.5 не подменяет «тотал 2.5»; линия 2.5 парсится из name */
{
  const g = {
    odds: [
      { marketId: 1, odds: [{ name: 'Home', value: 1.02 }, { name: 'Draw', value: 21 }, { name: 'Away', value: 41 }] },
      { marketId: 5, odds: [{ name: 'Over 4.5', value: 1.8 }, { name: 'Under 4.5', value: 1.91 }] },
    ],
  };
  const o = extractOdds(g);
  assert.deepEqual(completeTotalLines(o), [4.5]);
  assert.equal(o.over25, null, 'Over 4.5 не должен записываться как over25');
  assert.equal(o.totals.get(4.5).over, 1.8);

  const g2 = {
    odds: [
      { marketId: 1, odds: [{ name: 'Home', value: 1.9 }, { name: 'Draw', value: 3.5 }, { name: 'Away', value: 4.2 }] },
      { marketId: 5, odds: [
        { name: 'Over 1.5', value: 1.25 }, { name: 'Under 1.5', value: 3.6 },
        { name: 'Over 2.5', value: 1.8 }, { name: 'Under 2.5', value: 2.0 },
      ] },
    ],
  };
  const o2 = extractOdds(g2);
  assert.deepEqual(completeTotalLines(o2), [1.5, 2.5]);
  assert.equal(o2.over25, 1.8);
  assert.equal(o2.under25, 2.0);
}

/* 3. Кейс Lyon W — Häcken W: 1.02 / 21 / 41, форма из последних 10 матчей.
 *    Модель обязана признать явного фаворита и НЕ советовать «Исход 2» @41. */
{
  const stats = {
    home: { avgScore: 4.4240427, avgConceded: 0.4067582, avgOddsXg: 3.2904372, wins: 9, draws: 1, loses: 0, gamesCount: 10 },
    away: { avgScore: 2.5879889, avgConceded: 0.5030453, avgOddsXg: 2.3436515, wins: 7, draws: 2, loses: 1, gamesCount: 10 },
  };
  const game = {
    odds: [
      { marketId: 1, odds: [{ name: 'Home', value: 1.02 }, { name: 'Draw', value: 21 }, { name: 'Away', value: 41 }] },
      { marketId: 12, odds: [{ name: 'Home/Draw', value: 1 }, { name: 'Home/Away', value: 1.01 }, { name: 'Draw/Away', value: 8.5 }] },
      { marketId: 5, odds: [{ name: 'Over 4.5', value: 1.8 }, { name: 'Under 4.5', value: 1.91 }] },
    ],
  };
  const odds = extractOdds(game);
  const cal = calibrateMatch(stats, odds);
  assert.ok(cal.p1 >= 0.9, `Lyon win prob must be >=90%, got ${(cal.p1 * 100).toFixed(1)}`);
  assert.ok(cal.p2 <= 0.05, `Häcken win prob must be <=5%, got ${(cal.p2 * 100).toFixed(1)}`);
  assert.ok(cal.weight < 0.05, 'при споре 97% vs 58% вес статистики должен быть почти нулевым');

  const variants = [];
  const add = (market, name, p, odd) => { if (p > 0 && odd > 1.001) variants.push({ market, name, p, odds: odd, fair: 1 / p, value: p * odd - 1 }); };
  add('1', 'Исход 1', cal.p1, odds.h);
  add('X', 'Ничья', cal.px, odds.x);
  add('2', 'Исход 2', cal.p2, odds.a);
  for (const [line, t] of Object.entries(cal.totals)) {
    const oo = odds.totals.get(Number(line));
    add(`tb${String(line).replace('.', '')}`, `Тотал больше ${line}`, t.over, oo.over);
    add(`tm${String(line).replace('.', '')}`, `Тотал меньше ${line}`, t.under, oo.under);
  }
  const picks = selectPicks(variants);
  assert.equal(picks.headline.market, '1', 'главный прогноз — победа Lyon W (Исход 1)');
  assert.equal(picks.tag, 'favorite');
  assert.ok(!picks.bestValue, 'явных value-ставок против линии тут нет');
  assert.ok(picks.headline.value > -0.1, 'value фаворита не должен быть абсурдным');
  assert.ok(modelConfidence(cal, picks.headline) >= 80 && modelConfidence(cal, picks.headline) <= 92);

  // Ни один вариант не имеет нелепых «value» на аутсайдера
  for (const v of variants) {
    if (v.odds > 5) assert.ok(v.value < 0, `лонгшот ${v.name} @${v.odds} не должен иметь положительный value`);
  }
}

/* 4. Обычный матч: value-идеи и главный прогноз проходят санитарные рамки */
{
  const stats = {
    home: { avgScore: 1.9, avgConceded: 0.9, avgOddsXg: 1.8, wins: 6, draws: 2, loses: 2, gamesCount: 10 },
    away: { avgScore: 1.2, avgConceded: 1.3, avgOddsXg: 1.2, wins: 4, draws: 3, loses: 3, gamesCount: 10 },
  };
  const game = {
    odds: [
      { marketId: 1, odds: [{ name: 'Home', value: 2.1 }, { name: 'Draw', value: 3.4 }, { name: 'Away', value: 3.6 }] },
      { marketId: 5, odds: [{ name: 'Over 2.5', value: 1.8 }, { name: 'Under 2.5', value: 2.0 }] },
    ],
  };
  const odds = extractOdds(game);
  const cal = calibrateMatch(stats, odds);
  assert.ok(Math.abs(cal.p1 + cal.px + cal.p2 - 1) < 1e-9);
  const tot = cal.totals[2.5];
  assert.ok(tot && Math.abs(tot.over + tot.under - 1) < 1e-9);

  const variants = [];
  const add = (market, name, p, odd) => { if (p > 0 && odd > 1.001) variants.push({ market, name, p, odds: odd, fair: 1 / p, value: p * odd - 1 }); };
  add('1', 'Исход 1', cal.p1, odds.h);
  add('X', 'Ничья', cal.px, odds.x);
  add('2', 'Исход 2', cal.p2, odds.a);
  add('tb25', 'Тотал больше 2.5', tot.over, odds.totals.get(2.5).over);
  add('tm25', 'Тотал меньше 2.5', tot.under, odds.totals.get(2.5).under);
  const picks = selectPicks(variants);
  assert.ok(picks.headline);
  if (picks.headline.market !== '1' && picks.headline.market !== 'X' && picks.headline.market !== '2') {
    assert.ok(picks.headline.odds >= 1.2 && picks.headline.odds <= 4.5);
  }
  if (picks.bestValue) {
    assert.ok(picks.bestValue.odds >= 1.25 && picks.bestValue.odds <= 3.2);
    assert.ok(picks.bestValue.p >= 0.30);
    assert.ok(picks.bestValue.value >= 0.02 && picks.bestValue.value <= 0.30);
  }
  const c = modelConfidence(cal, picks.headline);
  assert.ok(c >= 35 && c <= 92);
}

/* 5. Пуассон: вероятности 1X2 в сумме 1, тоталы монотонны по линии */
{
  const p = probsFromLambdas(1.6, 1.1, [1.5, 2.5, 3.5]);
  assert.ok(Math.abs(p.p1 + p.px + p.p2 - 1) < 1e-9);
  assert.ok(p.totals[1.5] > p.totals[2.5] && p.totals[2.5] > p.totals[3.5]);
}

/* 6. Live-модель: предматчевая сила (GVVV — Feyenoord) + счёт/минута.
 *    Раньше наивная форма давала хозяевам 46% против 31% у Фейеноорда. */
{
  const stats = {
    home: { avgScore: 2.1, avgConceded: 1.1, avgOddsXg: 1.9, wins: 6, draws: 2, loses: 2, gamesCount: 10 },
    away: { avgScore: 2.4, avgConceded: 0.8, avgOddsXg: 2.2, wins: 8, draws: 1, loses: 1, gamesCount: 10 },
  };
  const game = {
    odds: [
      { marketId: 1, odds: [{ name: 'Home', value: 15 }, { name: 'Draw', value: 8.5 }, { name: 'Away', value: 1.14 }] },
      { marketId: 5, odds: [{ name: 'Over 4.5', value: 2.1 }, { name: 'Under 4.5', value: 1.67 }] },
    ],
  };
  const cal = calibrateMatch(stats, extractOdds(game));
  assert.ok(cal.lambda.la > cal.lambda.lh * 2, 'предматчевая линия должна давать явное преимущество гостям');
  const remShare = (94 - 26) / 94;
  const p = liveScoreProbs(0, 0, cal.lambda.lh * remShare, cal.lambda.la * remShare);
  assert.ok(p.p2 > 0.6, `Feyenoord away win at 0:0 26' must be >60%, got ${(p.p2 * 100).toFixed(1)}`);
  assert.ok(p.p1 < 0.2, `GVVV home win must be <20%, got ${(p.p1 * 100).toFixed(1)}`);
  assert.ok(Math.abs(p.p1 + p.px + p.p2 - 1) < 1e-9);
  assert.ok(Math.abs(p.tb25 + p.tm25 - 1) < 1e-9 && Math.abs(p.bttsYes + p.bttsNo - 1) < 1e-9);
}

/* 7. parseLiveOdds: Fulltime Result / Match Goals 2.5 / BTTS из /Odds/live */
{
  const sample = {
    status: 'OK',
    data: {
      lastUpdate: new Date().toISOString(),
      odds: [
        { marketId: 19, marketName: '1x2 (1st Half)', odds: [{ name: 'Home', value: 9 }, { name: 'Draw', value: 2.25 }, { name: 'Away', value: 1.909 }] },
        { marketId: 59, marketName: 'Fulltime Result', odds: [{ name: 'Home', value: 9.5 }, { name: 'Draw', value: 5.5 }, { name: 'Away', value: 1.25 }] },
        { marketId: 25, marketName: 'Match Goals', odds: [{ name: 'Over 1.5', value: 1.111 }, { name: 'Over 2.5', value: 1.4 }, { name: 'Under 2.5', value: 2.75 }] },
        { marketId: 69, marketName: 'Both Teams to Score', odds: [{ name: 'Yes', value: 1.833 }, { name: 'No', value: 1.833 }] },
      ],
    },
  };
  const live = parseLiveOdds(sample);
  assert.ok(live);
  assert.equal(live.h, 9.5);
  assert.equal(live.x, 5.5);
  assert.equal(live.a, 1.25);
  assert.equal(live.over25, 1.4);
  assert.equal(live.under25, 2.75);
  assert.equal(live.bttsYes, 1.833);
  assert.equal(live.finished, false);
  // Если live-линии нет — null, а не падение
  assert.equal(parseLiveOdds({ status: 'OK', data: { odds: [] } }), null);
}

console.log('✓ model.test: все проверки пройдены');
