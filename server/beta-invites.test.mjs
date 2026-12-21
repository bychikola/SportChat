import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInviteStore } from './beta-invites.js';
import { betaSettings } from './beta-access.js';
import { inviteFromHash, inviteURL } from '../public/js/beta-invites.js';

test('a link can be previewed, expires and stays single-use across a restart', async t => {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'sc-invite-'));
  t.after(() => fs.rm(temp,{ recursive:true, force:true }));
  const file=path.join(temp,'invites.json');
  let now=Date.now();
  const clock=() => now;
  const store=createInviteStore(file,clock);
  const first=store.create('A',1);
  assert.ok(store.check(first.token));
  assert.ok(store.check(first.token));
  assert.equal(inviteFromHash(new URL(inviteURL('https://beta.example.test',first.token)).hash),first.token);
  assert.equal(inviteFromHash('#live=123'),null);
  assert.equal(new URL(inviteURL('https://beta.example.test',first.token)).search,'');
  const claim=store.reserve(first.token);
  assert.ok(claim);
  const restored=createInviteStore(file,clock);
  assert.equal(restored.reserve(first.token),null);
  restored.consume(claim,'account-id');
  assert.equal(store.list()[0].status,'used');
  assert.equal(store.revoke(first.invite.id),false);
  assert.ok(!(await fs.readFile(file,'utf8')).includes(first.token));
  const second=store.create('B',1);
  now+=86_400_000;
  assert.equal(store.check(second.token),false);
  assert.equal(store.list()[0].status,'expired');
});

test('one-time mode works without any common registration code', () => {
  assert.deepEqual(betaSettings({ SPORTCHAT_BETA_UNIQUE_INVITES:'1' }),{ required:true, invite:'', unique:true });
});
