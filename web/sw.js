// Service worker: keeps the app shell available offline. Data always comes from
// Supabase (never cached here); offline writes are handled by the app's outbox.
const VERSION = 'nadimu-v1.6.0';
const SHELL = [
  './', './index.html', './portal.html', './latihan.html', './config.js', './theme.js', './manifest.webmanifest',
  './assets/app.css', './assets/logo.png', './assets/favicon.png', './assets/icon-192.png',
  './vendor/supabase.js', './vendor/chart.umd.js', './vendor/qrcode.js', './vendor/leaflet/leaflet.js', './vendor/leaflet/leaflet.css',
  './js/app.js', './js/api.js', './js/ctx.js', './js/modal.js', './js/outbox.js', './js/util.js', './js/portal.js', './js/portal-i18n.js', './js/latihan.js',
  './js/views/admin.js', './js/views/borang.js', './js/views/dashboard.js', './js/views/operation.js',
  './js/views/pasukan.js', './js/views/petugas.js', './js/views/qr.js', './js/views/susulan.js', './js/views/excel.js', './js/views/fasiliti.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Network first (fresh code when online), cache as the offline fallback.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: url.pathname.endsWith('portal.html') })
        .then((hit) => hit || caches.match('./index.html')))
  );
});
