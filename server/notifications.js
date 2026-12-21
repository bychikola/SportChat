import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { requireUser, requireAdmin } from './access.js';
import { DATA_DIR } from './store.js';
import { getFeed } from './feed.js';
import { pilotAccess, readPilotPrefs } from './pilot-settings.js';
import { pilotTelegramText, verifiedPilotNotice } from './pilot-telegram.js';
import { DAILY_ALERTS, alertDay, selectAlerts } from './alert-selection.js';

const MIN = 60_000;
const DM = /^\d{1,16}$/;
const POINT = '/api/telegram/webhook';
const defaults = { signal: false, forecast: false, telegram: false };
const cleanLabel = s => typeof s === 'string' && /^[a-zA-Z0-9_]{3,48}$/.test(s) ? '@' + s : '';
const digest = s => createHash('sha256').update(s).digest('hex');
const isActive = u => u.prefs.signal || u.prefs.forecast;

export function telegramConfig(env = process.env) {
  const token = env.SPORTCHAT_TELEGRAM_BOT_TOKEN || '';
  const username = (env.SPORTCHAT_TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
  const secret = env.SPORTCHAT_TELEGRAM_WEBHOOK_SECRET || '';
  let origin;
  try { origin = new URL(env.SPORTCHAT_ORIGIN); } catch { return null; }
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' ||
      !/^\d{1,20}:[A-Za-z0-9_-]{20,100}$/.test(token) || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username) ||
      !/^[A-Za-z0-9_-]{24,128}$/.test(secret)) return null;
  return { token, username, secret, origin: origin.origin };
}

function checkSecret(incoming, expected) {
  return typeof incoming === 'string' && incoming.length <= 128 &&
    timingSafeEqual(Buffer.from(digest(incoming), 'hex'), Buffer.from(digest(expected), 'hex'));
}
export function eventLink(item) { return '/?match=' + item.matchId + '&date=' + item.date; }
export function telegramMessage(item, origin) {
  const f = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
  return {
    text: [
      item.kind === 'signal' ? '⚡ Сигнал · цена выше оценки модели' : '📊 Прогноз · повышенная уверенность',
      '', item.match, [item.league, f.format(item.starts) + ' МСК'].filter(Boolean).join(' · '),
      item.pick + ' · коэф. ' + item.odds.toFixed(2),
      'Вероятность по модели: ' + item.p + '% · уверенность: ' + item.confidence + '/100',
      ...(item.kind === 'signal' ? ['Расчётное преимущество: +' + item.value + '%'] : []),
      '', 'Оценка модели, не гарантия результата.',
    ].join('\n'),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: 'Открыть матч', url: origin + eventLink(item) }]] },
  };
}

