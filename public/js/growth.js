/*
 * Sikka growth frontend: rotating banners, "خدمات Sikka" hub
 * (deliveries, subscriptions, companies, manual wallet top-up, driver
 * documents), useful empty states and admin growth tools.
 *
 * Self-contained: only needs the empty slots / entry buttons in index.html.
 * Session token key is the app's real one: localStorage 'sikka_token'.
 * All API data is HTML-escaped before it reaches innerHTML.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'sikka_token';
  var ROTATE_MS = 8000;
  var reducedMotion = false;
  try {
    reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (_) { /* older browser: keep rotation on */ }

  /* ------------------------------- helpers ------------------------------- */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function normalizeRef(value) {
    return String(value == null ? '' : value)
      .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06f0); })
      .replace(/\s+/g, '');
  }
  function esc(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function token() {
    try { return localStorage.getItem(TOKEN_KEY); } catch (_) { return null; }
  }
  function isAuthed() { return Boolean(token() || window.currentUser); }
  function me() { return window.currentUser || {}; }
  function myId() {
    var id = me().id;
    return id === undefined || id === null ? null : String(id);
  }

  function toast(message) {
    if (typeof window.showToast === 'function') { window.showToast(message); return; }
    var box = document.getElementById('toastBox');
    if (!box) return;
    var node = document.createElement('div');
    node.className = 'toast';
    node.textContent = message;
    box.appendChild(node);
    setTimeout(function () { node.remove(); }, 6000);
  }

  function goScreen(id) {
    if (typeof window.showScreen === 'function') { window.showScreen(id); return; }
    $all('.screen').forEach(function (s) { s.classList.toggle('active', s.id === id); });
    window.scrollTo(0, 0);
  }
  function closeDrawer() {
    if (typeof window.closeDrawer === 'function') { window.closeDrawer(); return; }
    var drawer = document.getElementById('sideDrawer');
    var backdrop = document.getElementById('drawerBackdrop');
    if (drawer) { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); }
    if (backdrop) { backdrop.classList.remove('show'); backdrop.hidden = true; }
  }
  function activeScreenId() {
    var active = $('.screen.active');
    return active ? active.id : '';
  }

  function friendlyError(error, fallback) {
    var message = error && error.message ? String(error.message) : '';
    if (/[\u0600-\u06FF]/.test(message)) return message;
    if (/401|unauthori[sz]ed|token|session/i.test(message)) return 'انتهت جلسة الدخول، سجّل دخولك من جديد وحاول مرة تانية.';
    if (/403|forbidden|permission/i.test(message)) return 'مش مسموح تنفيذ الطلب ده من حسابك الحالي.';
    if (/404|not found/i.test(message)) return 'البيانات المطلوبة مش موجودة أو اتغيّرت، حدّث الصفحة وحاول تاني.';
    if (/failed to fetch|network|load failed/i.test(message)) return 'مقدرناش نوصل للسيرفر، اتأكد من النت وحاول تاني.';
    return fallback || 'حصلت مشكلة، حاول تاني بعد شوية.';
  }

  /* fetch('/api/...') with the real session token; returns parsed JSON. */
  function api(path, options) {
    var opts = Object.assign({}, options || {});
    var headers = Object.assign({}, opts.headers || {});
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    if (opts.body && typeof opts.body !== 'string') {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    opts.headers = headers;
    return fetch(path, opts).then(function (res) {
      return res.text().then(function (text) {
        var data = {};
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
        if (!res.ok) {
          var err = new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data || {};
      });
    }, function (err) { throw new Error(friendlyError(err)); });
  }

  function pick(obj, keys) {
    if (!obj || typeof obj !== 'object') return undefined;
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  }
  function asArray(data, keys) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    var names = (keys || []).concat(['data', 'items', 'results']);
    for (var i = 0; i < names.length; i++) {
      if (Array.isArray(data[names[i]])) return data[names[i]];
      if (data.data && Array.isArray(data.data[names[i]])) return data.data[names[i]];
    }
    return [];
  }
  function unwrap(data, keys) {
    if (!data || typeof data !== 'object') return data;
    for (var i = 0; i < (keys || []).length; i++) {
      if (data[keys[i]] && typeof data[keys[i]] === 'object') return data[keys[i]];
    }
    if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) return data.data;
    return data;
  }
  function num(value) {
    if (value === undefined || value === null || value === '') return null;
    var parsed = Number(String(value).replace(/,/g, ''));
    return isFinite(parsed) ? parsed : null;
  }
  /* Money may arrive as EGP (price) or piasters (price_cents). */
  function moneyOf(obj, names) {
    if (!obj || typeof obj !== 'object') return null;
    for (var i = 0; i < names.length; i++) {
      var cents = num(obj[names[i] + '_cents']);
      if (cents !== null) return cents / 100;
      var value = num(obj[names[i]]);
      if (value !== null) return value;
    }
    return null;
  }
  function fmtMoney(value) {
    var amount = num(value);
    if (amount === null) return '—';
    return amount.toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' جنيه';
  }
  function fmtDate(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    return date.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
  }
  var STATUS_TEXT = {
    requested: 'مطلوب', pending: 'قيد المراجعة', open: 'مفتوح', offered: 'فيه عروض',
    accepted: 'اتقبل', assigned: 'اتعيّن سواق', picked_up: 'تم الاستلام', in_transit: 'في الطريق',
    delivered: 'اتسلّم', completed: 'اكتمل', cancelled: 'اتلغى', canceled: 'اتلغى',
    approved: 'اتقبل', rejected: 'اترفض', active: 'مفعّل', inactive: 'غير مفعّل',
    expired: 'انتهى', invited: 'دعوة مستنية ردك', member: 'عضو', owner: 'مالك',
    admin: 'مشرف', verified: 'موثّق', under_review: 'قيد المراجعة', missing: 'لسه ما اترفعش',
    paid: 'اتدفع', failed: 'فشل', maintenance: 'صيانة', ok: 'شغال', healthy: 'شغال'
  };
  function statusText(status) {
    if (!status) return 'غير معروف';
    return STATUS_TEXT[String(status).toLowerCase()] || String(status);
  }
  function statusPill(status) {
    var key = String(status || '').toLowerCase();
    var cls = 'growth-pill';
    if (['approved', 'active', 'delivered', 'completed', 'verified', 'paid', 'ok', 'healthy', 'accepted', 'member', 'owner'].indexOf(key) >= 0) cls += ' growth-pill-ok';
    if (['rejected', 'cancelled', 'canceled', 'expired', 'failed'].indexOf(key) >= 0) cls += ' growth-pill-bad';
    return '<span class="' + cls + '">' + esc(statusText(status)) + '</span>';
  }
  function safeImageUrl(value) {
    var url = String(value || '').trim();
    if (/^data:image\/(png|jpe?g|webp);base64,/i.test(url)) return url;
    if (/^https:\/\//i.test(url) || /^\/(?!\/)/.test(url)) return url;
    return '';
  }
  function busy(btn, label) {
    if (!btn) return function () {};
    var old = btn.textContent;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    if (label) btn.textContent = label;
    return function () {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      if (label && btn.isConnected) btn.textContent = old;
    };
  }
  function sessionGet(key) {
    try { return sessionStorage.getItem(key); } catch (_) { return null; }
  }
  function sessionSet(key, value) {
    try { sessionStorage.setItem(key, value); } catch (_) { /* private mode */ }
  }

  /* Compress an image file to a JPEG data URL of roughly <= 350KB. */
  function compressImage(file, maxBytes) {
    var limit = maxBytes || 350 * 1024;
    return new Promise(function (resolve, reject) {
      if (!file) { reject(new Error('اختار صورة الأول.')); return; }
      if (!/^image\//.test(file.type || '')) { reject(new Error('الملف لازم يكون صورة.')); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        try {
          var maxDim = 1280;
          var scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          var quality = 0.82;
          var dataUrl = '';
          for (var attempt = 0; attempt < 8; attempt++) {
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
            canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
            var ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            dataUrl = canvas.toDataURL('image/jpeg', quality);
            var bytes = Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);
            if (bytes <= limit) break;
            if (quality > 0.45) quality -= 0.12;
            else scale *= 0.75;
          }
          resolve(dataUrl);
        } catch (err) { reject(new Error('معرفناش نجهّز الصورة، جرّب صورة تانية.')); }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('معرفناش نقرا الصورة دي، جرّب صورة تانية.'));
      };
      img.src = url;
    });
  }

  function myLocation() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) { reject(new Error('المتصفح مش بيدعم تحديد الموقع.')); return; }
      navigator.geolocation.getCurrentPosition(
        function (pos) { resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
        function () { reject(new Error('معرفناش نجيب موقعك، اسمح بالموقع أو اكتب الإحداثيات يدويًا.')); },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
      );
    });
  }

  /* ------------------------- banners / promo cards ------------------------ */

  var homeData = null;          /* GET /api/growth/home, best effort */
  var bannerCache = {};         /* placement -> real banners array */
  var bannerLoading = {};
  var slotState = new WeakMap();/* slot -> {cards, index, timer, paused} */

  function fallbackCards(placement) {
    var points = homeData && pick(unwrap(homeData, ['home']), ['loyalty_points', 'points']);
    var referral = homeData && pick(unwrap(homeData, ['home']), ['referral_code', 'invite_code']);
    var pool = {
      coupon: { id: 'fb-coupon', kicker: 'عروض Sikka', title: 'عندك كوبون خصم؟ جرّبه في مشوارك الجاي', body: 'اكتب كود الخصم في خانة الكوبون قبل ما تطلب وشوف السعر بعد الخصم على طول.', cta: 'اطلب مشوار', action: 'coupon' },
      invite: { id: 'fb-invite', kicker: 'دعوة صديق', title: referral ? 'ادعُ صحابك بكودك: ' + referral : 'ادعُ صحابك يركبوا مع سكة', body: 'شارك رابط Sikka مع صحابك، وكل ما حد يسجّل بكود دعوتك تكسبوا انتوا الاتنين حسب العرض المتاح.', cta: 'شارك الدعوة', action: 'invite' },
      points: { id: 'fb-points', kicker: 'نقاط الولاء', title: points !== undefined && points !== null ? 'عندك ' + points + ' نقطة ولاء' : 'اجمع نقاط مع كل مشوار', body: 'نقاط الولاء بتتجمع من مشاويرك المكتملة وتقدر تستخدمها في خصومات لما تكون متاحة في حسابك.', cta: 'شوف نقاطي', action: 'features:money' },
      install: { id: 'fb-install', kicker: 'تطبيق Sikka', title: 'نزّل Sikka على موبايلك', body: 'ثبّت المنصة على شاشتك الرئيسية عشان تطلب مشوارك بضغطة واحدة ومن غير ما تفتح المتصفح كل مرة.', cta: 'تنزيل التطبيق', action: 'install' },
      driver: { id: 'fb-driver', kicker: 'اكسب مع سكة', title: 'عندك عربية؟ اشتغل سواق مع Sikka', body: 'فعّل وضع السائق على نفس حسابك، استقبل طلبات قريبة منك، واكسب من مشاويرك بعمولة واضحة من الأول.', cta: 'فعّل وضع السائق', action: 'screen:driverActivate' },
      delivery: { id: 'fb-delivery', kicker: 'توصيل طرود', title: 'عايز توصّل طرد أو أوراق؟', body: 'ابعت طردك مع سواق Sikka بسعر تقترحه انت، وتابع الاستلام والتسليم بأكواد PIN آمنة.', cta: 'وصّل طرد', action: 'hub:deliveries' },
      subscription: { id: 'fb-subscription', kicker: 'اشتراكات Sikka', title: 'بتتحرك كتير؟ الاشتراك هيوفّر عليك', body: 'خطط اشتراك بخصومات ومزايا على المشاوير والتوصيل، وبتدفع من محفظتك الداخلية.', cta: 'شوف الخطط', action: 'hub:subscriptions' },
      safety: { id: 'fb-safety', kicker: 'أمانك أولًا', title: 'شارك رحلتك مع حد تثق فيه', body: 'من صفحة الأمان تقدر تبعت رابط متابعة مؤقت لرحلتك الجارية وتضيف جهة اتصال للطوارئ.', cta: 'إعدادات الأمان', action: 'screen:safety' },
      saved: { id: 'fb-saved', kicker: 'أماكن محفوظة', title: 'احفظ البيت والشغل واطلب أسرع', body: 'الأماكن المحفوظة والمشاوير المجدولة بتخلي طلبك الجاي في ثواني من غير ما تدوّر على العنوان كل مرة.', cta: 'الأماكن المحفوظة', action: 'screen:savedPlaces' },
      topup: { id: 'fb-topup', kicker: 'المحفظة الداخلية', title: 'اشحن محفظتك وادفع من غير كاش', body: 'اشحن رصيدك بتحويل يدوي من محفظتك المصرية أو إنستاباي، وادفع مشاويرك واشتراكاتك من الرصيد.', cta: 'اشحن المحفظة', action: 'hub:topup' },
      company: { id: 'fb-company', kicker: 'حسابات الشركات', title: 'مشاوير فريقك في حساب شركة واحد', body: 'اعمل حساب شركة، ضيف أعضاء فريقك، وتابع تقارير وفواتير المشاوير من مكان واحد.', cta: 'حساب شركة', action: 'hub:companies' },
      documents: { id: 'fb-documents', kicker: 'توثيق السائق', title: 'وثّق مستنداتك وكسب ثقة الركاب', body: 'ارفع صورة البطاقة ورخصة القيادة ورخصة العربية عشان حسابك يبقى موثّق ويظهر للركاب بعلامة التوثيق.', cta: 'ارفع المستندات', action: 'hub:documents' },
      storexia: { id: 'fb-storexia', kicker: 'من Storexia', title: 'Sikka من تطوير Storexia', body: 'محتاج موقع أو متجر إلكتروني لشغلك؟ شوف خدمات Storexia لتطوير المواقع والمتاجر.', cta: 'زور Storexia', action: 'external:https://storexia.site' },
      ride: { id: 'fb-ride', kicker: 'مشوارك الجاي', title: 'رايح فين النهاردة؟', body: 'حدّد وجهتك من الخريطة، شوف السعر قبل ما تطلب، وادفع كاش أو من المحفظة الداخلية.', cta: 'اطلب مشوار', action: 'screen:ride' }
    };
    var byPlacement = {
      landing: ['delivery', 'subscription', 'driver', 'install', 'storexia'],
      home: ['coupon', 'delivery', 'subscription', 'invite', 'storexia'],
      drawer: ['delivery', 'points', 'invite', 'subscription', 'storexia'],
      rider_sheet: ['coupon', 'delivery', 'saved', 'subscription'],
      waiting_offers: ['points', 'invite', 'safety', 'delivery'],
      post_ride: ['points', 'invite', 'subscription', 'delivery'],
      driver_idle: ['documents', 'delivery', 'subscription', 'invite'],
      account: ['subscription', 'topup', 'company', 'points', 'safety'],
      history_empty: ['ride', 'delivery', 'coupon', 'saved']
    };
    var names = byPlacement[placement] || ['delivery', 'subscription', 'invite'];
    return names.map(function (name) { return pool[name]; }).filter(Boolean);
  }

  function normalizeBanner(raw, placement) {
    if (!raw || typeof raw !== 'object') return null;
    var title = pick(raw, ['title', 'headline', 'name']);
    if (!title) return null;
    return {
      id: pick(raw, ['id', 'banner_id']),
      real: true,
      kicker: pick(raw, ['kicker', 'badge', 'category']) || 'Sikka',
      title: String(title),
      body: String(pick(raw, ['body', 'subtitle', 'description', 'text']) || ''),
      cta: String(pick(raw, ['cta_label', 'cta_text', 'button_text', 'cta']) || 'اعرف أكتر'),
      url: pick(raw, ['cta_url', 'url', 'link', 'action_url', 'href']),
      action: pick(raw, ['action', 'cta_action']),
      image: safeImageUrl(pick(raw, ['image_url', 'image', 'imageUrl'])),
      placement: placement
    };
  }

  function loadBanners(placement) {
    if (bannerCache[placement]) return Promise.resolve(bannerCache[placement]);
    if (bannerLoading[placement]) return bannerLoading[placement];
    /* Banners bundled in /api/growth/home win without an extra request. */
    var fromHome = [];
    if (homeData) {
      asArray(homeData, ['banners']).forEach(function (raw) {
        var p = pick(raw, ['placement', 'position']);
        if (!p || p === placement) {
          var banner = normalizeBanner(raw, placement);
          if (banner) fromHome.push(banner);
        }
      });
    }
    if (fromHome.length) {
      bannerCache[placement] = fromHome;
      return Promise.resolve(fromHome);
    }
    bannerLoading[placement] = api('/api/banners?placement=' + encodeURIComponent(placement))
      .then(function (data) {
        var list = asArray(data, ['banners'])
          .map(function (raw) { return normalizeBanner(raw, placement); })
          .filter(Boolean);
        bannerCache[placement] = list;
        return list;
      })
      .catch(function () {
        bannerCache[placement] = [];
        return [];
      })
      .then(function (list) {
        delete bannerLoading[placement];
        return list;
      });
    return bannerLoading[placement];
  }

  /* One impression / click per banner + placement + session. */
  function bannerEvent(banner, placement, type) {
    if (!banner || !banner.real || banner.id === undefined || banner.id === null) return;
    var key = 'growth_evt_' + type + '_' + placement + '_' + banner.id;
    if (sessionGet(key)) return;
    sessionSet(key, '1');
    try {
      fetch('/api/banners/' + encodeURIComponent(banner.id) + '/event', {
        method: 'POST',
        keepalive: true,
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          token() ? { Authorization: 'Bearer ' + token() } : {}
        ),
        body: JSON.stringify({ event: type, type: type, placement: placement })
      }).catch(function () { /* analytics must never break the UI */ });
    } catch (_) { /* ignore */ }
  }

  function runBannerAction(card) {
    var action = String(card.action || '');
    var url = String(card.url || '');
    if (action.indexOf('hub:') === 0) { openHub(action.slice(4)); return; }
    if (action.indexOf('screen:') === 0) {
      closeDrawer();
      if (!isAuthed() && action !== 'screen:driverActivate') { goScreen('login'); return; }
      goScreen(action.slice(7));
      return;
    }
    if (action.indexOf('features:') === 0) {
      closeDrawer();
      if (typeof window.openSikkaFeatures === 'function') window.openSikkaFeatures(action.slice(9));
      else if (isAuthed()) goScreen('ride');
      else goScreen('login');
      return;
    }
    if (action === 'install') {
      if (typeof window.installSikkaApp === 'function') window.installSikkaApp();
      else toast('من قائمة المتصفح اختار «إضافة إلى الشاشة الرئيسية» لتثبيت Sikka.');
      return;
    }
    if (action === 'coupon') {
      closeDrawer();
      if (!isAuthed()) { goScreen('login'); return; }
      goScreen('ride');
      setTimeout(function () {
        var input = document.getElementById('couponCode');
        if (input) { input.scrollIntoView({ block: 'center' }); input.focus(); }
      }, 350);
      return;
    }
    if (action === 'invite') {
      var referral = homeData && pick(unwrap(homeData, ['home']), ['referral_code', 'invite_code']);
      var text = 'جرّب Sikka Safe Speed لمشاويرك وتوصيل طرودك' +
        (referral ? ' وسجّل بكود دعوتي: ' + referral : '') + ' — https://sikka.storexia.site';
      if (navigator.share) {
        navigator.share({ title: 'Sikka Safe Speed', text: text, url: 'https://sikka.storexia.site' }).catch(function () {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(
          function () { toast('اتنسخ نص الدعوة، ابعته لصحابك.'); },
          function () { toast(text); }
        );
      } else toast(text);
      return;
    }
    if (action.indexOf('external:') === 0) {
      window.open(action.slice(9), '_blank', 'noopener');
      return;
    }
    if (url) {
      if (/^https:\/\//i.test(url)) { window.open(url, '_blank', 'noopener'); return; }
      if (url.charAt(0) === '#') {
        var screenId = url.slice(1);
        if (document.getElementById(screenId)) { closeDrawer(); goScreen(screenId); return; }
      }
      if (url.charAt(0) === '/') { window.location.href = url; return; }
    }
    openHub('deliveries');
  }

  function renderSlot(slot) {
    var placement = slot.getAttribute('data-growth-placement');
    if (!placement) return;
    if (sessionGet('growth_dismissed_' + placement)) {
      slot.hidden = true;
      stopSlotTimer(slot);
      return;
    }
    loadBanners(placement).then(function (real) {
      if (sessionGet('growth_dismissed_' + placement)) { slot.hidden = true; return; }
      var cards = real.concat(fallbackCards(placement));
      /* De-dupe by id/title so a real banner never repeats as fallback. */
      var seen = {};
      cards = cards.filter(function (card) {
        var key = String(card.id || card.title);
        if (seen[key]) return false;
        seen[key] = true;
        return true;
      });
      if (!cards.length) { slot.hidden = true; return; }
      var previous = slotState.get(slot);
      var index = previous ? Math.min(previous.index, cards.length - 1) : 0;
      slotState.set(slot, { cards: cards, index: index, timer: null, paused: false });
      slot.hidden = false;
      paintSlot(slot);
      startSlotTimer(slot);
    });
  }

  function paintSlot(slot) {
    var state = slotState.get(slot);
    if (!state || !state.cards.length) return;
    var placement = slot.getAttribute('data-growth-placement');
    var card = state.cards[state.index];
    var dots = state.cards.map(function (_, i) {
      return '<button type="button" class="growth-dot" data-growth-dot="' + i + '"' +
        ' aria-label="بطاقة ' + (i + 1) + ' من ' + state.cards.length + '"' +
        (i === state.index ? ' aria-current="true"' : '') + '></button>';
    }).join('');
    slot.innerHTML =
      '<article class="growth-banner" aria-roledescription="بطاقة عرض" aria-label="' + esc(card.title) + '">' +
        (card.image ? '<img class="growth-banner-img" src="' + esc(card.image) + '" alt="" width="800" height="300" loading="lazy" decoding="async" onerror="this.remove()" />' : '') +
        '<span class="growth-banner-kicker">' + esc(card.kicker || 'Sikka') + '</span>' +
        '<h3>' + esc(card.title) + '</h3>' +
        (card.body ? '<p>' + esc(card.body) + '</p>' : '') +
        '<div class="growth-banner-actions">' +
          '<button type="button" class="growth-banner-cta" data-growth-cta>' + esc(card.cta || 'اعرف أكتر') + '</button>' +
          (state.cards.length > 1 ? '<div class="growth-dots" role="group" aria-label="التنقل بين البطاقات">' + dots + '</div>' : '') +
        '</div>' +
        '<button type="button" class="growth-banner-close" data-growth-close aria-label="إخفاء البطاقات دي في الجلسة دي">✕</button>' +
      '</article>';

    var bannerEl = $('.growth-banner', slot);
    bannerEvent(card, placement, 'impression');

    $('[data-growth-close]', slot).addEventListener('click', function () {
      sessionSet('growth_dismissed_' + placement, '1');
      stopSlotTimer(slot);
      slot.hidden = true;
      slot.innerHTML = '';
    });
    $('[data-growth-cta]', slot).addEventListener('click', function () {
      bannerEvent(card, placement, 'click');
      runBannerAction(card);
    });
    $all('[data-growth-dot]', slot).forEach(function (dot) {
      dot.addEventListener('click', function () {
        state.index = Number(dot.getAttribute('data-growth-dot')) || 0;
        paintSlot(slot);
        startSlotTimer(slot);
      });
    });
    bannerEl.addEventListener('mouseenter', function () { state.paused = true; });
    bannerEl.addEventListener('mouseleave', function () { state.paused = false; });
    bannerEl.addEventListener('focusin', function () { state.paused = true; });
    bannerEl.addEventListener('focusout', function () { state.paused = false; });
  }

  function startSlotTimer(slot) {
    stopSlotTimer(slot);
    var state = slotState.get(slot);
    if (!state || state.cards.length < 2 || reducedMotion) return;
    state.timer = setInterval(function () {
      if (state.paused || document.hidden || slot.hidden || !slot.isConnected) return;
      /* Only rotate when actually on screen (active screen / open drawer). */
      var screen = slot.closest('.screen');
      if (screen && !screen.classList.contains('active')) return;
      var drawer = slot.closest('#sideDrawer');
      if (drawer && !drawer.classList.contains('open')) return;
      state.index = (state.index + 1) % state.cards.length;
      paintSlot(slot);
    }, ROTATE_MS);
  }
  function stopSlotTimer(slot) {
    var state = slotState.get(slot);
    if (state && state.timer) { clearInterval(state.timer); state.timer = null; }
  }

  function refreshSlots() {
    $all('[data-growth-placement]').forEach(function (slot) {
      if (!slot.hasAttribute('data-growth-dynamic')) renderSlot(slot);
    });
    scanDynamic();
  }

  /* ------------- dynamic slots + useful empty states (DOM watch) -------- */

  function listIsEmpty(list) {
    if (!list) return false;
    var text = (list.textContent || '').trim();
    if (!text || /جاري التحميل/.test(text)) return false;
    if (list.querySelector('.card, .ride-item, [data-ride-id]')) return false;
    return /مفيش|لا توجد|لا يوجد|فارغ/.test(text) || list.children.length === 0;
  }
  function listHasStatus(list, statuses) {
    if (!list) return false;
    return statuses.some(function (status) {
      return Boolean(list.querySelector('[data-ride-status="' + status + '"]'));
    });
  }

  var EMPTY_CTAS = [
    {
      listId: 'historyList', key: 'history',
      title: 'لسه مفيش طلبات في سجلك',
      body: 'أول مشوار أو طرد توصّله هيظهر هنا. ابدأ دلوقتي:',
      actions: [
        { label: 'اطلب رحلة', run: function () { goScreen('ride'); } },
        { label: 'وصّل طرد', run: function () { openHub('deliveries'); } }
      ]
    },
    {
      listId: 'ridesList', key: 'rides',
      title: 'لسه ما طلبتش مشاوير',
      body: 'اطلب أول مشوار وشوف السعر قبل ما تطلب، أو وصّل طرد لحد قريب منك.',
      actions: [
        { label: 'اطلب رحلة', run: function () { goScreen('ride'); } },
        { label: 'وصّل طرد', run: function () { openHub('deliveries'); } }
      ]
    },
    {
      listId: 'driverRidesList', key: 'driverRides',
      title: 'لسه ما قبلتش رحلات كسواق',
      body: 'افتح الرحلات المتاحة واقبل أول مشوار، ووثّق مستنداتك عشان الركاب يثقوا فيك أكتر.',
      actions: [
        { label: 'الرحلات المتاحة', run: function () { goScreen('drivers'); } },
        { label: 'مستندات السائق', run: function () { openHub('documents'); } }
      ]
    },
    {
      listId: 'driversList', key: 'drivers',
      title: 'مفيش رحلات متاحة دلوقتي',
      body: 'استغل وقت الانتظار: راجع مستنداتك أو شوف طلبات توصيل الطرود المتاحة للسواقين.',
      actions: [
        { label: 'طلبات توصيل متاحة', run: function () { openHub('deliveries'); } },
        { label: 'مستنداتي', run: function () { openHub('documents'); } }
      ]
    },
    {
      listId: 'notificationsList', key: 'notifications',
      title: 'مفيش إشعارات لحد دلوقتي',
      body: 'إشعارات حالة رحلاتك وعروض Sikka هتظهر هنا. لحد ما توصل، شوف أحدث العروض والخدمات.',
      actions: [
        { label: 'اطلب رحلة', run: function () { goScreen('ride'); } },
        { label: 'خدمات Sikka', run: function () { openHub('deliveries'); } }
      ]
    },
    {
      listId: 'savedPlacesList', key: 'savedPlaces',
      title: 'لسه ما حفظتش أماكن',
      body: 'احفظ البيت والشغل من النموذج اللي فوق عشان تطلب مشوارك الجاي في ثواني.',
      actions: [
        { label: 'احفظ مكان', run: function () {
            var input = $('#savedPlaceForm input[name="name"]');
            if (input) { input.scrollIntoView({ block: 'center' }); input.focus(); }
          } },
        { label: 'اطلب رحلة', run: function () { goScreen('ride'); } }
      ]
    }
  ];

  function scanEmptyStates() {
    EMPTY_CTAS.forEach(function (config) {
      var list = document.getElementById(config.listId);
      if (!list) return;
      var existing = list.querySelector('[data-growth-empty="' + config.key + '"]');
      if (!listIsEmpty(list)) {
        if (existing) existing.remove();
        return;
      }
      if (existing) return; /* never duplicate on re-render */
      var box = document.createElement('div');
      box.className = 'growth-empty';
      box.setAttribute('data-growth-empty', config.key);
      box.innerHTML = '<h3>' + esc(config.title) + '</h3><p>' + esc(config.body) + '</p>' +
        '<div class="growth-empty-actions"></div>';
      var actionsBox = $('.growth-empty-actions', box);
      config.actions.forEach(function (action, i) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'growth-btn growth-btn-small' + (i ? ' growth-btn-ghost' : '');
        btn.textContent = action.label;
        btn.addEventListener('click', action.run);
        actionsBox.appendChild(btn);
      });
      list.appendChild(box);
    });
  }

  function setDynamicSlot(id, visible) {
    var slot = document.getElementById(id);
    if (!slot) return;
    if (visible && slot.hidden && !sessionGet('growth_dismissed_' + slot.getAttribute('data-growth-placement'))) {
      renderSlot(slot);
    } else if (!visible && !slot.hidden) {
      stopSlotTimer(slot);
      slot.hidden = true;
    }
  }

  function scanDynamic() {
    var ridesList = document.getElementById('ridesList');
    var historyList = document.getElementById('historyList');
    var driverRidesList = document.getElementById('driverRidesList');
    var driversList = document.getElementById('driversList');
    /* Waiting for driver offers on a requested rider ride. */
    setDynamicSlot('growthWaitingSlot',
      listHasStatus(ridesList, ['requested']) || listHasStatus(historyList, ['requested']));
    /* Just finished a ride. */
    setDynamicSlot('growthPostRideSlot',
      listHasStatus(ridesList, ['completed']) || listHasStatus(historyList, ['completed']));
    /* Driver idle: no accepted rides / nothing available. */
    setDynamicSlot('growthDriverIdleSlot',
      listIsEmpty(driverRidesList) || listIsEmpty(driversList));
    /* Empty history. */
    setDynamicSlot('growthHistorySlot', listIsEmpty(historyList));
    scanEmptyStates();
    maybeBuildAdmin();
  }

  var scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = null;
      scanDynamic();
    }, 250);
  }

  /* --------------------------- services hub ------------------------------ */

  var hubBuilt = false;
  var hubReturnScreen = 'ride';
  var hubLoaded = {}; /* section -> true once loaded in this visit */

  var HUB_SECTIONS = [
    ['deliveries', 'وصّل طرد', '📦', 'ابعت حاجة مع سواق وتابعها بكود استلام وتسليم'],
    ['subscriptions', 'الاشتراكات', '⭐', 'خطط توفر عليك لو بتتحرك كتير'],
    ['companies', 'حساب شركة', '🏢', 'مشاوير فريقك وحد إنفاق وتقارير في مكان واحد'],
    ['topup', 'شحن المحفظة', '👛', 'اشحن رصيدك بتحويل يدوي وادفع من غير كاش'],
    ['documents', 'مستندات السواق', '🪪', 'ارفع بطاقتك ورخصتك عشان علامة التوثيق']
  ];
  var hubSection = 'overview';
  function canSeeHubSection(section) {
    if (section === 'documents') return me().role === 'driver' || me().role === 'admin' || Boolean(me().is_driver);
    if (section === 'companies') return me().role === 'admin' || Boolean(me().company_id || me().company_role || me().is_company_member);
    return true;
  }
  function visibleHubSections() {
    return HUB_SECTIONS.filter(function (section) { return canSeeHubSection(section[0]); });
  }

  function buildHub() {
    if (hubBuilt) return document.getElementById('growthHub');
    var app = $('.app') || document.body;
    var hub = document.createElement('section');
    hub.id = 'growthHub';
    hub.className = 'screen';
    hub.setAttribute('aria-label', 'خدمات Sikka');
    hub.innerHTML =
      '<header class="top-bar">' +
        '<button class="back" type="button" id="growthHubBack" aria-label="رجوع">→</button>' +
        '<h2>خدمات Sikka</h2>' +
        '<button class="btn-outline small" type="button" id="growthHubRefresh">تحديث</button>' +
      '</header>' +
      '<div class="growth-hero"><h2>عايز تعمل إيه؟</h2>' +
      '<p>اختار خدمة واحدة، وهنمشي معاك خطوة بخطوة من غير زحمة أزرار.</p></div>' +
      '<label class="simple-search"><span aria-hidden="true">⌕</span>' +
        '<input type="search" id="growthHubSearch" placeholder="دوّر على خدمة…" aria-label="دوّر على خدمة" autocomplete="off"></label>' +
      '<div class="simple-back-row" id="growthHubBackRow" hidden>' +
        '<button type="button" class="simple-back-btn" id="growthHubAll">→ كل الخدمات</button></div>' +
      '<div class="simple-group-grid" id="growthHubCards"></div>' +
      '<div class="growth-tabs" role="tablist" aria-label="أقسام خدمات Sikka">' +
        HUB_SECTIONS.map(function (section) {
          return '<button type="button" class="growth-tab" role="tab" aria-selected="false" ' +
            'data-growth-tab="' + section[0] + '">' + esc(section[1]) + '</button>';
        }).join('') +
      '</div>' +
      HUB_SECTIONS.map(function (section) {
        return '<div class="growth-panel" id="growthPanel-' + section[0] + '" data-growth-panel="' +
          section[0] + '" hidden></div>';
      }).join('') +
      '<details class="simple-disclosure" id="growthHubMore"><summary>خدمات تانية ممكن تحتاجها</summary>' +
      '<div class="simple-disclosure-body"><div class="simple-subgrid" id="growthHubMoreCards"></div></div></details>';
    app.appendChild(hub);
    hubBuilt = true;

    $('#growthHubBack', hub).addEventListener('click', function () {
      goScreen(document.getElementById(hubReturnScreen) ? hubReturnScreen : 'ride');
    });
    $('#growthHubRefresh', hub).addEventListener('click', function () {
      var current = $('.growth-tab[aria-selected="true"]', hub);
      var section = hubSection && hubSection !== 'overview' ? hubSection : 'overview';
      hubLoaded = {};
      if (section !== 'overview') loadHubSection(section, true);
    });
    $all('[data-growth-tab]', hub).forEach(function (tab) {
      tab.addEventListener('click', function () {
        selectHubSection(tab.getAttribute('data-growth-tab'));
      });
    });
    $('#growthHubAll', hub).addEventListener('click', function () { selectHubSection('overview'); });
    $('#growthHubSearch', hub).addEventListener('input', function (event) {
      renderHubCards(event.target.value);
    });
    renderHubCards('');
    return hub;
  }

  function renderHubCards(query) {
    var hub = document.getElementById('growthHub');
    if (!hub) return;
    query = String(query || '').trim().toLowerCase();
    var primary = ['deliveries', 'subscriptions', 'topup'];
    var sections = HUB_SECTIONS.filter(function (section) {
      var haystack = (section[1] + ' ' + section[3]).toLowerCase();
      return !query || haystack.indexOf(query) >= 0;
    });
    function card(section) {
      return '<button type="button" class="simple-group-card" data-growth-card="' + section[0] + '">' +
        '<span class="simple-icon" aria-hidden="true">' + section[2] + '</span>' +
        '<strong>' + esc(section[1]) + '</strong><small>' + esc(section[3]) + '</small>' +
        '<span class="simple-arrow" aria-hidden="true">‹</span></button>';
    }
    var main = sections.filter(function (section) {
      return primary.indexOf(section[0]) >= 0 && canSeeHubSection(section[0]);
    });
    var more = sections.filter(function (section) { return primary.indexOf(section[0]) < 0; });
    $('#growthHubCards', hub).innerHTML = main.length ? main.map(card).join('') :
      '<p class="simple-empty-search">مش لاقيين خدمة بالاسم ده. جرّب كلمة أبسط.</p>';
    $('#growthHubMoreCards', hub).innerHTML = more.map(card).join('');
    $('#growthHubMore', hub).hidden = !more.length;
    if (query) $('#growthHubMore', hub).open = true;
    $all('[data-growth-card]', hub).forEach(function (btn) {
      btn.addEventListener('click', function () { selectHubSection(btn.getAttribute('data-growth-card')); });
    });
  }

  function selectHubSection(section) {
    buildHub();
    if (section !== 'overview' && !canSeeHubSection(section) && section !== 'companies' && section !== 'documents') {
      section = 'overview';
    }
    hubSection = section || 'overview';
    var overview = hubSection === 'overview';
    $('#growthHubCards').hidden = !overview;
    $('#growthHubMore').hidden = !overview || !$('#growthHubMoreCards').children.length;
    $('#growthHubSearch').closest('.simple-search').hidden = !overview;
    $('#growthHubBackRow').hidden = overview;
    var tabs = $('.growth-tabs');
    tabs.className = 'growth-tabs' + (overview ? '' : ' simple-subnav');
    $all('[data-growth-tab]').forEach(function (tab) {
      var key = tab.getAttribute('data-growth-tab');
      tab.hidden = overview || (!canSeeHubSection(key) && key !== hubSection);
      tab.setAttribute('aria-selected', key === hubSection ? 'true' : 'false');
    });
    $all('[data-growth-panel]').forEach(function (panel) {
      panel.hidden = overview || panel.getAttribute('data-growth-panel') !== hubSection;
    });
    if (!overview) loadHubSection(hubSection, false);
  }

  function openHub(section) {
    closeDrawer();
    if (!isAuthed()) {
      toast('سجّل دخولك الأول عشان تستخدم خدمات Sikka.');
      goScreen('login');
      return;
    }
    var current = activeScreenId();
    if (current && current !== 'growthHub' && current !== 'landing') hubReturnScreen = current;
    buildHub();
    goScreen('growthHub');
    selectHubSection(section || 'overview');
  }

  function panel(section) { return document.getElementById('growthPanel-' + section); }

  function loadHubSection(section, force) {
    if (!force && hubLoaded[section]) return;
    hubLoaded[section] = true;
    var loaders = {
      deliveries: loadDeliveries,
      subscriptions: loadSubscriptions,
      companies: loadCompanies,
      topup: loadTopup,
      documents: loadDocuments
    };
    if (loaders[section]) loaders[section]();
  }

  function panelLoading(section, message) {
    var box = panel(section);
    if (box) box.innerHTML = '<p class="growth-loading">' + esc(message || 'جاري التحميل...') + '</p>';
  }
  function panelError(section, error, retrySection) {
    var box = panel(section);
    if (!box) return;
    box.innerHTML = '<div class="growth-card"><p class="growth-error">' +
      esc(friendlyError(error, 'معرفناش نحمّل القسم ده دلوقتي.')) + '</p>' +
      '<div class="growth-row"><button type="button" class="growth-btn growth-btn-small" data-growth-retry>حاول تاني</button></div></div>';
    $('[data-growth-retry]', box).addEventListener('click', function () {
      hubLoaded[retrySection || section] = false;
      loadHubSection(retrySection || section, true);
    });
  }
  function field(label, inner, span2) {
    return '<label' + (span2 ? ' class="growth-span-2"' : '') + '>' + esc(label) + inner + '</label>';
  }
  function input(name, type, attrs) {
    return '<input name="' + esc(name) + '" type="' + esc(type || 'text') + '" ' + (attrs || '') + ' />';
  }

  /* ------------------------------ deliveries ----------------------------- */

  var deliveryTab = 'mine'; /* create | mine | available */

  function loadDeliveries() {
    var box = panel('deliveries');
    if (!box) return;
    box.innerHTML =
      '<div class="growth-subtabs" role="tablist" aria-label="أقسام التوصيل">' +
        (me().role === 'driver' || me().role === 'admin' || me().is_driver ? [['create', 'ابعت طرد'], ['mine', 'طلباتي'], ['available', 'طلبات توصيل للسواقين']] : [['create', 'ابعت طرد'], ['mine', 'طلباتي']]).map(function (tab) {
          return '<button type="button" class="growth-subtab" role="tab" data-delivery-tab="' + tab[0] +
            '" aria-selected="' + (deliveryTab === tab[0]) + '">' + esc(tab[1]) + '</button>';
        }).join('') +
      '</div><div id="growthDeliveryBody"><p class="growth-loading">جاري التحميل...</p></div>';
    $all('[data-delivery-tab]', box).forEach(function (tab) {
      tab.addEventListener('click', function () {
        deliveryTab = tab.getAttribute('data-delivery-tab');
        loadDeliveries();
      });
    });
    if (deliveryTab === 'create') renderDeliveryCreate();
    else if (deliveryTab === 'available') renderDeliveryList('available');
    else renderDeliveryList('mine');
  }

  function renderDeliveryCreate() {
    var body = document.getElementById('growthDeliveryBody');
    body.innerHTML =
      '<form class="growth-card growth-form growth-form-2col" id="growthDeliveryForm">' +
        '<h3 class="growth-span-2">ابعت طرد مع سواق Sikka</h3>' +
        field('منين؟ (عنوان الاستلام)', input('pickup_label', 'text', 'required maxlength="220" placeholder="مثال: عين شمس، شارع..."')) +
        field('رايح فين؟ (عنوان التسليم)', input('dropoff_label', 'text', 'required maxlength="220" placeholder="مثال: مدينة نصر، شارع..."')) +
        field('خط عرض الاستلام (اختياري)', input('pickup_lat', 'number', 'step="any" inputmode="decimal" placeholder="30.0000"')) +
        field('خط طول الاستلام (اختياري)', input('pickup_lng', 'number', 'step="any" inputmode="decimal" placeholder="31.0000"')) +
        field('خط عرض التسليم (اختياري)', input('dropoff_lat', 'number', 'step="any" inputmode="decimal"')) +
        field('خط طول التسليم (اختياري)', input('dropoff_lng', 'number', 'step="any" inputmode="decimal"')) +
        '<div class="growth-row growth-span-2" style="margin-top:0">' +
          '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-geo="pickup">استخدم موقعي للاستلام</button>' +
          '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-geo="dropoff">استخدم موقعي للتسليم</button>' +
        '</div>' +
        field('اسم المستلم', input('recipient_name', 'text', 'required maxlength="80"')) +
        field('موبايل المستلم', input('recipient_phone', 'tel', 'required inputmode="numeric" placeholder="01xxxxxxxxx"')) +
        field('حجم الطرد',
          '<select name="size"><option value="small">صغير (ظرف / أوراق)</option>' +
          '<option value="medium" selected>متوسط (شنطة / كرتونة صغيرة)</option>' +
          '<option value="large">كبير (كرتونة كبيرة)</option></select>') +
        field('الوزن التقريبي (كجم)', input('weight_kg', 'number', 'min="0" step="any" inputmode="decimal" placeholder="مثال: 2"')) +
        field('وصف الطرد', '<textarea name="description" maxlength="500" placeholder="إيه اللي هيتوصّل؟ وفيه حاجة قابلة للكسر؟"></textarea>', true) +
        field('السعر اللي تقترحه (جنيه)', input('price', 'number', 'required min="1" step="any" inputmode="decimal" placeholder="مثال: 80"')) +
        field('طريقة الدفع',
          '<select name="payment_method"><option value="cash">كاش</option>' +
          '<option value="wallet">المحفظة الداخلية</option></select>') +
        '<p class="growth-sub growth-span-2">السواقين هيبعتوا عروضهم وانت تختار. هتاخد كود PIN للاستلام وكود للتسليم، ما تديهمش غير للشخص الصح.</p>' +
        '<p class="growth-error growth-span-2" data-form-error></p>' +
        '<button type="submit" class="growth-btn growth-btn-full growth-span-2">انشر طلب التوصيل</button>' +
      '</form>';

    var form = $('#growthDeliveryForm', body);
    $all('[data-geo]', form).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var done = busy(btn, 'جاري تحديد موقعك...');
        myLocation().then(function (coords) {
          var prefix = btn.getAttribute('data-geo');
          form.elements[prefix + '_lat'].value = coords.lat.toFixed(6);
          form.elements[prefix + '_lng'].value = coords.lng.toFixed(6);
          toast('اتحدد موقعك واتحط في الإحداثيات.');
        }).catch(function (err) { toast(friendlyError(err)); }).then(done, done);
      });
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var errorBox = $('[data-form-error]', form);
      errorBox.textContent = '';
      var get = function (name) { return form.elements[name].value.trim(); };
      var price = num(get('price'));
      if (!price || price <= 0) { errorBox.textContent = 'اكتب سعر صحيح بالجنيه.'; return; }
      var payload = {
        pickup_label: get('pickup_label'),
        dropoff_label: get('dropoff_label'),
        dest_label: get('dropoff_label'),
        recipient_name: get('recipient_name'),
        recipient_phone: get('recipient_phone'),
        size: get('size'),
        package_size: get('size'),
        weight_kg: num(get('weight_kg')),
        description: get('description'),
        price: price,
        price_egp: price,
        payment_method: get('payment_method')
      };
      ['pickup_lat', 'pickup_lng', 'dropoff_lat', 'dropoff_lng'].forEach(function (name) {
        var value = num(get(name));
        if (value !== null) payload[name] = value;
      });
      if (payload.dropoff_lat !== undefined) payload.dest_lat = payload.dropoff_lat;
      if (payload.dropoff_lng !== undefined) payload.dest_lng = payload.dropoff_lng;
      var btn = form.querySelector('button[type="submit"]');
      var done = busy(btn, 'جاري نشر الطلب...');
      api('/api/deliveries', { method: 'POST', body: payload }).then(function () {
        toast('اتنشر طلب التوصيل، استنى عروض السواقين.');
        deliveryTab = 'mine';
        loadDeliveries();
      }).catch(function (err) {
        errorBox.textContent = friendlyError(err, 'معرفناش ننشر الطلب، راجع البيانات وحاول تاني.');
      }).then(done, done);
    });
  }

  function deliveryCard(delivery, mode) {
    var id = pick(delivery, ['id', 'delivery_id']);
    var status = String(pick(delivery, ['status']) || '').toLowerCase();
    var price = moneyOf(delivery, ['final_price', 'agreed_price', 'price', 'amount']);
    var pickupPin = pick(delivery, ['pickup_pin', 'pickup_code']);
    var deliveryPin = pick(delivery, ['delivery_pin', 'dropoff_pin', 'delivery_code']);
    var senderId = pick(delivery, ['sender_id', 'user_id', 'rider_id', 'customer_id']);
    var driverId = pick(delivery, ['driver_id']);
    var iAmSender = senderId !== undefined && myId() !== null && String(senderId) === myId();
    var iAmDriver = driverId !== undefined && driverId !== null && myId() !== null && String(driverId) === myId();
    var finished = ['delivered', 'completed', 'cancelled', 'canceled'].indexOf(status) >= 0;

    var meta = [
      '<b>من:</b> ' + esc(pick(delivery, ['pickup_label', 'from_label', 'pickup_address']) || '—'),
      '<b>إلى:</b> ' + esc(pick(delivery, ['dropoff_label', 'to_label', 'dropoff_address']) || '—'),
      pick(delivery, ['recipient_name']) ? '<b>المستلم:</b> ' + esc(delivery.recipient_name) +
        (delivery.recipient_phone ? ' (' + esc(delivery.recipient_phone) + ')' : '') : '',
      pick(delivery, ['description']) ? '<b>الوصف:</b> ' + esc(delivery.description) : '',
      pick(delivery, ['size', 'package_size']) ? '<b>الحجم:</b> ' + esc(statusText(delivery.size || delivery.package_size)) : '',
      num(delivery.weight_kg) !== null ? '<b>الوزن:</b> ' + esc(delivery.weight_kg) + ' كجم' : '',
      price !== null ? '<b>السعر:</b> ' + esc(fmtMoney(price)) : '',
      pick(delivery, ['payment_method']) ? '<b>الدفع:</b> ' + (delivery.payment_method === 'wallet' ? 'محفظة داخلية' : 'كاش') : '',
      pick(delivery, ['driver_name']) ? '<b>السواق:</b> ' + esc(delivery.driver_name) : '',
      pick(delivery, ['created_at']) ? esc(fmtDate(delivery.created_at)) : ''
    ].filter(Boolean).join('<br />');

    var pins = '';
    if (iAmSender && !finished && (pickupPin || deliveryPin)) {
      pins = '<div class="growth-meta" style="margin-top:8px">' +
        (pickupPin ? 'كود الاستلام (اديه للسواق لما يستلم): <span class="growth-pin">' + esc(pickupPin) + '</span><br />' : '') +
        (deliveryPin ? 'كود التسليم (اديه للمستلم بس): <span class="growth-pin">' + esc(deliveryPin) + '</span>' : '') +
        '</div>';
    }

    var actions = '';
    if (mode === 'available' && !iAmSender && !finished) {
      actions += '<div class="growth-row">' +
        '<input type="number" min="1" step="any" inputmode="decimal" data-offer-price ' +
          'value="' + esc(price !== null ? price : '') + '" aria-label="عرض سعرك بالجنيه" placeholder="عرض سعرك (جنيه)" />' +
        '<button type="button" class="growth-btn growth-btn-small" data-delivery-offer>ابعت عرض</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-delivery-accept>اقبل بالسعر ده</button>' +
      '</div>';
    }
    if (iAmSender && !finished) {
      actions += '<div class="growth-row">' +
        '<button type="button" class="growth-btn growth-btn-small" data-delivery-offers>عروض السواقين</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-delivery-cancel>إلغاء الطلب</button>' +
      '</div><div data-delivery-offers-box></div>';
    }
    if (iAmDriver && !finished) {
      if (['accepted', 'assigned', 'offered'].indexOf(status) >= 0 || status === '') {
        actions += '<div class="growth-row">' +
          '<input type="text" inputmode="numeric" maxlength="8" data-pin placeholder="كود PIN الاستلام" aria-label="كود PIN الاستلام" />' +
          '<button type="button" class="growth-btn growth-btn-small" data-delivery-pickup>استلمت الطرد</button></div>';
      }
      if (['picked_up', 'in_transit'].indexOf(status) >= 0) {
        actions += '<div class="growth-row">' +
          '<input type="text" inputmode="numeric" maxlength="8" data-pin placeholder="كود PIN التسليم" aria-label="كود PIN التسليم" />' +
          '<label class="growth-btn growth-btn-ghost growth-btn-small">صورة إثبات تسليم (اختياري)' +
            '<input type="file" accept="image/*" data-proof hidden /></label>' +
          '<button type="button" class="growth-btn growth-btn-small" data-delivery-deliver>سلّمت الطرد</button></div>' +
          '<p class="growth-sub" data-proof-name></p>';
      }
      actions += '<div class="growth-row">' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-delivery-location>ابعت موقعي الحالي</button></div>';
    }
    if (!finished && (iAmSender || iAmDriver || mode === 'mine')) {
      actions += '<div class="growth-row">' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-delivery-chat>المحادثة</button></div>' +
        '<div data-delivery-chat-box></div>';
    }

    return '<article class="growth-card" data-delivery-id="' + esc(id) + '">' +
      '<h3>طرد #' + esc(id) + ' ' + statusPill(status) + '</h3>' +
      '<p class="growth-meta">' + meta + '</p>' + pins + actions + '</article>';
  }

  function renderDeliveryList(mode) {
    var body = document.getElementById('growthDeliveryBody');
    var path = mode === 'available' ? '/api/deliveries/available' : '/api/deliveries/mine';
    body.innerHTML = '<p class="growth-loading">جاري تحميل طلبات التوصيل...</p>';
    api(path).then(function (data) {
      var list = asArray(data, ['deliveries', 'requests']);
      if (!list.length) {
        body.innerHTML = '<div class="growth-empty"><h3>' +
          (mode === 'available' ? 'مفيش طلبات توصيل متاحة دلوقتي' : 'لسه ما بعتش طرود') + '</h3><p>' +
          (mode === 'available'
            ? 'أول ما عميل ينشر طلب توصيل قريب منك هيظهر هنا.'
            : 'ابعت أول طرد وخلي السواقين يبعتوا عروضهم.') + '</p>' +
          (mode === 'mine'
            ? '<div class="growth-empty-actions"><button type="button" class="growth-btn growth-btn-small" data-delivery-new>ابعت طرد</button></div>'
            : '') + '</div>';
        var newBtn = $('[data-delivery-new]', body);
        if (newBtn) newBtn.addEventListener('click', function () { deliveryTab = 'create'; loadDeliveries(); });
        return;
      }
      body.innerHTML = list.map(function (delivery) { return deliveryCard(delivery, mode); }).join('');
      bindDeliveryCards(body, mode);
    }).catch(function (err) {
      body.innerHTML = '<div class="growth-card"><p class="growth-error">' +
        esc(friendlyError(err, 'معرفناش نحمّل طلبات التوصيل.')) + '</p>' +
        '<div class="growth-row"><button type="button" class="growth-btn growth-btn-small" data-delivery-retry>حاول تاني</button></div></div>';
      $('[data-delivery-retry]', body).addEventListener('click', function () { renderDeliveryList(mode); });
    });
  }

  function bindDeliveryCards(root, mode) {
    $all('[data-delivery-id]', root).forEach(function (card) {
      var id = card.getAttribute('data-delivery-id');
      var base = '/api/deliveries/' + encodeURIComponent(id);
      var refresh = function () { renderDeliveryList(mode); };

      var offerBtn = $('[data-delivery-offer]', card);
      if (offerBtn) offerBtn.addEventListener('click', function () {
        var price = num($('[data-offer-price]', card).value);
        if (!price || price <= 0) { toast('اكتب عرض سعر صحيح بالجنيه.'); return; }
        var done = busy(offerBtn, 'جاري الإرسال...');
        api(base + '/offers', { method: 'POST', body: { price: price, price_egp: price } })
          .then(function () { toast('اتبعت عرضك، استنى رد العميل.'); refresh(); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نبعت العرض.')); })
          .then(done, done);
      });

      var acceptBtn = $('[data-delivery-accept]', card);
      if (acceptBtn) acceptBtn.addEventListener('click', function () {
        if (!window.confirm('هتقبل طلب التوصيل ده وتلتزم باستلامه وتسليمه بالسعر المعروض. أكمل؟')) return;
        var done = busy(acceptBtn, 'جاري القبول...');
        api(base + '/accept', { method: 'POST', body: {} })
          .then(function () { toast('قبلت طلب التوصيل، تواصل مع العميل من المحادثة.'); deliveryTab = 'mine'; loadDeliveries(); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نقبل الطلب، يمكن سواق تاني سبقك.')); })
          .then(done, done);
      });

      var offersBtn = $('[data-delivery-offers]', card);
      if (offersBtn) offersBtn.addEventListener('click', function () {
        var box = $('[data-delivery-offers-box]', card);
        box.innerHTML = '<p class="growth-loading">جاري تحميل العروض...</p>';
        api(base + '/offers').then(function (data) {
          var offers = asArray(data, ['offers']);
          if (!offers.length) {
            box.innerHTML = '<p class="growth-none">لسه مفيش عروض، استنى شوية وحدّث.</p>';
            return;
          }
          box.innerHTML = offers.map(function (offer) {
            var offerPrice = moneyOf(offer, ['price', 'amount']);
            return '<div class="growth-row" style="justify-content:space-between;border-top:1px solid #f0e4d4;padding-top:9px">' +
              '<span class="growth-meta"><b>' + esc(pick(offer, ['driver_name', 'name']) || 'سواق Sikka') + '</b>' +
              (offerPrice !== null ? ' — ' + esc(fmtMoney(offerPrice)) : '') +
              (pick(offer, ['eta_minutes', 'eta']) ? ' — وصول خلال ' + esc(offer.eta_minutes || offer.eta) + ' دقيقة' : '') +
              ' ' + statusPill(pick(offer, ['status']) || 'pending') + '</span>' +
              '<button type="button" class="growth-btn growth-btn-small" data-accept-offer="' +
                esc(pick(offer, ['id', 'offer_id'])) + '">قبول العرض</button></div>';
          }).join('');
          $all('[data-accept-offer]', box).forEach(function (btn) {
            btn.addEventListener('click', function () {
              if (!window.confirm('هتقبل عرض السواق ده وتثبت طلب التوصيل بالسعر المعروض. أكمل؟')) return;
              var done = busy(btn, 'جاري القبول...');
              api(base + '/offers/' + encodeURIComponent(btn.getAttribute('data-accept-offer')) + '/accept',
                { method: 'POST', body: {} })
                .then(function () { toast('قبلت عرض السواق، هيتواصل معاك للاستلام.'); refresh(); })
                .catch(function (err) { toast(friendlyError(err, 'معرفناش نقبل العرض.')); })
                .then(done, done);
            });
          });
        }).catch(function (err) {
          box.innerHTML = '<p class="growth-error">' + esc(friendlyError(err, 'معرفناش نحمّل العروض.')) + '</p>';
        });
      });

      var cancelBtn = $('[data-delivery-cancel]', card);
      if (cancelBtn) cancelBtn.addEventListener('click', function () {
        if (!window.confirm('متأكد إنك عايز تلغي طلب التوصيل ده؟')) return;
        var done = busy(cancelBtn, 'جاري الإلغاء...');
        api(base + '/cancel', { method: 'POST', body: {} })
          .then(function () { toast('اتلغى طلب التوصيل.'); refresh(); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نلغي الطلب.')); })
          .then(done, done);
      });

      var proofInput = $('[data-proof]', card);
      if (proofInput) proofInput.addEventListener('change', function () {
        var nameBox = $('[data-proof-name]', card);
        if (nameBox && proofInput.files[0]) nameBox.textContent = 'صورة الإثبات: ' + proofInput.files[0].name;
      });

      function pinAction(selector, path, successMessage, withProof) {
        var btn = $(selector, card);
        if (!btn) return;
        btn.addEventListener('click', function () {
          var pinInput = $('[data-pin]', card);
          var pin = pinInput ? pinInput.value.trim() : '';
          if (!pin) { toast('اكتب كود الـPIN الأول.'); if (pinInput) pinInput.focus(); return; }
          var done = busy(btn, 'جاري التأكيد...');
          var proofPromise = (withProof && proofInput && proofInput.files[0])
            ? compressImage(proofInput.files[0])
            : Promise.resolve(null);
          proofPromise.then(function (proof) {
            var payload = { pin: pin, code: pin };
            if (proof) { payload.proof_image = proof; payload.proof = proof; }
            return api(base + path, { method: 'POST', body: payload });
          }).then(function () {
            toast(successMessage);
            refresh();
          }).catch(function (err) {
            toast(friendlyError(err, 'الكود مش صحيح أو حصلت مشكلة، حاول تاني.'));
          }).then(done, done);
        });
      }
      pinAction('[data-delivery-pickup]', '/pickup', 'اتأكد استلام الطرد، بالتوفيق في الطريق.', false);
      pinAction('[data-delivery-deliver]', '/deliver', 'اتأكد تسليم الطرد، شكرًا ليك.', true);

      var locationBtn = $('[data-delivery-location]', card);
      if (locationBtn) locationBtn.addEventListener('click', function () {
        var done = busy(locationBtn, 'جاري إرسال موقعك...');
        myLocation().then(function (coords) {
          return api(base + '/location', { method: 'POST', body: { lat: coords.lat, lng: coords.lng } });
        }).then(function () { toast('اتبعت موقعك الحالي للعميل.'); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نبعت موقعك.')); })
          .then(done, done);
      });

      var chatBtn = $('[data-delivery-chat]', card);
      if (chatBtn) chatBtn.addEventListener('click', function () {
        var box = $('[data-delivery-chat-box]', card);
        if (box.innerHTML) { box.innerHTML = ''; return; }
        renderDeliveryChat(box, base);
      });
    });
  }

  function renderDeliveryChat(box, base) {
    box.innerHTML =
      '<div class="growth-chat"><div class="growth-chat-list" data-chat-list>' +
      '<p class="growth-loading">جاري تحميل المحادثة...</p></div>' +
      '<form class="growth-row" data-chat-form>' +
        '<input type="text" name="message" maxlength="1000" required placeholder="اكتب رسالتك..." aria-label="رسالتك" />' +
        '<button type="submit" class="growth-btn growth-btn-small">ابعت</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-chat-refresh>تحديث</button>' +
      '</form></div>';
    var list = $('[data-chat-list]', box);
    function loadMessages() {
      api(base + '/messages').then(function (data) {
        var messages = asArray(data, ['messages']);
        if (!messages.length) {
          list.innerHTML = '<p class="growth-none">لسه مفيش رسائل، ابدأ المحادثة.</p>';
          return;
        }
        list.innerHTML = messages.map(function (message) {
          var senderId = pick(message, ['sender_id', 'user_id', 'from_id']);
          var mine = senderId !== undefined && myId() !== null && String(senderId) === myId();
          return '<div class="growth-msg' + (mine ? ' growth-msg-me' : '') + '">' +
            esc(pick(message, ['body', 'message', 'text']) || '') +
            '<small>' + esc(pick(message, ['sender_name']) || (mine ? 'أنت' : 'الطرف التاني')) +
            (message.created_at ? ' • ' + esc(fmtDate(message.created_at)) : '') + '</small></div>';
        }).join('');
        list.scrollTop = list.scrollHeight;
      }).catch(function (err) {
        list.innerHTML = '<p class="growth-error">' + esc(friendlyError(err, 'معرفناش نحمّل المحادثة.')) + '</p>';
      });
    }
    loadMessages();
    $('[data-chat-refresh]', box).addEventListener('click', loadMessages);
    $('[data-chat-form]', box).addEventListener('submit', function (event) {
      event.preventDefault();
      var inputEl = event.target.elements.message;
      var text = inputEl.value.trim();
      if (!text) return;
      var btn = event.target.querySelector('button[type="submit"]');
      var done = busy(btn, '...');
      api(base + '/messages', { method: 'POST', body: { body: text, message: text } })
        .then(function () { inputEl.value = ''; loadMessages(); })
        .catch(function (err) { toast(friendlyError(err, 'معرفناش نبعت الرسالة.')); })
        .then(done, done);
    });
  }

  /* ---------------------------- subscriptions ---------------------------- */

  function loadSubscriptions() {
    panelLoading('subscriptions', 'جاري تحميل خطط الاشتراك...');
    Promise.allSettled([
      api('/api/subscriptions/plans'),
      api('/api/subscriptions/me')
    ]).then(function (results) {
      var box = panel('subscriptions');
      if (!box) return;
      if (results[0].status === 'rejected' && results[1].status === 'rejected') {
        panelError('subscriptions', results[0].reason);
        return;
      }
      var plans = results[0].status === 'fulfilled' ? asArray(results[0].value, ['plans']) : [];
      var mine = results[1].status === 'fulfilled'
        ? unwrap(results[1].value, ['subscription', 'me']) : null;
      var hasActive = mine && pick(mine, ['id', 'plan_id']) !== undefined &&
        String(pick(mine, ['status']) || 'active').toLowerCase() === 'active';

      var html = '';
      if (hasActive) {
        html += '<div class="growth-card"><h3>اشتراكك الحالي ' + statusPill(mine.status || 'active') + '</h3>' +
          '<p class="growth-meta"><b>الخطة:</b> ' + esc(pick(mine, ['plan_name', 'name']) || ('#' + pick(mine, ['plan_id']))) +
          (pick(mine, ['starts_at', 'started_at']) ? '<br /><b>بدأ:</b> ' + esc(fmtDate(mine.starts_at || mine.started_at)) : '') +
          (pick(mine, ['ends_at', 'expires_at', 'current_period_end'])
            ? '<br /><b>ينتهي:</b> ' + esc(fmtDate(mine.ends_at || mine.expires_at || mine.current_period_end)) : '') +
          (num(pick(mine, ['rides_left', 'remaining_rides'])) !== null
            ? '<br /><b>مشاوير متبقية:</b> ' + esc(mine.rides_left || mine.remaining_rides) : '') +
          '</p><div class="growth-row">' +
          '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" id="growthSubCancel">إلغاء الاشتراك</button>' +
          '</div></div>';
      } else {
        html += '<div class="growth-notice">لسه ما عندكش اشتراك مفعّل. اختار خطة وادفع من رصيد محفظتك الداخلية، ولو رصيدك مش كفاية اشحن المحفظة الأول من قسم «شحن محفظة».</div>';
      }

      if (!plans.length) {
        html += '<div class="growth-empty"><h3>مفيش خطط اشتراك متاحة دلوقتي</h3>' +
          '<p>تابعنا، خطط جديدة بتنزل قريب.</p></div>';
      } else {
        html += '<div class="growth-plans">' + plans.map(function (plan) {
          var price = moneyOf(plan, ['price', 'amount']);
          var days = pick(plan, ['duration_days', 'days', 'period_days']);
          var benefits = pick(plan, ['benefits', 'features', 'perks']);
          var benefitList = Array.isArray(benefits)
            ? benefits.map(function (b) { return '<li>' + esc(typeof b === 'object' ? pick(b, ['label', 'name', 'text']) : b) + '</li>'; }).join('')
            : (benefits ? '<li>' + esc(benefits) + '</li>' : '');
          var extras = [
            num(pick(plan, ['discount_percent'])) !== null ? 'خصم ' + esc(plan.discount_percent) + '% على المشاوير' : '',
            num(pick(plan, ['rides_count', 'included_rides'])) !== null ? esc(plan.rides_count || plan.included_rides) + ' مشوار مشمول' : '',
            plan.free_delivery ? 'توصيل طرود مجاني' : '',
            num(pick(plan, ['delivery_discount_percent'])) !== null ? 'خصم ' + esc(plan.delivery_discount_percent) + '% على التوصيل' : ''
          ].filter(Boolean).map(function (line) { return '<li>' + line + '</li>'; }).join('');
          return '<article class="growth-card"><h3>' + esc(pick(plan, ['name', 'title']) || 'خطة اشتراك') + '</h3>' +
            '<p class="growth-meta"><b>' + esc(fmtMoney(price)) + '</b>' +
            (days ? ' / ' + esc(days) + ' يوم' : '') + '</p>' +
            (pick(plan, ['description']) ? '<p class="growth-sub">' + esc(plan.description) + '</p>' : '') +
            (benefitList || extras ? '<ul class="growth-meta" style="padding-inline-start:18px">' + benefitList + extras + '</ul>' : '') +
            '<div class="growth-row"><button type="button" class="growth-btn growth-btn-small" data-buy-plan="' +
              esc(pick(plan, ['id', 'plan_id'])) + '" data-plan-name="' + esc(pick(plan, ['name', 'title']) || '') +
              '" data-plan-price="' + esc(price !== null ? price : '') + '">اشترك من المحفظة</button></div></article>';
        }).join('') + '</div>';
      }
      box.innerHTML = html;

      var cancelBtn = $('#growthSubCancel', box);
      if (cancelBtn) cancelBtn.addEventListener('click', function () {
        if (!window.confirm('متأكد إنك عايز تلغي اشتراكك؟ المزايا هتقف حسب شروط الخطة.')) return;
        var done = busy(cancelBtn, 'جاري الإلغاء...');
        api('/api/subscriptions/me/cancel', { method: 'POST', body: {} })
          .then(function () { toast('اتلغى اشتراكك.'); loadSubscriptions(); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نلغي الاشتراك.')); })
          .then(done, done);
      });

      $all('[data-buy-plan]', box).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var price = btn.getAttribute('data-plan-price');
          var label = btn.getAttribute('data-plan-name') || 'الخطة دي';
          if (!window.confirm('هتشترك في «' + label + '»' +
            (price ? ' مقابل ' + price + ' جنيه' : '') + ' من رصيد محفظتك الداخلية. أكمل؟')) return;
          var done = busy(btn, 'جاري الاشتراك...');
          api('/api/subscriptions/' + encodeURIComponent(btn.getAttribute('data-buy-plan')) + '/buy',
            { method: 'POST', body: { payment_method: 'wallet' } })
            .then(function () {
              toast('مبروك، اشتراكك اتفعّل.');
              if (typeof window.loadWallet === 'function') window.loadWallet();
              loadSubscriptions();
            })
            .catch(function (err) {
              toast(friendlyError(err, 'معرفناش نفعّل الاشتراك، اتأكد إن رصيد محفظتك كفاية.'));
            })
            .then(done, done);
        });
      });
    });
  }

  /* ------------------------------- companies ----------------------------- */

  function loadCompanies() {
    var box = panel('companies');
    if (!box) return;
    box.innerHTML =
      '<form class="growth-card growth-form growth-form-2col" id="growthCompanyForm">' +
        '<h3 class="growth-span-2">اعمل حساب شركة</h3>' +
        field('اسم الشركة', input('name', 'text', 'required maxlength="120" placeholder="مثال: شركة النور للتجارة"')) +
        field('موبايل التواصل (اختياري)', input('phone', 'tel', 'inputmode="numeric" placeholder="01xxxxxxxxx"')) +
        field('الإيميل (اختياري)', input('email', 'email', 'placeholder="name@company.com"')) +
        field('الرقم الضريبي / السجل (اختياري)', input('tax_id', 'text', 'maxlength="40"')) +
        '<p class="growth-error growth-span-2" data-form-error></p>' +
        '<button type="submit" class="growth-btn growth-btn-full growth-span-2">إنشاء الشركة</button>' +
      '</form><div id="growthCompaniesList"><p class="growth-loading">جاري تحميل شركاتك...</p></div>';

    var form = $('#growthCompanyForm', box);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var errorBox = $('[data-form-error]', form);
      errorBox.textContent = '';
      var payload = {
        name: form.elements.name.value.trim(),
        phone: form.elements.phone.value.trim() || undefined,
        email: form.elements.email.value.trim() || undefined,
        tax_id: form.elements.tax_id.value.trim() || undefined
      };
      var btn = form.querySelector('button[type="submit"]');
      var done = busy(btn, 'جاري الإنشاء...');
      api('/api/companies', { method: 'POST', body: payload })
        .then(function () { toast('اتعمل حساب الشركة، ضيف أعضاء فريقك.'); form.reset(); renderCompanies(); })
        .catch(function (err) { errorBox.textContent = friendlyError(err, 'معرفناش نعمل الشركة.'); })
        .then(done, done);
    });
    renderCompanies();
  }

  function renderCompanies() {
    var listBox = document.getElementById('growthCompaniesList');
    if (!listBox) return;
    Promise.allSettled([api('/api/companies/mine'), api('/api/companies')]).then(function (results) {
      var byId = {};
      results.forEach(function (result) {
        if (result.status !== 'fulfilled') return;
        asArray(result.value, ['companies', 'invitations']).forEach(function (company) {
          var id = pick(company, ['id', 'company_id']);
          if (id !== undefined) byId[String(id)] = Object.assign({}, byId[String(id)] || {}, company);
        });
      });
      var companies = Object.keys(byId).map(function (id) { return byId[id]; });
      if (!companies.length) {
        if (results[0].status === 'rejected' && results[1].status === 'rejected') {
          listBox.innerHTML = '<div class="growth-card"><p class="growth-error">' +
            esc(friendlyError(results[0].reason, 'معرفناش نحمّل الشركات.')) + '</p></div>';
          return;
        }
        listBox.innerHTML = '<div class="growth-empty"><h3>لسه مش عضو في أي شركة</h3>' +
          '<p>اعمل حساب شركة من النموذج اللي فوق، أو استنى دعوة من مدير شركتك وهتظهر هنا.</p></div>';
        return;
      }
      listBox.innerHTML = companies.map(companyCard).join('');
      bindCompanyCards(listBox);
    });
  }

  function companyCard(company) {
    var id = pick(company, ['id', 'company_id']);
    var balance = moneyOf(company, ['balance', 'wallet_balance', 'credit']);
    var myStatus = String(pick(company, ['membership_status', 'my_status', 'invite_status']) || '').toLowerCase();
    var myRole = pick(company, ['my_role', 'role']);
    var invited = myStatus === 'invited' || myStatus === 'pending' || company.invited === true;
    var html = '<article class="growth-card" data-company-id="' + esc(id) + '">' +
      '<h3>' + esc(pick(company, ['name', 'company_name']) || ('شركة #' + id)) +
      (myRole ? ' <span class="growth-pill">' + esc(statusText(myRole)) + '</span>' : '') +
      (myStatus ? ' ' + statusPill(myStatus) : '') + '</h3>' +
      '<p class="growth-meta">' +
      (balance !== null ? '<b>رصيد الشركة:</b> ' + esc(fmtMoney(balance)) + '<br />' : '') +
      (num(pick(company, ['members_count'])) !== null ? '<b>الأعضاء:</b> ' + esc(company.members_count) + '<br />' : '') +
      (pick(company, ['phone']) ? '<b>الموبايل:</b> ' + esc(company.phone) : '') + '</p>';
    if (invited) {
      html += '<p class="growth-sub">وصلك دعوة تنضم للشركة دي، تقبل؟</p>' +
        '<div class="growth-row">' +
        '<button type="button" class="growth-btn growth-btn-small" data-company-respond="accepted">قبول الدعوة</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-company-respond="rejected">رفض</button></div>';
    } else {
      html += '<div class="growth-row">' +
        '<button type="button" class="growth-btn growth-btn-small" data-company-members>الأعضاء</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-company-report>التقرير</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-company-csv>تنزيل فاتورة CSV</button>' +
        '</div>' +
        '<form class="growth-row" data-company-invite>' +
          '<input type="tel" name="phone" required inputmode="numeric" placeholder="موبايل العضو 01xxxxxxxxx" aria-label="موبايل العضو المراد دعوته" />' +
          '<button type="submit" class="growth-btn growth-btn-ghost growth-btn-small">دعوة عضو</button></form>' +
        '<form class="growth-row" data-company-topup>' +
          '<input type="number" name="amount" required min="1" step="any" inputmode="decimal" placeholder="مبلغ شحن الشركة (جنيه)" aria-label="مبلغ شحن الشركة" />' +
          '<button type="submit" class="growth-btn growth-btn-ghost growth-btn-small">طلب شحن رصيد الشركة</button></form>' +
        '<div data-company-detail></div>';
    }
    return html + '</article>';
  }

  function bindCompanyCards(root) {
    $all('[data-company-id]', root).forEach(function (card) {
      var id = card.getAttribute('data-company-id');
      var base = '/api/companies/' + encodeURIComponent(id);
      var detail = $('[data-company-detail]', card);

      $all('[data-company-respond]', card).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var answer = btn.getAttribute('data-company-respond');
          var done = busy(btn, 'جاري الرد...');
          api(base + '/respond', { method: 'POST', body: { action: answer, status: answer, response: answer } })
            .then(function () {
              toast(answer === 'accepted' ? 'انضميت للشركة بنجاح.' : 'اترفضت الدعوة.');
              renderCompanies();
            })
            .catch(function (err) { toast(friendlyError(err, 'معرفناش نسجل ردك.')); })
            .then(done, done);
        });
      });

      var membersBtn = $('[data-company-members]', card);
      if (membersBtn) membersBtn.addEventListener('click', function () {
        detail.innerHTML = '<p class="growth-loading">جاري تحميل الأعضاء...</p>';
        api(base + '/members').then(function (data) {
          var members = asArray(data, ['members']);
          detail.innerHTML = members.length
            ? '<div class="growth-meta" style="margin-top:10px">' + members.map(function (member) {
                return '<b>' + esc(pick(member, ['full_name', 'name']) || 'عضو') + '</b>' +
                  (member.phone ? ' (' + esc(member.phone) + ')' : '') +
                  ' — ' + esc(statusText(pick(member, ['role']) || 'member')) +
                  ' ' + statusPill(pick(member, ['status']) || 'active');
              }).join('<br />') + '</div>'
            : '<p class="growth-none">لسه مفيش أعضاء، ادعُ فريقك برقم الموبايل.</p>';
        }).catch(function (err) {
          detail.innerHTML = '<p class="growth-error">' + esc(friendlyError(err, 'معرفناش نحمّل الأعضاء.')) + '</p>';
        });
      });

      var reportBtn = $('[data-company-report]', card);
      if (reportBtn) reportBtn.addEventListener('click', function () {
        detail.innerHTML = '<p class="growth-loading">جاري تحميل التقرير...</p>';
        api(base + '/report').then(function (data) {
          var report = unwrap(data, ['report', 'summary']);
          var stats = [
            ['إجمالي المشاوير', pick(report, ['total_rides', 'rides_count', 'rides'])],
            ['مشاوير مكتملة', pick(report, ['completed_rides'])],
            ['إجمالي الإنفاق', moneyOf(report, ['total_spent', 'spent', 'total_amount']) !== null
              ? fmtMoney(moneyOf(report, ['total_spent', 'spent', 'total_amount'])) : undefined],
            ['إنفاق الشهر ده', moneyOf(report, ['month_spent', 'current_month_spent']) !== null
              ? fmtMoney(moneyOf(report, ['month_spent', 'current_month_spent'])) : undefined],
            ['عدد الأعضاء', pick(report, ['members_count', 'members'])],
            ['رصيد الشركة', moneyOf(report, ['balance', 'wallet_balance']) !== null
              ? fmtMoney(moneyOf(report, ['balance', 'wallet_balance'])) : undefined]
          ].filter(function (row) { return row[1] !== undefined && row[1] !== null && row[1] !== ''; });
          var rows = asArray(data, ['rows', 'rides', 'transactions', 'items']);
          detail.innerHTML =
            (stats.length
              ? '<div class="growth-stats">' + stats.map(function (row) {
                  return '<div class="growth-stat"><span>' + esc(row[0]) + '</span><strong>' + esc(row[1]) + '</strong></div>';
                }).join('') + '</div>'
              : '<p class="growth-none">لسه مفيش نشاط في تقرير الشركة.</p>') +
            (rows.length
              ? '<div class="growth-meta">' + rows.slice(0, 20).map(function (row) {
                  var amount = moneyOf(row, ['amount', 'price', 'final_price', 'total']);
                  return esc(fmtDate(pick(row, ['created_at', 'date']))) + ' — ' +
                    esc(pick(row, ['member_name', 'full_name', 'description', 'label']) || 'مشوار') +
                    (amount !== null ? ' — ' + esc(fmtMoney(amount)) : '') +
                    (row.status ? ' ' + statusPill(row.status) : '');
                }).join('<br />') + '</div>'
              : '');
        }).catch(function (err) {
          detail.innerHTML = '<p class="growth-error">' + esc(friendlyError(err, 'معرفناش نحمّل التقرير.')) + '</p>';
        });
      });

      var csvBtn = $('[data-company-csv]', card);
      if (csvBtn) csvBtn.addEventListener('click', function () {
        var done = busy(csvBtn, 'جاري تجهيز الفاتورة...');
        fetch(base + '/invoice.csv', {
          headers: token() ? { Authorization: 'Bearer ' + token() } : {}
        }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.blob();
        }).then(function (blob) {
          var url = URL.createObjectURL(blob);
          var link = document.createElement('a');
          link.href = url;
          link.download = 'sikka-company-' + id + '-invoice.csv';
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
          toast('اتنزّلت فاتورة الشركة.');
        }).catch(function (err) {
          toast(friendlyError(err, 'معرفناش ننزّل الفاتورة.'));
        }).then(done, done);
      });

      var inviteForm = $('[data-company-invite]', card);
      if (inviteForm) inviteForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var phone = inviteForm.elements.phone.value.trim();
        var btn = inviteForm.querySelector('button[type="submit"]');
        var done = busy(btn, 'جاري الدعوة...');
        api(base + '/members', { method: 'POST', body: { phone: phone } })
          .then(function () { toast('اتبعتت الدعوة، العضو هيقبلها من حسابه.'); inviteForm.reset(); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نبعت الدعوة، اتأكد إن الرقم مسجل في Sikka.')); })
          .then(done, done);
      });

      var topupForm = $('[data-company-topup]', card);
      if (topupForm) topupForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var amount = num(topupForm.elements.amount.value);
        if (!amount || amount <= 0) { toast('اكتب مبلغ صحيح.'); return; }
        if (!window.confirm('هتبعت طلب شحن رصيد الشركة بمبلغ ' + amount + ' جنيه للمراجعة اليدوية. أكمل؟')) return;
        var btn = topupForm.querySelector('button[type="submit"]');
        var done = busy(btn, 'جاري إرسال الطلب...');
        api(base + '/topup-request', { method: 'POST', body: { amount: amount, amount_egp: amount } })
          .then(function () {
            toast('اتبعت طلب شحن الشركة، هيتراجع يدويًا ويتضاف الرصيد بعد التأكيد.');
            topupForm.reset();
          })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نبعت طلب الشحن.')); })
          .then(done, done);
      });
    });
  }

  /* ------------------------- manual wallet top-up ------------------------ */

  var TOPUP_METHODS = [
    ['vodafone_cash', 'فودافون كاش'],
    ['orange_cash', 'أورانج كاش'],
    ['etisalat_cash', 'اتصالات كاش'],
    ['instapay', 'إنستاباي'],
    ['bank_transfer', 'تحويل بنكي']
  ];
  function methodLabel(method) {
    for (var i = 0; i < TOPUP_METHODS.length; i++) {
      if (TOPUP_METHODS[i][0] === method) return TOPUP_METHODS[i][1];
    }
    return method || '—';
  }

  function loadTopup() {
    var box = panel('topup');
    if (!box) return;
    var destinations = homeData && pick(unwrap(homeData, ['home']), ['manual_topup', 'topup_destinations', 'payment_destinations']);
    var destinationHtml = '';
    if (destinations && typeof destinations === 'object') {
      var lines = Array.isArray(destinations)
        ? destinations.map(function (d) {
            return esc(methodLabel(pick(d, ['method', 'provider']))) + ': <b dir="ltr">' +
              esc(pick(d, ['number', 'account', 'destination']) || '') + '</b>';
          })
        : Object.keys(destinations).map(function (key) {
            return esc(methodLabel(key)) + ': <b dir="ltr">' + esc(destinations[key]) + '</b>';
          });
      if (lines.length) {
        destinationHtml = '<div class="growth-notice">حوّل على أرقام Sikka الرسمية دي بس:<br />' +
          lines.join('<br />') + '</div>';
      }
    }
    box.innerHTML =
      '<div class="growth-notice"><b>شحن يدوي — مش فوري.</b> حوّل المبلغ من محفظتك المصرية أو إنستاباي ' +
      'لأرقام Sikka الرسمية اللي هتظهر لك، وبعدين سجّل طلب الشحن هنا بصورة إثبات التحويل. ' +
      'فريق Sikka هيراجع الطلب يدويًا ويضيف الرصيد بعد التأكد، فممكن ياخد وقت. ' +
      'ما تحوّلش لأي رقم غير الرسمي وما تشاركش بيانات حسابك مع حد.</div>' +
      destinationHtml +
      '<form class="growth-card growth-form growth-form-2col" id="growthTopupForm">' +
        '<h3 class="growth-span-2">طلب شحن محفظة يدوي</h3>' +
        field('المبلغ (جنيه)', input('amount', 'number', 'required min="1" step="any" inputmode="decimal" placeholder="مثال: 200"')) +
        field('وسيلة التحويل',
          '<select name="method">' + TOPUP_METHODS.map(function (m) {
            return '<option value="' + m[0] + '">' + esc(m[1]) + '</option>';
          }).join('') + '</select>') +
        field('رقم العملية / المرجع', input('reference', 'text', 'required maxlength="80" placeholder="رقم عملية التحويل"')) +
        field('رقمك اللي حوّلت منه', input('sender_phone', 'tel', 'inputmode="numeric" placeholder="01xxxxxxxxx"')) +
        field('صورة إثبات التحويل', input('proof', 'file', 'accept="image/*" required')) +
        '<p class="growth-sub growth-span-2" data-proof-hint>الصورة هتتضغط تلقائيًا قبل الرفع لحجم صغير.</p>' +
        '<p class="growth-error growth-span-2" data-form-error></p>' +
        '<button type="submit" class="growth-btn growth-btn-full growth-span-2">ابعت طلب الشحن للمراجعة</button>' +
      '</form>' +
      '<h3 style="margin:16px 0 10px;color:var(--red-dark,#6e0f26)">طلبات الشحن بتاعتي</h3>' +
      '<div id="growthTopupList"><p class="growth-loading">جاري تحميل طلباتك...</p></div>';

    var form = $('#growthTopupForm', box);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var errorBox = $('[data-form-error]', form);
      errorBox.textContent = '';
      var amount = num(form.elements.amount.value);
      if (!amount || amount <= 0) { errorBox.textContent = 'اكتب مبلغ صحيح بالجنيه.'; return; }
      var file = form.elements.proof.files[0];
      if (!file) { errorBox.textContent = 'ارفع صورة إثبات التحويل.'; return; }
      var btn = form.querySelector('button[type="submit"]');
      var done = busy(btn, 'جاري ضغط الصورة وإرسال الطلب...');
      compressImage(file).then(function (proof) {
        return api('/api/wallet/manual-topup', {
          method: 'POST',
          body: {
            amount: amount,
            amount_egp: amount,
            method: form.elements.method.value,
            provider: form.elements.method.value,
            reference: normalizeRef(form.elements.reference.value),
            transaction_reference: normalizeRef(form.elements.reference.value),
            transaction_ref: normalizeRef(form.elements.reference.value),
            sender_phone: form.elements.sender_phone.value.trim() || undefined,
            proof_image: proof,
            proof_data_url: proof
          }
        });
      }).then(function () {
        toast('اتبعت طلب الشحن، هيتراجع يدويًا ويتضاف الرصيد بعد التأكيد.');
        form.reset();
        renderTopupList();
      }).catch(function (err) {
        errorBox.textContent = friendlyError(err, 'معرفناش نبعت طلب الشحن، راجع البيانات وحاول تاني.');
      }).then(done, done);
    });
    renderTopupList();
  }

  function renderTopupList() {
    var listBox = document.getElementById('growthTopupList');
    if (!listBox) return;
    api('/api/wallet/manual-transfers').then(function (data) {
      var list = asArray(data, ['transfers', 'requests', 'manual_transfers']);
      if (!list.length) {
        listBox.innerHTML = '<div class="growth-empty"><h3>لسه ما بعتش طلبات شحن</h3>' +
          '<p>أول طلب شحن يدوي هتبعته هيظهر هنا بحالته.</p></div>';
        return;
      }
      listBox.innerHTML = list.map(function (item) {
        var amount = moneyOf(item, ['amount']);
        return '<article class="growth-card"><h3>' + esc(fmtMoney(amount)) + ' ' +
          statusPill(pick(item, ['status']) || 'pending') + '</h3>' +
          '<p class="growth-meta"><b>الوسيلة:</b> ' + esc(methodLabel(pick(item, ['method', 'provider']))) +
          (pick(item, ['reference', 'transaction_reference'])
            ? '<br /><b>رقم العملية:</b> <span dir="ltr">' + esc(item.reference || item.transaction_reference) + '</span>' : '') +
          (item.created_at ? '<br />' + esc(fmtDate(item.created_at)) : '') +
          (pick(item, ['admin_note', 'note']) ? '<br /><b>ملاحظة المراجعة:</b> ' + esc(item.admin_note || item.note) : '') +
          '</p></article>';
      }).join('');
    }).catch(function (err) {
      listBox.innerHTML = '<div class="growth-card"><p class="growth-error">' +
        esc(friendlyError(err, 'معرفناش نحمّل طلبات الشحن.')) + '</p></div>';
    });
  }

  /* ---------------------------- driver documents ------------------------- */

  var DOCUMENT_TYPES = [
    ['national_id', 'صورة البطاقة الشخصية', 'وش البطاقة واضح والأرقام مقروءة.'],
    ['driving_license', 'رخصة القيادة', 'رخصة سارية وواضحة من الوش.'],
    ['vehicle_license', 'رخصة العربية', 'رخصة العربية السارية، وبياناتها مطابقة لبيانات عربيتك في الحساب.']
  ];

  function loadDocuments() {
    var box = panel('documents');
    if (!box) return;
    box.innerHTML =
      '<div class="growth-notice"><b>سياسة الاحتفاظ بالمستندات:</b> صور مستنداتك بتتستخدم بس لمراجعة ' +
      'توثيق حسابك كسواق، ومش بتظهر للركاب. تقدر تحذف أي مستند في أي وقت من هنا، وحذفه ممكن يلغي ' +
      'علامة التوثيق لحد ما ترفع بديل ويتراجع. ما ترفعش صور فيها بيانات دفع أو أكواد سرية.</div>' +
      '<div id="growthDocumentsList"><p class="growth-loading">جاري تحميل مستنداتك...</p></div>';
    renderDocuments();
  }

  function renderDocuments() {
    var listBox = document.getElementById('growthDocumentsList');
    if (!listBox) return;
    api('/api/driver/documents/me').then(function (data) {
      var docs = asArray(data, ['documents']);
      var byType = {};
      docs.forEach(function (doc) {
        var type = pick(doc, ['type', 'document_type']);
        if (type) byType[String(type)] = doc;
      });
      listBox.innerHTML = DOCUMENT_TYPES.map(function (entry) {
        var type = entry[0];
        var doc = byType[type];
        var status = doc ? String(pick(doc, ['status']) || 'pending').toLowerCase() : 'missing';
        var image = doc ? safeImageUrl(pick(doc, ['image_url', 'image'])) : '';
        return '<article class="growth-card" data-document-type="' + esc(type) + '">' +
          '<h3>' + esc(entry[1]) + ' ' + statusPill(status) + '</h3>' +
          '<p class="growth-sub">' + esc(entry[2]) + '</p>' +
          (doc && pick(doc, ['rejection_reason', 'admin_note', 'note'])
            ? '<p class="growth-error">سبب الرفض / ملاحظة: ' + esc(doc.rejection_reason || doc.admin_note || doc.note) + '</p>' : '') +
          (doc && doc.updated_at ? '<p class="growth-meta">آخر تحديث: ' + esc(fmtDate(doc.updated_at)) + '</p>' : '') +
          '<div data-document-preview></div>' +
          '<div class="growth-row">' +
            '<label class="growth-btn growth-btn-small">' + (doc ? 'استبدال الصورة' : 'رفع صورة') +
              '<input type="file" accept="image/*" data-document-file hidden /></label>' +
            (image ? '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-document-view>عرض الصورة المرفوعة</button>' : '') +
            (doc ? '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-document-delete>حذف المستند</button>' : '') +
          '</div>' +
          '<p class="growth-sub">الصورة هتتضغط تلقائيًا قبل الرفع (حوالي 350KB أو أقل).</p>' +
          '</article>';
      }).join('');
      bindDocumentCards(listBox, byType);
    }).catch(function (err) {
      listBox.innerHTML = '<div class="growth-card"><p class="growth-error">' +
        esc(friendlyError(err, 'معرفناش نحمّل مستنداتك.')) + '</p>' +
        '<div class="growth-row"><button type="button" class="growth-btn growth-btn-small" data-doc-retry>حاول تاني</button></div></div>';
      var retry = $('[data-doc-retry]', listBox);
      if (retry) retry.addEventListener('click', renderDocuments);
    });
  }

  function bindDocumentCards(root, byType) {
    $all('[data-document-type]', root).forEach(function (card) {
      var type = card.getAttribute('data-document-type');
      var fileInput = $('[data-document-file]', card);
      if (fileInput) fileInput.addEventListener('change', function () {
        var file = fileInput.files[0];
        if (!file) return;
        var label = fileInput.closest('label');
        var oldText = label ? label.firstChild.textContent : '';
        if (label) { label.style.opacity = '.6'; label.firstChild.textContent = 'جاري ضغط الصورة ورفعها...'; }
        compressImage(file).then(function (image) {
          return api('/api/driver/documents', {
            method: 'POST',
            body: { type: type, document_type: type, image: image, image_data: image }
          });
        }).then(function () {
          toast('اترفع المستند، هيتراجع وهيظهر لك حالته هنا.');
          renderDocuments();
        }).catch(function (err) {
          toast(friendlyError(err, 'معرفناش نرفع المستند.'));
          if (label) { label.style.opacity = ''; label.firstChild.textContent = oldText; }
        });
      });

      var viewBtn = $('[data-document-view]', card);
      if (viewBtn) viewBtn.addEventListener('click', function () {
        var preview = $('[data-document-preview]', card);
        if (preview.innerHTML) { preview.innerHTML = ''; viewBtn.textContent = 'عرض الصورة المرفوعة'; return; }
        var doc = byType[type] || {};
        var image = safeImageUrl(pick(doc, ['image_url', 'image']));
        if (image) {
          preview.innerHTML = '<img class="growth-proof" src="' + esc(image) + '" alt="صورة المستند المرفوعة" width="420" height="320" decoding="async" />';
          viewBtn.textContent = 'إخفاء الصورة';
        }
      });

      var deleteBtn = $('[data-document-delete]', card);
      if (deleteBtn) deleteBtn.addEventListener('click', function () {
        if (!window.confirm('متأكد إنك عايز تحذف المستند ده؟ ممكن يلغي علامة التوثيق.')) return;
        var done = busy(deleteBtn, 'جاري الحذف...');
        api('/api/driver/documents/' + encodeURIComponent(type), { method: 'DELETE' })
          .then(function () { toast('اتحذف المستند.'); renderDocuments(); })
          .catch(function (err) { toast(friendlyError(err, 'معرفناش نحذف المستند.')); })
          .then(done, done);
      });
    });
  }

  /* ------------------------------ admin growth --------------------------- */
  /* Built and loaded ONLY while the admin screen is active for an admin. */

  var adminBuilt = false;
  var PLACEMENTS = ['landing', 'home', 'drawer', 'rider_sheet', 'waiting_offers',
    'post_ride', 'driver_idle', 'account', 'history_empty'];

  function maybeBuildAdmin() {
    var container = document.getElementById('growthAdmin');
    if (!container || adminBuilt) return;
    var adminScreen = document.getElementById('admin');
    if (!adminScreen || !adminScreen.classList.contains('active')) return;
    if (!me() || me().role !== 'admin') return;
    adminBuilt = true;
    container.innerHTML =
      '<details data-admin-section="system"><summary>حالة النظام والصيانة</summary>' +
        '<div class="growth-admin-body" data-admin-body></div></details>' +
      '<details data-admin-section="banners"><summary>البانرات والبطاقات الترويجية</summary>' +
        '<div class="growth-admin-body" data-admin-body></div></details>' +
      '<details data-admin-section="transfers"><summary>مراجعة التحويلات اليدوية</summary>' +
        '<div class="growth-admin-body" data-admin-body></div></details>' +
      '<details data-admin-section="documents"><summary>مراجعة مستندات السواقين</summary>' +
        '<div class="growth-admin-body" data-admin-body></div></details>' +
      '<details data-admin-section="plans"><summary>خطط الاشتراك</summary>' +
        '<div class="growth-admin-body" data-admin-body></div></details>';
    $all('details[data-admin-section]', container).forEach(function (details) {
      details.addEventListener('toggle', function () {
        if (!details.open || details.getAttribute('data-loaded')) return;
        details.setAttribute('data-loaded', '1');
        loadAdminSection(details.getAttribute('data-admin-section'), $('[data-admin-body]', details));
      });
    });
  }

  function loadAdminSection(section, body) {
    if (!body) return;
    body.innerHTML = '<p class="growth-loading">جاري التحميل...</p>';
    var loaders = {
      system: adminSystem,
      banners: adminBanners,
      transfers: adminTransfers,
      documents: adminDocuments,
      plans: adminPlans
    };
    if (loaders[section]) loaders[section](body);
  }
  function adminReload(body, section) {
    var details = body.closest('details');
    if (details) details.removeAttribute('data-loaded');
    loadAdminSection(section, body);
    if (details) details.setAttribute('data-loaded', '1');
  }
  function adminError(body, err, section) {
    body.innerHTML = '<p class="growth-error">' + esc(friendlyError(err, 'معرفناش نحمّل القسم ده.')) + '</p>' +
      '<div class="growth-row"><button type="button" class="growth-btn growth-btn-small" data-admin-retry>حاول تاني</button></div>';
    $('[data-admin-retry]', body).addEventListener('click', function () { adminReload(body, section); });
  }

  function adminSystem(body) {
    api('/api/admin/system-status').then(function (data) {
      var status = unwrap(data, ['status', 'system']);
      var maintenance = status.maintenance === true ||
        status.maintenance_mode === true ||
        String(pick(status, ['mode']) || '').toLowerCase() === 'maintenance';
      var rows = [
        ['الحالة العامة', statusText(pick(status, ['status', 'health']) || (maintenance ? 'maintenance' : 'ok'))],
        ['وضع الصيانة', maintenance ? 'مفعّل' : 'غير مفعّل'],
        ['قاعدة البيانات', statusText(pick(status, ['database', 'db', 'db_status']) || '—')],
        ['المستخدمون', pick(status, ['users_count', 'users'])],
        ['رحلات نشطة', pick(status, ['active_rides', 'rides_active'])],
        ['طلبات توصيل نشطة', pick(status, ['active_deliveries'])],
        ['تحويلات مستنية مراجعة', pick(status, ['pending_manual_transfers', 'pending_transfers'])],
        ['مستندات مستنية مراجعة', pick(status, ['pending_documents', 'pending_driver_documents'])],
        ['آخر فحص', status.checked_at ? fmtDate(status.checked_at) : undefined]
      ].filter(function (row) { return row[1] !== undefined && row[1] !== null && row[1] !== ''; });
      body.innerHTML =
        '<div class="growth-stats">' + rows.map(function (row) {
          return '<div class="growth-stat"><span>' + esc(row[0]) + '</span><strong>' + esc(row[1]) + '</strong></div>';
        }).join('') + '</div>' +
        '<form class="growth-form" data-maintenance-form>' +
          '<label class="growth-check"><input type="checkbox" name="enabled"' +
            (maintenance ? ' checked' : '') + ' /> تفعيل وضع الصيانة</label>' +
          field('رسالة الصيانة للمستخدمين',
            input('message', 'text', 'maxlength="300" value="' +
              esc(pick(status, ['maintenance_message', 'message']) || '') +
              '" placeholder="مثال: بنعمل تحديث سريع، ارجع بعد شوية"')) +
          '<div class="growth-row">' +
            '<button type="submit" class="growth-btn growth-btn-small">حفظ حالة الصيانة</button>' +
            '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-admin-refresh>تحديث الحالة</button>' +
          '</div></form>';
      $('[data-admin-refresh]', body).addEventListener('click', function () { adminReload(body, 'system'); });
      $('[data-maintenance-form]', body).addEventListener('submit', function (event) {
        event.preventDefault();
        var form = event.target;
        var enabled = form.elements.enabled.checked;
        if (enabled && !window.confirm('تفعيل وضع الصيانة ممكن يوقف طلبات المستخدمين. متأكد؟')) return;
        var btn = form.querySelector('button[type="submit"]');
        var done = busy(btn, 'جاري الحفظ...');
        api('/api/admin/maintenance', {
          method: 'PATCH',
          body: {
            enabled: enabled,
            maintenance: enabled,
            maintenance_mode: enabled,
            message: form.elements.message.value.trim()
          }
        }).then(function () {
          toast(enabled ? 'اتفعّل وضع الصيانة.' : 'اتقفل وضع الصيانة، المنصة شغالة.');
          adminReload(body, 'system');
        }).catch(function (err) {
          toast(friendlyError(err, 'معرفناش نحدّث حالة الصيانة.'));
        }).then(done, done);
      });
    }).catch(function (err) { adminError(body, err, 'system'); });
  }

  function bannerFormHtml(banner) {
    banner = banner || {};
    return '<form class="growth-form growth-form-2col" data-banner-form data-banner-id="' +
      esc(pick(banner, ['id']) || '') + '">' +
      field('العنوان', input('title', 'text', 'required maxlength="140" value="' + esc(banner.title || '') + '"')) +
      field('مكان الظهور',
        '<select name="placement">' + PLACEMENTS.map(function (placement) {
          return '<option value="' + placement + '"' +
            (banner.placement === placement ? ' selected' : '') + '>' + placement + '</option>';
        }).join('') + '</select>') +
      field('النص', '<textarea name="body" maxlength="500">' + esc(banner.body || banner.description || '') + '</textarea>', true) +
      field('نص الزر', input('cta_label', 'text', 'maxlength="60" value="' + esc(banner.cta_label || banner.cta_text || '') + '"')) +
      field('رابط الزر أو الإجراء', input('cta_url', 'text', 'maxlength="500" dir="ltr" value="' +
        esc(banner.cta_url || banner.url || '') + '" placeholder="https://... أو hub:deliveries"')) +
      field('رابط الصورة (اختياري)', input('image_url', 'url', 'maxlength="500" dir="ltr" value="' + esc(banner.image_url || banner.image || '') + '"')) +
      field('الأولوية (الأعلى يظهر الأول)', input('priority', 'number', 'step="1" value="' + esc(banner.priority !== undefined ? banner.priority : 0) + '"')) +
      '<label class="growth-check"><input type="checkbox" name="is_active"' +
        (banner.is_active === false || banner.active === false ? '' : ' checked') + ' /> البانر مفعّل</label>' +
      '<p class="growth-error growth-span-2" data-form-error></p>' +
      '<div class="growth-row growth-span-2" style="margin-top:0">' +
        '<button type="submit" class="growth-btn growth-btn-small">' +
          (banner.id ? 'حفظ التعديل' : 'إضافة بانر') + '</button>' +
        (banner.id ? '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-banner-cancel>إلغاء التعديل</button>' : '') +
      '</div></form>';
  }

  function adminBanners(body) {
    api('/api/admin/banners').then(function (data) {
      var banners = asArray(data, ['banners']);
      body.innerHTML =
        '<div class="growth-card"><h3>بانر جديد</h3><div data-banner-form-box>' + bannerFormHtml(null) + '</div></div>' +
        (banners.length ? banners.map(function (banner) {
          return '<article class="growth-card" data-admin-banner="' + esc(banner.id) + '">' +
            '<h3>' + esc(banner.title || 'بانر') + ' ' +
            statusPill(banner.is_active === false || banner.active === false ? 'inactive' : 'active') + '</h3>' +
            '<p class="growth-meta"><b>المكان:</b> <span dir="ltr">' + esc(banner.placement || '—') + '</span>' +
            (banner.body || banner.description ? '<br />' + esc(banner.body || banner.description) : '') +
            (num(banner.impressions) !== null ? '<br /><b>مرات الظهور:</b> ' + esc(banner.impressions) : '') +
            (num(banner.clicks) !== null ? ' — <b>النقرات:</b> ' + esc(banner.clicks) : '') + '</p>' +
            '<div class="growth-row">' +
              '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-banner-edit>تعديل</button>' +
              '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-banner-delete>حذف</button>' +
            '</div><div data-banner-edit-box></div></article>';
        }).join('') : '<p class="growth-none">لسه مفيش بانرات، البطاقات الافتراضية شغالة لحد ما تضيف.</p>');
      bindBannerForm($('[data-banner-form]', body), body, null);
      $all('[data-admin-banner]', body).forEach(function (card) {
        var id = card.getAttribute('data-admin-banner');
        var banner = banners.filter(function (b) { return String(b.id) === String(id); })[0] || {};
        $('[data-banner-edit]', card).addEventListener('click', function () {
          var editBox = $('[data-banner-edit-box]', card);
          editBox.innerHTML = bannerFormHtml(banner);
          bindBannerForm($('[data-banner-form]', editBox), body, id);
          var cancel = $('[data-banner-cancel]', editBox);
          if (cancel) cancel.addEventListener('click', function () { editBox.innerHTML = ''; });
        });
        $('[data-banner-delete]', card).addEventListener('click', function (event) {
          if (!window.confirm('متأكد إنك عايز تحذف البانر ده؟')) return;
          var done = busy(event.currentTarget, 'جاري الحذف...');
          api('/api/admin/banners/' + encodeURIComponent(id), { method: 'DELETE' })
            .then(function () { toast('اتحذف البانر.'); bannerCache = {}; adminReload(body, 'banners'); refreshSlots(); })
            .catch(function (err) { toast(friendlyError(err, 'معرفناش نحذف البانر.')); })
            .then(done, done);
        });
      });
    }).catch(function (err) { adminError(body, err, 'banners'); });
  }

  function bindBannerForm(form, body, id) {
    if (!form) return;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var errorBox = $('[data-form-error]', form);
      var ctaUrl = form.elements.cta_url.value.trim();
      var payload = {
        title: form.elements.title.value.trim(),
        body: form.elements.body.value.trim(),
        placement: form.elements.placement.value,
        cta_label: form.elements.cta_label.value.trim(),
        cta_url: ctaUrl,
        image_url: form.elements.image_url.value.trim() || undefined,
        priority: num(form.elements.priority.value) || 0,
        is_active: form.elements.is_active.checked,
        active: form.elements.is_active.checked
      };
      if (ctaUrl.indexOf('hub:') === 0 || ctaUrl.indexOf('screen:') === 0) {
        payload.action = ctaUrl;
        payload.cta_url = '';
      }
      var btn = form.querySelector('button[type="submit"]');
      var done = busy(btn, 'جاري الحفظ...');
      var request = id
        ? api('/api/admin/banners/' + encodeURIComponent(id), { method: 'PATCH', body: payload })
        : api('/api/admin/banners', { method: 'POST', body: payload });
      request.then(function () {
        toast('اتحفظ البانر.');
        bannerCache = {};
        adminReload(body, 'banners');
        refreshSlots();
      }).catch(function (err) {
        errorBox.textContent = friendlyError(err, 'معرفناش نحفظ البانر.');
      }).then(done, done);
    });
  }

  function reviewCard(item, kind) {
    var id = pick(item, ['id']);
    var amount = moneyOf(item, ['amount']);
    var image = safeImageUrl(pick(item, ['proof_image', 'image_url', 'image']));
    var title = kind === 'transfer'
      ? (fmtMoney(amount) + ' — ' + methodLabel(pick(item, ['method', 'provider'])))
      : (pick(item, ['full_name', 'user_name', 'name']) || 'سواق') + ' — ' +
        esc((DOCUMENT_TYPES.filter(function (d) {
          return d[0] === pick(item, ['type', 'document_type']);
        })[0] || [])[1] || pick(item, ['type', 'document_type']) || 'مستند');
    return '<article class="growth-card" data-review-id="' + esc(id) + '">' +
      '<h3>' + title + ' ' + statusPill(pick(item, ['status']) || 'pending') + '</h3>' +
      '<p class="growth-meta">' +
      (pick(item, ['full_name', 'user_name']) && kind === 'transfer'
        ? '<b>المستخدم:</b> ' + esc(item.full_name || item.user_name) + '<br />' : '') +
      (pick(item, ['phone', 'user_phone']) ? '<b>الموبايل:</b> ' + esc(item.phone || item.user_phone) + '<br />' : '') +
      (pick(item, ['reference', 'transaction_reference'])
        ? '<b>رقم العملية:</b> <span dir="ltr">' + esc(item.reference || item.transaction_reference) + '</span><br />' : '') +
      (pick(item, ['sender_phone']) ? '<b>حوّل من:</b> ' + esc(item.sender_phone) + '<br />' : '') +
      (item.created_at ? esc(fmtDate(item.created_at)) : '') + '</p>' +
      '<div data-review-image></div>' +
      '<div class="growth-row">' +
        (image ? '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-review-view>عرض الصورة</button>' : '') +
        '<button type="button" class="growth-btn growth-btn-small" data-review-approve>قبول</button>' +
        '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-review-reject>رفض</button>' +
      '</div>' +
      '<div class="growth-row"><input type="text" data-review-note maxlength="300" ' +
        'placeholder="ملاحظة للمستخدم (اختياري، مهمة عند الرفض)" aria-label="ملاحظة المراجعة" /></div>' +
      '</article>';
  }

  function bindReviewCards(body, kind, path, section) {
    $all('[data-review-id]', body).forEach(function (card) {
      var id = card.getAttribute('data-review-id');
      var viewBtn = $('[data-review-view]', card);
      if (viewBtn) viewBtn.addEventListener('click', function () {
        /* Image is only rendered on explicit admin request. */
        var box = $('[data-review-image]', card);
        if (box.innerHTML) { box.innerHTML = ''; viewBtn.textContent = 'عرض الصورة'; return; }
        var item = (body._reviewItems || []).filter(function (entry) {
          return String(pick(entry, ['id'])) === String(id);
        })[0] || {};
        var image = safeImageUrl(pick(item, ['proof_image', 'image_url', 'image']));
        if (image) {
          box.innerHTML = '<img class="growth-proof" src="' + esc(image) + '" alt="صورة الإثبات أو المستند" width="420" height="320" decoding="async" />';
          viewBtn.textContent = 'إخفاء الصورة';
        }
      });
      function decide(status, btn) {
        var note = $('[data-review-note]', card).value.trim();
        var verb = status === 'approved' ? 'تقبل' : 'ترفض';
        if (!window.confirm('متأكد إنك عايز ' + verb + ' الطلب ده؟')) return;
        var done = busy(btn, 'جاري التنفيذ...');
        api(path + '/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { status: status, admin_note: note || undefined, note: note || undefined }
        }).then(function () {
          toast(status === 'approved' ? 'اتقبل الطلب.' : 'اترفض الطلب.');
          adminReload(body, section);
        }).catch(function (err) {
          toast(friendlyError(err, 'معرفناش ننفذ القرار.'));
        }).then(done, done);
      }
      $('[data-review-approve]', card).addEventListener('click', function (event) {
        decide('approved', event.currentTarget);
      });
      $('[data-review-reject]', card).addEventListener('click', function (event) {
        decide('rejected', event.currentTarget);
      });
    });
  }

  function adminTransfers(body) {
    api('/api/admin/manual-transfers').then(function (data) {
      var list = asArray(data, ['transfers', 'manual_transfers', 'requests']);
      body._reviewItems = list;
      body.innerHTML = list.length
        ? list.map(function (item) { return reviewCard(item, 'transfer'); }).join('')
        : '<p class="growth-none">مفيش تحويلات يدوية مستنية مراجعة.</p>';
      bindReviewCards(body, 'transfer', '/api/admin/manual-transfers', 'transfers');
    }).catch(function (err) { adminError(body, err, 'transfers'); });
  }

  function adminDocuments(body) {
    api('/api/admin/driver-documents').then(function (data) {
      var list = asArray(data, ['documents', 'driver_documents']);
      body._reviewItems = list;
      body.innerHTML = list.length
        ? list.map(function (item) { return reviewCard(item, 'document'); }).join('')
        : '<p class="growth-none">مفيش مستندات سواقين مستنية مراجعة.</p>';
      bindReviewCards(body, 'document', '/api/admin/driver-documents', 'documents');
    }).catch(function (err) { adminError(body, err, 'documents'); });
  }

  function planFormHtml(plan) {
    plan = plan || {};
    var price = moneyOf(plan, ['price', 'amount']);
    return '<form class="growth-form growth-form-2col" data-plan-form>' +
      field('اسم الخطة', input('name', 'text', 'required maxlength="100" value="' + esc(plan.name || plan.title || '') + '"')) +
      field('السعر (جنيه)', input('price', 'number', 'required min="0" step="any" inputmode="decimal" value="' + esc(price !== null ? price : '') + '"')) +
      field('المدة (يوم)', input('duration_days', 'number', 'required min="1" step="1" value="' + esc(plan.duration_days || plan.days || 30) + '"')) +
      field('خصم المشاوير %', input('discount_percent', 'number', 'min="0" max="100" step="any" value="' + esc(plan.discount_percent !== undefined ? plan.discount_percent : '') + '"')) +
      field('وصف الخطة', '<textarea name="description" maxlength="500">' + esc(plan.description || '') + '</textarea>', true) +
      '<label class="growth-check"><input type="checkbox" name="free_delivery"' +
        (plan.free_delivery ? ' checked' : '') + ' /> توصيل طرود مجاني</label>' +
      '<label class="growth-check"><input type="checkbox" name="is_active"' +
        (plan.is_active === false || plan.active === false ? '' : ' checked') + ' /> الخطة مفعّلة</label>' +
      '<p class="growth-error growth-span-2" data-form-error></p>' +
      '<div class="growth-row growth-span-2" style="margin-top:0">' +
        '<button type="submit" class="growth-btn growth-btn-small">' +
          (plan.id ? 'حفظ التعديل' : 'إضافة خطة') + '</button>' +
        (plan.id ? '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-plan-cancel>إلغاء التعديل</button>' : '') +
      '</div></form>';
  }

  function adminPlans(body) {
    api('/api/admin/subscription-plans').then(function (data) {
      var plans = asArray(data, ['plans', 'subscription_plans']);
      body.innerHTML =
        '<div class="growth-card"><h3>خطة اشتراك جديدة</h3>' + planFormHtml(null) + '</div>' +
        (plans.length ? plans.map(function (plan) {
          var price = moneyOf(plan, ['price', 'amount']);
          return '<article class="growth-card" data-admin-plan="' + esc(plan.id) + '">' +
            '<h3>' + esc(plan.name || plan.title || 'خطة') + ' ' +
            statusPill(plan.is_active === false || plan.active === false ? 'inactive' : 'active') + '</h3>' +
            '<p class="growth-meta"><b>' + esc(fmtMoney(price)) + '</b>' +
            (plan.duration_days || plan.days ? ' / ' + esc(plan.duration_days || plan.days) + ' يوم' : '') +
            (plan.description ? '<br />' + esc(plan.description) : '') + '</p>' +
            '<div class="growth-row">' +
              '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-plan-edit>تعديل</button>' +
              '<button type="button" class="growth-btn growth-btn-ghost growth-btn-small" data-plan-delete>حذف</button>' +
            '</div><div data-plan-edit-box></div></article>';
        }).join('') : '<p class="growth-none">لسه مفيش خطط اشتراك.</p>');
      bindPlanForm($('[data-plan-form]', body), body, null);
      $all('[data-admin-plan]', body).forEach(function (card) {
        var id = card.getAttribute('data-admin-plan');
        var plan = plans.filter(function (p) { return String(p.id) === String(id); })[0] || {};
        $('[data-plan-edit]', card).addEventListener('click', function () {
          var editBox = $('[data-plan-edit-box]', card);
          editBox.innerHTML = planFormHtml(plan);
          bindPlanForm($('[data-plan-form]', editBox), body, id);
          var cancel = $('[data-plan-cancel]', editBox);
          if (cancel) cancel.addEventListener('click', function () { editBox.innerHTML = ''; });
        });
        $('[data-plan-delete]', card).addEventListener('click', function (event) {
          if (!window.confirm('متأكد إنك عايز تحذف خطة الاشتراك دي؟')) return;
          var done = busy(event.currentTarget, 'جاري الحذف...');
          api('/api/admin/subscription-plans/' + encodeURIComponent(id), { method: 'DELETE' })
            .then(function () { toast('اتحذفت الخطة.'); adminReload(body, 'plans'); })
            .catch(function (err) { toast(friendlyError(err, 'معرفناش نحذف الخطة.')); })
            .then(done, done);
        });
      });
    }).catch(function (err) { adminError(body, err, 'plans'); });
  }

  function bindPlanForm(form, body, id) {
    if (!form) return;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var errorBox = $('[data-form-error]', form);
      var price = num(form.elements.price.value);
      if (price === null || price < 0) { errorBox.textContent = 'اكتب سعر صحيح.'; return; }
      var payload = {
        name: form.elements.name.value.trim(),
        price: price,
        price_egp: price,
        duration_days: num(form.elements.duration_days.value),
        discount_percent: num(form.elements.discount_percent.value),
        description: form.elements.description.value.trim(),
        free_delivery: form.elements.free_delivery.checked,
        is_active: form.elements.is_active.checked,
        active: form.elements.is_active.checked
      };
      var btn = form.querySelector('button[type="submit"]');
      var done = busy(btn, 'جاري الحفظ...');
      var request = id
        ? api('/api/admin/subscription-plans/' + encodeURIComponent(id), { method: 'PATCH', body: payload })
        : api('/api/admin/subscription-plans', { method: 'POST', body: payload });
      request.then(function () {
        toast('اتحفظت خطة الاشتراك.');
        hubLoaded.subscriptions = false;
        adminReload(body, 'plans');
      }).catch(function (err) {
        errorBox.textContent = friendlyError(err, 'معرفناش نحفظ الخطة.');
      }).then(done, done);
    });
  }

  /* --------------------------------- init -------------------------------- */

  function init() {
    /* Hub entry points (drawer / landing / rider sheet buttons in index). */
    document.addEventListener('click', function (event) {
      var entry = event.target.closest ? event.target.closest('[data-growth-open]') : null;
      if (entry) {
        event.preventDefault();
        openHub(entry.getAttribute('data-growth-open') || 'deliveries');
      }
    });

    /* Watch ride lists / screens for waiting, post-ride, idle, empty and
       admin states without polling. Our own CTA insertions are idempotent. */
    if (window.MutationObserver) {
      var observer = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var target = mutations[i].target;
          if (target && target.closest && target.closest('[data-growth-placement], #growthHub, #growthAdmin')) {
            continue;
          }
          scheduleScan();
          return;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }

    /* Growth home (points / referral / bundled banners) is best-effort:
       fallbacks render immediately and refresh once it arrives. */
    buildRideGrowthOptions();
    refreshSlots();
    api('/api/growth/home').then(function (data) {
      homeData = data;
      bannerCache = {};
      refreshRideGrowthOptions();
      refreshSlots();
    }).catch(function () { /* backend may not be live yet: fallbacks stay */ });

    /* Re-check identity-bound UI when the session appears/changes. */
    var lastIdentity = (myId() || '') + ':' + (me().role || '');
    setInterval(function () {
      var identity = (myId() || '') + ':' + (me().role || '');
      if (identity !== lastIdentity) {
        lastIdentity = identity;
        hubLoaded = {};
        bannerCache = {};
        api('/api/growth/home').then(function (data) { homeData = data; refreshRideGrowthOptions(); }).catch(function () {})
          .then(refreshSlots, refreshSlots);
        scheduleScan();
      }
    }, 3000);
  }

  /* Ride-form growth options: company payer + subscription toggle.
     Injected before the request button; populated from growth/home. */
  function buildRideGrowthOptions() {
    if (document.getElementById('growthRideOptions')) return;
    var requestBtn = document.getElementById('requestBtn');
    if (!requestBtn || !requestBtn.parentNode) return;
    var box = document.createElement('div');
    box.id = 'growthRideOptions';
    box.className = 'growth-ride-options';
    box.innerHTML =
      '<label class="growth-ride-company">دفع رحلة شغل من شركة' +
      '<select id="growthCompanyId"><option value="">أنا هدفع بنفسي</option></select></label>' +
      '<label class="growth-ride-sub"><input type="checkbox" id="growthUseSubscription" checked>' +
      '<span id="growthSubscriptionLabel">استخدم خصم اشتراكي لو متاح</span></label>';
    requestBtn.parentNode.insertBefore(box, requestBtn);
    refreshRideGrowthOptions();
  }
  function refreshRideGrowthOptions() {
    var select = document.getElementById('growthCompanyId');
    if (!select) return;
    var companies = (homeData && (homeData.companies || homeData.my_companies)) || [];
    var selected = select.value;
    select.innerHTML = '<option value="">أنا هدفع بنفسي</option>';
    companies.forEach(function (company) {
      var status = String(company.member_status || company.status || 'accepted').toLowerCase();
      if (!['accepted', 'active'].includes(status)) return;
      var option = document.createElement('option');
      option.value = company.id || company.company_id;
      option.textContent = (company.name || company.company_name || 'شركة') + ' — محفظة الشركة';
      select.appendChild(option);
    });
    if (selected) select.value = selected;
    var label = document.getElementById('growthSubscriptionLabel');
    var sub = homeData && (homeData.subscription || homeData.current_subscription);
    if (label) {
      label.textContent = sub
        ? 'استخدم خصم اشتراكي (' + (sub.plan_name || sub.name || 'اشتراك نشط') + ')'
        : 'استخدم خصم اشتراكي لو متاح — اشترك من خدمات Sikka';
    }
  }
  window.collectSikkaGrowthRideOptions = function () {
    var company = document.getElementById('growthCompanyId');
    var useSub = document.getElementById('growthUseSubscription');
    var out = { use_subscription: !useSub || useSub.checked };
    if (company && company.value) out.company_id = Number(company.value);
    return out;
  };

  window.openSikkaGrowth = openHub;
  window.refreshSikkaGrowth = refreshSlots;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
