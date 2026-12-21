import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
const origin = 'https://sportchat.example.test';

function setup(fetch) {
  const handlers = {}, writes = [], reads = [], deletes = [];
  const cache = {
    put: async key => writes.push(key),
    match: async key => { reads.push(key); return new Response('cached'); },
  };
  vm.runInNewContext(source, {
    URL, Response, fetch,
    caches:{
      open:async name => { assert.match(name, /^sportchat-v\d+$/); return cache; },
      keys:async () => ['other-site-v1', 'sportchat-v1', cacheName],
      delete:async name => deletes.push(name),
    },
    self:{ location:{ origin }, clients:{ claim:async () => {} }, addEventListener:(name, fn) => { handlers[name]=fn; } },
  });
  const cacheName = vm.runInNewContext(source + '\n;CACHE;', { self:{ addEventListener() {} } });
  function fire(name, request) {
    const work = [];
    let response;
    handlers[name]({
      request,
      waitUntil:promise => work.push(promise),
      respondWith:promise => { response = promise; },
    });
    return { response, work:Promise.all(work) };
  }
  return { fire, writes, reads, deletes };
}

const request = (path, mode='same-origin') => ({ method:'GET', url:new URL(path, origin).href, mode });

test('PWA activation removes only older SportChat caches', async () => {
  const app = setup(() => {});
  await app.fire('activate').work;
  assert.deepEqual(app.deletes, ['sportchat-v1']);
});

test('the offline cache handles the shell but leaves API and unrelated requests alone', async () => {
  const app = setup(async () => { throw new Error('offline'); });
  for (const resource of ['/api', '/api/sessions', '/ws', '/unrelated', 'https://other.example.test/js/main.js']) {
    assert.equal(app.fire('fetch', request(resource)).response, undefined, resource);
  }
  const offline = app.fire('fetch', request('/?date=2026-12-21', 'navigate'));
  assert.equal(await (await offline.response).text(), 'cached');
  assert.deepEqual(app.reads, ['/']);
});

test('only successful static responses with the expected type update the offline cache', async () => {
  const app = setup(async req => new Response('test response', {
    headers:{ 'Content-Type':req.url.endsWith('main.js') ? 'text/javascript' : 'text/html' },
  }));
  for (const req of [request('/js/main.js'), request('/css/app.css'), request('/account', 'navigate'), request('/', 'navigate')]) {
    const result = app.fire('fetch', req);
    assert.equal((await result.response).status, 200);
    await result.work;
  }
  assert.deepEqual(app.writes, ['/js/main.js', '/']);
});
