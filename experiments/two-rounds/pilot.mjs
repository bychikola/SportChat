/** Decides whether the opt-in pilot should show one confirmed team update. No network or delivery. */
export function pilotUpdate({ participant, match, update, alreadySent = false }) {
  if (participant?.group !== 'B' || participant.optIn !== true || participant.optOut === true ||
      !participant.team || !Array.isArray(match?.teams) || !match.teams.includes(participant.team) ||
      !match.id || ![1, 2].includes(match.round) || alreadySent ||
      update?.verified !== true || update.changed !== true ||
      typeof update.fact !== 'string' || !update.fact.trim() ||
      typeof update.why !== 'string' || !update.why.trim()) return null;

  let source;
  try { source = new URL(update.source); } catch { return null; }
  if (source.protocol !== 'https:' || source.username || source.password) return null;
  return { matchId:match.id, fact:update.fact.trim(), why:update.why.trim(), source:source.href };
}
