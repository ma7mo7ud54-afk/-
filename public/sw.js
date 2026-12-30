/* Sikka Safe Speed — service worker آمن.
   - cache-first للأصول الثابتة فقط (css/js/assets/manifest/صور/خطوط).
   - network-only لـ /api و/health وأي طلب غير GET: لا أكواد ولا بيانات بتتخزن أبدًا.
   - التنقل بين الصفحات network-first مع fallback للصفحة الرئيسية المخزنة offline.
   ارفع رقم الإصدار مع أي تغيير في الأصول الثابتة عشان الكاش القديم يتمسح. */
'use strict';

var CACHE_VERSION = 'v1';
var STATIC_CACHE = 'sikka-static-' + CACHE_VERSION;

var PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/sikka-logo-circle.png',
];

var STATIC_PREFIXES = ['/css/', '/js/', '/assets/'];
var STATIC_EXTENSIONS = /\.(?:css|js|png|jpe?g|webp|svg|gif|ico|woff2?|ttf|webmanifest)$/i;

function isApiOrHealth(pathname) {
  return pathname === '/api' || pathname.indexOf('/api/') === 0 || pathname === '/health';
}

function isStaticAsset(pathname) {
  if (pathname === '/manifest.webmanifest') return true;
  for (var i = 0; i < STATIC_PREFIXES.length; i += 1) {
    if (pathname.indexOf(STATIC_PREFIXES[i]) === 0) return true;
  }
  return STATIC_EXTENSIONS.test(pathname);
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(function (cache) {
      // كل أصل لوحده عشان فشل واحد ما يوقعش التثبيت كله.
      return Promise.all(PRECACHE_URLS.map(function (url) {
        return cache.add(url).catch(function () { /* هيتخزن عند أول طلب */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // حذف أي كاش قديم من إصدارات سابقة.
        return key === STATIC_CACHE ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;

  // أي POST/PUT/DELETE يروح للشبكة مباشرة ومبيتخزنش.
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return; // أصول خارجية (خرائط/CDN) من الشبكة

  // API والصحة: network-only دايمًا، من غير أي تخزين.
  if (isApiOrHealth(url.pathname)) {
    event.respondWith(fetch(request));
    return;
  }

  // التنقل: شبكة الأول، ولو offline ارجع للصفحة الرئيسية المخزنة.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(function () {
        return caches.match('/index.html').then(function (cached) {
          return cached || caches.match('/');
        });
      })
    );
    return;
  }

  // الأصول الثابتة: cache-first، وتتخزن نسخة عند أول جلب ناجح.
  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      caches.match(request).then(function (cached) {
        if (cached) return cached;
        return fetch(request).then(function (response) {
          if (response && response.ok) {
            var copy = response.clone();
            caches.open(STATIC_CACHE).then(function (cache) {
              return cache.put(request, copy);
            }).catch(function () { /* التخزين اختياري */ });
          }
          return response;
        });
      })
    );
    return;
  }

  // أي GET تاني: شبكة بس، من غير تخزين.
  event.respondWith(fetch(request));
});
