import { timingSafeEqual } from 'node:crypto';

export function betaSettings(env = process.env) {
  const invite = (env.SPORTCHAT_BETA_INVITE || '').trim();
  const unique = env.SPORTCHAT_BETA_UNIQUE_INVITES === '1';
  const required = unique || env.SPORTCHAT_CLOSED_BETA === '1' || !!invite;
  if (required && !unique && (invite.length < 20 || invite.length > 200)) {
    throw new Error('Closed beta requires a private SPORTCHAT_BETA_INVITE of 20–200 characters.');
  }
  return { required, invite, unique };
}

export function inviteAllowed(provided, expected) {
  if (typeof provided !== 'string' || provided.length > 200) return false;
  const a = Buffer.from(provided.trim());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function makeAuthThrottle(now = Date.now) {
  const attempts = new Map();
  let global = 0;
  let window = -1;
  return (req, res, next) => {
    const current = Math.floor(now() / 600_000);
    if (window !== current) { window = current; global = 0; attempts.clear(); }
    const identity = typeof req.body?.login === 'string' ? req.body.login.trim().toLowerCase().slice(0, 254) : '';
    const addresses = ['ip:' + (req.socket.remoteAddress || 'unknown'), 'login:' + identity];
    const over = global >= 250 || addresses.some((key, index) => (attempts.get(key) || 0) >= (index ? 10 : 120));
    if (over) {
      res.set('Retry-After', String(Math.ceil((600_000 - (now() % 600_000)) / 1000)));
      return res.status(429).json({ error: 'Слишком много попыток. Попробуй позже.' });
    }
    global++;
    for (const key of addresses) attempts.set(key, (attempts.get(key) || 0) + 1);
    next();
  };
}
