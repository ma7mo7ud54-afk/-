/* أصوات سكة الحقيقية اللي جمعها صاحب المنصة، مضمّنة مضغوطة في
   landing-sounds.js فبنعيد استخدامها من غير ما نزوّد حجم التحميل:
   - إشعار جديد جوه المنصة (أو Push والصفحة مفتوحة): صوت العربية الجاية.
   - عربية كارت الترحيب الأزرق في الرئيسية: أول ما العميل يدخل حسابه
     وتظهر الرئيسية، العربية تدخل بصوتها وفراملها وزمارتها متوافقة مع
     حركتها، والدوس على العربية يعيد الصوت. اللي ما سجلش قبل كده صوته
     مع عربية الخانة الحمرا في صفحة البداية (session-bootstrap.js).
   المتصفحات بتمنع الصوت قبل أول تفاعل، فبنفتح الصوت مع أول ضغطة
   (ومنها ضغطة «ابدأ الآن» اللي بتبلّغنا بحدث sikka:entered). */
(function () {
  'use strict';
  var ctx = null;
  var buffersPromise = null;
  var lastPlayedAt = 0;
  var homePlayedForEntry = false;
  var entered = document.documentElement.classList.contains('sikka-entered');

  function audioCtx() {
    if (ctx) return ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (_) { return null; }
    return ctx;
  }

  function unlock() {
    var c = audioCtx();
    if (c && c.state === 'suspended') c.resume().catch(function () {});
  }
  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock);
  window.addEventListener('sikka:entered', function () {
    entered = true;
    unlock();
    preloadBuffers();
    maybePlayHomeCar();
  });

  function loadSoundData() {
    if (window.SIKKA_LANDING_SOUNDS) return Promise.resolve(window.SIKKA_LANDING_SOUNDS);
    return new Promise(function (resolve) {
      var script = document.createElement('script');
      script.src = 'js/landing-sounds.js?v=52';
      script.async = true;
      script.onload = function () { resolve(window.SIKKA_LANDING_SOUNDS || null); };
      script.onerror = function () { resolve(null); };
      document.head.appendChild(script);
    });
  }

  function loadBuffers() {
    if (buffersPromise) return buffersPromise;
    buffersPromise = loadSoundData().then(function (sounds) {
      var c = audioCtx();
      if (!c || !sounds) return null;
      var names = ['car', 'brake', 'horn'];
      return Promise.all(names.map(function (name) {
        var binary = window.atob(sounds[name]);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return c.decodeAudioData(bytes.buffer);
      })).then(function (decoded) {
        var buffers = {};
        names.forEach(function (name, index) { buffers[name] = decoded[index]; });
        return buffers;
      });
    }).catch(function () { return null; });
    return buffersPromise;
  }
  function preloadBuffers() { loadBuffers(); }

  function playBuffer(c, buffer, when, volume) {
    var source = c.createBufferSource();
    var gain = c.createGain();
    source.buffer = buffer;
    gain.gain.value = volume;
    source.connect(gain).connect(c.destination);
    source.start(when);
  }

  /* تسلسل وصول العربية كامل: تدخل بصوتها، الفرامل وهي بتهدى،
     والزمارة أول ما تقف — نفس خط زمن حركة العربية في CSS. */
  function playCarArrival() {
    var c = audioCtx();
    if (!c) return Promise.resolve(false);
    if (c.state === 'suspended') c.resume().catch(function () {});
    return loadBuffers().then(function (buffers) {
      if (!buffers || c.state !== 'running') return false;
      var t = c.currentTime + 0.05;
      playBuffer(c, buffers.car, t, 0.9);
      playBuffer(c, buffers.brake, t + 0.62, 0.95);
      playBuffer(c, buffers.horn, t + 1.15, 1);
      return true;
    });
  }
  window.playSikkaCarArrivalSound = playCarArrival;

  window.playSikkaNotificationSound = function playSikkaNotificationSound() {
    var now = Date.now();
    if (now - lastPlayedAt < 3000) return; // ما نكررش الصوت مع كل حدث متقارب
    lastPlayedAt = now;
    var c = audioCtx();
    if (!c) return;
    if (c.state === 'suspended') c.resume().catch(function () {});
    loadBuffers().then(function (buffers) {
      if (!buffers || !buffers.car || c.state !== 'running') return;
      playBuffer(c, buffers.car, c.currentTime, 0.9);
    });
  };

  /* ---------- عربية كارت الترحيب الأزرق في الرئيسية ---------- */
  function homeSection() { return document.getElementById('home'); }
  function homeCar() { return document.querySelector('.home-hero-car'); }
  function hasToken() {
    try { return Boolean(window.localStorage.getItem('sikka_token')); } catch (_) { return false; }
  }

  function animateHomeCar() {
    var car = homeCar();
    if (!car) return;
    car.classList.remove('home-car-arriving');
    // إعادة تشغيل الأنيميشن من الأول مع كل دخول.
    void car.offsetWidth;
    car.classList.add('home-car-arriving');
    window.setTimeout(function () { car.classList.remove('home-car-arriving'); }, 1600);
  }

  function maybePlayHomeCar() {
    var home = homeSection();
    if (!home || !home.classList.contains('active')) return;
    if (!entered || !hasToken() || homePlayedForEntry) return;
    homePlayedForEntry = true;
    animateHomeCar();
    playCarArrival().then(function (played) {
      // لو الصوت اتمنع المرة دي، نسمح بمحاولة تانية مع أول تفاعل.
      if (!played) homePlayedForEntry = false;
    });
  }

  function watchHome() {
    var home = homeSection();
    if (!home) return;
    if (window.MutationObserver) {
      new MutationObserver(function () {
        if (home.classList.contains('active')) maybePlayHomeCar();
        else homePlayedForEntry = false; // الدخول الجاي للرئيسية يعيد الصوت
      }).observe(home, { attributes: true, attributeFilter: ['class'] });
    }
    var car = homeCar();
    if (car) {
      car.addEventListener('click', function () {
        entered = true;
        animateHomeCar();
        playCarArrival();
      });
    }
    if (hasToken()) preloadBuffers();
    maybePlayHomeCar();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchHome);
  } else { watchHome(); }

  // إشعار Push وصل والصفحة مفتوحة: الـservice worker بيبعت الرسالة دي.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (event) {
      if (event.data && event.data.type === 'sikka:push-notification') {
        window.playSikkaNotificationSound();
      }
    });
  }
})();
