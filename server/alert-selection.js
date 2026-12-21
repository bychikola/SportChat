const dateFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });
export const alertDay = (t = Date.now()) => dateFmt.format(t);
export const DAILY_ALERTS = 3;

const text = (s, n) => typeof s === 'string' ? s.replace(/[\s\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, n) : '';
export function selectAlerts(feed, now = Date.now()) {
  const built = Date.parse(feed?.generatedAt);
  if (!feed || feed.demo || feed.status !== 'OK' || !Number.isFinite(built) || now - built > 5 * 60_000 || built > now + 60_000) return [];
  const all = [];
  for (const m of Array.isArray(feed.matches) ? feed.matches : []) {
    const id = String(m.id || '');
    const starts = Date.parse(m.startsAt);
    const home = text(m.home, 65), away = text(m.away, 65);
    if (!/^\d{1,15}$/.test(id) || !home || !away || !Number.isFinite(starts) ||
        starts - now < 5 * 60_000 || starts - now > 24 * 3600_000 ||
        (m.formGames?.home ?? 0) < 5 || (m.formGames?.away ?? 0) < 5) continue;
    const base = { matchId: id, date: alertDay(starts), starts, match: home + ' — ' + away, league: text(m.league, 80) };
    const b = m.bestValue;
    if (b && b.p >= 50 && b.p <= 100 && b.confidence >= 60 && b.confidence <= 100 && b.value >= 5 && b.value <= 20 && b.odds >= 1.30 && b.odds <= 2.50 && text(b.name, 100)) {
      all.push({ ...base, kind: 'signal', pick: text(b.name, 100), odds: b.odds, p: b.p, value: b.value, confidence: b.confidence });
    }
    if (m.pMarket >= 65 && m.pMarket <= 100 && m.confidence >= 68 && m.confidence <= 100 && m.value >= -3 && m.value <= 20 && m.odds >= 1.20 && m.odds <= 2.10 && text(m.market, 100)) {
      all.push({ ...base, kind: 'forecast', pick: text(m.market, 100), odds: m.odds, p: m.pMarket, value: m.value, confidence: m.confidence });
    }
  }
  return all.sort((a, b) => Number(b.kind === 'signal') - Number(a.kind === 'signal') ||
    (b.kind === 'signal' ? b.value - a.value : b.confidence - a.confidence) || a.starts - b.starts);
}
