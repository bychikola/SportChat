/* Аутентификация пользователей: почта или телефон + пароль (scrypt).
 * Сессия браузера хранится в HttpOnly cookie. Для API также поддержан Bearer.
 *
 * Хранилище: Supabase Postgres (server/db.js), если заданы SUPABASE_URL и
 * SUPABASE_SERVICE_ROLE_KEY; иначе — локальные JSON-файлы (data/*.json).
 * Схема БД: supabase/migrations/001_users.sql.
 *
 * ЗАГОТОВКА TELEGRAM (этап 5 основного плана):
 *   1. Бот у @BotFather → токен в data/telegram.json или env TELEGRAM_BOT_TOKEN.
 *   2. POST /auth/telegram: клиент присылает initData из Telegram.WebApp;
 *      сервер проверяет подпись HMAC-SHA256 (secret = HMAC_SHA256(botToken,
 *      'WebAppData')) по документации Telegram, извлекает user{id, name, username}.
 *   3. Найти/создать пользователя provider='telegram' (pass_hash = null) и
 *      выдать сессию через createSession() — профиль/сигналы уже поддерживают.
 * В схеме пользователя поле provider различает способ входа.
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './store.js';
import { promisify } from 'node:util';
import { betaSettings, inviteAllowed, makeAuthThrottle } from './beta-access.js';
import { db, isConfigured } from './db.js';
import { createInviteStore } from './beta-invites.js';

const router = express.Router();
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'auth-sessions.json');
const SESSION_TTL_MS = 30 * 24 * 3600_000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?\d{10,15}$/;

/* ── общие утилиты ─────────────────────────────────────────────── */

const derivePassword = promisify(crypto.scrypt);
const hashPassword = async (password, salt) => (await derivePassword(password, salt, 64)).toString('hex');

function publicUser(u) {
  return {
    id: u.id,
    provider: u.provider,
    login: u.login,
    name: u.name,
    avatarColor: u.avatar_color ?? u.avatarColor ?? 'a',
    createdAt: u.created_at ?? u.createdAt,
    premium: !!u.premium,
    admin: isAdmin(u),
  };
}

/* ── хранилище: Supabase или локальные JSON ───────────────────── */

const useSupabase = isConfigured();

async function findUserByLogin(login) {
  if (useSupabase) {
    const { data, error } = await db().from('users').select('*').eq('login', login).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  }
  const dbJson = readJson(USERS_FILE, { users: [] });
  return dbJson.users.find((u) => u.login === login) || null;
}

async function findUserById(id) {
  if (useSupabase) {
    const { data, error } = await db().from('users').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  }
  const dbJson = readJson(USERS_FILE, { users: [] });
  return dbJson.users.find((u) => u.id === id) || null;
}

async function insertUser({ provider, login, name, passHash, salt }) {
  const avatarColor = ['a', 'b', 'c', 'd'][crypto.randomInt(4)];
  if (useSupabase) {
    const { data, error } = await db()
      .from('users')
      .insert({ provider, login, name, pass_hash: passHash, salt, avatar_color: avatarColor })
      .select('*')
      .single();
    if (error) {
      if (error.code === '23505') throw new Error('Такой ' + (provider === 'email' ? 'email' : 'телефон') + ' уже зарегистрирован');
      throw new Error(error.message);
    }
    return data;
  }
  const dbJson = readJson(USERS_FILE, { users: [] });
  if (dbJson.users.some((u) => u.login === login)) {
    throw new Error('Такой ' + (provider === 'email' ? 'email' : 'телефон') + ' уже зарегистрирован');
  }
  const user = {
    id: crypto.randomUUID(), provider, login, name,
    passHash, salt, avatarColor,
    createdAt: new Date().toISOString(), premium: false,
  };
  dbJson.users.push(user);
  writeJson(USERS_FILE, dbJson);
  return user;
}

async function updateName(userId, name) {
  if (useSupabase) {
    const { data, error } = await db().from('users').update({ name }).eq('id', userId).select('*').single();
    if (error) throw new Error(error.message);
    return data;
  }
  const dbJson = readJson(USERS_FILE, { users: [] });
  const u = dbJson.users.find((x) => x.id === userId);
  if (!u) throw new Error('Пользователь не найден');
  u.name = name;
  writeJson(USERS_FILE, dbJson);
  return u;
}

