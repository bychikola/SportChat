import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { makeRunLimiter } from './access.js';

test('chat slots and daily usage enforce per-user and global limits', () => {
  let now = 0;
  const reserve = makeRunLimiter({ maxConcurrent: 1, maxUserDaily: 1, maxGlobalDaily: 2 }, () => now);
  const a = reserve('A');
  assert.ok(a.release);
  assert.ok(reserve('A').error);
  assert.ok(reserve('B').error);
  a.release();
  assert.ok(reserve('A').error);
  const b = reserve('B');
  b.release();
  assert.ok(reserve('C').error);
  now = 86_400_000;
  assert.ok(reserve('A').release);
});

test('API and WebSocket enforce account and history ownership', { timeout: 20_000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'sportchat-access-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    env: { PATH: process.env.PATH, HOME: temp, USERPROFILE: temp, SPORTCHAT_PORT: '0', HOST: '127.0.0.1',
      SPORTCHAT_DATA_DIR: temp, SPORTCHAT_WORKSPACE_DIR: path.join(temp, 'workspace') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const errors = [];
  child.stderr.on('data', chunk => errors.push(String(chunk)));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await fs.rm(temp, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server did not start: ' + errors.join(''))), 6000);
    child.once('error', e => { clearTimeout(timeout); reject(e); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error('Server exited: ' + code + ' ' + errors.join(''))); });
    let text = '';
    child.stdout.on('data', chunk => {
      text += chunk;
      const match = text.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
  });
  const call = (url, { method = 'GET', body, cookie } = {}) => fetch(base + url, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const register = async name => {
    const response = await call('/api/auth/register', { method: 'POST', body: { login: name + '@example.test', password: 'testing-123' } });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    return { cookie: cookie.split(';')[0], user: (await response.json()).user };
  };
  assert.equal((await call('/api/sessions')).status, 401);
  assert.equal((await call('/api/healthz')).status, 200);
  assert.equal((await call('/api/readyz')).status, 503);
  const a = await register('alice');
  const b = await register('bob');
  assert.equal((await call('/api/config/settings', { cookie: a.cookie })).status, 403);
  const sessionId = '12345678-4321-4321-9321-123456789abc';
  await fs.writeFile(path.join(temp, 'sessions.json'), JSON.stringify([
    { id: sessionId, userId: a.user.id, title: 'Private' },
    { id: 'abcdef00-4321-4321-9321-123456789abc', title: 'Old unowned history' },
  ]));
  const ownerProjects = path.join(temp, 'agent-users', a.user.id, 'projects',
    path.join(temp, 'workspace').replace(/[^A-Za-z0-9]/g, '-'));
  await fs.mkdir(ownerProjects, { recursive: true });
  await fs.writeFile(path.join(ownerProjects, sessionId + '.jsonl'), JSON.stringify({ type: 'user', message: { content: 'Owner message' } }));
  assert.deepEqual((await (await call('/api/sessions', { cookie: a.cookie })).json()).map(x => x.id), [sessionId]);
  assert.deepEqual(await (await call('/api/sessions', { cookie: b.cookie })).json(), []);
  assert.equal((await call('/api/sessions/' + sessionId + '/transcript', { cookie: a.cookie })).status, 200);
  for (const [suffix, method] of [['/transcript', 'GET'], ['', 'DELETE']]) {
    assert.equal((await call('/api/sessions/' + sessionId + suffix, { cookie: b.cookie, method })).status, 404);
  }

  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: base, headers: { Cookie: b.cookie } });
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const denied = once(ws, 'message');
  ws.send(JSON.stringify({ t: 'chat', text: 'Continue my chat', sessionId }));
  const [msg] = await denied;
  assert.equal(JSON.parse(msg).message, 'Сессия не найдена.');
  const closed = once(ws, 'close');
  ws.close();
  await closed;

  assert.equal((await call('/api/sessions/' + sessionId, { method: 'DELETE', cookie: a.cookie })).status, 200);
  assert.equal((await call('/api/sessions/' + sessionId + '/transcript', { cookie: a.cookie })).status, 404);
  assert.equal((await call('/api/auth/logout', { method: 'POST', cookie: a.cookie })).status, 200);
  assert.equal((await call('/api/auth/me', { cookie: a.cookie })).status, 401);
});
