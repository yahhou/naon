/* Naon service worker: offline app shell.
   - Navigations (HTML): network-first, falling back to the cached shell.
   - Hashed build assets (/assets/): cache-first (immutable filenames).
   - Everything else: network-first with a cache fallback (never serves stale
     content while a dev server is running, but still works offline). */
const CACHE_NAME = 'naon-v1-__BUILD_ID__';
const SHELL_URL = '/index.html';
/* Media assets (sprites/audio) referenced from JS — injected at build time. */
const MEDIA_ASSETS = __PRECACHE_MANIFEST__;

/* Warm the cache with the app shell and its hashed assets, so the very first
   offline launch works without having to visit every file first. */
async function precacheShell() {
  const cache = await caches.open(CACHE_NAME);
  const res = await fetch('/');
  if (!res.ok) return;
  await cache.put('/', res.clone());
  await cache.put(SHELL_URL, res.clone());
  const html = await res.text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(
    [...assets, ...MEDIA_ASSETS].map(async (url) => {
      const assetRes = await fetch(url);
      if (assetRes.ok) await cache.put(url, assetRes.clone());
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // App shell / HTML: try the network first so deploys show up immediately.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(SHELL_URL, copy));
          return response;
        })
        .catch(() => caches.match(SHELL_URL).then((res) => res || caches.match('/')))
    );
    return;
  }

  // Hashed build assets never change: serve from cache when available.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response && response.status === 200 && response.type === 'basic') {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // Everything else: always prefer the network, fall back to the cache offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || Response.error()))
  );
});
