const CACHE_NAME = 'road-mobile-survey-v69';
const TILE_CACHE = 'road-map-tiles-v1';
const ASSETS = ["./","./index.html","./manifest.json"];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE_NAME).then(function (c) { return c.addAll(ASSETS); }));
  self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { return k.indexOf('road-mobile-survey-') === 0 && k !== CACHE_NAME ? caches.delete(k) : null; }));
    }).then(function () { return self.clients.claim(); })
  );
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  if (/^https:\/\/mt[0-3]\.google\.com\/vt\//.test(e.request.url)) {
    e.respondWith(
      caches.open(TILE_CACHE).then(function (cache) {
        return cache.match(e.request).then(function (hit) {
          if (hit) return hit;
          return fetch(e.request).then(function (resp) {
            if (resp && resp.ok && resp.type === 'cors') {
              var copy = resp.clone();
              e.waitUntil(
                cache.put(e.request, copy).then(function () {
                  return cache.keys().then(function (keys) {
                    if (keys.length > 450) {
                      return Promise.all(keys.slice(0, keys.length - 400).map(function (k) { return cache.delete(k); }));
                    }
                  });
                }).catch(function () {})
              );
            }
            return resp;
          });
        });
      })
    );
    return;
  }
  if (e.request.url.indexOf(self.location.origin) !== 0) return;
  e.respondWith((function () {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 2500) : null;
    var reqPromise = ctrl ? fetch(e.request, { signal: ctrl.signal }) : fetch(e.request);
    return reqPromise.then(function (resp) {
      if (timer) clearTimeout(timer);
      if (resp && resp.status === 200 && resp.type === 'basic') {
        var copy = resp.clone();
        e.waitUntil(caches.open(CACHE_NAME).then(function (c) { return c.put(e.request, copy); }));
      }
      return resp;
    }).catch(function () {
      if (timer) clearTimeout(timer);
      return caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (e.request.mode === 'navigate') {
          return caches.match('./index.html').then(function (r) {
            return r || caches.match('./').then(function (r2) { return r2 || caches.match(ASSETS[0]); });
          });
        }
        return new Response('', { status: 503, statusText: 'Offline' });
      });
    });
  })());
});
