/* شاشة بداية سريعة من غير inline script تحجبه CSP:
   «أهلًا بك في سكة» تظهر تدريجيًا مع اللوجو ثم تختفي وتدخل على طول.
   التنسيقات الكاملة في bundle واحد بيتحمّل بالتوازي هنا بدل 8 ملفات
   منفصلة كانت بتمنع أول ظهور، وشاشة البداية مرسومة بـCSS حرج مضمّن
   فبتظهر فورًا. زر «ابدأ الآن» يضغطه المستخدم فيظهر شريط تحميل سريع ويدخل،
   وضغطته تسمح بصوت زمارة العربية، ولو ما ضغطش يدخل تلقائيًا بعد 3.2 ثانية. */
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

  function doHide() {
    if (hidden) return;
    hidden = true;
    root.classList.add('sikka-splash-leaving');
    // تسلسل الوصول: موتور مع دخول العربية، وفرامل وزمارة مرتين أول ما
    // تقف على طول مع بعض من غير فاصل، وبعدها اللوجو و«سيارتك جاهزة».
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
    hideRequested = true;
    // ما نكشفش صفحة من غير تنسيقات: نستنى الـbundle، بس بسقف 1.4 ثانية.
    if (cssReady || Date.now() - startedAt >= 1400) { doHide(); return; }
    window.setTimeout(doHide, 1400 - (Date.now() - startedAt));
  }
  window.hideSikkaSplash = hideSplash;

  // تحميل bundle التنسيقات بالتوازي من غير منع أول ظهور.
  var bundle = document.createElement('link');
  bundle.rel = 'stylesheet';
  bundle.href = 'css/bundle.css?v=43';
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

  var hornPlayed = false;

  // أصوات مولّدة برمجيًا WebAudio من غير ملفات: موتور وفرامل وزمارة.
  function audioCtx() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { return playHornTwice.ctx || (playHornTwice.ctx = new AC()); } catch (_) { return null; }
  }
  function hornAt(ctx, t) {
    var gain = ctx.createGain();
    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 1600;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
    gain.gain.setValueAtTime(0.16, t + 0.13);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
    [370, 466].forEach(function (freq) {
      var osc = ctx.createOscillator();
      osc.type = 'sawtooth'; osc.frequency.value = freq;
      osc.connect(filter); osc.start(t); osc.stop(t + 0.2);
    });
    filter.connect(gain); gain.connect(ctx.destination);
  }
  function engineAt(ctx, t) {
    var gain = ctx.createGain();
    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(400, t);
    filter.frequency.exponentialRampToValueAtTime(1400, t + 0.45);
    filter.frequency.exponentialRampToValueAtTime(500, t + 0.8);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.07, t + 0.12);
    gain.gain.setValueAtTime(0.07, t + 0.55);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.85);
    [['sawtooth', 1], ['square', 0.5]].forEach(function (pair) {
      var osc = ctx.createOscillator();
      osc.type = pair[0];
      osc.frequency.setValueAtTime(55 * pair[1] * 2, t);
      osc.frequency.exponentialRampToValueAtTime(165 * pair[1] * 2, t + 0.45);
      osc.frequency.exponentialRampToValueAtTime(80 * pair[1] * 2, t + 0.82);
      osc.connect(filter); osc.start(t); osc.stop(t + 0.9);
    });
    filter.connect(gain); gain.connect(ctx.destination);
  }
  function brakeAt(ctx, t) {
    var len = Math.floor(ctx.sampleRate * 0.4);
    var buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    var src = ctx.createBufferSource(); src.buffer = buffer;
    var filter = ctx.createBiquadFilter();
    filter.type = 'bandpass'; filter.Q.value = 6;
    filter.frequency.setValueAtTime(3200, t);
    filter.frequency.exponentialRampToValueAtTime(1100, t + 0.35);
    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.05, t + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
    src.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
    src.start(t); src.stop(t + 0.4);
  }
  function popAt(ctx, t) {
    // نقرة/بوب خفيفة زي الواتساب مع ظهور «سيارتك جاهزة».
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(740, t);
    osc.frequency.exponentialRampToValueAtTime(1240, t + 0.07);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.11, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(t); osc.stop(t + 0.16);
  }
  var arrivalPlayed = false;
  function playArrivalSounds() {
    if (arrivalPlayed || reduced) return Promise.resolve(false);
    var ctx = audioCtx();
    if (!ctx) return Promise.resolve(false);
    return ctx.resume().then(function () {
      if (ctx.state !== 'running') return false;
      arrivalPlayed = true; hornPlayed = true;
      var t = ctx.currentTime + 0.22; // العربية تبدأ تتحرك مع اختفاء شاشة البداية
      engineAt(ctx, t);
      brakeAt(ctx, t + 0.58);
      hornAt(ctx, t + 0.72); // أول ما تقف على طول، مع صوت الفرامل
      hornAt(ctx, t + 1.0);
      popAt(ctx, t + 1.2); // مع ظهور «سيارتك جاهزة» من الجنب
      return true;
    }).catch(function () { return false; });
  }
  function playHornTwice() {
    if (hornPlayed) return Promise.resolve(false);
    var ctx = audioCtx();
    if (!ctx) return Promise.resolve(false);
    return ctx.resume().then(function () {
      if (ctx.state !== 'running') return false;
      hornPlayed = true;
      hornAt(ctx, ctx.currentTime);
      hornAt(ctx, ctx.currentTime + 0.28);
      return true;
    }).catch(function () { return false; });
  }
  // زر «ابدأ الآن»: ضغطته تفاعل يسمح بصوت الزمارة، ويظهر شريط تحميل
  // سريع وبعدين يدخل. ولو ما ضغطش يدخل تلقائيًا بعد ثواني قليلة.
  var entered = false;
  function enter() {
    if (entered) return;
    entered = true;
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
    if (btn) {
      btn.addEventListener('click', function () {
        // فتح الصوت جوه ضغطة المستخدم عشان الزمارة تشتغل عند وقفة العربية.
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          try {
            playHornTwice.ctx = playHornTwice.ctx || new AC();
            playHornTwice.ctx.resume();
          } catch (_) {}
        }
        enter();
      });
      try { btn.focus({ preventScroll: true }); } catch (_) {}
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireStart);
  } else { wireStart(); }
  window.setTimeout(enter, 3200);

})();
