/* علامة نجاح Sikka: صح خضراء شفافة بتترسم تدريجيًا زي تأكيد
   الدفع الإلكتروني/إنستاباي، مع صوت الرسالة اللي بعته صاحب المنصة.
   الصوت مضغوط ومضمّن هنا عشان يتنشر مع ملفات النص من غير ملف صوت
   منفصل، والعلامة SVG من غير خلفية بيضاء أو خضراء من الـGIF الأصلي. */
(function () {
  'use strict';
  if (window.showSikkaSuccessCheck) return;

  var SOUND_BASE64 = 'SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYzLjE2LjEwMAAAAAAAAAAAAAAA//tQxAAAAAAAAAAAAAAAAAAAAAAASW5mbwAA' +
    'AA8AAABRAABC7wAGCQwPEhIVGBwfHyIlKCsrLjE1ODs7PkFER0dKTlFUVFdaXWBgY2dqbXBwc3Z5fHx/g4aJiYyPkpWVmJyf' +
    'oqWlqKuusbG1uLu+vsHEx8rKztHU19ra3eDj5+fq7fDz8/b5/P8AAAAATGF2YzYzLjI0AAAAAAAAIkcAAAAAJAJAAAAAAAAA' +
    'Qu8Mp/hsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/7UMQAA8AAAaQAAAAgAAA0gAAABExBTUUzLjEwMFVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+1LEXYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsShg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVPg8VNRzoGhhCJYTgTNM01WqH6nNM0xNydmWq3SvNMfYm4m4/zTVb9Dydibibibj/NN2r' +
    'zTE3E3Azibibmm7P8fYm4GcDOEbE3H/z/E3CHgZwM4GcTcf/P8TcIeBnAzgZwjY/3Z/ibgZwC8AzAzhGx/ps0x9gZwC8ALAM' +
    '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' +
    'R/YqKlCmCwsjtuUxlRUVFSORkahgoUI6WWOZH6sFBAnQ+karL8sDukxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' +
    'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr/+1LE8QAK' +
    'rAMDIIhACa8y3YBimjmqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo3j0gLVUxBTUUz' +
    'LjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7UsTuA8skAOgBjG3J' +
    'ljZWgFKO+FVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//tSxKQDwFgCAA4AACAFgEAAwAAE' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV' +
    'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=';
  /* العلامة عائمة فوق التطبيق كله ولا يمكن تجاوزها: لا ضغطة ولا
     Escape ولا تمرير يعدّيها، وتفضل مانعة أي تفاعل لحد ما
     الأنيميشن والصوت يخلصوا الاتنين. */
  var ANIMATION_MS = 2380; /* مدة أنيميشن CSS ‏(2.35s) + هامش بسيط */
  var SOUND_CAP_MS = 4500; /* سقف أمان لو الصوت علّق لأي سبب */
  var SAFETY_MS = 6000;

  var overlay = null;
  var titleEl = null;
  var subtitleEl = null;
  var safetyTimer = null;
  var showToken = 0;
  var audioCtx = null;
  var audioBufferPromise = null;
  var activeSource = null;
  var previousFocus = null;

  function isShowing() {
    return Boolean(overlay && !overlay.hidden);
  }

  /* حاجز تفاعل: طول ما العلامة ظاهرة، أي ضغطة أو لمس أو تمرير أو
     زر كيبورد بيتمنع في مرحلة الالتقاط قبل ما يوصل للتطبيق تحتها. */
  function blockInteraction(event) {
    if (!isShowing()) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
  }
  ['pointerdown', 'pointerup', 'click', 'dblclick', 'touchstart',
   'touchmove', 'wheel', 'contextmenu', 'keydown', 'keyup'].forEach(function (type) {
    document.addEventListener(type, blockInteraction, { capture: true, passive: false });
  });

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'sikka-success-check-overlay';
    overlay.hidden = true;
    overlay.tabIndex = -1;
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'تم بنجاح');
    overlay.innerHTML =
      '<div class="sikka-success-check-card" role="status" aria-live="polite">' +
        '<div class="sikka-success-check-visual" aria-hidden="true">' +
          '<span class="sikka-success-check-ring sikka-success-check-ring-one"></span>' +
          '<span class="sikka-success-check-ring sikka-success-check-ring-two"></span>' +
          '<svg class="sikka-success-check-svg" viewBox="0 0 160 160" focusable="false">' +
            '<circle class="sikka-success-check-disc" cx="80" cy="80" r="61"></circle>' +
            '<circle class="sikka-success-check-inner" cx="80" cy="80" r="51"></circle>' +
            '<circle class="sikka-success-check-progress" cx="80" cy="80" r="61" pathLength="100"></circle>' +
            '<path class="sikka-success-check-mark-shadow" d="M47 83 L69 105 L114 57" pathLength="100"></path>' +
            '<path class="sikka-success-check-mark" d="M47 83 L69 105 L114 57" pathLength="100"></path>' +
          '</svg>' +
          '<span class="sikka-success-check-spark sikka-success-check-spark-one"></span>' +
          '<span class="sikka-success-check-spark sikka-success-check-spark-two"></span>' +
          '<span class="sikka-success-check-spark sikka-success-check-spark-three"></span>' +
          '<span class="sikka-success-check-spark sikka-success-check-spark-four"></span>' +
        '</div>' +
        '<div class="sikka-success-check-text">' +
          '<strong class="sikka-success-check-title"></strong>' +
          '<span class="sikka-success-check-subtitle"></span>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    titleEl = overlay.querySelector('.sikka-success-check-title');
    subtitleEl = overlay.querySelector('.sikka-success-check-subtitle');
    /* مفيش إغلاق بالضغط: العلامة بتتشال لوحدها بعد انتهاء
       الأنيميشن والصوت، والضغط عليها أو حولها ما يعملش حاجة. */
    return overlay;
  }

  function getAudioContext() {
    if (audioCtx) return audioCtx;
    var AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return null;
    try { audioCtx = new AudioContextCtor(); } catch (_) { return null; }
    return audioCtx;
  }

  function loadAudioBuffer() {
    if (audioBufferPromise) return audioBufferPromise;
    var ctx = getAudioContext();
    if (!ctx) return Promise.resolve(null);
    audioBufferPromise = Promise.resolve().then(function () {
      var binary = window.atob(SOUND_BASE64);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return ctx.decodeAudioData(bytes.buffer);
    }).catch(function () {
      audioBufferPromise = null;
      return null;
    });
    return audioBufferPromise;
  }

  /* نفتح الصوت ونجهّز الملف مع ضغطة الزر نفسها، قبل ما طلب الشبكة
     يرجع، عشان الموبايل ما يمنعش الصوت بعد نجاح التأكيد. */
  function primeSikkaSuccessCheck() {
    var ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    loadAudioBuffer();
  }
  window.primeSikkaSuccessCheck = primeSikkaSuccessCheck;
  document.addEventListener('pointerdown', primeSikkaSuccessCheck, { passive: true });
  document.addEventListener('keydown', primeSikkaSuccessCheck);

  function stopSound() {
    if (!activeSource) return;
    try { activeSource.stop(); } catch (_) { /* خلص لوحده */ }
    activeSource = null;
  }

  /* بيرجع Promise بيتحل لما الصوت يخلص فعلًا (onended)، أو لو
     الصوت مش متاح أصلًا على الجهاز، أو عند سقف الأمان. */
  function playSound(token) {
    return new Promise(function (resolve) {
      var settled = false;
      function done() {
        if (settled) return;
        settled = true;
        resolve();
      }
      window.setTimeout(done, SOUND_CAP_MS);
      var ctx = getAudioContext();
      if (!ctx) { done(); return; }
      var resume = ctx.state === 'suspended'
        ? ctx.resume().catch(function () {})
        : Promise.resolve();
      Promise.race([
        resume,
        new Promise(function (r) { window.setTimeout(r, 700); })
      ]).then(loadAudioBuffer).then(function (buffer) {
        if (!buffer || token !== showToken || !isShowing()) { done(); return; }
        if (ctx.state !== 'running') { done(); return; }
        stopSound();
        var source = ctx.createBufferSource();
        var gain = ctx.createGain();
        source.buffer = buffer;
        gain.gain.value = 0.95;
        source.connect(gain).connect(ctx.destination);
        activeSource = source;
        source.onended = function () {
          if (activeSource === source) activeSource = null;
          done();
        };
        try {
          source.start(ctx.currentTime);
          /* لو onended ما وصلش لأي سبب، نعتبر الصوت خلص بعد مدته. */
          window.setTimeout(done, Math.ceil(buffer.duration * 1000) + 800);
        } catch (_) {
          done();
        }
      }).catch(done);
    });
  }

  function hideSikkaSuccessCheck() {
    showToken += 1;
    if (safetyTimer) window.clearTimeout(safetyTimer);
    safetyTimer = null;
    stopSound();
    document.documentElement.classList.remove('sikka-success-check-open');
    if (!overlay) return;
    overlay.classList.remove('is-showing');
    overlay.hidden = true;
    if (previousFocus && previousFocus.focus) {
      try { previousFocus.focus({ preventScroll: true }); } catch (_) { /* العنصر اتشال */ }
    }
    previousFocus = null;
  }
  window.hideSikkaSuccessCheck = hideSikkaSuccessCheck;

  function showSikkaSuccessCheck(options) {
    var opts = options || {};
    ensureOverlay();
    showToken += 1;
    var token = showToken;
    if (safetyTimer) window.clearTimeout(safetyTimer);
    if (!isShowing()) previousFocus = document.activeElement;

    titleEl.textContent = opts.title || 'تم بنجاح';
    subtitleEl.textContent = opts.subtitle || '';
    subtitleEl.hidden = !opts.subtitle;
    overlay.setAttribute('aria-label', titleEl.textContent);

    overlay.hidden = false;
    document.documentElement.classList.add('sikka-success-check-open');
    overlay.classList.remove('is-showing');
    // إعادة تشغيل رسم الدائرة والصح من الأول مع كل تأكيد جديد.
    void overlay.offsetWidth;
    overlay.classList.add('is-showing');
    try { overlay.focus({ preventScroll: true }); } catch (_) { /* مش متاح */ }

    /* الإخفاء بعد انتهاء الأنيميشن والصوت الاتنين، مش قبل كده
       بأي طريقة. سقف الأمان بس عشان ما تعلّقش لو حاجة وقعت. */
    var animationDone = new Promise(function (resolve) {
      window.setTimeout(resolve, ANIMATION_MS);
    });
    Promise.all([animationDone, playSound(token)]).then(function () {
      if (token === showToken) hideSikkaSuccessCheck();
    });
    safetyTimer = window.setTimeout(function () {
      if (token === showToken) hideSikkaSuccessCheck();
    }, SAFETY_MS);
  }
  window.showSikkaSuccessCheck = showSikkaSuccessCheck;

  /* مفيش Escape ولا أي زر بيقفل العلامة قبل ما تخلص: حاجز
     التفاعل فوق بيمنع الكيبورد كله طول ما هي ظاهرة. */
})();
