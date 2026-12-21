import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { alertDay, selectAlerts } from './alert-selection.js';
import { makeNotifications, notificationRoutes, telegramConfig } from './notifications.js';

import { pendingTelegramLink } from '../public/js/notifications.js';

const now = Date.parse('2026-12-21T11:00:00+03:00');
const game = (id, rest = {}) => ({
  id, home:'Альфа', away:'Бета', league:'Тестовая лига', startsAt:new Date(now + 2 * 3600_000).toISOString(),
  formGames:{home:8,away:9}, market:'Исход 1', pMarket:69, confidence:74, value:2, odds:1.55,
  bestValue:{name:'Тотал больше', p:62, confidence:65, value:12, odds:1.8}, ...rest,
});
const feed = matches => ({ status:'OK', generatedAt:new Date(now).toISOString(), matches });
const configEnv = {
  SPORTCHAT_ORIGIN:'https://beta.example.test', SPORTCHAT_TELEGRAM_BOT_TOKEN:'12345:nonsecretfakefixture_for_only_tests',
  SPORTCHAT_TELEGRAM_BOT_USERNAME:'fake_sportchat_bot', SPORTCHAT_TELEGRAM_WEBHOOK_SECRET:'webhook-fake-fixture-not-a-real-secret',
};
const tg = telegramConfig(configEnv);
const packet = (id, text, type = 'private') => ({ chat:{type,id}, from:{id,username:'testname'}, text });
async function fixture(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'sc-notify-'));
  t.after(() => fs.rm(dir,{ recursive:true, force:true }));
  const file = path.join(dir,'notifications.json');
  return { file, service:makeNotifications({ file, tg, now:() => now, ...options }) };
}

test('alerts require fresh real fixtures, enough form, upcoming kick-off and selective thresholds', () => {
  const good = game(12);
  for (const f of [{ ...feed([good]), demo:true }, { ...feed([good]), generatedAt:'2025-01-01' },
    feed([game(13,{ startsAt:new Date(now).toISOString() })]), feed([game(14,{ formGames:{ home:1, away:9 } })]),
    feed([game(15,{ pMarket:35, bestValue:{ ...good.bestValue, value:60 } })])]) assert.deepEqual(selectAlerts(f, now),[]);
  assert.deepEqual(selectAlerts(feed([good]), now).map(x => [x.kind,x.matchId,x.date]),[
    ['signal','12','2026-12-21'],['forecast','12','2026-12-21'],
  ]);
  assert.equal(telegramConfig({ ...configEnv, SPORTCHAT_ORIGIN:'http://127.0.0.1:3777' }), null);
  assert.equal(alertDay(Date.parse('2026-12-20T22:00:00Z')), '2026-12-21');
});

test('one account does not see another’s alerts; daily cap, one per fixture and read state persist', async t => {
  let scans=0;
  const { file, service } = await fixture(t,{ source:async (_date,opts) => {
    assert.equal(opts.demo,false); scans++; return feed([1,2,3,4,5].map(x => game(x)));
  } });
  await service.scan();
  assert.equal(scans,0);
  service.prefs('user-A',{signal:true,forecast:true,telegram:true});
  service.prefs('user-B',{forecast:true});
  assert.equal(service.publicState('user-A').prefs.telegram,false);
  await service.scan();
  await service.scan();
  const a=service.publicState('user-A').items, b=service.publicState('user-B').items;
  assert.equal(scans,2);
  assert.equal(a.length,3); assert.equal(b.length,3);
  assert.ok(a.every(x=>x.kind==='signal')); assert.ok(b.every(x=>x.kind==='forecast'));
  assert.ok(a.every(x=>!Object.hasOwn(x,'delivery')));
  assert.deepEqual(service.publicState('anonymous-other').items,[]);
  service.mark('user-B',[a[0].id]);
  assert.equal(service.publicState('user-A').items[0].read,false);
  service.mark('user-A',[a[0].id]);
  const reopened=makeNotifications({ file,tg,now:()=>now });
  assert.equal(reopened.publicState('user-A').items[0].read,true);
  assert.match(a[0].href,/^\/\?match=\d+&date=2026-12-21$/);
});

