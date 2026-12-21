function goalCount(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d{1,2}$/.test(value))) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null;
}

function readScore(home, away) {
  const h = goalCount(home), a = goalCount(away);
  return h === null || a === null ? null : { h, a };
}

// The existing markets (1X2, totals and BTTS) are for regulation time.
// AET/penalties can change the aggregate score: never use it as a 90-minute fallback.
export function settlementFor(key, game) {
  if (!game) return null;
  const stage = String(game.statusName || '').toLowerCase();
  const status = Number(game.status);
  if (/\bpostponed\b|\bdelayed\b|\bsuspended\b|\binterrupted\b/.test(stage)) return null;
  if (/\bcancell?ed\b|\babandoned\b/.test(stage) || status === 14 || status === 15) {
    return { status:'void', score:'—' };
  }
  if (![8, 9, 10].includes(status)) return null;
  const regulation = readScore(game.homeFTResult, game.awayFTResult);
  const score = regulation || (status === 8 ? readScore(game.homeResult, game.awayResult) : null);
  if (!score) return null;
  const { h, a } = score;
  const k = String(key).toLowerCase().replace(',', '.');
  const total = h + a;
  const m = /^(tb|tm)(\d+(?:\.\d+)?)$/.exec(k);
  let yes;
  if (k === '1') yes = h > a;
  else if (k === '2') yes = a > h;
  else if (k === 'x') yes = h === a;
  else if (k === '1x') yes = h >= a;
  else if (k === '12') yes = h !== a;
  else if (k === 'x2') yes = a >= h;
  else if (k === 'btts_yes') yes = h > 0 && a > 0;
  else if (k === 'btts_no') yes = h === 0 || a === 0;
  else if (m) {
    const line = m[2].includes('.') ? Number(m[2]) : Number(m[2]) / 10;
    if (total === line) return { status:'void', score:h + ':' + a };
    yes = m[1] === 'tb' ? total > line : total < line;
  } else return null;
  return { status:yes ? 'won' : 'lost', score:h + ':' + a };
}
