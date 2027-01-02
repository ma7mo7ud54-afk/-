/* شاشة بداية سريعة من غير inline script تحجبه CSP:
   «أهلًا بك في سكة» تظهر تدريجيًا مع اللوجو ثم تختفي وتدخل على طول.
   التنسيقات الكاملة في bundle واحد بيتحمّل بالتوازي هنا بدل 8 ملفات
   منفصلة كانت بتمنع أول ظهور، وشاشة البداية مرسومة بـCSS حرج مضمّن
   فبتظهر فورًا للجديد بس أول مرة: زر «ابدأ الآن» يضغطه فيظهر شريط
   تحميل سريع ويدخل، وضغطته تسمح بصوت العربية الحقيقي. اللي مسجل
   قبل كده (جلسة محفوظة أو شاف البداية قبل كده) يدخل على طول من غير
   شاشة بداية ولا أنيميشن ولا أصوات. */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
  var INTRO_SEEN_KEY = 'sikka_intro_sounds_seen';
  var hasToken = false;
  var introSeen = false;
  try {
    hasToken = Boolean(localStorage.getItem('sikka_token'));
    introSeen = localStorage.getItem(INTRO_SEEN_KEY) === '1';
  } catch (_) {}
  // كوكي تلميح غير حساسة من السيرفر: الجهاز ده سجل قبل كده حتى لو
  // التخزين المحلي اتمسح والجلسة هترجع من كوكي التحديث.
  var registeredBefore = hasToken || /(?:^|;\s*)sikka_registered=1(?:;|$)/.test(document.cookie || '');
  var returning = registeredBefore || introSeen;
  if (returning) {
    root.classList.add('sikka-no-intro', 'sikka-entered');
  } else {
    root.classList.add('sikka-splashing');
  }
  if (hasToken || registeredBefore) root.classList.add('sikka-restoring');

  /* فحص تحديثات المنصة من أول لحظة: تسجيل الـservice worker وفحص النسخة
     الجديدة هنا في ملف البداية اللي بيتحمّل في الـhead، مش مستني ملفات
     ثانوية (pwa.js كان بيتحمّل بعد الخمول وبعد ملفات كتير منها Leaflet
     من CDN، فعلى الموبايل بشبكة بطيئة الفحص كان ممكن ما يحصلش أصلًا
     والمستخدم يفضل على نسخة قديمة). الفحص لوحده مش كفاية: لازم
     نراقب registration.waiting/installing ونحمّل مدير التحديث فورًا
     أول ما نسخة جديدة تظهر، وإلا تفضل waiting من غير بانر على
     الموبايل. أول تثبيت (مفيش متحكم قبل كده) ما يعملش reload. */
  if ('serviceWorker' in window.navigator) {
    var knownSwController = window.navigator.serviceWorker.controller;
    var swReloading = false;
    window.navigator.serviceWorker.addEventListener('controllerchange', function () {
      var nextController = window.navigator.serviceWorker.controller;
      if (!knownSwController) {
        // أول claim بس يجهّز المتحكم؛ أي تحديث بعده في نفس الجلسة
        // لازم يعيد التحميل. مفيش throttle عبر الجلسات عشان تحديثين
        // ورا بعض ما يضيعش التاني، وحماية الحلقة بعلم الصفحة دي بس.
        knownSwController = nextController;
        return;
      }
      if (nextController === knownSwController || swReloading ||
          window.__sikkaUpdateReloading) return;
      knownSwController = nextController;
      // الصفحة على أحدث أصول أصلًا والـSW بيتفعّل في الخلفية: لا reload.
      if (window.__sikkaSilentUpdateActivation) return;
      swReloading = true;
      window.__sikkaUpdateReloading = true;
      window.location.reload();
    });
    var watchedSwRegistrations = typeof WeakSet === 'function' ? new WeakSet() : null;
    var watchedSwWorkers = typeof WeakSet === 'function' ? new WeakSet() : null;
    var loadUpdateManager = function () {
      if (window.__sikkaPwaLoaded || window.__sikkaPwaLoading) return;
      window.__sikkaPwaLoading = true;
      var script = document.createElement('script');
      script.src = 'js/pwa.js?v=101';
      script.async = true;
      script.onload = function () {
        window.__sikkaPwaLoading = false;
        if (window.sikkaUpdate && window.sikkaUpdate.check) window.sikkaUpdate.check();
      };
      script.onerror = function () { window.__sikkaPwaLoading = false; };
      (document.head || document.documentElement).appendChild(script);
    };
    var watchSwWorker = function (worker) {
      if (!worker) return;
      if (window.navigator.serviceWorker.controller) loadUpdateManager();
      if (watchedSwWorkers) {
        if (watchedSwWorkers.has(worker)) return;
        watchedSwWorkers.add(worker);
      }
      worker.addEventListener('statechange', function () {
        if (worker.state === 'installed' &&
            window.navigator.serviceWorker.controller) loadUpdateManager();
      });
    };
    var watchSwRegistration = function (registration) {
      if (!registration) return registration;
      if (!watchedSwRegistrations || !watchedSwRegistrations.has(registration)) {
        if (watchedSwRegistrations) watchedSwRegistrations.add(registration);
        registration.addEventListener('updatefound', function () {
          watchSwWorker(registration.installing);
        });
      }
      if (registration.waiting && window.navigator.serviceWorker.controller) {
        loadUpdateManager();
      }
      if (registration.installing) watchSwWorker(registration.installing);
      return registration;
    };
    var checkSwUpdate = function () {
      window.navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then(watchSwRegistration)
        .then(function (registration) { return registration.update().then(function () {
          return watchSwRegistration(registration);
        }); })
        .catch(function () { /* التحديث اختياري؛ المنصة تكمل عادي */ });
    };
    checkSwUpdate();
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkSwUpdate();
    });
    window.addEventListener('pageshow', checkSwUpdate);
    window.addEventListener('online', checkSwUpdate);
  }

  var startedAt = Date.now();
  var cssReady = false;
  var hideRequested = false;
  var hidden = false;
  var entered = returning; // الجديد بس يستنى ضغطة «ابدأ الآن»

  function doHide() {
    if (hidden) return;
    hidden = true;
    root.classList.add('sikka-splash-leaving');
    // تسلسل الوصول: موتور مع دخول العربية، وفرامل وزمارة مرتين أول ما
    // تقف على طول مع بعض من غير فاصل، وبعدها اللوجو و«سيارتك جاهزة».
    // الجديد أول مرة بس: الصوت مع عربية الخانة الحمرا في صفحة البداية.
    // المسجل قبل كده ما يسمعش لا صوت البداية ولا صوت كارت الترحيب.
    if (!returning && document.getElementById('landing')) {
      playArrivalSounds().then(function (played) {
        if (played) return;
        var onFirstTouch = function () { playHornTwice(); };
        window.addEventListener('pointerdown', onFirstTouch, { once: true, passive: true });
        window.addEventListener('keydown', onFirstTouch, { once: true });
      });
    }
    window.setTimeout(function () {
      root.classList.remove('sikka-splashing', 'sikka-splash-leaving');
    }, reduced ? 0 : 220);
  }
  function hideSplash() {
    // للجديد: شاشة التحميل ما تختفيش قبل ضغطة «ابدأ الآن» أبدًا،
    // عشان الزر يفضل باين والصوت يشتغل بتفاعله.
    if (!entered) return;
    hideRequested = true;
    // ما نكشفش صفحة من غير تنسيقات: نستنى الـbundle، بس بسقف 1.4 ثانية.
    if (cssReady || Date.now() - startedAt >= 1400) { doHide(); return; }
    window.setTimeout(doHide, 1400 - (Date.now() - startedAt));
  }
  window.hideSikkaSplash = hideSplash;

  // تحميل bundle التنسيقات بالتوازي من غير منع أول ظهور.
  var bundle = document.createElement('link');
  bundle.rel = 'stylesheet';
  bundle.href = 'css/bundle.css?v=101';
  bundle.onload = function () {
    cssReady = true;
    root.classList.add('sikka-css-ready');
    if (hideRequested) doHide();
  };
  bundle.onerror = function () {
    cssReady = true; // ما نعلّقش الشاشة لو فشل التحميل
    if (hideRequested) doHide();
  };
  document.head.appendChild(bundle);
  if (!returning) window.setTimeout(preloadLandingSounds, 500);

  var hornPlayed = false;
  var arrivalPlayed = false;
  var soundScriptPromise = null;
  var soundBuffersPromise = null;
  var sharedAudioCtx = null;

  // أصوات حقيقية مقصوصة ومضغوطة في landing-sounds.js، وبتتحمّل في الخلفية
  // أثناء شاشة البداية عشان الظهور يبقى متوافق مع الصوت من غير تعطيل أول رسم.
  function audioCtx() {
    if (sharedAudioCtx) return sharedAudioCtx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { sharedAudioCtx = new AC(); } catch (_) { return null; }
    return sharedAudioCtx;
  }
  function loadLandingSoundData() {
    if (window.SIKKA_LANDING_SOUNDS) return Promise.resolve(window.SIKKA_LANDING_SOUNDS);
    if (soundScriptPromise) return soundScriptPromise;
    soundScriptPromise = new Promise(function (resolve) {
      var script = document.createElement('script');
      script.src = 'js/landing-sounds.js?v=101';
      script.async = true;
      script.onload = function () { resolve(window.SIKKA_LANDING_SOUNDS || null); };
      script.onerror = function () { resolve(null); };
      document.head.appendChild(script);
    });
    return soundScriptPromise;
  }
  function base64ToArrayBuffer(base64) {
    var binary = window.atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }
  function decodeLandingSounds() {
    if (soundBuffersPromise) return soundBuffersPromise;
    var ctx = audioCtx();
    if (!ctx || !ctx.decodeAudioData) return Promise.resolve(null);
    soundBuffersPromise = loadLandingSoundData().then(function (sounds) {
      if (!sounds) return null;
      var names = ['car', 'brake', 'horn', 'ready'];
      return Promise.all(names.map(function (name) {
        return ctx.decodeAudioData(base64ToArrayBuffer(sounds[name]));
      })).then(function (decoded) {
        var buffers = {};
        names.forEach(function (name, index) { buffers[name] = decoded[index]; });
        return buffers;
      });
    }).catch(function () { return null; });
    return soundBuffersPromise;
  }
  function preloadLandingSounds() {
    if (reduced) return;
    decodeLandingSounds();
  }
  function playBuffer(ctx, buffer, when, volume) {
    var source = ctx.createBufferSource();
    var gain = ctx.createGain();
    source.buffer = buffer;
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(ctx.destination);
    source.start(when);
  }
  function playArrivalSounds() {
    if (arrivalPlayed || reduced) return Promise.resolve(false);
    var ctx = audioCtx();
    if (!ctx) return Promise.resolve(false);
    return Promise.all([ctx.resume(), decodeLandingSounds()]).then(function (results) {
      var buffers = results[1];
      if (ctx.state !== 'running' || !buffers) return false;
      arrivalPlayed = true;
      hornPlayed = true;
      // نفس خط زمن CSS: العربية تدخل 1.15 ثانية وتقف، الفرامل تبدأ وهي
      // بتهدى، الزمارة مرتين أول ما تقف، وبعدها اللوجو و«سيارتك جاهزة».
      var t = ctx.currentTime + 0.22;
      playBuffer(ctx, buffers.car, t, 0.9);
      playBuffer(ctx, buffers.brake, t + 0.62, 0.95);
      playBuffer(ctx, buffers.horn, t + 1.15, 1);
      playBuffer(ctx, buffers.ready, t + 1.68, 0.9);
      return true;
    }).catch(function () { return false; });
  }
  function playHornTwice() {
    if (hornPlayed) return Promise.resolve(false);
    var ctx = audioCtx();
    if (!ctx) return Promise.resolve(false);
    return Promise.all([ctx.resume(), decodeLandingSounds()]).then(function (results) {
      var buffers = results[1];
      if (ctx.state !== 'running' || !buffers) return false;
      hornPlayed = true;
      playBuffer(ctx, buffers.horn, ctx.currentTime, 1);
      return true;
    }).catch(function () { return false; });
  }
  // زر «ابدأ الآن»: ضغطته تفاعل يسمح بالصوت الحقيقي، ويظهر شريط تحميل
  // سريع وبعدين يدخل. من غير ضغطته الشاشة تفضل واقفة والزر باين.
  function enter() {
    if (entered) return;
    entered = true;
    // أول مرة بس: نعلّم الجهاز إن البداية اتشافت، ونسيب علامة للجلسة
    // الحالية عشان صوت كارت الترحيب يشتغل لو عمل حسابه ودخل دلوقتي.
    // من الدخول الجاي يدخل على طول من غير أنيميشن ولا أصوات.
    try { localStorage.setItem(INTRO_SEEN_KEY, '1'); } catch (_) {}
    root.classList.add('sikka-entered', 'sikka-first-entry');
    try { window.dispatchEvent(new Event('sikka:entered')); } catch (_) {}
    var splash = document.getElementById('sessionSplash');
    var btn = document.getElementById('splashStart');
    if (splash) splash.classList.add('loading');
    if (btn) { btn.disabled = true; btn.textContent = 'جاري التحميل…'; }
    if (registeredBefore) {
      var active = document.querySelector('.screen.active');
      if (!active || active.id === 'landing' || active.id === 'welcome') {
        root.classList.remove('sikka-restoring');
      }
    }
    window.setTimeout(hideSplash, reduced ? 150 : 900);
  }
  function wireStart() {
    if (returning) return; // المسجل قبل كده يدخل على طول، مفيش زر ولا صوت
    var btn = document.getElementById('splashStart');
    if (!btn) {
      // الزر لازم يبقى موجود دايمًا في صفحة التحميل حتى لو HTML قديم
      // مخزن من غيره؛ نخلقه هنا عشان ضغطة المستخدم تفتح الصوت.
      var splash = document.getElementById('sessionSplash');
      if (splash) {
        btn = document.createElement('button');
        btn.id = 'splashStart';
        btn.className = 'splash-start';
        btn.type = 'button';
        btn.textContent = 'ابدأ الآن';
        splash.appendChild(btn);
      }
    }
    if (btn) {
      btn.addEventListener('click', function () {
        // فتح الصوت جوه ضغطة المستخدم عشان الزمارة تشتغل عند وقفة العربية.
        var ctx = audioCtx();
        if (ctx) ctx.resume();
        preloadLandingSounds();
        enter();
      });
      try { btn.focus({ preventScroll: true }); } catch (_) {}
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireStart);
  } else { wireStart(); }
  // الجديد أول مرة يستنى ضغطة «ابدأ الآن» عشان الصوت يشتغل بتفاعله،
  // والمسجل قبل كده دخل على طول من غير شاشة بداية أصلًا.

})();
