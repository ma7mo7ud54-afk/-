/* Sikka PWA: تسجيل الـservice worker + زر «نزّل تطبيق Sikka» في 4 مواضع.
   الزر مش داخل صفحة الحساب؛ بيتحقن ديناميكيًا من هنا من غير تعديل index.html:
     1) صفحة البداية #welcome قبل تسجيل الدخول
     2) شاشة الراكب #ride — شريط صغير أسفل شارة العلامة، ما يحجبش الخريطة ولا اللوحة
     3) القائمة الجانبية #sideDrawer
     4) شاشة السائق #drivers ورحلاتي #history
   كلها بتستدعي نفس installSikkaApp(). الإغلاق مؤقت لكل موضع لوحده
   (sessionStorage) ومش بيخفي باقي المواضع. */
(function () {
  'use strict';

  var deferredPrompt = null;
  var installed = false;

  function isStandalone() {
    return Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function isIOS() {
    var ua = window.navigator.userAgent || '';
    return /iphone|ipad|ipod/i.test(ua) ||
      (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  }

  function isAndroid() {
    return /android/i.test(window.navigator.userAgent || '');
  }

  function toast(message) {
    if (typeof window.showToast === 'function') window.showToast(message);
    else window.alert(message);
  }

  function installInstructions() {
    if (isIOS()) {
      return 'لتثبيت Sikka: دوس زر المشاركة في Safari، وبعدين «إضافة إلى الشاشة الرئيسية».';
    }
    if (isAndroid()) {
      return 'لتثبيت Sikka: افتح قائمة المتصفح (⋮) واختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
    }
    return 'لتثبيت Sikka: من قائمة المتصفح اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
  }

  // بترجع { installed: boolean } وبتعرض تعليمات عربية لو مفيش prompt جاهز.
  window.installSikkaApp = function installSikkaApp() {
    if (installed || isStandalone()) {
      hideAllButtons();
      return Promise.resolve({ installed: true, already: true });
    }
    if (deferredPrompt) {
      var promptEvent = deferredPrompt;
      deferredPrompt = null;
      return promptEvent.prompt()
        .then(function () { return promptEvent.userChoice; })
        .then(function (choice) {
          if (choice && choice.outcome === 'accepted') {
            installed = true;
            hideAllButtons();
            return { installed: true };
          }
          refreshButtons();
          return { installed: false, outcome: choice ? choice.outcome : 'dismissed' };
        })
        .catch(function () {
          toast(installInstructions());
          return { installed: false, instructions: true };
        });
    }
    toast(installInstructions());
    return Promise.resolve({
      installed: false,
      instructions: true,
      platform: isIOS() ? 'ios' : isAndroid() ? 'android' : 'other',
    });
  };

  // ---------- حقن الأزرار ----------
  var PLACEMENTS = [
    { key: 'welcome', selector: '#welcome .center-box', fallback: '#welcome' },
    { key: 'ride', selector: '#ride', variant: 'ride' },
    { key: 'drawer', selector: '#sideDrawer' },
    { key: 'driver', selector: '#drivers' },
    { key: 'history', selector: '#history' },
  ];

  function dismissedKey(key) {
    return 'sikka-install-dismissed:' + key;
  }

  function isDismissed(key) {
    try {
      return window.sessionStorage.getItem(dismissedKey(key)) === '1';
    } catch (err) {
      return false;
    }
  }

  function dismiss(key) {
    try {
      window.sessionStorage.setItem(dismissedKey(key), '1');
    } catch (err) { /* الإغلاق للجلسة دي بس */ }
  }

  function buttons() {
    return Array.prototype.slice.call(
      document.querySelectorAll('.sikka-install-wrap[data-sikka-install]')
    );
  }

  function hideAllButtons() {
    buttons().forEach(function (wrap) { wrap.hidden = true; });
  }

  // الأزرار بتظهر لو التثبيت متاح فعليًا (beforeinstallprompt) أو على
  // iOS/Android حيث تعليمات «إضافة للشاشة الرئيسية» شغالة. بتختفي كلها
  // لو standalone أو التطبيق اتثبت، وكل موضع مقفول بيختفي لوحده بس.
  function refreshButtons() {
    var canInstall = Boolean(deferredPrompt) || isIOS() || isAndroid();
    var show = canInstall && !installed && !isStandalone();
    buttons().forEach(function (wrap) {
      wrap.hidden = !show || isDismissed(wrap.getAttribute('data-sikka-install'));
    });
  }

  function injectStyle() {
    if (document.getElementById('sikka-pwa-style')) return;
    var style = document.createElement('style');
    style.id = 'sikka-pwa-style';
    style.textContent = [
      '.sikka-install-wrap{display:flex;align-items:center;gap:6px;margin:14px auto 4px;max-width:340px}',
      '.sikka-install-wrap[hidden]{display:none!important}',
      '.sikka-install-btn{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;',
      'background:#171114;color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:999px;',
      'padding:11px 16px;font:inherit;font-weight:700;font-size:15px;cursor:pointer;',
      'box-shadow:0 8px 24px rgba(0,0,0,.28)}',
      '.sikka-install-btn:active{transform:scale(.98)}',
      '.sikka-install-btn .sikka-install-dot{width:9px;height:9px;border-radius:50%;background:#A8173A;flex:none}',
      '.sikka-install-close:focus-visible{outline:3px solid rgba(240,86,124,.72);outline-offset:3px}' +
      '.sikka-install-close{flex:none;width:44px;height:44px;min-width:44px;min-height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.22);',
      'background:rgba(23,17,20,.85);color:#fff;font-size:16px;line-height:1;cursor:pointer}',
      /* شاشة الراكب: شريط صغير أسفل شارة العلامة (top-left) فوق الخريطة،
         بعيد عن اللوحة السفلية وبطاقة نقطة الالتقاط في المنتصف. */
      '.sikka-install-wrap--ride{position:absolute;z-index:590;left:16px;',
      'top:calc(max(16px, env(safe-area-inset-top)) + 68px);margin:0;max-width:min(240px,62vw)}',
      '.sikka-install-wrap--ride .sikka-install-btn{padding:8px 12px;font-size:13px}',
      '.sikka-install-wrap--ride .sikka-install-close{width:44px;height:44px;min-width:44px;min-height:44px;font-size:15px}',
      '#sideDrawer .sikka-install-wrap{max-width:none;margin:16px 0 4px}',
      '.sikka-push-wrap{margin:14px 0 4px}',
      '.sikka-push-btn{width:100%;display:flex;align-items:center;justify-content:center;gap:8px;',
      'background:rgba(255,255,255,.06);color:inherit;border:1px solid rgba(168,23,58,.45);border-radius:999px;',
      'padding:11px 16px;font:inherit;font-weight:700;font-size:15px;cursor:pointer}',
      '.sikka-push-btn:active{transform:scale(.98)}',
      '.sikka-push-btn:disabled{opacity:.55;cursor:not-allowed}',
      '.sikka-push-hint{display:block;margin-top:6px;text-align:center;font-size:12px;opacity:.75;line-height:1.6}',
    ].join('');
    document.head.appendChild(style);
  }

  function buildButton(placement) {
    var wrap = document.createElement('div');
    wrap.className = 'sikka-install-wrap' +
      (placement.variant ? ' sikka-install-wrap--' + placement.variant : '');
    wrap.setAttribute('data-sikka-install', placement.key);
    wrap.hidden = true;

    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'sikka-install-btn';
    var dot = document.createElement('span');
    dot.className = 'sikka-install-dot';
    dot.setAttribute('aria-hidden', 'true');
    button.appendChild(dot);
    button.appendChild(document.createTextNode('نزّل تطبيق Sikka'));
    button.addEventListener('click', function () { window.installSikkaApp(); });

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'sikka-install-close';
    close.setAttribute('aria-label', 'إخفاء زر تنزيل التطبيق من هنا مؤقتًا');
    close.textContent = '×';
    close.addEventListener('click', function () {
      dismiss(placement.key); // بيقفل الموضع ده بس، والباقي يفضل ظاهر
      wrap.hidden = true;
    });

    wrap.appendChild(button);
    wrap.appendChild(close);
    return wrap;
  }

  function injectButtons() {
    injectStyle();
    PLACEMENTS.forEach(function (placement) {
      if (document.querySelector('[data-sikka-install="' + placement.key + '"]')) return;
      var host = document.querySelector(placement.selector) ||
        (placement.fallback ? document.querySelector(placement.fallback) : null);
      if (!host) return;
      host.appendChild(buildButton(placement));
    });
    refreshButtons();
  }

  // ---------- أحداث التثبيت ----------
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
    refreshButtons();
  });

  window.addEventListener('appinstalled', function () {
    installed = true;
    deferredPrompt = null;
    hideAllButtons();
    toast('اتثبت تطبيق Sikka على جهازك');
  });

  // ---------- إشعارات Web Push ----------
  /* زر واحد واضح في القائمة الجانبية، والإذن بيطلب بس لما المستخدم يدوس.
     الاشتراك: VAPID public key من GET /api/push/vapid-public-key،
     الحفظ POST /api/push/subscriptions، والحذف DELETE بنفس المسار مع endpoint. */
  var swRegistrationPromise = null;
  var pushBusy = false;

  function pushSupported() {
    return Boolean(
      'serviceWorker' in window.navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  function authHeaders(json) {
    var headers = {};
    if (json) headers['Content-Type'] = 'application/json';
    try {
      var token = window.localStorage.getItem('sikka_token');
      if (token) headers.Authorization = 'Bearer ' + token;
    } catch (err) { /* من غير توكن السيرفر هيرفض ونعرض رسالة واضحة */ }
    return headers;
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = window.atob(base64);
    var output = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
    return output;
  }

  function serviceWorkerReady() {
    if (swRegistrationPromise) return swRegistrationPromise;
    registerServiceWorker();
    return swRegistrationPromise || Promise.reject(new Error('service worker unavailable'));
  }

  function fetchVapidPublicKey() {
    return window.fetch('/api/push/vapid-public-key', { headers: authHeaders(false) })
      .then(function (res) {
        if (!res.ok) throw new Error('vapid ' + res.status);
        return res.json();
      })
      .then(function (data) {
        var key = data && (data.publicKey || data.public_key || data.vapidPublicKey || data.key);
        if (!key) throw new Error('vapid missing');
        return key;
      });
  }

  function saveSubscription(subscription) {
    var json = subscription.toJSON();
    return window.fetch('/api/push/subscriptions', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ subscription: json, endpoint: json.endpoint, keys: json.keys }),
    }).then(function (res) {
      if (!res.ok) throw new Error('save subscription ' + res.status);
    });
  }

  function deleteSubscriptionOnServer(endpoint) {
    return window.fetch('/api/push/subscriptions', {
      method: 'DELETE',
      headers: authHeaders(true),
      body: JSON.stringify({ endpoint: endpoint }),
    }).then(function (res) {
      if (!res.ok && res.status !== 404) throw new Error('delete subscription ' + res.status);
    });
  }

  function currentSubscription() {
    if (!pushSupported()) return Promise.resolve(null);
    return serviceWorkerReady()
      .then(function (registration) { return registration.pushManager.getSubscription(); })
      .catch(function () { return null; });
  }

  function enablePush() {
    if (!pushSupported()) {
      toast('المتصفح ده مش بيدعم إشعارات Web Push. على iPhone لازم تثبّت Sikka على الشاشة الرئيسية الأول.');
      return Promise.resolve({ enabled: false, unsupported: true });
    }
    if (pushBusy) return Promise.resolve({ enabled: false, busy: true });
    pushBusy = true;
    refreshPushButton();
    return window.Notification.requestPermission()
      .then(function (permission) {
        if (permission !== 'granted') {
          throw new Error(permission === 'denied' ? 'denied' : 'dismissed');
        }
        return Promise.all([serviceWorkerReady(), fetchVapidPublicKey()]);
      })
      .then(function (results) {
        var registration = results[0];
        return registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(results[1]),
        });
      })
      .then(function (subscription) { return saveSubscription(subscription); })
      .then(function () {
        toast('تمام، إشعارات Sikka اتفعّلت على الجهاز ده 🔔');
        return { enabled: true };
      })
      .catch(function (error) {
        if (error && error.message === 'denied') {
          toast('الإشعارات مقفولة من المتصفح. افتح إعدادات الموقع واسمح بالإشعارات لو عايز تفعّلها.');
        } else if (error && error.message === 'dismissed') {
          toast('مفيش مشكلة، تقدر تفعّل الإشعارات أي وقت من القائمة الجانبية.');
        } else {
          toast('معرفناش نفعّل الإشعارات دلوقتي. سجّل دخولك واتأكد من النت وحاول تاني.');
        }
        return { enabled: false };
      })
      .then(function (result) {
        pushBusy = false;
        refreshPushButton();
        return result;
      });
  }

  function disablePush() {
    if (pushBusy) return Promise.resolve({ enabled: true, busy: true });
    pushBusy = true;
    refreshPushButton();
    return currentSubscription()
      .then(function (subscription) {
        if (!subscription) return null;
        var endpoint = subscription.endpoint;
        return deleteSubscriptionOnServer(endpoint)
          .catch(function () { /* هنلغي محليًا برضه، والسيرفر ينضف الاشتراك الميت */ })
          .then(function () { return subscription.unsubscribe(); });
      })
      .then(function () {
        toast('إشعارات Sikka اتقفلت على الجهاز ده.');
        return { enabled: false };
      })
      .catch(function () {
        toast('معرفناش نقفل الإشعارات دلوقتي، حاول تاني.');
        return { enabled: true };
      })
      .then(function (result) {
        pushBusy = false;
        refreshPushButton();
        return result;
      });
  }

  function pushButton() {
    return document.querySelector('[data-sikka-push]');
  }

  function refreshPushButton() {
    var wrap = pushButton();
    if (!wrap) return;
    var btn = wrap.querySelector('.sikka-push-btn');
    var hint = wrap.querySelector('.sikka-push-hint');
    if (!btn) return;
    if (!pushSupported()) {
      btn.disabled = true;
      btn.textContent = '🔔 الإشعارات مش مدعومة على المتصفح ده';
      if (hint) hint.textContent = isIOS()
        ? 'ثبّت Sikka على الشاشة الرئيسية الأول عشان الإشعارات تشتغل.'
        : '';
      return;
    }
    if (window.Notification.permission === 'denied') {
      btn.disabled = true;
      btn.textContent = '🔔 الإشعارات مقفولة من المتصفح';
      if (hint) hint.textContent = 'اسمح بالإشعارات من إعدادات الموقع في المتصفح، وبعدين ارجع هنا.';
      return;
    }
    btn.disabled = pushBusy;
    if (pushBusy) {
      btn.textContent = 'جاري التنفيذ...';
      return;
    }
    currentSubscription().then(function (subscription) {
      if (!btn.isConnected) return;
      if (subscription && window.Notification.permission === 'granted') {
        btn.textContent = '🔔 إشعارات Sikka مفعّلة — دوس للإيقاف';
        btn.setAttribute('aria-pressed', 'true');
        if (hint) hint.textContent = 'هنبعتلك تنبيهات الرحلات والرسائل بس.';
      } else {
        btn.textContent = '🔔 فعّل إشعارات Sikka';
        btn.setAttribute('aria-pressed', 'false');
        if (hint) hint.textContent = 'تنبيه لما السواق يقبل، أو توصلك رسالة في الرحلة.';
      }
    });
  }

  function injectPushButton() {
    if (pushButton()) { refreshPushButton(); return; }
    var drawer = document.querySelector('#sideDrawer');
    if (!drawer) return;
    var wrap = document.createElement('div');
    wrap.className = 'sikka-push-wrap';
    wrap.setAttribute('data-sikka-push', 'drawer');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sikka-push-btn';
    btn.textContent = '🔔 فعّل إشعارات Sikka';
    btn.addEventListener('click', function () {
      currentSubscription().then(function (subscription) {
        if (subscription && window.Notification.permission === 'granted') disablePush();
        else enablePush();
      });
    });
    var hint = document.createElement('small');
    hint.className = 'sikka-push-hint';
    wrap.appendChild(btn);
    wrap.appendChild(hint);
    drawer.appendChild(wrap);
    refreshPushButton();
  }

  window.sikkaPush = {
    enable: enablePush,
    disable: disablePush,
    status: function () {
      return currentSubscription().then(function (subscription) {
        return {
          supported: pushSupported(),
          permission: 'Notification' in window ? window.Notification.permission : 'unsupported',
          subscribed: Boolean(subscription),
        };
      });
    },
  };

  // الـservice worker بيبعت دي لو الاشتراك اتجدد من المتصفح، فنعيد حفظه.
  if ('serviceWorker' in window.navigator) {
    window.navigator.serviceWorker.addEventListener('message', function (event) {
      var data = event.data || {};
      if (data.type === 'sikka:push-subscription-changed') {
        currentSubscription().then(function (subscription) {
          if (subscription) saveSubscription(subscription).catch(function () { /* هيتحفظ عند التفعيل الجاي */ });
        });
        refreshPushButton();
      }
    });
  }

  // ---------- تسجيل الـservice worker ----------
  function registerServiceWorker() {
    if (!('serviceWorker' in window.navigator)) return;
    if (!swRegistrationPromise) {
      swRegistrationPromise = window.navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .catch(function () {
          swRegistrationPromise = null; /* التثبيت اختياري؛ الموقع يكمل من غيره */
          throw new Error('service worker registration failed');
        });
      // منع unhandled rejection لو محدش استنى التسجيل.
      swRegistrationPromise.catch(function () { /* ignore */ });
    }
  }

  function init() {
    injectButtons();
    injectPushButton();
    if (document.readyState === 'complete') registerServiceWorker();
    else window.addEventListener('load', registerServiceWorker);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
