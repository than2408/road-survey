const CACHE_NAME = 'road-mobile-survey-v217';
const ASSETS = ["/mobile-survey","/mobile-survey/manifest.json"];
const SHELL_URLS = new Set(ASSETS.map(function (asset) { return new URL(asset, self.location.href).href; }));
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
  const url = new URL(e.request.url);
  url.search = '';
  if (!SHELL_URLS.has(url.href)) return;
  e.respondWith((function () {
    function fromCache(fallbackResp) {
      return caches.open(CACHE_NAME).then(function (c) { return c.match(url.href); }).then(function (hit) {
        if (hit) return hit;
        if (e.request.mode === 'navigate') {
          return caches.match('./index.html').then(function (r) {
            return r || caches.match('./').then(function (r2) { return r2 || caches.match(ASSETS[0]); });
          }).then(function (shell) {
            return shell || fallbackResp || new Response('', { status: 503, statusText: 'Offline' });
          });
        }
        return fallbackResp || new Response('', { status: 503, statusText: 'Offline' });
      });
    }
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 2500) : null;
    var reqPromise = ctrl ? fetch(e.request, { signal: ctrl.signal }) : fetch(e.request);
    return reqPromise.then(function (resp) {
      if (timer) clearTimeout(timer);
      if (resp && resp.ok) {
        if (resp.status === 200 && resp.type === 'basic') {
          var copy = resp.clone();
          e.waitUntil(caches.open(CACHE_NAME).then(function (c) { return c.put(url.href, copy); }).catch(function () {}));
        }
        return resp;
      }
      return fromCache(resp);
    }).catch(function () {
      if (timer) clearTimeout(timer);
      return fromCache(null);
    });
  })());
});