async function createSession(token, userId) {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  if (useSupabase) {
    const { error } = await db().from('auth_sessions').insert({ token, user_id: userId, expires_at: expiresAt });
    if (error) throw new Error(error.message);
    return;
  }
  const sessions = readJson(SESSIONS_FILE, { sessions: {} });
  sessions.sessions[token] = { userId, expiresAt };
  for (const [t, s] of Object.entries(sessions.sessions)) {
    if (new Date(s.expiresAt).getTime() < Date.now()) delete sessions.sessions[t];
  }
  writeJson(SESSIONS_FILE, sessions);
}

async function deleteSession(token) {
  if (useSupabase) {
    const { error } = await db().from('auth_sessions').delete().eq('token', token);
    if (error) throw new Error(error.message);
    return;
  }
  const sessions = readJson(SESSIONS_FILE, { sessions: {} });
  delete sessions.sessions[token];
  writeJson(SESSIONS_FILE, sessions);
}

async function userByToken(token) {
  if (!token) return null;
  let userId;
  if (useSupabase) {
    const { data, error } = await db().from('auth_sessions').select('user_id, expires_at').eq('token', token).maybeSingle();
    if (error || !data) return null;
    if (new Date(data.expires_at).getTime() < Date.now()) return null;
    userId = data.user_id;
  } else {
    const sessions = readJson(SESSIONS_FILE, { sessions: {} });
    const s = sessions.sessions[token];
    if (!s || new Date(s.expiresAt).getTime() < Date.now()) return null;
    userId = s.userId;
  }
  return (await findUserById(userId)) || null;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

/* ── middleware ───────────────────────────────────────────────── */

const SESSION_COOKIE = 'sportchat_session';
const adminIds = new Set((process.env.SPORTCHAT_ADMIN_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean));
export const isAdmin = user => !!user && adminIds.has(user.id);

function sessionToken(req, cookieOnly = false) {
  const header = req.headers.authorization || '';
  if (!cookieOnly && header.startsWith('Bearer ')) {
    const token = header.slice(7);
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  const cookie = (req.headers.cookie || '').split(';').map(s => s.trim())
    .find(s => s.startsWith(SESSION_COOKIE + '='));
  const token = cookie?.slice(SESSION_COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(token || '') ? token : null;
}

function cookieOptions(req) {
  return { httpOnly: true, sameSite: 'strict', path: '/',
    secure: process.env.SPORTCHAT_SECURE_COOKIES === '1' || !!req.secure ||
      req.headers['x-forwarded-proto'] === 'https' };
}

export async function authUser(req, { cookieOnly = false } = {}) {
  return userByToken(sessionToken(req, cookieOnly));
}

function replySession(req, res, token, user) {
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(req), maxAge: SESSION_TTL_MS });
  res.set('Cache-Control', 'no-store').json({ ok: true, user: publicUser(user) });
}

function normalizeLogin(type, login) {
  const v = String(login || '').trim();
  return type === 'phone' ? (v.startsWith('+') ? v : `+${v}`) : v.toLowerCase();
}

/* ── руты ─────────────────────────────────────────────────────── */

/** Регистрация: { type: 'email'|'phone', login, password, name? } */
export const beta = betaSettings();
export const betaInvites = createInviteStore(path.join(DATA_DIR, 'beta-invites.json'));
const inviteError = 'Приглашение недействительно, уже использовано или просрочено. Попроси новую ссылку.';

const throttleAuth = makeAuthThrottle();
router.get('/registration', (_req, res) => res.set('Cache-Control', 'no-store').json({
  inviteRequired:beta.required, ...(beta.unique ? { uniqueInvites:true } : {}),
}));
router.post('/invitation/check', throttleAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!beta.unique || !betaInvites.check(req.body?.invite)) return res.status(403).json({ error:inviteError });
  return res.json({ valid:true });
});

