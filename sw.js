/* Flowday offline app shell. Never caches /api/, auth or private responses. */
const CACHE_VERSION = 'flowday-shell-v4-20261221-project-headers';
const CORE_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.webmanifest',
  '/assets/icon.svg',
  '/assets/icon-192.png',
  '/assets/icon-512.png',
  '/assets/icon-maskable-512.png',
  '/js/auth.js',
  '/js/projects.js',
  '/js/offline-queue.js',
  '/js/conflict-center.js',
  '/js/pwa.js',
  '/js/command-palette.js',
  '/js/task-detail.js',
  '/js/attachments-panel.js',
  '/js/github-panel.js',
  '/js/delivery-panel.js',
  '/js/inbox.js',
  '/js/report.js',
  '/js/reminders.js',
  '/js/metrics.js',
  '/js/data-center.js',
  '/js/parse-quick-input.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // Cache each asset independently so one optional asset failure cannot
    // break installation of the complete shell.
    await Promise.all(CORE_ASSETS.map(async (url) => {
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (response.ok && response.type !== 'opaque') await cache.put(url, response);
      } catch {
        // Navigation fallback '/' and index are retried during fetch.
      }
    }));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('flowday-shell-') && key !== CACHE_VERSION)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

function isStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  return /\.(?:js|css|png|jpg|jpeg|webp|svg|webmanifest|ico|woff2?)$/i.test(url.pathname)
    || url.pathname === '/manifest.webmanifest';
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request, { cache: 'no-store' });
    if (response.ok) {
      const cache = await caches.open(CACHE_VERSION);
      cache.put('/index.html', response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match('/index.html') || await cache.match('/');
    if (cached) return cached;
    return new Response(
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Flowday 离线</title><body style="font-family:sans-serif;padding:32px">当前处于离线状态，应用外壳尚未缓存完成。请联网打开一次 Flowday 后再离线使用。</body></html>',
      { headers: { 'content-type': 'text/html; charset=utf-8' } }
    );
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request, { ignoreSearch: true });
  const networkPromise = fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  }).catch(() => null);

  return cached || await networkPromise || new Response('Offline asset unavailable', {
    status: 503,
    headers: { 'content-type': 'text/plain; charset=utf-8' }
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API/auth/data/attachment requests.
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
