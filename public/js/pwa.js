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
      '.sikka-install-close{flex:none;width:34px;height:34px;border-radius:50%;border:1px solid rgba(255,255,255,.22);',
      'background:rgba(23,17,20,.85);color:#fff;font-size:16px;line-height:1;cursor:pointer}',
      /* شاشة الراكب: شريط صغير أسفل شارة العلامة (top-left) فوق الخريطة،
         بعيد عن اللوحة السفلية وبطاقة نقطة الالتقاط في المنتصف. */
      '.sikka-install-wrap--ride{position:absolute;z-index:590;left:16px;',
      'top:calc(max(16px, env(safe-area-inset-top)) + 68px);margin:0;max-width:min(240px,62vw)}',
      '.sikka-install-wrap--ride .sikka-install-btn{padding:8px 12px;font-size:13px}',
      '.sikka-install-wrap--ride .sikka-install-close{width:28px;height:28px;font-size:13px}',
      '#sideDrawer .sikka-install-wrap{max-width:none;margin:16px 0 4px}',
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

  // ---------- تسجيل الـservice worker ----------
  function registerServiceWorker() {
    if (!('serviceWorker' in window.navigator)) return;
    window.navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .catch(function () { /* التثبيت اختياري؛ الموقع يكمل من غيره */ });
  }

  function init() {
    injectButtons();
    if (document.readyState === 'complete') registerServiceWorker();
    else window.addEventListener('load', registerServiceWorker);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
