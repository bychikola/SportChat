import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'sportchat-browser-'));
const data = path.join(tmp, 'data'), workspace = path.join(tmp, 'workspace');
const invite = 'browser-preview-invite-test-only';
const password = 'browser-preview-test-only';
const env = {
  ...(process.env.SystemRoot ? { SystemRoot:process.env.SystemRoot } : {}),
  HOME:tmp, USERPROFILE:tmp, TEMP:tmp, TMP:tmp,
  HOST:'127.0.0.1', SPORTCHAT_PORT:'0',
  SPORTCHAT_DATA_DIR:data, SPORTCHAT_WORKSPACE_DIR:workspace,
  SPORTCHAT_CLOSED_BETA:'1', SPORTCHAT_BETA_INVITE:invite,
  SPORTCHAT_ALERTS_WORKER:'0', SPORTCHAT_READINESS_PROBES:'0',
};

function start(overrides = {}) {
  const child = spawn(process.execPath, ['server/index.js'], {
    env:{ ...env, ...overrides }, cwd:new URL('../../', import.meta.url), stdio:['ignore','pipe','inherit'],
  });
  const done = new Promise(resolve => child.once('close', resolve));
  const address = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Preview did not start')), 10_000);
    let output = '';
    child.stdout.on('data', chunk => {
      output = (output + chunk).slice(-4096);
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('exit', () => { clearTimeout(timer); reject(new Error('Preview exited')); });
  });
  return { address, done, stop:() => child.kill() };
}

const write = (file, value) => writeFile(file, JSON.stringify(value), { mode:0o600 });
async function seed(owner) {
  const now = Date.now();
  const project = path.join(data, 'agent-users', owner, 'projects', workspace.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(project, { recursive:true });
  const rows = [];
  for (const n of [1, 2]) {
    const id = randomUUID();
    rows.push({ id, userId:owner, title:'Тестовый разбор ' + n, createdAt:now, updatedAt:now, tier:'medium' });
    const text = [
      { type:'user', message:{ content:'Вопрос для проверки ' + n } },
      { type:'assistant', message:{ content:'Синтетический ответ ' + n + '. Не от провайдера модели.' } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n';
    await writeFile(path.join(project, id + '.jsonl'), text, { mode:0o600 });
  }
  await write(path.join(data, 'sessions.json'), rows);
  const starts = now + 60 * 60_000;
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Moscow', year:'numeric', month:'2-digit', day:'2-digit' }).format(starts);
  await write(path.join(data, 'notifications.json'), { users:{ [owner]:{
    prefs:{ signal:true, forecast:false, telegram:false }, telegram:null, request:null, testAt:null,
    entries:[{ id:randomUUID(), matchId:'1000', date, created:now, read:false, starts,
      kind:'signal', p:59, value:8, confidence:74, odds:1.84,
      match:'Северная команда с длинным названием — Южный клуб', league:'Тестовая лига', pick:'Тестовый исход' }],
  } } });
}

let server;
let stopping = false;
function stop() { stopping = true; server?.stop(); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  server = start();
  const first = await server.address;
  const users = [];
  for (const label of ['a','b']) {
    const response = await fetch(first + '/api/auth/register', {
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ login:label+'@example.test', password, invite, name:'Тестовый аккаунт ' + label.toUpperCase() }),
      signal:AbortSignal.timeout(5000),
    });
    assert.equal(response.status,200,'preview account registration failed');
    users.push({ id:(await response.json()).user.id, cookie:response.headers.get('set-cookie').split(';')[0] });
  }
  server.stop();
  await server.done;
  if (!stopping) {
    await seed(users[0].id);
    server = start({ SPORTCHAT_PILOT_ENABLED:'1', SPORTCHAT_PILOT_A:users[0].id, SPORTCHAT_PILOT_B:users[1].id,
      SPORTCHAT_ADMIN_USER_IDS:users[0].id, SPORTCHAT_BETA_UNIQUE_INVITES:'1' });
    const url = await server.address;
    for (const [i, user] of users.entries()) {
      const session = await fetch(url + '/api/sessions', { headers:{ Cookie:user.cookie }, signal:AbortSignal.timeout(5000) });
      const notifications = await fetch(url + '/api/notifications', { headers:{ Cookie:user.cookie }, signal:AbortSignal.timeout(5000) });
      assert.equal(session.status,200);
      assert.equal(notifications.status,200);
      const rows = await session.json();
      assert.equal(rows.length,i===0 ? 2 : 0);
      assert.equal((await notifications.json()).items.length,i===0 ? 1 : 0);
      if (i===0) {
        const transcript = await fetch(url + '/api/sessions/' + rows[0].id + '/transcript', {
          headers:{ Cookie:user.cookie }, signal:AbortSignal.timeout(5000),
        });
        assert.equal(transcript.status,200);
        assert.equal((await transcript.json()).items.length,2);
      }
    }
    if (process.argv.includes('--verify')) {
      console.log('Локальные данные стенда проверены.');
      stop();
    } else {
      console.log('SportChat (синтетический браузерный стенд): ' + url + '/');
      console.log('A: a@example.test · B: b@example.test · пароль обоих: ' + password);
      console.log('Только localhost, без ключей. Ctrl+C завершает работу и удаляет данные стенда.');
    }
    const code = await server.done;
    if (!stopping) throw new Error('Preview server stopped: ' + code);
  }
} catch (error) {
  if (!stopping) throw error;
} finally {
  server?.stop();
  await server?.done;
  await rm(tmp, { recursive:true, force:true });
}
