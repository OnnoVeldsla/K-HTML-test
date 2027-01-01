// KURG R3 v3 – service worker. Precache van de volledige app-shell; cache-first, volledig offline.
const VERSION = 'web-0.1.0-h2.1-b24d19bcbd';
const CACHE = 'kurg-pwa-' + VERSION;
const PRECACHE = ["./", "./index.html", "./app.js", "./tracks.js", "./logic_export.js", "./project_io.js", "./manifest.webmanifest", "./kurg-host-worklet.js", "./kurg-render-worker.js", "./icons/apple-touch-icon-180.png", "./icons/icon-192.png", "./icons/icon-512-maskable.png", "./icons/icon-512.png"];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('kurg-pwa-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // PWA-S1: eerst de gevraagde pagina (bv. m0.html), offline pas terugvallen op de app.
    e.respondWith(caches.match(req, { cacheName: CACHE, ignoreSearch: true })
      .then((r) => r || fetch(req).catch(() => caches.match('./index.html', { cacheName: CACHE }))));
    return;
  }
  e.respondWith(caches.match(req, { cacheName: CACHE, ignoreSearch: true }).then((r) => r || fetch(req)));
});
