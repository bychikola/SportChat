const matchId = value => String(value ?? '');

export async function resolveMatchNotification({ id, feed, readLive, signal, now = Date.now() }) {
  if (!/^\d{1,15}$/.test(matchId(id)) || signal?.aborted) return { view:'cancelled' };
  const expected = matchId(id);
  const known = !feed?.demo && Array.isArray(feed?.matches) ? feed.matches.find(m => matchId(m?.id) === expected) : null;
  const start = Date.parse(known?.startsAt);
  if (known && (!Number.isFinite(start) || start > now)) return { view:'preview', match:known };

  try {
    const live = await readLive({ signal });
    if (signal?.aborted) return { view:'cancelled' };
    if (live?.demo || !Array.isArray(live?.games)) return { view:'unavailable' };
    return live.games.some(m => matchId(m?.id) === expected) ? { view:'live', id:expected } : { view:'missing' };
  } catch {
    return { view: signal?.aborted ? 'cancelled' : 'unavailable' };
  }
}