router.post('/register', throttleAuth, async (req, res) => {
  try {
    if (beta.required && !(beta.unique ? betaInvites.check(req.body?.invite) : inviteAllowed(req.body?.invite, beta.invite))) {
      return res.status(403).json({ error:beta.unique ? inviteError : 'Для регистрации в закрытой бете нужен действующий код приглашения.' });
    }
    const type = req.body?.type === 'phone' ? 'phone' : 'email';
    const login = normalizeLogin(type, req.body?.login);
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim().slice(0, 40) || login.split('@')[0] || login;

    if (type === 'email' && !EMAIL_RE.test(login)) return res.status(400).json({ error: 'Некорректный email' });
    if (type === 'phone' && !PHONE_RE.test(login)) return res.status(400).json({ error: 'Некорректный телефон (10–15 цифр, можно с +)' });
    if (login.length > 254 || password.length > 256) return res.status(400).json({ error: 'Логин или пароль слишком длинный' });
    if (password.length < 6) return res.status(400).json({ error: 'Пароль — минимум 6 символов' });

    if (await findUserByLogin(login)) {
      return res.status(409).json({ error: 'Такой ' + (type === 'email' ? 'email' : 'телефон') + ' уже зарегистрирован' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const passHash = await hashPassword(password, salt);
    const claim = beta.unique ? betaInvites.reserve(req.body?.invite) : null;
    if (beta.unique && !claim) return res.status(403).json({ error:inviteError });
    const user = await insertUser({ provider: type, login, name, passHash, salt });
    // If creating the account returns an ambiguous error, leave the link spent/reserved
    // rather than authorizing another sign-up with it.
    if (claim) betaInvites.consume(claim, user.id);
    const token = crypto.randomBytes(32).toString('hex');
    await createSession(token, user.id);
    replySession(req, res, token, user);
  } catch (e) {
    if (e.message.includes('уже зарегистрирован')) return res.status(409).json({ error:e.message });
    res.status(500).json({ error:'Не удалось создать аккаунт. Если ошибка повторится, попроси новую ссылку у организатора.' });
  }
});

/** Вход: { login, password } — тип определяется автоматически */
router.post('/login', throttleAuth, async (req, res) => {
  try {
    const raw = String(req.body?.login || '').trim();
    const login = raw.includes('@') ? raw.toLowerCase() : (raw.startsWith('+') ? raw : `+${raw}`).replace(/^\+\+/, '+');
    const password = String(req.body?.password || '');
    const denied = () => res.status(401).json({ error: 'Неверный логин или пароль' });
    if (login.length > 254 || password.length > 256) return denied();
    const user = await findUserByLogin(login) || (raw.toLowerCase() !== login ? await findUserByLogin(raw.toLowerCase()) : null);
    const hash = Buffer.from(await hashPassword(password, user?.salt ?? 'sportchat-fallback-salt'));
    const expected = Buffer.from(user?.pass_hash ?? user?.passHash ?? '');
    if (expected.length !== hash.length || !crypto.timingSafeEqual(hash, expected)) return denied();
    const token = crypto.randomBytes(32).toString('hex');
    await createSession(token, user.id);
    replySession(req, res, token, user);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Выход */
router.post('/logout', async (req, res) => {
  try {
    const tokens = new Set([sessionToken(req), sessionToken(req, true)]);
    for (const token of tokens) if (token) await deleteSession(token);
    res.clearCookie(SESSION_COOKIE, cookieOptions(req));
    res.json({ ok: true });
  } catch {
    res.status(503).json({ error: 'Не удалось закрыть сессию. Повтори попытку.' });
  }
});

/** Текущий пользователь */
router.get('/me', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Не авторизован' });
    res.set('Cache-Control', 'no-store').json({ ok: true, user: publicUser(user) });
  } catch {
    res.status(503).json({ error: 'Вход временно недоступен' });
  }
});

/** Смена имени */
router.patch('/me', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Не авторизован' });
    const name = String(req.body?.name || '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: 'Имя не может быть пустым' });
    const updated = await updateName(user.id, name);
    res.json({ ok: true, user: publicUser(updated) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ЗАГОТОВКА TELEGRAM — см. инструкцию в шапке файла.
router.post('/telegram', async (req, res) => {
  // 1) проверить подпись initData по токену бота
  // 2) найти/создать пользователя provider='telegram'
  // 3) issueSession → { token, user }
});
*/
router.post('/telegram', (req, res) => res.status(501).json({ error: 'Вход через Telegram пока не подключён — см. инструкцию в server/auth.js' }));

export default router;
