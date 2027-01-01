/* شاشة بداية سريعة من غير inline script تحجبه CSP:
   «أهلًا بك في سكة» تظهر تدريجيًا مع اللوجو ثم تختفي وتدخل على طول.
   التنسيقات الكاملة في bundle واحد بيتحمّل بالتوازي هنا بدل 8 ملفات
   منفصلة كانت بتمنع أول ظهور، وشاشة البداية مرسومة بـCSS حرج مضمّن
   فبتظهر فورًا. زر «ابدأ الآن» يضغطه المستخدم فيظهر شريط تحميل سريع ويدخل،
   وضغطته تسمح بصوت العربية الحقيقي؛ محدش يدخل تلقائيًا، لا زائر
   ولا مسجل دخوله، عشان الزر يفضل موجود دايمًا لحد ما يضغطه والصوت
   ما يتمنعش من المتصفح. */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
  root.classList.add('sikka-splashing');
  var hasToken = false;
  try { hasToken = Boolean(localStorage.getItem('sikka_token')); } catch (_) {}
  if (hasToken) root.classList.add('sikka-restoring');

  var startedAt = Date.now();
  var cssReady = false;
  var hideRequested = false;
  var hidden = false;
  var entered = false; // ما يبقاش true غير بضغطة «ابدأ الآن»

  function doHide() {
    if (hidden) return;
    hidden = true;
    root.classList.add('sikka-splash-leaving');
    // تسلسل الوصول: موتور مع دخول العربية، وفرامل وزمارة مرتين أول ما
    // تقف على طول مع بعض من غير فاصل، وبعدها اللوجو و«سيارتك جاهزة».
    // اللي ما سجلش قبل كده الصوت مع عربية الخانة الحمرا في صفحة البداية،
    // والمسجل دخوله صوته مع عربية الخانة الزرقة في الرئيسية (notification-sound.js)
    // فما نشغّلش صوت البداية له عشان ما يتكررش مرتين.
    if (!hasToken && document.getElementById('landing')) {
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
    // شاشة التحميل ما تختفيش قبل ضغطة «ابدأ الآن» أبدًا: استعادة الجلسة
    // وshowScreen بيندهوا هنا بدري، ولو خفيناها الزر بيختفي قبل ما يتشاف.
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
  bundle.href = 'css/bundle.css?v=51';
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
  window.setTimeout(preloadLandingSounds, 500);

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
      script.src = 'js/landing-sounds.js?v=51';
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
    // نبلّغ باقي المنصة إن المستخدم دخل بضغطته (الصوت بقى مسموح)،
    // فعربية كارت الترحيب الأزرق تشغّل صوتها أول ما الرئيسية تظهر.
    root.classList.add('sikka-entered');
    try { window.dispatchEvent(new Event('sikka:entered')); } catch (_) {}
    var splash = document.getElementById('sessionSplash');
    var btn = document.getElementById('splashStart');
    if (splash) splash.classList.add('loading');
    if (btn) { btn.disabled = true; btn.textContent = 'جاري التحميل…'; }
    if (hasToken) {
      var active = document.querySelector('.screen.active');
      if (!active || active.id === 'landing' || active.id === 'welcome') {
        root.classList.remove('sikka-restoring');
      }
    }
    window.setTimeout(hideSplash, reduced ? 150 : 900);
  }
  function wireStart() {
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
  // مفيش دخول تلقائي لأي حد: الزائر والمسجل دخوله يستنوا ضغطة
  // «ابدأ الآن» عشان الزر يفضل ظاهر والصوت يشتغل بتفاعلهم.

})();
