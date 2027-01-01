/* شاشة بداية سريعة من غير inline script تحجبه CSP:
   «أهلًا بك في سكة» تظهر تدريجيًا مع اللوجو ثم تختفي وتدخل على طول.
   لو فيه جلسة محفوظة تفضل لحد ما الحساب يرجع، بس بسقف قصير عشان ما تطولش. */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
  root.classList.add('sikka-splashing');
  var hasToken = false;
  try { hasToken = Boolean(localStorage.getItem('sikka_token')); } catch (_) {}
  if (hasToken) root.classList.add('sikka-restoring');

  function hideSplash() {
    root.classList.add('sikka-splash-leaving');
    window.setTimeout(function () {
      root.classList.remove('sikka-splashing', 'sikka-splash-leaving');
    }, reduced ? 0 : 220);
  }
  window.hideSikkaSplash = hideSplash;

  // زائر من غير جلسة: أقل من ثانية ويدخل. جلسة محفوظة: app.js يخفيها أول ما
  // يوصل للشاشة الصح، والسقف هنا يمنع الانتظار الطويل لو الشبكة علّقت.
  window.setTimeout(function () {
    if (!hasToken) { hideSplash(); return; }
    var active = document.querySelector('.screen.active');
    if (!active || active.id === 'landing' || active.id === 'welcome') {
      root.classList.remove('sikka-restoring');
      hideSplash();
    }
  }, hasToken ? 4500 : (reduced ? 250 : 900));

  // أي ضغطة/زر يعدّي شاشة البداية فورًا.
  window.addEventListener('pointerdown', hideSplash, { once: true, passive: true });
  window.addEventListener('keydown', hideSplash, { once: true });
})();
