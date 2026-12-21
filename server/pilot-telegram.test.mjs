import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeNotifications } from './notifications.js';
import { verifiedPilotNotice } from './pilot-telegram.js';

const now = Date.parse('2026-12-26T16:30:00Z');
const notice = { verified:true, changed:true, team:'liverpool', matchId:'1234',
  starts:now+60*60_000, match:'Халл — Ливерпуль',
  fact:'В синтетическом составе появилось изменение.', why:'Меняется роль игрока на фланге.',
  source:'https://www.liverpoolfc.com/news/fixture-example' };

test('only an opted-in linked Pilot B account gets one notice and a contextual reply', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-pilot-tg-'));
  t.after(() => fs.rm(temp, { recursive:true, force:true }));
  const sent = [], prefs = new Map([
    ['B',{ team:'liverpool', telegram:true }],
    ['B-off',{ team:'liverpool', telegram:false }],
    ['B-other',{ team:'arsenal', telegram:true }],
  ]);
  const service = makeNotifications({
    file:path.join(temp,'inbox.json'),
    pilot:{ get:id => prefs.get(id) }, now:() => now,
    tg:{ token:'fixture', username:'TestTeamBot', secret:'unused', origin:'https://beta.example.test' },
    fetcher:async (_url, req) => {
      sent.push(JSON.parse(req.body));
      return Response.json({ ok:true, result:{ message_id:899+sent.length } });
    },
  });
  const message = (id, text, fields={}) => ({ chat:{ id, type:'private' }, from:{ id }, text, ...fields });
  for (const [owner,id] of [['B',101],['A',202],['B-off',303],['B-other',404]]) {
    const code = new URL(service.pair(owner).link).searchParams.get('start');
    service.acceptUpdate(message(id,'/start ' + code));
  }
  assert.equal(service.appendPilot(notice).queued,1);
  assert.equal(service.appendPilot(notice).queued,0);
  await service.drain();
  assert.equal(sent.length,1);
  assert.equal(sent[0].chat_id,'101');
  assert.match(sent[0].text,/Халл — Ливерпуль/);
  const replyTo = { message_id:901, reply_to_message:{ message_id:900 } };
  service.acceptUpdate(message(202,'Почему?',replyTo));
  service.acceptUpdate(message(101,'Почему?')); // not a reply to this card
  await service.drain();
  assert.equal(sent.length,1);
  service.acceptUpdate(message(101,'Почему?',replyTo));
  service.acceptUpdate(message(101,'Почему?',replyTo)); // repeated webhook
  await service.drain();
  assert.equal(sent.length,2);
  assert.match(sent[1].text,/Меняется роль игрока/);
  assert.match(sent[1].text,/liverpoolfc\.com/);
  assert.equal(sent[1].reply_parameters.message_id,901);

  assert.equal(service.appendPilot({ ...notice, matchId:'5678' }).queued,1);
  service.acceptUpdate(message(101,'/stop'));
  await service.drain();
  assert.equal(sent.length,2);
  assert.equal(service.publicState('B').telegram.connected,false);
});

test('rejects missing evidence and prevents dispatch outside the pilot match window', () => {
  assert.ok(verifiedPilotNotice(notice,now));
  assert.equal(verifiedPilotNotice({ ...notice, verified:false },now),null);
  assert.equal(verifiedPilotNotice({ ...notice, source:'https://unrelated.example.test/' },now),null);
  assert.equal(verifiedPilotNotice({ ...notice, starts:now-1 },now),null);
  assert.equal(verifiedPilotNotice({ ...notice, starts:now+101*60_000 },now),null);
  assert.equal(verifiedPilotNotice({ ...notice, starts:Date.UTC(2027,0,3) },Date.UTC(2027,0,3)-90_000),null);
});