test('private Telegram pairing is one-time, channel is opt-in, delivery is personal and retries respect rate limits', async t => {
  let at=now, mode=429;
  const sent=[];
  const fetcher=async (url,options)=>{
    assert.match(url,/^https:\/\/api\.telegram\.org\//);
    assert.equal(options.redirect,'error');
    sent.push(JSON.parse(options.body));
    return mode===429 ? Response.json({ok:false,parameters:{retry_after:45}},{status:429}) : Response.json({ok:true});
  };
  const { service, file } = await fixture(t,{ now:()=>at,fetcher });
  const a = new URL(service.pair('A').link).searchParams.get('start');
  const b = new URL(service.pair('B').link).searchParams.get('start');
  assert.match(a,/^[A-Za-z0-9_-]{32}$/);
  assert.doesNotMatch(await fs.readFile(file,'utf8'), new RegExp(a));
  assert.equal(service.pair('A').status,429);
  service.acceptUpdate(packet(12,'/start '+a,'group'));
  assert.equal(service.publicState('A').telegram.connected,false);
  service.acceptUpdate(packet(12,'/start '+a));
  service.acceptUpdate(packet(34,'/start '+a));
  service.acceptUpdate(packet(12,'/start '+b));
  assert.equal(service.publicState('A').telegram.connected,true);
  assert.equal(service.publicState('A').prefs.telegram,false);
  assert.equal(service.publicState('B').telegram.connected,false);
  service.prefs('A',{signal:true,telegram:true});
  service.append(selectAlerts(feed([game(1)]),now));
  await service.drain(); await service.drain();
  assert.equal(sent.length,1); assert.equal(sent[0].chat_id,'12');
  assert.equal(sent[0].parse_mode,undefined);
  assert.match(sent[0].reply_markup.inline_keyboard[0][0].url,/^https:\/\/beta\.example\.test\/\?match=1/);
  mode=200; at+=46_000;
  await service.drain(); await service.drain();
  assert.equal(sent.length,2);
  assert.equal((await service.test('A')).ok,true);
  assert.equal((await service.test('A')).status,429);
  service.append(selectAlerts(feed([game(2)]),now));
  service.acceptUpdate(packet(12,'/stop'));
  await service.drain();
  assert.equal(sent.length,3);
  assert.equal(service.publicState('A').telegram.connected,false);
  at+=11*60_000;
  service.acceptUpdate(packet(34,'/start '+b));
  assert.equal(service.publicState('B').telegram.connected,false);
});

test('webhook checks Telegram secret; private app inbox requires login', async t => {
  const { service } = await fixture(t);
  const token = new URL(service.pair('A').link).searchParams.get('start');
  const app = express(); app.use(express.json(),notificationRoutes({service,tg}));
  const server = app.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const update = secret => fetch(base+'/telegram/webhook',{method:'POST',headers:{'content-type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret},
    body:JSON.stringify({message:packet(88,'/start '+token)})});
  assert.equal((await fetch(base+'/notifications')).status,401);
  assert.equal((await update('wrong')).status,403);
  assert.equal(service.publicState('A').telegram.connected,false);
  assert.equal((await update(tg.secret)).status,200);
  assert.equal(service.publicState('A').telegram.connected,true);
});


test('the client discards an expired Telegram link and can offer a new one', async t => {
  let at = now;
  const { service } = await fixture(t, { now:() => at });
  const { link } = service.pair('A');
  assert.equal(pendingTelegramLink(service.publicState('A').telegram, link), link);
  at += 10 * 60_000;
  assert.equal(pendingTelegramLink(service.publicState('A').telegram, link), null);
  const retry = service.pair('A').link;
  assert.notEqual(retry, link);
  assert.equal(pendingTelegramLink(service.publicState('A').telegram, retry), retry);
  const start = new URL(retry).searchParams.get('start');
  service.acceptUpdate(packet(45, '/start ' + start));
  assert.equal(service.publicState('A').telegram.connected, true);
  assert.equal(pendingTelegramLink(service.publicState('A').telegram, retry), null);
});