export function makeNotifications({
  file, tg = null, now = Date.now, source = getFeed, fetcher = fetch, pilot = null,
} = {}) {
  let db;
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') throw new Error('Notifications store could not be read');
    db = { users: {} };
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function user(id, create = true) {
    if (Object.hasOwn(db.users, id)) return db.users[id];
    if (!create) return null;
    const u = { prefs: { ...defaults }, entries: [], telegram: null, request: null, testAt: null };
    // User IDs originate at authentication, not in event or webhook payloads.
    Object.defineProperty(db.users, id, { value: u, enumerable: true, configurable: true, writable: true });
    return u;
  }
  function publicState(id) {
    const u = user(id, false);
    return {
      prefs: u?.prefs || defaults,
      telegram: { available: !!tg, connected: !!u?.telegram, label: u?.telegram?.label || '',
        pending: !!(u?.request && u.request.expires > now()), status: u?.telegram?.status || null },
      items: (u?.entries || []).filter(e => now() - e.created < 30 * 24 * 60 * MIN).map(({ kind, id, read, p, value, confidence, starts, match, league, pick, odds, ...item }) =>
        ({ kind, id, read, p, value, confidence, starts, match, league, pick, odds, href: eventLink(item) })),
    };
  }
  function unlink(u) {
    u.telegram = null; u.request = null; u.prefs.telegram = false;
    for (const e of u.entries) if (e.delivery?.state === 'pending') e.delivery.state = 'cancelled';
    for (const e of u.pilotEntries || []) {
      if (e.delivery.state === 'pending') e.delivery.state = 'cancelled';
      if (e.delivery.reply === 'pending') e.delivery.reply = 'cancelled';
    }
  }
  function prefs(id, input) {
    const u = user(id);
    u.prefs = {
      signal: input?.signal === true, forecast: input?.forecast === true,
      telegram: !!tg && !!u.telegram && input?.telegram === true,
    };
    for (const e of u.entries) {
      if (e.delivery?.state === 'pending' && (!u.prefs.telegram || !u.prefs[e.kind])) e.delivery.state = 'cancelled';
    }
    save();
    return publicState(id);
  }
  function mark(id, ids) {
    const u = user(id, false);
    if (!u || !Array.isArray(ids)) return;
    const selected = new Set(ids.slice(0, 100));
    let changed = false;
    for (const e of u.entries) if (selected.has(e.id) && !e.read) { e.read = true; changed = true; }
    if (changed) save();
  }
  function pair(id) {
    if (!tg) return { error: 'Telegram ещё не настроен на сервере.', status: 503 };
    const u = user(id);
    if (u.telegram) return { error: 'Сначала отключи текущий Telegram.', status: 409 };
    if (u.request && now() - u.request.created < MIN / 3) return { error: 'Подожди 20 секунд перед новой ссылкой.', status: 429 };
    const key = randomBytes(24).toString('base64url');
    u.request = { hash: digest(key), created: now(), expires: now() + 10 * MIN };
    save();
    return { link: 'https://t.me/' + tg.username + '?start=' + key };
  }
  function acceptUpdate(message) {
    const id = String(message?.chat?.id || '');
    if (message?.chat?.type !== 'private' || !DM.test(id) || String(message.from?.id) !== id || message.from?.is_bot ||
        typeof message.text !== 'string' || message.text.length > 150) return;
    const start = /^\/start ([A-Za-z0-9_-]{32})$/.exec(message.text);
    if (start) {
      const match = Object.values(db.users).find(u => u.request?.expires > now() && u.request.hash === digest(start[1]));
      if (!match || match.telegram || Object.values(db.users).some(u => u.telegram?.id === id)) return;
      match.request = null;
      match.telegram = { id, label: cleanLabel(message.from.username), status: null, connection: randomUUID() };
      match.prefs.telegram = false;
      save();
    } else if (message.text === '/stop') {
      const match = Object.values(db.users).find(u => u.telegram?.id === id);
      if (match) { unlink(match); save(); }
    } else if (pilot && /^почему[?!. ]*$/iu.test(message.text.trim())) {
      const match = Object.entries(db.users).find(([, u]) => u.telegram?.id === id);
      if (!match) return;
      const [owner, u] = match;
      const messageId = message.reply_to_message?.message_id;
      if (!Number.isSafeInteger(messageId) || !Number.isSafeInteger(message.message_id)) return;
      const entry = u.pilotEntries?.find(it => it.delivery.messageId === messageId &&
        it.delivery.connection === u.telegram.connection && it.starts + 48 * 60 * MIN > now());
      if (!entry || entry.delivery.reply || !pilotEligible(owner, u, entry)) return;
      entry.delivery.reply = 'pending';
      entry.delivery.replyAt = now();
      entry.delivery.replyTo = message.message_id;
      save();
    }
  }
  function pilotEligible(owner, u, entry) {
    if (!tg || !u.telegram || !pilot) return false;
    const prefs = pilot.get(owner);
    return prefs?.telegram === true && prefs.team === entry.team &&
      entry.delivery.connection === u.telegram.connection;
  }
  function appendPilot(input) {
    if (!pilot || !tg) return { error:'Telegram для пилота выключен.', status:503 };
    const item = verifiedPilotNotice(input, now());
    if (!item) return { error:'Нужны подтверждённое изменение, официальный источник и матч пилота перед стартом.', status:400 };
    let queued = 0;
    for (const [owner,u] of Object.entries(db.users)) {
      if (!u.telegram) continue;
      const prefs = pilot.get(owner);
      if (prefs?.team !== item.team || prefs.telegram !== true) continue;
      u.pilotEntries = (u.pilotEntries || []).filter(it => it.starts + 48 * 60 * MIN > now());
      if (u.pilotEntries.some(it => it.matchId === item.matchId) || u.pilotEntries.length >= 8) continue;
      u.pilotEntries.push({ ...item, delivery:{ state:'pending', tryAt:now(), attempts:0, connection:u.telegram.connection } });
      queued++;
    }
    if (queued) save();
    return { queued };
  }
  function append(candidates) {
    const t = now(), day = alertDay(t);
    let changed = false;
    for (const u of Object.values(db.users)) {
      const before = u.entries.length;
      u.entries = u.entries.filter(e => t - e.created < 30 * 24 * 60 * MIN).slice(0, 90);
      if (u.entries.length !== before) changed = true;
      if (!isActive(u)) continue;
      const used = new Set(u.entries.map(e => e.matchId));
      let slots = DAILY_ALERTS - u.entries.filter(e => e.day === day).length;
      for (const item of candidates) {
        if (slots <= 0) break;
        if (!u.prefs[item.kind] || used.has(item.matchId) || item.starts - t < 5 * MIN) continue;
        used.add(item.matchId);
        slots--;
        const delivery = tg && u.telegram && u.prefs.telegram ? { state:'pending', tryAt:t, attempts:0, connection:u.telegram.connection } : null;
        u.entries.unshift({ ...item, id: randomUUID(), day, created:t, read:false, delivery });
        changed = true;
      }
      u.entries = u.entries.slice(0, 90);
    }
    if (changed) save();
  }
  async function send(id, data) {
    try {
      const r = await fetcher('https://api.telegram.org/bot' + tg.token + '/sendMessage', {
        method:'POST', headers:{ 'Content-Type':'application/json' }, redirect:'error',
        signal: AbortSignal.timeout(7000), body: JSON.stringify({ chat_id:id, ...data }),
      });
      const reply = await r.json().catch(() => null);
      if (r.ok && reply?.ok === true) return { state:'sent', messageId:reply.result?.message_id };
      if (r.status === 429 && reply) {
        const sec = Number(reply.parameters?.retry_after);
        return { state:'rate-limit', delay: Math.max(30, Math.min(300, Number.isFinite(sec) ? sec : 60)) * 1000 };
      }
      return { state: r.status === 403 ? 'blocked' : 'failed' };
    } catch { return { state:'failed' }; }
  }
  let sending = false, botAvailableAt = 0;
  async function drain() {
    if (!tg || sending || botAvailableAt > now()) return;
    sending = true;
    try {
      let count = 0;
      for (const [owner, u] of Object.entries(db.users)) {
        for (const entry of u.pilotEntries || []) {
          const d = entry.delivery;
          const followUp = d.state === 'sent' && d.reply === 'pending';
          if (!followUp && (d.state !== 'pending' || d.tryAt > now())) continue;
          if (!pilotEligible(owner, u, entry) ||
              (followUp ? (!Number.isSafeInteger(d.replyTo) || d.replyAt + 5 * MIN < now()) : entry.starts - now() < MIN)) {
            if (followUp) d.reply = 'cancelled'; else d.state = 'cancelled';
            save();
            continue;
          }
          if (count++ >= 8) return;
          const link = u.telegram;
          if (followUp) d.reply = 'attempted'; else { d.state = 'attempted'; d.attempts++; }
          save();
          const message = pilotTelegramText(entry, tg.origin, followUp);
          if (followUp) message.reply_parameters = { message_id:d.replyTo, allow_sending_without_reply:false };
          const out = await send(link.id, message);
          if (followUp) d.reply = out.state;
          else if (out.state === 'rate-limit' && d.attempts < 3) { d.state = 'pending'; d.tryAt = now() + out.delay; }
          else {
            d.state = out.state;
            if (out.state === 'sent' && Number.isSafeInteger(out.messageId)) d.messageId = out.messageId;
          }
          save();
          if (out.state === 'rate-limit') { botAvailableAt = now() + out.delay; return; }
        }
      }
      for (const u of Object.values(db.users)) {
        for (const entry of [...u.entries].reverse()) {
          const d = entry.delivery;
          if (!d || d.state !== 'pending' || d.tryAt > now()) continue;
          if (!u.prefs.telegram || !u.prefs[entry.kind] || d.connection !== u.telegram?.connection || entry.starts - now() < 5 * MIN) {
            d.state = 'cancelled'; save(); continue;
          }
          if (count++ >= 8) return;
          const link = u.telegram;
          d.state = 'attempted'; d.attempts++;
          save(); // If the process dies after sending, do not send a duplicate.
          const out = await send(link.id, telegramMessage(entry, tg.origin));
          if (out.state === 'rate-limit' && d.attempts < 3) {
            d.state = 'pending'; d.tryAt = now() + out.delay;
          } else d.state = out.state;
          if (u.telegram === link) {
            link.status = d.state === 'sent' ? null : d.state;
            if (d.state === 'blocked') u.prefs.telegram = false;
          }
          save();
          if (out.state === 'rate-limit') { botAvailableAt = now() + out.delay; return; }
        }
      }
    } finally { sending = false; }
  }
  async function test(id) {
    const u = user(id, false);
    if (!tg || !u?.telegram) return { status: 409, error:'Сначала подключи Telegram.' };
    if (u.testAt && now() - u.testAt < MIN) return { status:429, error:'Тест можно отправлять раз в минуту.' };
    const link = u.telegram;
    u.testAt = now(); save();
    const out = await send(link.id, {
      text:'🔔 Тестовое уведомление Спортчата\nTelegram подключён. Включи нужные виды оповещений в Спортчате.',
      link_preview_options:{ is_disabled:true },
    });
    if (u.telegram === link) { link.status = out.state === 'sent' ? null : out.state; save(); }
    return out.state === 'sent' ? { ok:true } : { status:502, error:'Telegram не подтвердил доставку. Проверь, что бот не заблокирован.' };
  }
  let scanning = false;
  async function scan() {
    if (scanning || !Object.values(db.users).some(isActive)) return;
    scanning = true;
    try {
      const date = alertDay(now());
      const payload = await source(date, { demo:false });
      if (payload) append(selectAlerts(payload, now()));
    } finally { scanning = false; }
  }
  return {
    publicState, prefs, mark, pair, acceptUpdate, append, appendPilot, drain, test, scan,
    disconnect(id) { const u = user(id,false); if (u) { unlink(u); save(); } },
  };
}

