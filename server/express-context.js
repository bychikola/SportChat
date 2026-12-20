import { choosePair, describePair, policy } from './express-picks.js';

const cache = new Map();
async function cached(key, ttl, fn) {
  const prior = cache.get(key);
  if (prior?.until > Date.now()) return prior.value;
  const entry = { until: Date.now() + ttl, value: fn() };
  cache.set(key, entry);
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  try { return await entry.value; }
  catch (e) { cache.delete(key); throw e; }
}

const normalize = s => String(s).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^\p{L}\d]+/gu,' ').trim();
const club = s => normalize(s).split(' ').filter(x => !/^(fc|cf|sc|afc|ac)$/.test(x)).join(' ');
function decode(s) {
  const entities = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", '#39':"'" };
  return s.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&(amp|lt|gt|quot|apos|#39);/g, (_,k) => entities[k]).trim();
}

export function parseNews(xml, leg, now = Date.now()) {
  const names = [club(leg.home), club(leg.away)];
  const items = [];
  if (names.some(x => !x)) return items;
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = key => decode(item.match(new RegExp('<'+key+'(?: [^>]*)?>([\\s\\S]*?)</'+key+'>'))?.[1] || '');
    const time = Date.parse(field('pubDate'));
    const url = field('link');
    if (!Number.isFinite(time) || time > now || now - time > 3 * 86400000 ||
        !/^https:\/\/news\.google\.com\/(?:rss\/)?articles\/[\w-]+(?:\?[^\s"<>]*)?$/.test(url)) continue;
    const source = field('source');
    const headline = field('title');
    const title = source && headline.endsWith(' - '+source) ? headline.slice(0,-source.length-3) : headline;
    const text = ' '+normalize(title)+' ';
    if (!names.every(x => text.includes(' '+x+' ')) ||
        /\b(betting|odds|bookmaker|picks|parlay|casino|free bets|highlights|final score|live scores?|livescore\d*|watch|stream|streaming|live coverage|tv channel|live updates|match result|en vivo|en directo|ao vivo|where to follow|tv guide|live stream)\b/.test(text) ||
        (/\b(u\d{2}|women|youth|reserves)\b/.test(text) && !/\b(u\d{2}|women|youth|reserves|w)\b/.test(names.join(' ')))) continue;
    if (items.some(x => x.url === url || normalize(x.title) === text.trim())) continue;
    items.push({ title:title.slice(0,240), url, source:source.slice(0,80), time });
  }
  const relevance = a => /\b(injur\w*|absen\w*|out|miss\w*|suspension|lineups?|line-ups?|team news|without|postponed|cancelled|called off)\b/i.test(a.title)
    ? 2 : /\b(preview|analysis|predictions?)\b/i.test(a.title) ? 1 : 0;
  return items.sort((a,b) => relevance(b) - relevance(a) || b.time - a.time);
}

export async function fetchNews(leg) {
  const q = [club(leg.home),club(leg.away),'when:3d'].join(' ');
  return cached('news:'+q, 15*60000, async () => {
    const params = new URLSearchParams({ q, hl:'en-US', gl:'US', ceid:'US:en' });
    const res = await fetch('https://news.google.com/rss/search?'+params, {signal:AbortSignal.timeout(3000)});
    if (!res.ok) throw new Error('News unavailable');
    const xml = await res.text();
    if (!xml.includes('<rss') || xml.length > 2000000) throw new Error('Invalid RSS');
    return parseNews(xml,leg);
  });
}

export async function checkMatch(leg, get, news = fetchNews) {
  const [detail, injury, articles] = await Promise.all([
    get('/Games/'+leg.gameId, {}).catch(() => null),
    cached('inj:'+leg.gameId, 5*60000, () => get('/Games/injuries', {gameId:leg.gameId})).catch(() => null),
    news(leg).catch(() => null),
  ]);
  const data = detail?.data ?? detail;
  const game = data?.game;
  if (game && (Number(game.status) !== 2 || Date.parse(game.date) !== leg.kickoff)) return { veto:'schedule' };
  const rows = injury?.data ?? injury;
  const players = Array.isArray(data?.lineupPlayers) ? data.lineupPlayers : [];
  const teams = leg.teamIds.map(teamId => {
    const starters = new Set(players.filter(x => x?.startXI && String(x.teamId) === teamId)
      .map(x => x.playerId || x.playerName).filter(Boolean));
    const missing = new Map();
    if (Array.isArray(rows)) for (const x of rows) {
      if (String(x?.teamId) !== teamId || (x.gameId && String(x.gameId) !== String(leg.gameId))) continue;
      const id = x.player?.id || x.player?.name;
      if (id) missing.set(id, x.player.name || 'Игрок без имени');
    }
    return { lineup:starters.size >= 11, missing:[...missing.values()] };
  });
  const ready = teams.every(t => t.lineup);
  if (!ready && teams.some(t => t.missing.length >= 4)) return { veto:'absences' };
  if (articles?.some(x => /\b(?:postponed|cancelled|called off)\b/i.test(x.title))) return { veto:'schedule' };
  return { teams, ready, verified:!!game, injuriesAvailable:Array.isArray(rows),
    articles:articles?.slice(0,2) ?? null, checkedAt:Date.now() };
}

export async function reviewPairs(legs, check) {
  const results = new Map();
  const review = { candidates:new Set(legs.map(l => l.gameId)).size, excluded:0,
    leg:policy.leg*100, pair:policy.pair*100, games:policy.games };
  // Ограничиваем число внешних запросов даже в насыщенные игровые дни.
  for (let i=0; i<3; i++) {
    const pair = choosePair(legs.filter(l => !results.get(l.gameId)?.veto));
    if (!pair) break;
    await Promise.all(pair.legs.map(async leg => {
      if (!results.has(leg.gameId)) results.set(leg.gameId, await check(leg));
    }));
    review.excluded = [...results.values()].filter(r => r.veto).length;
    if (pair.legs.some(l => results.get(l.gameId).veto)) continue;
    const express = describePair(pair);
    if (express.expiresAt <= Date.now()) continue;
    express.legs = pair.legs.map(l => ({ ...l, context:results.get(l.gameId) }));
    if (express.legs.some(l => !l.context.verified || !l.context.injuriesAvailable)) {
      express.watchOnly = true;
      express.risk += ' Часть данных SStats недоступна.';
    }
    if (express.legs.some(l => !l.context.ready && l.kickoff - Date.now() <= 3600000)) {
      express.watchOnly = true;
      express.risk += ' До игры меньше часа, составы подтверждены не полностью.';
    }
    return { express, expressReview:review };
  }
  return { express:null, expressReview:review };
}
