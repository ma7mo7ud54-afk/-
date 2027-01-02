/* صوت الإشعارات اللي اختاره صاحب المنصة، مضغوط ومضمّن هنا كنص
   عشان يتنشر مع ملفات النص ويشتغل مع أي إشعار جديد جوه المنصة
   أو Push والصفحة مفتوحة، بدل صوت العربية القديم.
   صورة العربية في كارت الترحيب للسائق بس ومن غير صوت نهائيًا،
   وصوت الإشعارات يفضل شغال للكل. المتصفحات بتمنع الصوت قبل أول
   تفاعل، فبنفتح الصوت مع أول ضغطة (ومنها ضغطة «ابدأ الآن» اللي
   بتبلّغنا بحدث sikka:entered). */
(function () {
  'use strict';
  var ctx = null;
  var lastPlayedAt = 0;
  var homeAnimatedForEntry = false;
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
    // جهّز فك الصوت من أول تفاعل، مش بس عند دخول الجديد، عشان أول
    // إشعار للمسجل الراجع ما يضيعش في سباق فك/استئناف الصوت.
    preloadNotificationBuffer();
  }
  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock);
  window.addEventListener('sikka:entered', function () {
    entered = true;
    unlock();
    preloadNotificationBuffer();
    maybeAnimateHomeCar();
  });

  function playBuffer(c, buffer, when, volume) {
    var source = c.createBufferSource();
    var gain = c.createGain();
    source.buffer = buffer;
    gain.gain.value = volume;
    source.connect(gain).connect(c.destination);
    source.start(when);
  }

  /* الصوت الأصلي كان 2.09 ثانية وفيه صمت في أوله وآخره، فاتقص
     الصمت واتضغط MP3 أحادي 64kbps من غير صورة أو بيانات وصفية. */
  var NOTIFICATION_SOUND_BASE64 =
    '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' +
    'eiTJFgjp6Ua7VG+1EXjLxdV2yvtX3EF1j00AAOIWhKwYDg+UwnKZ5q5YpUnjzUa9Yt0V97SuMm8k96XcwHUCtnuFaafQw9Jnubc7' +
    '+CTHLVDZUPm6WLDOhAAGPDBlGMsFlmRoYwF8AekW0/+/9PYX0V4V1c0sZwI8tANUIQu4vXR+hy8aie0gYAooo7idmSiFqFP/+1LE' +
    '64IKYIcazGhpQZsdocG8GgjneNY8i+Plxkz9aOha7Jdb7+mNJRdI16ZcOPTxlKHDVvMjl5OT/BPf3RsOtkHoP2KwIKUj7nioK0DU' +
    'EGKfch9xavzSyAekaXrFw5D96gBcQv3Arav9PRGQTVi/XpIZCMKfluG6KBjIQe/FL9a1HhGsElSsotE7XJMJI/JyRVm4zT+ctG3/' +
    '1GA/Oz1tvsqvWl6ejUYJcoKo8ijlWlzquZK07Gqv5zG03vEBXJJVX/5SaLsSAIa2Vf2e1H/dUP/7UsTsgglQdR9MNG6BaJCinZCa' +
    'gCgUlclAFAa6EIULW5C/HFBprtQXwsV9W21DeLFcrteS1nSOInsEQ87Ez7188yJXCVHPV+txP8kRnep/Rs/Wdr7d0jVMQU1FMy4x' +
    'MDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVWAAAG7pGMqhRUYsuYwMAhZZAsuWgV4/UPslWGZ65Dn' +
    'uK8LiLORRSqUVWQvNhC2mfuBF7EZaUvFbSyiNl0NNCFWqHNxIiiY//tSxPgBDY0XCEyYdIFgEmIo/A3QxIicaUUfCakjTiyyri83' +
    '/1NSUWZd/6iSEgR58PF5v/3KmjSiy2FhYWF2GVf+Lf//Fm/WKixMQU1FMy4xMDCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr/+1LE84MN1Rz4LGTSAQsH3szAvFiqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqv/7UsTfA89c3HKtPNYAAAA0gAAABKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
  var notificationBufferPromise = null;

  function decodeBase64Audio(c, base64) {
    var binary = window.atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return c.decodeAudioData(bytes.buffer);
  }

  function loadNotificationBuffer() {
    if (notificationBufferPromise) return notificationBufferPromise;
    var c = audioCtx();
    if (!c) return Promise.resolve(null);
    notificationBufferPromise = Promise.resolve()
      .then(function () { return decodeBase64Audio(c, NOTIFICATION_SOUND_BASE64); })
      .catch(function () { return null; });
    return notificationBufferPromise;
  }
  function preloadNotificationBuffer() { loadNotificationBuffer(); }

  /* صوت إنذار عمولة المنصة اللي بعته صاحب المنصة، مضغوط ومضمّن هنا
     عشان يتنشر مع ملفات النص. بيشتغل جوه التطبيق مع رسالة الإنذار،
     ولما يوصل Push إنذار والصفحة مفتوحة. بره التطبيق وهو مغلق صوت
     الإشعار صوت نظام الهاتف، لأن المتصفح ما بيسمحش بصوت مخصص
     لإشعار Push والتطبيق مغلق. */
  var WARNING_SOUND_BASE64 =
    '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' +
    'ZkzU4sUs7jeWjoKtOVvcJflqINy8DFnX/pstuKekFMsc1j9fy/hVOQDvwsEDXPmvIwmMpjvZVi9olFpOzmTONF/iVNSB5hnsTnUS' +
    'JqJEgMaKuA7CmluESOzBIGzSoEWyOoK1bGDS5Y1hI+VSsIisxsqO5nKzhGzS3KUUFhZe1WLc6FK5pTyotBarI/lZEjBa61hUG//h' +
    'ZquJZDjM//tSxOuDDISHDi3hI1EPj6IFlY1wyjcMyTucrcXmqGi/k1jO5fuM8/m6Xm2KWo0CsgBAE9i8pdAiCsqt6bKlFLYwiVH2' +
    'Ug/KcV2LuZ6OXlLLR0cAgaEgCBtQGeUpWylqztnPTqxvN1ZtQei2jip7f/QFxdVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUCIAXD3HiW5ndK5waOVE7BgHy9VhepBhTa7NSPbqrDVVpBhVKHFJv/+1LE9YIL6HcQ' +
    'zD0oiWeGoUmEjUmGv1V86X7Mxr6lV28K2sZvaGupVRNVSb2aNw+M0bWqWuqkxt7ft+0buxwCI1jH//qoUYCLFUxBTUUzLjEwMFVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsT2g83tePYMGLDBj69dAYKeuFVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxM+Dy3F80gg8YIgAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVU=';
  var warningBufferPromise = null;
  var lastWarningAt = 0;
  function loadWarningBuffer() {
    if (warningBufferPromise) return warningBufferPromise;
    var c = audioCtx();
    if (!c) return Promise.resolve(null);
    warningBufferPromise = Promise.resolve()
      .then(function () { return decodeBase64Audio(c, WARNING_SOUND_BASE64); })
      .catch(function () { return null; });
    return warningBufferPromise;
  }
  /* استنى استئناف الـAudioContext وفك الصوت معًا قبل التشغيل.
     قبل كده كنا بنطلب resume من غير ما نستناه وبعدين نرمي الصوت لو
     الحالة لسه suspended لحظة وصول الـbuffer، فعلى الموبايل أول
     إشعار (أو إشعار بعد رجوع التطبيق من الخلفية) كان بيضيع أو يبان
     كأن الصوت ما اتغيرش. */
  function playDecodedSound(loadBuffer, volume) {
    var c = audioCtx();
    if (!c) return;
    var resumed = c.state === 'suspended'
      ? c.resume().catch(function () {})
      : Promise.resolve();
    Promise.all([resumed, loadBuffer()]).then(function (results) {
      var buffer = results[1];
      if (!buffer) return;
      if (c.state === 'running') {
        playBuffer(c, buffer, c.currentTime, volume);
        return;
      }
      // محاولة أخيرة: بعض متصفحات الموبايل بتعلّق الاستئناف الأول.
      return c.resume().then(function () {
        if (c.state === 'running') playBuffer(c, buffer, c.currentTime, volume);
      }).catch(function () {});
    }).catch(function () {});
  }

  window.playSikkaWarningSound = function playSikkaWarningSound() {
    var now = Date.now();
    if (now - lastWarningAt < 3000) return; // ما نكررش صوت الإنذار مع أحداث متقاربة
    lastWarningAt = now;
    lastPlayedAt = now; // ولا صوت إشعار فوقه في نفس اللحظة
    playDecodedSound(loadWarningBuffer, 1);
  };

  window.playSikkaNotificationSound = function playSikkaNotificationSound() {
    var now = Date.now();
    if (now - lastPlayedAt < 3000) return; // ما نكررش الصوت مع كل حدث متقارب
    lastPlayedAt = now;
    playDecodedSound(loadNotificationBuffer, 0.9);
  };

  // الرجوع للتطبيق من الخلفية: استأنف وجهّز الصوت قبل أي إشعار جاي.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) unlock();
  });

  /* ---------- عربية كارت الترحيب للسائق: حركة صامتة أول مرة بس ---------- */
  function homeSection() { return document.getElementById('home'); }
  function homeCar() { return document.querySelector('.home-hero-car'); }
  function hasToken() {
    try { return Boolean(window.localStorage.getItem('sikka_token')); } catch (_) { return false; }
  }
  function firstEntry() {
    return document.documentElement.classList.contains('sikka-first-entry');
  }
  function animateHomeCar() {
    var car = homeCar();
    if (!car) return;
    car.classList.remove('home-car-arriving');
    void car.offsetWidth;
    car.classList.add('home-car-arriving');
    window.setTimeout(function () { car.classList.remove('home-car-arriving'); }, 1600);
  }
  function maybeAnimateHomeCar() {
    var home = homeSection();
    if (!home || !home.classList.contains('active')) return;
    if (!entered || !firstEntry() || !hasToken() || homeAnimatedForEntry) return;
    if (document.body.dataset.sikkaRole !== 'driver') return;
    homeAnimatedForEntry = true;
    animateHomeCar();
    document.documentElement.classList.remove('sikka-first-entry');
  }
  function watchHome() {
    var home = homeSection();
    if (!home) return;
    if (window.MutationObserver) {
      new MutationObserver(function () {
        if (home.classList.contains('active')) maybeAnimateHomeCar();
        else if (firstEntry()) homeAnimatedForEntry = false;
      }).observe(home, { attributes: true, attributeFilter: ['class'] });
    }
    maybeAnimateHomeCar();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchHome);
  } else { watchHome(); }

  // إشعار Push وصل والصفحة مفتوحة: الـservice worker بيبعت الرسالة دي.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (event) {
      if (event.data && event.data.type === 'sikka:push-notification') {
        if (event.data.kind === 'warning') window.playSikkaWarningSound();
        else window.playSikkaNotificationSound();
      }
    });
  }
})();
