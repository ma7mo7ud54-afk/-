/* يمنع وميض صفحة التعريف عند وجود جلسة، من غير inline script تحجبه CSP.
   ولو تعطل تحميل التطبيق أو طال التحقق، ترجع صفحة التعريف بدل شاشة انتظار دائمة. */
(function () {
  'use strict';
  try {
    if (!localStorage.getItem('sikka_token')) return;
    document.documentElement.classList.add('sikka-restoring');
    window.setTimeout(function () {
      var active = document.querySelector('.screen.active');
      if (!active || active.id === 'landing' || active.id === 'welcome') {
        document.documentElement.classList.remove('sikka-restoring');
      }
    }, 12000);
  } catch (_) {
    document.documentElement.classList.remove('sikka-restoring');
  }
})();
