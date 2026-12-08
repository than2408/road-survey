const CACHE_NAME = 'road-mobile-survey-v105';
const ASSETS = ["./","./index.html","./manifest.json"];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE_NAME).then(function (c) { return c.addAll(ASSETS); }));
  self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) { return (k.indexOf('road-mobile-survey-') === 0 && k !== CACHE_NAME) || k === 'road-map-tiles-v1' ? caches.delete(k) : null; }));
    }).then(function () { return self.clients.claim(); })
  );
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  // External map imagery is never stored by this service worker.
  if (new URL(e.request.url).origin !== self.location.origin) return;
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
