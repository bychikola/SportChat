import { authUser, isAdmin } from './auth.js';

export function sameOrigin(req, required = false) {
  const origin = req.headers.origin;
  if (!origin) return !required;
  try {
    const actual = new URL(origin);
    const expected = process.env.SPORTCHAT_ORIGIN;
    return expected
      ? actual.origin === new URL(expected).origin
      : ['https:', 'http:'].includes(actual.protocol) && actual.host === req.headers.host;
  } catch {
    return false;
  }
}

export function sameOriginWrites(req, res, next) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOrigin(req)) {
    return res.status(403).json({ error: 'Запрос с другого сайта запрещён' });
  }
  next();
}

export async function requireUser(req, res, next) {
  try {
    req.user = await authUser(req);
    if (!req.user) return res.status(401).json({ error: 'Войди в профиль' });
    next();
  } catch {
    res.status(503).json({ error: 'Вход временно недоступен' });
  }
}

export function requireAdmin(req, res, next) {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Только для администратора' });
  next();
}

function setting(name, fallback, min, max) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export const limits = Object.freeze({
  maxBudgetUsd: setting('SPORTCHAT_TURN_MAX_USD', 0.25, 0.01, 10),
  maxTurns: Math.floor(setting('SPORTCHAT_TURN_MAX_STEPS', 20, 1, 100)),
  maxConcurrent: Math.floor(setting('SPORTCHAT_CHAT_CONCURRENCY', 4, 1, 50)),
  maxUserDaily: Math.floor(setting('SPORTCHAT_USER_DAILY_RUNS', 12, 1, 500)),
  maxGlobalDaily: Math.floor(setting('SPORTCHAT_GLOBAL_DAILY_RUNS', 200, 1, 5000)),
  timeoutMs: 180_000,
});

export function makeRunLimiter(config = limits, now = Date.now) {
  const active = new Set();
  const used = new Map();
  let day = -1;
  let total = 0;
  return function reserve(userId) {
    const today = Math.floor(now() / 86_400_000);
    if (day !== today) { day = today; total = 0; used.clear(); }
    const mine = used.get(userId) || 0;
    if (active.has(userId) || active.size >= config.maxConcurrent) {
      return { error: 'Агент занят. Попробуй чуть позже.' };
    }
    if (mine >= config.maxUserDaily || total >= config.maxGlobalDaily) {
      return { error: 'Дневной лимит разборов исчерпан.' };
    }
    used.set(userId, mine + 1);
    total++;
    active.add(userId);
    return { release: () => active.delete(userId) };
  };
}
