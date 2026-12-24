const CACHE_NAME = 'lingyuan-shell-v19';
const CACHE_MAX = 80;

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/mobile.css',
  './js/mobile-nav.js',
  './picture/kuangsan.webp',
  './picture/bai.webp'
];

function pruneCache() {
  return caches.open(CACHE_NAME).then(function (c) {
    return c.keys().then(function (keys) {
      if (keys.length <= CACHE_MAX) return;
      return Promise.all(keys.slice(0, keys.length - CACHE_MAX).map(function (k) {
        return c.delete(k);
      }));
    });
  }).catch(function () {});
}

const STATIC_EXT = /\.(css|js|png|jpg|jpeg|gif|webp|avif|svg|ico|woff|woff2|ttf)$/i;

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (c) {
        return Promise.allSettled(SHELL.map(function (u) { return c.add(u); }));
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME; })
          .map(function (k) { return caches.delete(k); }));
      })
      .then(pruneCache)
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (url.pathname === '/proxy') return;

  if (url.pathname.indexOf('/api/') === 0) return;

  if (url.pathname === '/announcement.js' || url.pathname === '/announcement.json') return;

  if (req.headers.get('range')) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).catch(function () {
        return caches.match('./index.html').then(function (hit) {
          return hit || caches.match('./');
        });
      })
    );
    return;
  }

  if (STATIC_EXT.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME)
              .then(function (c) { return c.put(req, copy); })
              .then(pruneCache)
              .catch(function () {});
          }
          return res;
        });
      })
    );
    return;
  }

});