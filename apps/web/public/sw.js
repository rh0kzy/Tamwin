/*
 * Tamwin offline shell (scaffold).
 *
 * What IS cached:
 *  - on install: '/', '/manifest.webmanifest', '/icon.svg' (app shell)
 *  - runtime: GET responses for same-origin /_next/static/*, images and
 *    /sql-wasm.wasm and /sql-wasm-browser.wasm (the sql.js engines the
 *    browser ledger store may load),
 *    cache-first; navigations are network-first with the cached '/'
 *    shell as the offline fallback.
 * Sample fixture JSON is bundled into the JS chunks by Next.js, so it is
 * covered by the /_next/static runtime cache after the first visit.
 * Ledger data itself lives in IndexedDB (see src/lib/store/persist.ts),
 * which this service worker does not manage.
 *
 * What is NOT cached / not implemented:
 *  - no API caching (the web app makes no API calls in this scaffold),
 *  - no background sync, no installability audit.
 */
const CACHE = 'tamwin-shell-v3';
const CORE = ['/', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(CORE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('/', copy));
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          return (await cache.match('/')) || Response.error();
        }),
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg' || url.pathname === '/sql-wasm.wasm' || url.pathname === '/sql-wasm-browser.wasm') {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
            return res;
          }),
      ),
    );
  }
});
