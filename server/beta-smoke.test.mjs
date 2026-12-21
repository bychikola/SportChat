import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';

test('clean closed-beta startup serves its full offline shell and rejects guest access', { timeout:30_000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-smoke-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd:new URL('../', import.meta.url),
    env:{
      ...(process.env.SystemRoot ? { SystemRoot:process.env.SystemRoot } : {}),
      HOME:temp, USERPROFILE:temp, TEMP:temp, TMP:temp,
      HOST:'127.0.0.1', SPORTCHAT_PORT:'0',
      SPORTCHAT_DATA_DIR:path.join(temp, 'data'),
      SPORTCHAT_WORKSPACE_DIR:path.join(temp, 'workspace'),
      SPORTCHAT_CLOSED_BETA:'1', SPORTCHAT_BETA_INVITE:'isolated-smoke-test-invite',
      SPORTCHAT_READINESS_PROBES:'0',
    },
    stdio:['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    await fs.rm(temp, { recursive:true, force:true });
  });
  let stdout = '', stderr = '', failure;
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('error', error => { failure = error; });
  let base;
  for (let i=0; i<100 && !base && !failure && child.exitCode === null; i++) {
    await delay(100);
    base = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }
  if (failure) throw failure;
  assert.ok(base, 'Server did not start: ' + stderr);

  const get = (route, options) => fetch(base + route, { signal:AbortSignal.timeout(4000), ...options });
  const health = await get('/api/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok:true });
  const readiness = await get('/api/readyz');
  assert.equal(readiness.status, 503);
  assert.equal((await readiness.json()).ready, false);
  assert.deepEqual(await (await get('/api/auth/registration')).json(), { inviteRequired:true });
  const denied = await get('/api/auth/register', {
    method:'POST', headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify({ login:'smoke@example.test', password:'smoke-test-only', invite:'wrong' }),
  });
  assert.equal(denied.status, 403);
  for (const route of ['/api/sessions', '/api/notifications']) {
    assert.equal((await get(route)).status, 401, route);
  }

  const worker = await get('/sw.js');
  assert.match(worker.headers.get('content-type') || '', /javascript/);
  const scope = vm.createContext({ self:{ addEventListener() {} } });
  const assets = vm.runInContext((await worker.text()) + '\n;CORE;', scope, { timeout:1000 });
  assert.ok(assets.includes('/') && assets.includes('/index.html') && assets.includes('/js/main.js'));
  const types = { '':'text/html', '.html':'text/html', '.css':'text/css', '.js':'javascript',
    '.png':'image/png', '.webmanifest':'json' };
  const manifest = [];
  for (const asset of new Set(assets)) {
    assert.match(asset, /^\/(?!\/)/, 'expected a local shell asset');
    const mime = types[path.extname(asset)];
    assert.ok(mime, 'unknown asset type: ' + asset);
    manifest.push({ asset, mime });
  }
  const served = new Map(await Promise.all(manifest.map(async ({ asset, mime }) => {
    const response = await get(asset);
    assert.equal(response.status, 200, asset);
    assert.ok(response.headers.get('content-type')?.includes(mime), 'wrong MIME type: ' + asset);
    const bytes = await response.arrayBuffer();
    assert.ok(bytes.byteLength > 0, 'empty asset: ' + asset);
    return [asset, Buffer.from(bytes).toString('utf8')];
  })));

  // Check both directions: the worker's list must be served, and local page
  // entrypoints/static module imports must be included in that list.
  const homepage = served.get('/');
  const localLinks = [...homepage.matchAll(/<(?:link|script)\b[^>]*?\s(?:href|src)=["'](\/(?!\/)[^"']+)["'][^>]*>/gi)];
  for (const [, target] of localLinks) {
    assert.ok(served.has(new URL(target, base).pathname), 'page asset missing from offline shell: ' + target);
  }
  for (const [asset, source] of served) {
    if (!asset.endsWith('.js')) continue;
    // SportChat modules use static, local ESM imports. Dynamic imports and
    // external CDN resources are not part of this offline check.
    const imports = source.matchAll(/^[ \t]*(?:import|export)\s+(?:(?:[^"'\n]*?\s+from\s+)?["'])(\.\.?\/[^"']+|\/(?!\/)[^"']+)["']/gm);
    for (const [, target] of imports) {
      const resolved = new URL(target, base + asset).pathname;
      assert.ok(served.has(resolved), asset + ' imports an uncached offline asset: ' + resolved);
    }
  }
  const webmanifest = JSON.parse(served.get('/manifest.webmanifest'));
  for (const asset of [webmanifest.start_url, ...webmanifest.icons.map(icon => icon.src)]) {
    const resolved = new URL(asset, base + '/manifest.webmanifest').pathname;
    assert.ok(served.has(resolved), 'manifest asset missing from offline shell: ' + resolved);
  }
});
