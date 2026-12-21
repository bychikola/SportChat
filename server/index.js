import express from 'express';
import http from 'node:http';
import dns from 'node:dns';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { ROOT, ensureWorkspace } from './store.js';
import { ChatConnection } from './agent.js';
import { couponBus } from './live.js';
import { authUser } from './auth.js';
import { makeRunLimiter, sameOrigin, sameOriginWrites } from './access.js';
import apiRouter from './routes.js';
import { startReadiness } from './health.js';
import { startNotifications } from './notifications.js';

// api.sstats.net отдаёт IPv6 (AAAA), но IPv6-маршрутизация у пользователей часто
// сломана → Node лезет по v6 и падает «fetch failed». v4 работает всегда.
dns.setDefaultResultOrder('ipv4first');

const PORT = Number(process.env.SPORTCHAT_PORT || 3777);
// в Docker контейнер обязан слушать 0.0.0.0; локально по умолчанию — только localhost
const HOST = process.env.HOST || '127.0.0.1';

ensureWorkspace();

const app = express();
app.disable('x-powered-by');
app.use(sameOriginWrites);
app.use(express.json({ limit: '2mb' }));

// лог каждого HTTP-запроса — чтобы docker logs показывал активность;
// только путь без query-строки (там могут быть токены)
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - t0;
    console.log(`${new Date().toISOString()} ${req.method} ${req.path} → ${res.statusCode} (${ms}ms)`);
    if (res.statusCode >= 500) console.error(`[http-5xx] ${req.method} ${req.path} ${res.statusCode}`);
  });
  next();
});

// без кэша статики: иначе браузер держит старый JS/CSS после обновлений
app.use(express.static(path.join(ROOT, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => res.set('Cache-Control', 'no-cache, no-store, must-revalidate'),
}));
const readiness = startReadiness();
app.get('/api/healthz', (_req, res) => res.set('Cache-Control', 'no-store').json({ ok: true }));
app.get('/api/readyz', (_req, res) => {
  const state = readiness.status();
  res.set('Cache-Control', 'no-store').status(state.ready ? 200 : 503).json(state);
});
app.use('/api', startNotifications());
app.use('/api', apiRouter);

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(ROOT, 'public', 'index.html'));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 24 * 1024 });
const reserve = makeRunLimiter();
const socketsByUser = new Map();

server.on('upgrade', async (req, socket, head) => {
  const ignoreError = () => {};
  socket.on('error', ignoreError);
  const deadline = setTimeout(() => socket.destroy(), 5000);
  const reject = status => { if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
  try {
    if (req.url !== '/ws' || !sameOrigin(req, true)) return reject('403 Forbidden');
    const user = await authUser(req, { cookieOnly: true });
    if (!user) return reject('401 Unauthorized');
    if ((socketsByUser.get(user.id) || 0) >= 4 || wss.clients.size >= 200) return reject('429 Too Many Requests');
    if (socket.destroyed) return;
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, user));
  } catch {
    reject('503 Service Unavailable');
  } finally {
    clearTimeout(deadline);
  }
});

couponBus.on('update', ({ predictions }) => {
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(JSON.stringify({ t: 'bet_update', predictions: predictions.filter(p => p.userId === client.userId).map(({ userId, requestId, ...p }) => p) }));
    }
  }
});

wss.on('connection', (ws, req, user) => {
  ws.userId = user.id;
  socketsByUser.set(user.id, (socketsByUser.get(user.id) || 0) + 1);
  const conn = new ChatConnection(ws, { userId: user.id, reserve });
  let checking = false;
  ws.on('message', async raw => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t !== 'chat') return conn.handleMessage(msg);
    if (conn.busy || checking) return conn.send({ t: 'busy' });
    checking = true;
    try {
      const current = await authUser(req, { cookieOnly: true });
      if (ws.readyState !== 1) return;
      if (current?.id !== user.id) return ws.close(1008, 'Session expired');
      conn.handleMessage(msg);
    } catch {
      conn.fail('Вход временно недоступен.');
    } finally {
      checking = false;
    }
  });
  ws.on('close', () => {
    const n = socketsByUser.get(user.id) || 1;
    if (n <= 1) socketsByUser.delete(user.id);
    else socketsByUser.set(user.id, n - 1);
    conn.close();
  });
  ws.on('error', () => ws.terminate());
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
  console.log('');
  console.log('  ⚡ SportChat AI — аналитика спортивных событий');
  console.log(`  ▸ Интерфейс:  http://${shown}:${server.address().port}`);
  console.log(`  ▸ Workspace:  ${path.join(ROOT, 'workspace')}`);
  console.log('');
});
