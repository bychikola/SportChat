/* SportChat service worker: офлайн-оболочка PWA.
 * Стратегия: сеть в приоритете (данные всегда свежие), кэш — как офлайн-фолбэк
 * для оболочки (index/css/js/иконки). API и WebSocket никогда не кэшируются. */

const VERSION = 'v27';
const PREFIX = 'sportchat-';
const CACHE = PREFIX + VERSION;
const CORE = [
  '/',
  '/index.html', '/js/account-storage.js', '/js/notifications.js', '/js/pilot.js', '/js/session-history.js', '/js/session-transcript.js', '/js/latest-feed-request.js', '/js/match-notification-link.js', '/css/notifications.css',
  '/css/app.css', '/css/live.css', '/js/live.js', '/js/livefilters.js', '/js/livebet.js',
  '/css/arena.css', '/css/matchcenter.css', '/css/matchcards.css', '/css/redesign.css',
  '/css/chatstart.css', '/js/chatstart.js', '/js/main.js', '/js/chat.js', '/js/events.js', '/js/profile.js', '/js/beta-invites.js', '/js/feed.js', '/js/stats.js', '/js/livepanel.js', '/js/coupons.js',
  '/js/rail.js', '/js/settings.js', '/js/api.js', '/js/md.js', '/js/util.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/icon-512.png',
  '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const shell = new Set(CORE);
const mime = (key) => key.endsWith('.js') ? /javascript/ :
  key.endsWith('.css') ? /^text\/css/ :
  key.endsWith('.png') ? /^image\/png/ :
  key.endsWith('.webmanifest') ? /json/ : /^text\/html/;

self.addEventListener('fetch', (e) => {
  const request = e.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      /^\/(api|ws)(\/|$)/.test(url.pathname)) return;

  const navigating = request.mode === 'navigate';
  const key = navigating ? '/' : url.pathname;
  if (!navigating && !shell.has(key)) return;

  // Unknown navigations can fall back to the shell, but only known static
  // responses may update it. Keep API and other apps out of this cache.
  const network = fetch(request);
  const writable = !url.search && (!navigating || url.pathname === '/' || url.pathname === '/index.html');
  if (writable) {
    e.waitUntil(network.then(response => {
      if (!response.ok || response.redirected || !mime(key).test(response.headers.get('Content-Type') || '')) return;
      const copy = response.clone();
      return caches.open(CACHE).then(cache => cache.put(key, copy));
    }).catch(() => {}));
  }

  e.respondWith(network.catch(async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(key) || Response.error();
  }));
});
