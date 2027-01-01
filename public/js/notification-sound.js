/* صوت إشعارات سكة: صوت العربية الجاية اللي جمعه صاحب المنصة،
   مضمّن أصلًا مضغوط في landing-sounds.js فبنعيد استخدامه من غير
   ما نزوّد حجم التحميل. بيشتغل لما يوصل إشعار جديد جوه المنصة،
   ولما إشعار Push يوصل والصفحة مفتوحة الـservice worker بيبلّغها.
   المتصفحات بتمنع الصوت قبل أول تفاعل، فبنفتح الصوت مع أول ضغطة. */
(function () {
  'use strict';
  var ctx = null;
  var bufferPromise = null;
  var lastPlayedAt = 0;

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

  function loadBuffer() {
    if (bufferPromise) return bufferPromise;
    bufferPromise = new Promise(function (resolve) {
      function decode() {
        var c = audioCtx();
        var sounds = window.SIKKA_LANDING_SOUNDS;
        if (!c || !sounds || !sounds.car) { resolve(null); return; }
        var binary = window.atob(sounds.car);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        c.decodeAudioData(bytes.buffer).then(resolve).catch(function () { resolve(null); });
      }
      if (window.SIKKA_LANDING_SOUNDS) { decode(); return; }
      var script = document.createElement('script');
      script.src = 'js/landing-sounds.js?v=46';
      script.async = true;
      script.onload = decode;
      script.onerror = function () { resolve(null); };
      document.head.appendChild(script);
    });
    return bufferPromise;
  }

  window.playSikkaNotificationSound = function playSikkaNotificationSound() {
    var now = Date.now();
    if (now - lastPlayedAt < 3000) return; // ما نكررش الصوت مع كل حدث متقارب
    lastPlayedAt = now;
    var c = audioCtx();
    if (!c) return;
    if (c.state === 'suspended') c.resume().catch(function () {});
    loadBuffer().then(function (buffer) {
      if (!buffer || c.state !== 'running') return;
      var source = c.createBufferSource();
      source.buffer = buffer;
      var gain = c.createGain();
      gain.gain.value = 0.9;
      source.connect(gain).connect(c.destination);
      source.start();
    });
  };

  // إشعار Push وصل والصفحة مفتوحة: الـservice worker بيبعت الرسالة دي.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (event) {
      if (event.data && event.data.type === 'sikka:push-notification') {
        window.playSikkaNotificationSound();
      }
    });
  }
})();
