/* Sikka PWA: تسجيل الـservice worker + كشف تحديثات المنصة جوه الصفحة
   (رسالة بملخص التحديثات وزر «حدّث الآن» بس لما نسخة جديدة تبقى جاهزة)
   + زر «نزّل تطبيق Sikka» في 4 مواضع.
   الزر مش داخل صفحة الحساب؛ بيتحقن ديناميكيًا من هنا من غير تعديل index.html:
     1) صفحة البداية #welcome قبل تسجيل الدخول
     2) شاشة الراكب #ride — شريط صغير أسفل شارة العلامة، ما يحجبش الخريطة ولا اللوحة
     3) القائمة الجانبية #sideDrawer
     4) شاشة السائق #drivers ورحلاتي #history
   كلها بتستدعي نفس installSikkaApp(). الإغلاق مؤقت لكل موضع لوحده
   (sessionStorage) ومش بيخفي باقي المواضع. */
(function () {
  'use strict';

  // pwa.js بقى يتحمّل مبكرًا من index/bootstrap عشان بانر التحديث يوصل
  // الموبايل؛ الحارس ده يمنع تكرار المستمعين لو اتطلب تاني من الثانوي.
  if (window.__sikkaPwaLoaded) return;
  window.__sikkaPwaLoaded = true;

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

  var lastToast = { message: '', at: 0 };
  function toast(message) {
    // نفس الرسالة ما تتكررش مرتين ورا بعض (ضغطة مزدوجة/تحميل مكرر).
    var now = Date.now();
    if (message === lastToast.message && now - lastToast.at < 5000) return;
    lastToast = { message: message, at: now };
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
    { key: 'drawer', selector: '#sideDrawer' },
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
      /* رسالة التحديث جوه المنصة: بتتخلق بس لما نسخة جديدة تبقى waiting،
         ولو مفيش تحديث مفيش عنصر ولا زر أصلًا في الصفحة. */
      '.sikka-update-banner{position:fixed;z-index:5000;pointer-events:auto;inset-inline:12px;',
      'bottom:calc(100px + env(safe-area-inset-bottom));margin-inline:auto;max-width:560px;',
      'display:flex;align-items:center;gap:14px;padding:14px 16px;border-radius:22px;',
      'background:linear-gradient(145deg,rgba(10,28,58,.96),rgba(23,17,20,.96));color:#fff;',
      'border:1px solid rgba(255,255,255,.28);box-shadow:0 22px 55px rgba(3,10,24,.48),inset 0 1px 0 rgba(255,255,255,.35);',
      '-webkit-backdrop-filter:blur(18px) saturate(150%);backdrop-filter:blur(18px) saturate(150%);',
      'animation:sikka-update-in .38s cubic-bezier(.2,.9,.25,1.15)}',
      '@keyframes sikka-update-in{from{opacity:0;transform:translateY(18px) scale(.98)}to{opacity:1;transform:none}}',
      '.sikka-update-copy{flex:1;min-width:0}',
      '.sikka-update-title{display:flex;align-items:center;gap:8px;font-size:17px;font-weight:800;line-height:1.35}',
      '.sikka-update-dot{flex:none;width:10px;height:10px;border-radius:50%;background:#ff3355;box-shadow:0 0 0 5px rgba(255,51,85,.18)}',
      '.sikka-update-version{font-size:12px;font-weight:700;color:#ffb3c1}',
      '.sikka-update-notes{margin:5px 0 0;padding-inline-start:18px;font-size:13.5px;line-height:1.65;color:rgba(255,255,255,.88)}',
      '.sikka-update-notes li{margin:0}',
      '.sikka-update-btn{flex:none;min-height:48px;border:0;border-radius:999px;padding:12px 20px;pointer-events:auto;touch-action:manipulation;-webkit-tap-highlight-color:transparent;',
      'background:linear-gradient(135deg,#e51b3f,#a8173a);color:#fff;font:inherit;font-size:16px;font-weight:800;cursor:pointer;',
      'box-shadow:0 10px 26px rgba(229,27,63,.38)}',
      '.sikka-update-btn:active{transform:scale(.97)}',
      '.sikka-update-btn:disabled{opacity:.65;cursor:wait;transform:none}',
      '.sikka-update-btn:focus-visible{outline:3px solid rgba(255,179,193,.85);outline-offset:3px}',
      '@media(min-width:768px){.sikka-update-banner{bottom:calc(124px + env(safe-area-inset-bottom))}}',
      '@media(max-width:480px){.sikka-update-banner{align-items:stretch;flex-direction:column;gap:10px;padding:14px}',
      '.sikka-update-btn{width:100%}}',
      '@media(prefers-reduced-motion:reduce){.sikka-update-banner{animation:none}}',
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
  var pushOperation = null;
  var pushOperationSilent = false;
  var pushSubscribed = null;
  var pushRefreshSequence = 0;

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
    registerServiceWorker();
    var registrationPromise = swRegistrationPromise ||
      Promise.reject(new Error('service worker unavailable'));
    // pushManager محتاج worker مفعّل فعليًا: serviceWorker.ready بيستنى
    // التفعيل، ومهلة أمان عشان الزر ما يعلّقش على موبايل بطيء.
    var readyPromise = window.navigator.serviceWorker.ready;
    var timeout = new Promise(function (resolve, reject) {
      window.setTimeout(function () { reject(new Error('service worker timeout')); }, 10000);
    });
    return Promise.race([
      Promise.all([registrationPromise, readyPromise]).then(function (results) {
        return results[1] || results[0];
      }),
      timeout,
    ]);
  }

  function pushHttpError(res, fallback) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      var error = new Error((data && data.error) || fallback);
      error.status = res.status;
      error.pushEnabled = data && data.push_enabled;
      throw error;
    });
  }

  function fetchVapidPublicKey() {
    return window.fetch('/api/push/vapid-public-key', { headers: authHeaders(false) })
      .then(function (res) {
        if (!res.ok) return pushHttpError(res, 'vapid ' + res.status);
        return res.json();
      })
      .then(function (data) {
        var key = data && (data.publicKey || data.public_key || data.vapidPublicKey || data.key);
        if (!key || data.enabled === false) {
          var error = new Error('إشعارات المتصفح مش مفعّلة على السيرفر لسه');
          error.code = 'push-disabled';
          throw error;
        }
        return key;
      });
  }

  function saveSubscription(subscription, retried) {
    var json = subscription.toJSON();
    return window.fetch('/api/push/subscriptions', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ subscription: json, endpoint: json.endpoint, keys: json.keys }),
    }).then(function (res) {
      if (res.ok) return null;
      // إعادة محاولة واحدة لأعطال الشبكة/السيرفر المؤقتة على الموبايل.
      if (!retried && res.status >= 500) {
        return new Promise(function (resolve) { window.setTimeout(resolve, 700); })
          .then(function () { return saveSubscription(subscription, true); });
      }
      return pushHttpError(res, 'save subscription ' + res.status);
    }, function (error) {
      if (!retried) {
        return new Promise(function (resolve) { window.setTimeout(resolve, 700); })
          .then(function () { return saveSubscription(subscription, true); });
      }
      throw error;
    });
  }

  function sameApplicationServerKey(subscription, keyBytes) {
    try {
      var current = subscription && subscription.options &&
        subscription.options.applicationServerKey;
      if (!current) return false;
      var bytes = new Uint8Array(current);
      if (bytes.length !== keyBytes.length) return false;
      for (var i = 0; i < bytes.length; i += 1) {
        if (bytes[i] !== keyBytes[i]) return false;
      }
      return true;
    } catch (err) { return false; }
  }

  // اشتراك موجود بنفس المفتاح يتعاد استخدامه؛ اشتراك قديم بمفتاح مختلف
  // (سبب شائع لفشل التفعيل على الموبايل) يتلغي ويتعمل اشتراك جديد مرة
  // واحدة بدل ما subscribe يرمي InvalidStateError كل مرة.
  function subscribePush(registration, publicKey) {
    var keyBytes = urlBase64ToUint8Array(publicKey);
    var subscribe = function () {
      return registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes,
      });
    };
    return registration.pushManager.getSubscription().then(function (existing) {
      if (existing && sameApplicationServerKey(existing, keyBytes)) return existing;
      if (existing) {
        return existing.unsubscribe().catch(function () { return false; }).then(subscribe);
      }
      return subscribe();
    }).catch(function (error) {
      if (!error || error.name !== 'InvalidStateError') throw error;
      return registration.pushManager.getSubscription()
        .then(function (existing) {
          return existing ? existing.unsubscribe().catch(function () { return false; }) : false;
        })
        .then(subscribe);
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

  function requestNotificationPermission() {
    // بعض المتصفحات القديمة بترجع undefined وبتستخدم callback بدل Promise.
    return new Promise(function (resolve, reject) {
      var settled = false;
      var done = function (permission) {
        if (!settled) { settled = true; resolve(permission); }
      };
      try {
        var result = window.Notification.requestPermission(done);
        if (result && typeof result.then === 'function') result.then(done, reject);
        else if (window.Notification.permission !== 'default') done(window.Notification.permission);
      } catch (error) {
        reject(error);
      }
    });
  }

  function enablePush() {
    if (!pushSupported()) {
      toast('المتصفح ده مش بيدعم إشعارات Web Push. على iPhone لازم تثبّت Sikka على الشاشة الرئيسية الأول.');
      return Promise.resolve({ enabled: false, unsupported: true });
    }
    // عملية واحدة بس: ضغطة تانية أو تفعيل تلقائي في الخلفية ينضموا
    // لنفس العملية بدل ما يبدأوا تفعيل تاني ويكرروا الرسالة.
    if (pushOperation) {
      if (!pushOperationSilent) return pushOperation;
      return pushOperation.then(function (result) {
        if (result && result.enabled) {
          toast('تمام، إشعارات Sikka اتفعّلت على الجهاز ده 🔔');
          return result;
        }
        return enablePush();
      });
    }
    var token = null;
    try { token = window.localStorage.getItem('sikka_token'); } catch (err) {}
    if (!token) {
      toast('سجّل دخولك الأول عشان تفعّل الإشعارات على الجهاز ده.');
      return Promise.resolve({ enabled: false, needsLogin: true });
    }
    pushBusy = true;
    refreshPushButton();
    pushOperation = requestNotificationPermission()
      .then(function (permission) {
        if (permission !== 'granted') {
          throw new Error(permission === 'denied' ? 'denied' : 'dismissed');
        }
        return Promise.all([serviceWorkerReady(), fetchVapidPublicKey()]);
      })
      .then(function (results) { return subscribePush(results[0], results[1]); })
      .then(function (subscription) { return saveSubscription(subscription); })
      .then(function () {
        pushSubscribed = true;
        toast('تمام، إشعارات Sikka اتفعّلت على الجهاز ده 🔔');
        return { enabled: true };
      })
      .catch(function (error) {
        if (error && error.message === 'denied') {
          toast('الإشعارات مقفولة من المتصفح. افتح إعدادات الموقع واسمح بالإشعارات لو عايز تفعّلها.');
        } else if (error && error.message === 'dismissed') {
          toast('مفيش مشكلة، تقدر تفعّل الإشعارات أي وقت من القائمة الجانبية.');
        } else if (error && (error.code === 'push-disabled' || error.status === 503)) {
          toast('الإشعارات لسه مش مفعّلة على السيرفر، هنشغّلها قريبًا.');
        } else if (error && error.status === 401) {
          toast('جلستك انتهت، سجّل دخولك تاني وفعّل الإشعارات.');
        } else if (error && error.name === 'NotAllowedError') {
          toast('المتصفح منع طلب الإشعارات. دوس الزر تاني واسمح بالإشعارات لما يظهر الطلب.');
        } else {
          toast('معرفناش نفعّل الإشعارات دلوقتي. اتأكد من النت وحاول تاني.');
        }
        return { enabled: false };
      })
      .then(function (result) {
        pushBusy = false;
        pushOperation = null;
        pushOperationSilent = false;
        refreshPushButton();
        return result;
      });
    return pushOperation;
  }

  function disablePush() {
    if (pushOperation) return pushOperation.then(function () { return disablePush(); });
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
        pushSubscribed = false;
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
    var refreshSequence = ++pushRefreshSequence;
    currentSubscription().then(function (subscription) {
      if (!btn.isConnected || pushBusy || refreshSequence !== pushRefreshSequence) return;
      pushSubscribed = Boolean(subscription && window.Notification.permission === 'granted');
      btn.setAttribute('data-push-subscribed', pushSubscribed ? 'true' : 'false');
      if (pushSubscribed) {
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
      if (pushBusy || pushOperation) return;
      if (pushSubscribed && window.Notification.permission === 'granted') disablePush();
      else enablePush();
    });
    var hint = document.createElement('small');
    hint.className = 'sikka-push-hint';
    wrap.appendChild(btn);
    wrap.appendChild(hint);
    drawer.appendChild(wrap);
    refreshPushButton();
  }

  /* الإشعارات توصل والهاتف مقفول/الموقع مقفول: لو الإذن ممنوح أصلًا
     والمستخدم مسجل دخول، نتأكد من أول زيارة إن الاشتراك موجود ومحفوظ
     على السيرفر من غير ما نطلب إذن تاني. */
  function ensurePushSubscription() {
    if (!pushSupported() || window.Notification.permission !== 'granted') return;
    if (pushOperation) return;
    var token = null;
    try { token = window.localStorage.getItem('sikka_token'); } catch (err) {}
    if (!token) return;
    pushOperationSilent = true;
    pushOperation = Promise.all([serviceWorkerReady(), fetchVapidPublicKey()])
      .then(function (results) { return subscribePush(results[0], results[1]); })
      .then(saveSubscription)
      .then(function () { pushSubscribed = true; return { enabled: true }; })
      .catch(function () { return { enabled: false }; })
      .then(function (result) {
        pushOperation = null;
        pushOperationSilent = false;
        refreshPushButton();
        return result;
      });
  }
  window.setTimeout(ensurePushSubscription, 1500);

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

  // ---------- تحديثات المنصة جوه الصفحة ----------
  /* القاعدة: مفيش تحديث = مفيش بانر ولا زر تحديث أصلًا. البانر بيتخلق بس
     لما registration.waiting يبقى موجود وفيه نسخة قديمة متحكمة في الصفحة،
     وملخص التحديثات بييجي من الـservice worker الجديد نفسه. */
  var CURRENT_UPDATE_VERSION = 'v107';
  function requestUpdateInfo(worker) {
    return new Promise(function (resolve) {
      var fallback = {
        version: '',
        notes: ['تحسينات وإصلاحات جديدة في منصة سكة.'],
      };
      if (!worker || typeof worker.postMessage !== 'function' ||
          typeof MessageChannel !== 'function') {
        resolve(fallback);
        return;
      }
      var settled = false;
      var channel = new MessageChannel();
      var timer = window.setTimeout(function () {
        if (!settled) { settled = true; resolve(fallback); }
      }, 900);
      channel.port1.onmessage = function (event) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        var data = event.data || {};
        var notes = cleanUpdateNotes(data.notes);
        resolve({
          version: typeof data.version === 'string' ? data.version.slice(0, 24) : '',
          notes: notes.length ? notes : fallback.notes,
        });
      };
      try {
        worker.postMessage({ type: 'sikka:get-update-info' }, [channel.port2]);
      } catch (err) {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(fallback);
        }
      }
    });
  }

  var updateTimeoutTimer = null;
  var updatePollTimer = null;

  function clearUpdateTimers() {
    if (updateTimeoutTimer) window.clearTimeout(updateTimeoutTimer);
    if (updatePollTimer) window.clearInterval(updatePollTimer);
    updateTimeoutTimer = null;
    updatePollTimer = null;
  }

  function removeUpdateBanner() {
    clearUpdateTimers();
    if (updateBanner && updateBanner.parentNode) {
      updateBanner.parentNode.removeChild(updateBanner);
    }
    updateBanner = null;
    updateBannerVersion = '';
    waitingWorker = null;
  }

  function reloadForUpdate() {
    if (updateReloading || window.__sikkaUpdateReloading) return;
    updateReloading = true;
    window.__sikkaUpdateReloading = true;
    // شيل البانر قبل إعادة التحميل عشان ما يرجعش يظهر/يومض بعدها.
    if (updateBanner && updateBanner.parentNode) {
      updateBanner.parentNode.removeChild(updateBanner);
    }
    updateBanner = null;
    clearUpdateTimers();
    window.location.reload();
  }

  function setUpdateButtonBusy(busy) {
    var button = updateBanner
      ? updateBanner.querySelector('.sikka-update-btn') : null;
    if (!button) return;
    // ضغطة واحدة بس أثناء التفعيل. مفيش حالة إعادة محاولة: لو التفعيل
    // اتأخر على الموبايل بنعمل إعادة تحميل مضمونة تجيب أحدث نسخة.
    button.disabled = Boolean(busy);
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    button.textContent = busy ? 'جاري التحديث…' : 'حدّث الآن';
    if (updateBanner) {
      updateBanner.setAttribute('data-sikka-update', busy ? 'updating' : 'ready');
    }
  }

  function applyPlatformUpdate(manual) {
    // التحديث يدوي فقط من الزر، لكن ضغطة واحدة لازم تكفي على الموبايل:
    // نبعت skip-waiting، ولو controllerchange اتأخر أو التفعيل فشل لأي
    // سبب نعيد التحميل قسرًا بدل رسالة إعادة محاولة. إعادة التحميل
    // نفسها network-first فتجيب أحدث HTML/أصول حتى لو الـSW القديم لسه
    // متحكم لحظيًا، وبعدها النسخة المنتظرة تتفعّل في الخلفية من غير بانر.
    if (!manual || updateReloading || updateRequested) return;
    window.__sikkaSilentUpdateActivation = '';
    updateRequested = true;
    setUpdateButtonBusy(true);

    var startedController = window.navigator.serviceWorker.controller;
    var target = null;
    var deadline = Date.now() + 2500;

    function checkActivated() {
      if (updateReloading) return true;
      if (window.navigator.serviceWorker.controller !== startedController ||
          (target && target.state === 'activated')) {
        reloadForUpdate();
        return true;
      }
      if (Date.now() >= deadline) {
        // مهلة التفعيل خلصت: إعادة تحميل مضمونة، مش إعادة محاولة يدوية.
        reloadForUpdate();
        return true;
      }
      return false;
    }

    function activateTarget(registration) {
      if (updateReloading) return;
      if (registration) updateRegistration = registration;
      target = registration &&
        (registration.waiting || registration.installing) || waitingWorker;
      if (!target || target.state === 'activated' || target.state === 'redundant') {
        reloadForUpdate();
        return;
      }
      waitingWorker = target;
      try {
        target.postMessage({ type: 'sikka:skip-waiting' });
      } catch (err) {
        reloadForUpdate();
        return;
      }
      if (checkActivated()) return;
      updatePollTimer = window.setInterval(checkActivated, 150);
      updateTimeoutTimer = window.setTimeout(checkActivated, 2550);
    }

    var registrationPromise;
    try {
      registrationPromise = typeof window.navigator.serviceWorker.getRegistration === 'function'
        ? window.navigator.serviceWorker.getRegistration('/')
        : serviceWorkerReady();
    } catch (err) {
      registrationPromise = Promise.reject(err);
    }
    // حتى لو getRegistration علّق على موبايل بطيء، الضغطة تنتهي بإعادة
    // تحميل مضمونة في نفس المهلة بدل زر مشغول للأبد.
    Promise.race([
      Promise.resolve(registrationPromise),
      new Promise(function (resolve, reject) {
        window.setTimeout(function () { reject(new Error('update timeout')); }, 2500);
      }),
    ]).then(activateTarget)
      .catch(function () { reloadForUpdate(); });
  }

  function showUpdateBanner(worker) {
    if (!worker || !window.navigator.serviceWorker.controller) return;
    if (waitingWorker === worker && updateBanner) return;
    waitingWorker = worker;
    requestUpdateInfo(worker).then(function (info) {
      // لو النسخة اتفعّلت/اتلغت أو جت نسخة أحدث أثناء السؤال، ما نعرضش قديم.
      if (waitingWorker !== worker) return;
      if (updateRegistration && updateRegistration.waiting &&
          updateRegistration.waiting !== worker) return;
      // الصفحة نفسها على أحدث نسخة لكن الـSW الجديد لسه waiting (مثلًا
      // إعادة التحميل المضمونة وصلت قبل اكتمال التفعيل): فعّله في الخلفية
      // من غير بانر ولا إعادة تحميل تانية.
      if (info.version && info.version === CURRENT_UPDATE_VERSION) {
        window.__sikkaSilentUpdateActivation = info.version;
        try { worker.postMessage({ type: 'sikka:skip-waiting' }); } catch (err) {}
        removeUpdateBanner();
        return;
      }
      window.__sikkaSilentUpdateActivation = '';
      injectStyle();
      removeUpdateBanner();
      clearUpdateTimers();
      updateRequested = false;
      waitingWorker = worker;
      updateBannerVersion = info.version || '';

      var banner = document.createElement('section');
      banner.className = 'sikka-update-banner';
      banner.setAttribute('data-sikka-update', 'ready');
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');
      banner.setAttribute('aria-label', 'تحديث جديد لمنصة سكة');

      var copy = document.createElement('div');
      copy.className = 'sikka-update-copy';
      var title = document.createElement('div');
      title.className = 'sikka-update-title';
      var dot = document.createElement('span');
      dot.className = 'sikka-update-dot';
      dot.setAttribute('aria-hidden', 'true');
      title.appendChild(dot);
      title.appendChild(document.createTextNode('فيه تحديث جديد لسكة'));
      if (info.version) {
        var version = document.createElement('span');
        version.className = 'sikka-update-version';
        version.textContent = info.version;
        title.appendChild(version);
      }
      copy.appendChild(title);

      var notes = document.createElement('ul');
      notes.className = 'sikka-update-notes';
      info.notes.forEach(function (note) {
        var item = document.createElement('li');
        item.textContent = note;
        notes.appendChild(item);
      });
      copy.appendChild(notes);

      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'sikka-update-btn';
      button.textContent = 'حدّث الآن';
      button.addEventListener('click', function () { applyPlatformUpdate(true); });

      banner.appendChild(copy);
      banner.appendChild(button);
      document.body.appendChild(banner);
      updateBanner = banner;
      // مفيش تفعيل تلقائي: البانر يستنى ضغطة «حدّث الآن» مرة واحدة،
      // فلا الزر يبدأ تحميل لوحده ولا البانر يرجع في حلقة.
    });
  }

  function watchInstallingWorker(worker) {
    if (!worker) return;
    if (watchedWorkers) {
      if (watchedWorkers.has(worker)) return;
      watchedWorkers.add(worker);
    }
    worker.addEventListener('statechange', function () {
      if (worker.state === 'installed' &&
          window.navigator.serviceWorker.controller) {
        showUpdateBanner(
          (updateRegistration && updateRegistration.waiting) || worker
        );
      } else if (worker.state === 'redundant' && waitingWorker === worker) {
        removeUpdateBanner();
        clearUpdateTimers();
        updateRequested = false;
      }
    });
  }

  function checkForPlatformUpdate(force) {
    if (!('serviceWorker' in window.navigator)) return Promise.resolve(false);
    var now = Date.now();
    if (!force && now - lastUpdateCheck < 60 * 1000) {
      return Promise.resolve(Boolean(waitingWorker));
    }
    lastUpdateCheck = now;
    return serviceWorkerReady().then(function (registration) {
      updateRegistration = registration;
      if (registration.waiting && window.navigator.serviceWorker.controller) {
        showUpdateBanner(registration.waiting);
        return true;
      }
      return registration.update().then(function () {
        if (registration.waiting && window.navigator.serviceWorker.controller) {
          showUpdateBanner(registration.waiting);
          return true;
        }
        if (registration.installing) watchInstallingWorker(registration.installing);
        return false;
      });
    }).catch(function () {
      return false; /* فحص التحديث اختياري؛ المنصة تكمل عادي من غير زر */
    });
  }

  function watchRegistration(registration) {
    if (!registration) return;
    updateRegistration = registration;
    if (watchedRegistrations) {
      if (watchedRegistrations.has(registration)) return;
      watchedRegistrations.add(registration);
    }
    registration.addEventListener('updatefound', function () {
      watchInstallingWorker(registration.installing);
    });
    if (registration.installing) watchInstallingWorker(registration.installing);
    if (registration.waiting && window.navigator.serviceWorker.controller) {
      showUpdateBanner(registration.waiting);
    }
  }

  window.sikkaUpdate = {
    check: function () { return checkForPlatformUpdate(true); },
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

    // النسخة الجديدة بتتفعّل على طول وتمسح الكاش القديم، فأول ما تتحكم
    // في الصفحة نعيد التحميل مرة واحدة عشان العميل يشوفها من غير refresh
    // يدوي وما يرجعش صوت/نسخة قديمة. أول تثبيت (مفيش متحكم قبل كده)
    // ما يعملش reload.
    var knownController = window.navigator.serviceWorker.controller;
    window.navigator.serviceWorker.addEventListener('controllerchange', function () {
      var nextController = window.navigator.serviceWorker.controller;
      if (!knownController) {
        // أول تثبيت/claim ما يعملش reload، بس يجهّزنا لأي تحديث بعده
        // في نفس الجلسة بدل ما نتجاهله للأبد.
        knownController = nextController;
        return;
      }
      if (nextController === knownController || updateReloading) return;
      knownController = nextController;
      if (window.__sikkaSilentUpdateActivation === CURRENT_UPDATE_VERSION) {
        window.__sikkaSilentUpdateActivation = '';
        return;
      }
      reloadForUpdate();
    });
  }

  // ---------- تسجيل الـservice worker ----------
  function registerServiceWorker() {
    if (!('serviceWorker' in window.navigator)) return;
    if (!swRegistrationPromise) {
      swRegistrationPromise = window.navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then(function (registration) {
          watchRegistration(registration);
          // فحص صريح بعد ما الصفحة تهدى، وبعدين دوريًا ومع رجوع العميل.
          window.setTimeout(function () { checkForPlatformUpdate(true); }, 0);
          return registration;
        })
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
    // ما نستناش load: على الموبايل حدث load ممكن يتأخر بملفات/صور،
    // وساعتها النسخة الجديدة تفضل waiting والبانر ما يظهرش. التسجيل
    // ومراقبة waiting/installing يبدأوا أول ما DOM يبقى جاهز.
    registerServiceWorker();
    document.addEventListener('visibilitychange', function () {
      // رجوع العميل للتطبيق على الموبايل: فحص فوري من غير throttle،
      // عشان النسخة الجديدة تنزل أول ما يفتح مش بعد دقيقة.
      if (document.visibilityState === 'visible') checkForPlatformUpdate(true);
    });
    // pageshow بيغطي الرجوع من bfcache على الموبايل (الصفحة القديمة
    // بترجع زي ما هي من غير reload)، فبنفحص التحديث فورًا.
    window.addEventListener('pageshow', function () { checkForPlatformUpdate(true); });
    window.addEventListener('focus', function () { checkForPlatformUpdate(false); });
    window.addEventListener('online', function () { checkForPlatformUpdate(true); });
    window.setInterval(function () {
      if (document.visibilityState === 'visible') checkForPlatformUpdate(false);
    }, 5 * 60 * 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
