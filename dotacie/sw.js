// Offline cache. Pri zmene súborov zvýš verziu, nech sa telefóny aktualizujú.
const CACHE = 'tuke-dotacie-v10';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];
const TIMEOUT = 2500; // ms: pri slabom signále radšej hneď z cache

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network-first s timeoutom: online dostaneš novú verziu, offline / slabý signál ide z cache.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  const net = fetch(req);
  // uloženie do cache beží aj po odpovedi z cache (waitUntil hneď, nie neskôr)
  e.waitUntil(net.then(r => {
    if (r.ok) return caches.open(CACHE).then(c => c.put(req, r.clone()));
  }).catch(() => {}));

  const cached = () => caches.match(req, { ignoreSearch: true })
    .then(r => r || (req.mode === 'navigate' ? caches.match('./index.html') : undefined));

  e.respondWith((async () => {
    const timer = new Promise(res => setTimeout(res, TIMEOUT, 'timeout'));
    try {
      const first = await Promise.race([net, timer]);
      if (first !== 'timeout' && first.ok) return first.clone();
      const c = await cached();
      if (c) return c;
      return first === 'timeout' ? (await net).clone() : first.clone();
    } catch (err) {
      const c = await cached();
      if (c) return c;
      throw err;
    }
  })());
});
