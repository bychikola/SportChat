import { devig } from './model.js';

// Политика отбора, а не утверждение о фактической проходимости.
export const policy = { leg: 0.75, pair: 0.60, games: 6, bufferMs: 5 * 60_000 };

function outcomeProbability(key, cal, odds, byForm = false) {
  const { p1, px, p2 } = byForm ? cal.form : cal.market;
  const outcomes = { '1': p1, X: px, '2': p2, '1x': p1 + px, '12': p1 + p2, x2: px + p2 };
  if (Object.hasOwn(outcomes, key)) return outcomes[key];
  if (key === 'btts_yes' || key === 'btts_no') {
    if (byForm) return key === 'btts_yes' ? cal.form.bttsYes : cal.form.bttsNo;
    return devig([odds.bttsYes, odds.bttsNo])?.[key === 'btts_yes' ? 0 : 1];
  }
  // Целый тотал допускает возврат. Его нельзя считать бинарным исходом.
  const total = /^(tb|tm)(\d+5)$/.exec(key);
  if (!total) return null;
  const line = Number(total[2]) / 10;
  const over = byForm ? cal.form.totals[line] : cal.marketTotals.get(line);
  if (!Number.isFinite(over)) return null;
  return total[1] === 'tb' ? over : 1 - over;
}

export function eligibleLegs(g, stats, cal, odds, variants, start, now = Date.now()) {
  const kickoff = Date.parse(g.date);
  if (Number(g.status) !== 2 || !Number.isFinite(kickoff) || kickoff <= now + policy.bufferMs ||
      !cal.market || !cal.form || !cal.hasStats || !Number.isFinite(cal.divergence) || cal.divergence > .25) return [];
  const teams = [g.homeTeam, g.awayTeam];
  if (teams.some(t => !t?.id || !t.name) || [stats.home, stats.away].some(s =>
    !(s?.gamesCount >= policy.games) || !Number.isFinite(s.avgScore) || !Number.isFinite(s.avgConceded))) return [];
  const league = g.season?.league;
  if (!league?.name) return [];
  const legs = [];
  for (const v of variants) {
    if (!(v.p >= policy.leg && v.p < 1 && v.odds >= 1.10 && v.odds <= 1.55)) continue;
    const marketP = outcomeProbability(v.market, cal, odds);
    // При большом расхождении вес формы в общей модели обнуляется.
    // Проверяем исход по форме отдельно, чтобы не принять линию за подтверждение.
    const formP = outcomeProbability(v.market, cal, odds, true);
    if (!(formP >= .60 && formP <= 1) || Math.abs(formP - marketP) > .20) continue;
    if (!(marketP >= .72 && marketP < 1) || Math.abs(v.p - marketP) > .07) continue;
    const value = v.p * v.odds - 1;
    if (value < -.12 || value > .12) continue;
    legs.push({
      gameId: g.id, home: teams[0].name, away: teams[1].name,
      teamIds: teams.map(t => String(t.id)), league: league.name,
      competition: String(league.id || [league.country?.name,league.name].join('/')),
      match: teams.map(t => t.name).join(' — '), start, kickoff,
      market: v.name, key: v.market, p: v.p, marketP, formP, value, odds: v.odds,
      sample: [stats.home.gamesCount, stats.away.gamesCount],
    });
  }
  return legs;
}

export function choosePair(legs, now = Date.now()) {
  let best = null;
  for (let i = 0; i < legs.length; i++) {
    const a = legs[i];
    for (const b of legs.slice(i + 1)) {
      if (String(a.gameId) === String(b.gameId) || a.competition === b.competition ||
          a.teamIds.some(id => b.teamIds.includes(id)) ||
          Math.min(a.kickoff,b.kickoff) <= now + policy.bufferMs) continue;
      const p = a.p * b.p;
      const consensus = Math.min(a.p, a.marketP) * Math.min(b.p, b.marketP);
      if (consensus < policy.pair) continue;
      const odds = a.odds * b.odds;
      const ev = p * odds - 1;
      // Пары с отрицательным EV доступны только для наблюдения.
      // В каждой группе сначала сравниваем вероятность, затем цену.
      const rank = (ev >= 0 ? 100 : 0) + Math.floor(consensus * 100);
      if (best && (rank < best.rank || (rank === best.rank && ev <= best.ev))) continue;
      best = { legs: [a,b], p, odds, ev, rank };
    }
  }
  return best;
}

export function describePair(pair) {
  if (!pair) return null;
  const { legs, p, odds, ev } = pair;
  const weak = legs[0].p <= legs[1].p ? legs[0] : legs[1];
  const risk = ev < 0
    ? 'По оценке модели, кэф ниже справедливого. Ожидаемая доходность отрицательная.'
    : `Меньший шанс у матча ${weak.match} (${Math.round(weak.p * 100)}%).`;
  return {
    legs, odds: +odds.toFixed(3), fair: +(1 / p).toFixed(3),
    ev: +(ev * 100).toFixed(1), probability: Math.round(p * 100),
    risk, watchOnly: ev < 0, expiresAt: Math.min(...legs.map(l => l.kickoff)) - policy.bufferMs,
  };
}
