// Service worker: keeps the app shell available offline. Data always comes from
// Supabase (never cached here); offline writes are handled by the app's outbox.
const VERSION = 'nadimu-v1.1.0';
const SHELL = [
  './assets/design/04ec3.svg',
  './assets/design/12933.svg',
  './assets/design/46c3c.svg',
  './assets/design/58795.svg',
  './assets/design/65c8a.svg',
  './assets/design/740ab.svg',
  './assets/design/83279.svg',
  './assets/design/8455a.svg',
  './assets/design/9c7c3.svg',
  './assets/design/9df42.svg',
  './assets/design/abdc3.svg',
  './assets/design/d1a94.svg',
  './assets/design/d58d3.svg',
  './assets/design/d7d9d.svg',
  './assets/design/e0d35.svg',
  './assets/design/e5169.svg',
  './', './index.html', './portal.html', './config.js', './manifest.webmanifest',
  './assets/app.css', './assets/field.css', './assets/fonts/plus-jakarta-sans.woff2', './assets/fonts/instrument-serif.woff2', './assets/logo.png', './assets/favicon.png', './assets/icon-192.png',
  './vendor/supabase.js', './vendor/chart.umd.js', './vendor/qrcode.js',
  './js/app.js', './js/api.js', './js/ctx.js', './js/modal.js', './js/outbox.js', './js/device-store.js', './js/util.js', './js/portal.js',
  './js/views/admin.js', './js/views/borang.js', './js/views/dashboard.js', './js/views/overview.js', './js/views/operation.js',
  './js/views/pasukan.js', './js/views/petugas.js', './js/views/qr.js', './js/views/susulan.js'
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