export function notificationRoutes({ service, tg }) {
  const router = express.Router();
  router.post('/telegram/webhook', (req, res) => {
    if (!tg) return res.sendStatus(404);
    if (!checkSecret(req.get('X-Telegram-Bot-Api-Secret-Token'), tg.secret)) return res.sendStatus(403);
    service.acceptUpdate(req.body?.message);
    return res.sendStatus(200);
  });
  router.post('/pilot/update', requireUser, requireAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const result = service.appendPilot(req.body);
    return result.error ? res.status(result.status).json({ error:result.error }) : res.json(result);
  });
  const mine = express.Router();
  mine.use(requireUser, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  mine.get('/', (req, res) => res.json(service.publicState(req.user.id)));
  mine.put('/preferences', (req, res) => res.json(service.prefs(req.user.id, req.body)));
  mine.post('/read', (req, res) => { service.mark(req.user.id, req.body?.ids); res.json({ ok:true }); });
  const reply = (res, result) => result.error ? res.status(result.status).json({ error:result.error }) : res.json(result);
  mine.post('/telegram/pair', (req, res) => reply(res, service.pair(req.user.id)));
  mine.delete('/telegram', (req, res) => { service.disconnect(req.user.id); res.json(service.publicState(req.user.id)); });
  mine.post('/telegram/test', (req, res, next) => service.test(req.user.id).then(result => reply(res, result), next));
  router.use('/notifications', mine);
  return router;
}

export function startNotifications(env = process.env) {
  const tg = telegramConfig(env);
  const groups = pilotAccess(env);
  const pilot = tg && env.SPORTCHAT_PILOT_TELEGRAM === '1' ? {
    get:id => groups.get(id.toLowerCase()) === 'B' ? readPilotPrefs(DATA_DIR, id) : null,
  } : null;
  const service = makeNotifications({ file:path.join(DATA_DIR, 'notifications.json'), tg, pilot });
  const router = notificationRoutes({ service, tg });
  if (env.SPORTCHAT_ALERTS_WORKER !== '0') {
    const launch = () => service.scan().catch(() => console.error('[notifications] scan failed'));
    setTimeout(launch, 10_000).unref();
    setInterval(launch, 15 * MIN).unref();
  }
  if (tg) setInterval(() => service.drain().catch(() => console.error('[notifications] delivery failed')), 15_000).unref();
  return router;
}
export { POINT as telegramWebhookPath };
