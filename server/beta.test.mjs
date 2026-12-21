import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { makeAuthThrottle, betaSettings } from './beta-access.js';

test('closed mode fails securely without an invite and throttles a repeated login', () => {
  assert.throws(() => betaSettings({ SPORTCHAT_CLOSED_BETA: '1' }), /requires/);
  const allow = makeAuthThrottle(() => 123);
  const req = { body: { login: 'test@example.test' }, socket: { remoteAddress: '127.0.0.1' } };
  let passed = 0, status = 200;
  const res = { set() {}, status(code) { status = code; return this; }, json() {} };
  for (let i=0;i<11;i++) allow(req,res,() => passed++);
  assert.equal(passed,10);
  assert.equal(status,429);
});

function startTestServer(env, mockModel = false) {
  const args = mockModel ? ['--import','./server/test-fixtures/beta-model.mjs','server/index.js'] : ['server/index.js'];
  const child = spawn(process.execPath, args, { env, stdio:['ignore','pipe','pipe'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  const logs = [];
  child.stderr.on('data', d => logs.push(String(d)));
  const address = new Promise((resolve,reject) => {
    const timeout = setTimeout(() => reject(new Error('Server did not start: ' + logs.join(''))),8_000);
    child.once('error', e => { clearTimeout(timeout); reject(e); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error('Server exited: ' + code + ' ' + logs.join(''))); });
    let text='';
    child.stdout.on('data', d => {
      text+=d;
      const link=text.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[0];
      if(link) { clearTimeout(timeout); resolve(link); }
    });
  });
  return { address, logs, async stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  } };
}

test('closed beta: invite, private streamed chat replay and restore from copied data', { timeout:45_000 }, async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-beta-'));
  const invite = 'test-fixture-invite-1234567';
  const env = {
    PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, USERPROFILE:folder, HOME:folder,
    TEMP:folder, TMP:folder, HOST:'127.0.0.1', SPORTCHAT_PORT:'0',
    SPORTCHAT_DATA_DIR:path.join(folder, 'data'), SPORTCHAT_WORKSPACE_DIR:path.join(folder, 'workspace'),
    SPORTCHAT_CLOSED_BETA:'1', SPORTCHAT_BETA_INVITE:invite,
  };
  Object.keys(env).forEach(k => { if (env[k] === undefined) delete env[k]; });
  const source = startTestServer({ ...env,
    ANTHROPIC_AUTH_TOKEN:'non-secret-test-fixture',
    ANTHROPIC_BASE_URL:'https://sportchat-beta-provider.test', ANTHROPIC_MODEL:'fixture-beta-model',
  }, true);
  let ws, copied;
  t.after(async () => {
    ws?.terminate();
    await Promise.all([source.stop(), copied?.stop()]);
    await fs.rm(folder, { recursive:true, force:true }).catch(() => {});
  });
  let base = await source.address;
  const call = (route, { cookie, method='GET', body }={}) => fetch(base + '/api' + route, {
    method, headers: { ...(cookie && {Cookie:cookie}), ...(body && {'Content-Type':'application/json'}) },
    ...(body && {body:JSON.stringify(body)}),
  });
  const register = (name, code) => call('/auth/register', {method:'POST',body:{login:name+'@example.test',password:'test-password',invite:code}});
  assert.deepEqual(await (await call('/auth/registration')).json(),{inviteRequired:true});
  assert.equal((await register('a','bad')).status,403);
  const [accountA,accountB] = await Promise.all(['a','b'].map(async name => {
    const response=await register(name,invite);
    assert.equal(response.status,200);
    return { id:(await response.json()).user.id, cookie:response.headers.get('set-cookie').split(';')[0] };
  }));
  const a = accountA.cookie, b = accountB.cookie;
  assert.equal((await call('/pilot', { cookie:a })).status,404);
  const login = name => call('/auth/login', { method:'POST', body:{ login:name+'@example.test', password:'test-password' } });
  assert.equal((await login('a')).status,200);
  assert.equal((await call('/signals')).status,401);
  assert.equal((await call('/predictions')).status,401);
  assert.equal((await call('/notifications')).status,401);
  assert.equal((await call('/notifications',{cookie:a})).status,200);
  assert.equal((await call('/notifications/telegram/pair',{cookie:a,method:'POST'})).status,503);

  const aSignal=await call('/signals',{cookie:a,method:'POST',body:{gameId:'1000',key:'1',pick:'Тестовый прогноз'}});
  assert.equal(aSignal.status,200);
  const s=(await (await call('/signals',{cookie:a})).json()).signals[0];
  assert.ok(s.id);
  assert.deepEqual((await (await call('/signals',{cookie:b})).json()).signals,[]);
  assert.equal((await call('/signals/'+s.id,{cookie:b,method:'DELETE'})).status,404);
  const aCoupon=await call('/predictions',{cookie:a,method:'POST',body:{legs:[{gameId:'1000',key:'1',pick:'Fixture'}]}});
  assert.equal(aCoupon.status,200);
  const {id:couponId}=await aCoupon.json();
  assert.equal((await call('/predictions/'+couponId,{cookie:b,method:'DELETE'})).status,404);
  assert.deepEqual((await (await call('/predictions',{cookie:b})).json()).predictions,[]);

  ws = new WebSocket(base.replace('http:', 'ws:')+'/ws',{origin:base,headers:{Cookie:a}});
  await once(ws,'open');
  const seen=[];
  await new Promise((resolve,reject) => {
    const timeout=setTimeout(()=>reject(new Error('Agent timed out. Events: '+seen.map(m=>m.t).join(','))),30_000);
    ws.on('message', raw => {
      const msg=JSON.parse(raw);
      seen.push(msg);
      if(msg.t==='done') { clearTimeout(timeout); resolve(); }
    });
    ws.once('error', e => { clearTimeout(timeout); reject(e); });
    ws.send(JSON.stringify({t:'chat', text:'Разбери тестовый матч #1000', tier:'medium'}));
  });
  const init=seen.find(m=>m.t==='init');
  assert.ok(init?.sessionId, 'SDK session was created: ' + source.logs.join(''));
  assert.ok(seen.some(m=>m.t==='text_delta' && m.v.includes('Тестовый ответ')), JSON.stringify(seen.map(m=>m.t)));
  assert.equal(seen.at(-1)?.failed,undefined);
  assert.doesNotMatch(JSON.stringify(seen), /fixture-beta-model/);
  const transcriptRoute = '/sessions/'+init.sessionId+'/transcript';
  let transcript;
  for(let i=0;i<15;i++) {
    const opened=await call(transcriptRoute,{cookie:a});
    if(opened.ok){transcript=await opened.json();break;}
    await new Promise(r=>setTimeout(r,150));
  }
  assert.ok(transcript?.items.some(it=>it.role==='ai'&&it.text.includes('Тестовый ответ')), 'reopened the real SDK transcript');
  assert.equal((await call(transcriptRoute,{cookie:b})).status,404);

  const prefs = await call('/notifications/preferences', { cookie:a, method:'PUT', body:{ signal:true } });
  assert.equal(prefs.status,200);
  assert.equal((await prefs.json()).prefs.signal,true);

  // Simulate restoring only the app's data volume into a separate instance.
  // Stop the writer first; don't reuse its workspace or Claude home.
  ws.terminate();
  await source.stop();
  const restoreData = path.join(folder, 'restored-data');
  const restoreHome = path.join(folder, 'restored-home');
  await fs.mkdir(restoreHome);
  await fs.cp(env.SPORTCHAT_DATA_DIR, restoreData, { recursive:true });
  copied = startTestServer({
    ...env, HOME:restoreHome, USERPROFILE:restoreHome,
    SPORTCHAT_PILOT_ENABLED:'1', SPORTCHAT_PILOT_A:accountA.id, SPORTCHAT_PILOT_B:accountB.id,
    SPORTCHAT_ADMIN_USER_IDS:accountA.id, SPORTCHAT_PILOT_TELEGRAM:'1', SPORTCHAT_BETA_UNIQUE_INVITES:'1',
    SPORTCHAT_ORIGIN:'https://beta.example.test', SPORTCHAT_ALERTS_WORKER:'0',
    SPORTCHAT_TELEGRAM_BOT_TOKEN:'12345:invalid-fixture-key-never-send', SPORTCHAT_TELEGRAM_BOT_USERNAME:'PilotFixtureBot',
    SPORTCHAT_TELEGRAM_WEBHOOK_SECRET:'fixture-webhook-secret-never-send',
    SPORTCHAT_DATA_DIR:restoreData, SPORTCHAT_WORKSPACE_DIR:path.join(folder, 'restored-workspace'),
  });
  base = await copied.address;
  const restoredCookies = await Promise.all(['a','b'].map(async name => {
    const res = await login(name);
    assert.equal(res.status,200);
    return res.headers.get('set-cookie').split(';')[0];
  }));
  const [restoredA, restoredB] = restoredCookies;
  const read = async (route, cookie) => {
    const res = await call(route, { cookie });
    assert.equal(res.status,200);
    return res.json();
  };
  assert.deepEqual((await read(transcriptRoute, restoredA)).items, transcript.items);
  assert.equal((await call(transcriptRoute, { cookie:restoredB })).status,404);
  assert.equal((await read('/signals', restoredA)).signals[0].id,s.id);
  assert.equal((await read('/predictions', restoredA)).predictions[0].id,couponId);
  assert.equal((await read('/notifications', restoredA)).prefs.signal,true);
  assert.equal((await read('/notifications', restoredB)).prefs.signal,false);
  assert.equal((await call('/pilot')).status,401);
  assert.equal((await call('/pilot/update', { cookie:restoredB, method:'POST', body:{} })).status,403);
  assert.equal((await call('/pilot/update', { cookie:restoredA, method:'POST', body:{} })).status,400);
  assert.deepEqual(await read('/pilot', restoredA), { group:'A', team:null, telegramEnabled:false, telegramAvailable:true, canPublish:true });
  assert.equal((await call('/pilot', { cookie:restoredA, method:'PUT', body:{ team:'arsenal' } })).status,403);
  const followed = await call('/pilot', { cookie:restoredB, method:'PUT', body:{ team:'liverpool', telegram:true } });
  assert.equal(followed.status,200);
  assert.equal((await read('/pilot', restoredB)).team,'liverpool');
  assert.equal((await read('/pilot', restoredB)).telegramEnabled,true);
  assert.equal((await read('/pilot', restoredA)).team,null);
  assert.equal((await call('/pilot', { cookie:restoredB, method:'PUT', body:{ team:'other' } })).status,400);
  const cleared = await call('/pilot', { cookie:restoredB, method:'PUT', body:{ team:null } });
  assert.equal(cleared.status,200);
  assert.equal((await read('/pilot', restoredB)).team,null);
  assert.equal((await read('/pilot', restoredB)).telegramEnabled,false);



  // Personal links replace the common code, but existing accounts still sign in.
  const endpoint = '/admin/beta-invites';
  assert.equal((await call(endpoint)).status,401);
  assert.equal((await call(endpoint, { cookie:restoredB })).status,403);
  assert.equal((await call(endpoint, { cookie:restoredB, method:'POST', body:{} })).status,403);
  assert.deepEqual(await (await call('/auth/registration')).json(),{ inviteRequired:true, uniqueInvites:true });
  assert.equal((await register('old-shared',invite)).status,403);
  const createdInvite = async label => {
    const res = await call(endpoint, { cookie:restoredA, method:'POST', body:{ label } });
    assert.equal(res.status,201);
    return res.json();
  };
  const firstInvite = await createdInvite('Tester 01');
  const secondInvite = await createdInvite('Tester 02');
  assert.notEqual(firstInvite.token,secondInvite.token);
  const checks = await Promise.all([1,2].map(() => call('/auth/invitation/check', { method:'POST', body:{ invite:firstInvite.token } })));
  assert.ok(checks.every(r => r.status === 200));
  const attempts = await Promise.all([register('tester-one',firstInvite.token),register('tester-two',firstInvite.token)]);
  assert.deepEqual(attempts.map(r => r.status).sort(),[200,403]);
  const listPayload = await read(endpoint,restoredA);
  assert.equal(listPayload.invites.find(row => row.id === firstInvite.invite.id).status,'used');
  assert.ok(listPayload.invites.find(row => row.id === firstInvite.invite.id).userId);
  assert.ok(!JSON.stringify(listPayload).includes(secondInvite.token));
  assert.equal((await call(endpoint+'/'+secondInvite.invite.id,{ cookie:restoredA, method:'DELETE' })).status,200);
  assert.equal((await register('revoked',secondInvite.token)).status,403);

});
