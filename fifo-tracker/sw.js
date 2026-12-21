/*
 * My Tracker service worker: makes the installed app open offline.
 * - The app's own files (page, scripts, styles): network first, cached copy only when offline,
 *   so an update can never mix a new page with old scripts.
 * - Libraries from CDNs: served from cache and refreshed in the background.
 * - Exchange rates, price sheets and anything else: always network, never cached.
 */
const CACHE = 'my-tracker-v31';
const SCOPE = new URL('./', self.location).pathname;
const CORE = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
const LIB_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'cdn.sheetjs.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

// Never an old copy from the browser's HTTP cache.
const fresh = (url) => new Request(url, { cache: 'reload' });

// The page's own scripts and styles (…?v=31), read from the page, so the app opens offline right
// after an update: the old worker's cache, which got them first, is deleted on activation.
function addVersioned(cache) {
  return fetch('./index.html', { cache: 'no-store' })
    .then((res) => (res.ok ? res.text() : ''))
    .then((html) => Promise.all(Array.from(html.matchAll(/(?:src|href)="([^":]+\?v=\d+)"/g), (m) => cache.add(fresh(m[1])).catch(() => null))))
    .catch(() => null);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all([...CORE.map((url) => cache.add(fresh(url)).catch(() => null)), addVersioned(cache)]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('my-tracker-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function putIfOk(req, res) {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin) {
    if (!url.pathname.startsWith(SCOPE)) return; // nothing else on the origin is touched
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req)
          .then((res) => { if (res.ok) caches.open(CACHE).then((c) => c.put('./index.html', res.clone())); return res; })
          .catch(() => caches.match('./index.html'))
      );
      return;
    }
    event.respondWith(fetch(req).then((res) => putIfOk(req, res)).catch(() => caches.match(req)));
    return;
  }

  if (LIB_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.match(req).then((hit) => {
        const refresh = fetch(req).then((res) => {
          if (res && (res.ok || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }).catch(() => hit);
        return hit || refresh;
      })
    );
  }
  // Everything else (ECB rates, Google Sheets) goes straight to the network.
});
