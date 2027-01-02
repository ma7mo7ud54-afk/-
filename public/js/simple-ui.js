/* Sikka simple UI: progressive disclosure for drawer, home, account and admin.
   Existing nodes/handlers are moved or hidden only; no feature is removed. */
(function () {
  'use strict';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function textOf(node) { return String(node && node.textContent || '').replace(/\s+/g, ' ').trim(); }

  function simplifyDrawer() {
    var drawer = document.getElementById('sideDrawer');
    if (!drawer || drawer.dataset.simpleUi) return;
    drawer.dataset.simpleUi = '1';
    /* Drawer is now only the extra-services group: main functions live in
       the bottom-nav sections, so no search/group summaries are needed. */
  }

  function simplifyHome() {
    var dashboard = $('.home-dashboard');
    if (!dashboard || dashboard.dataset.simpleUi) return;
    dashboard.dataset.simpleUi = '1';
    /* Home keeps only quick ride + order history; extra cards were removed
       and their functions grouped in bottom-nav sections / drawer. */
  }

  function simplifyAccount() {
    var page = document.getElementById('accountPage');
    if (!page || page.dataset.simpleUi) return;
    page.dataset.simpleUi = '1';
    var sections = $all(':scope > .acct-card', page);
    if (sections.length < 4) return;
    /* العنوان مربوط بهوية القسم نفسه، مش بترتيبه: إضافة قسم جديد
       (زي تقييمات الركاب) ما تزحزحش عناوين باقي الأقسام ولا تكررها. */
    function labelFor(section) {
      var byId = {
        acctDriverRatingCard: 'تقييمات الركاب ليك',
        acctDataCard: 'تعديل بياناتي وجهة الطوارئ',
        acctComplaintsCard: 'الشكاوى'
      };
      if (byId[section.id]) return byId[section.id];
      var byAria = {
        'تقييمات الركاب': 'تقييمات الركاب ليك',
        'طريقة الكسب': 'اشتغل معانا وطريقة الكسب',
        'المدينة': 'مدينتك',
        'تعديل البيانات': 'تعديل بياناتي وجهة الطوارئ',
        'تغيير الإيميل والموبايل': 'الإيميل والموبايل',
        'تغيير كلمة المرور': 'كلمة المرور',
        'الشكاوى': 'الشكاوى'
      };
      var aria = section.getAttribute('aria-label');
      if (byAria[aria]) return byAria[aria];
      return textOf(section.querySelector('h3')) || aria || 'إعدادات الحساب';
    }
    sections.forEach(function (section, index) {
      if (index === 0) return; /* profile stays visible */
      var details = document.createElement('details');
      details.className = 'simple-disclosure acct-simple-section';
      /* حالة القسم لازم تتنقل لزر القسم نفسه: أقسام التعديل بتتخفى
         قبل ما simple-ui يلفّها، وأقسام السائق بتتخفى عن الراكب بـCSS.
         لو فضلت الحالة على الكارت الداخلي بس، الزر يظهر والمحتوى يفضل
         مخفي حتى بعد فتحه. */
      ['data-role-only', 'data-acct-edit'].forEach(function (attr) {
        var value = section.getAttribute(attr);
        if (value) details.setAttribute(attr, value);
      });
      details.hidden = section.hidden;
      section.hidden = false;
      details.innerHTML = '<summary>' + labelFor(section) + '</summary>' +
        '<div class="simple-disclosure-body"></div>';
      section.parentNode.insertBefore(details, section);
      $('.simple-disclosure-body', details).appendChild(section);
    });
  }

  function simplifyAdmin() {
    var admin = document.getElementById('admin');
    if (!admin || admin.dataset.simpleUi) return;
    admin.dataset.simpleUi = '1';
    var groups = [
      ['overview', 'نظرة عامة', ['adminDashboard', 'adminStats']],
      ['people', 'الناس والدعم', ['adminUsersCard', 'adminSupportCard', 'adminRidesCard']],
      ['money', 'الفلوس والعروض', ['adminWithdrawalsCard', 'adminCouponsCard', 'adminDriverPromoCard', 'growthAdmin']],
      ['safety', 'الأمان والتوثيق', ['adminVerificationsCard', 'adminSafetyCard']]
    ];
    var nav = document.createElement('div');
    nav.className = 'admin-simple-nav';
    nav.setAttribute('aria-label', 'أقسام لوحة الإدارة');
    nav.innerHTML = groups.map(function (group, index) {
      return '<button type="button" class="btn-outline small" data-admin-group="' + group[0] +
        '" aria-pressed="' + (index === 0) + '">' + group[1] + '</button>';
    }).join('');
    var first = document.getElementById('adminDashboard');
    if (first) admin.insertBefore(nav, first);


    function show(groupId, query) {
      groups.forEach(function (group) {
        group[2].forEach(function (id) {
          var node = document.getElementById(id);
          if (!node) return;
          var match = !query || textOf(node).toLowerCase().indexOf(query) >= 0;
          node.hidden = query ? !match : group[0] !== groupId;
        });
      });
      $all('[data-admin-group]', nav).forEach(function (btn) {
        btn.setAttribute('aria-pressed', String(!query && btn.getAttribute('data-admin-group') === groupId));
      });
    }
    nav.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-admin-group]');
      if (btn) show(btn.getAttribute('data-admin-group'), '');
    });
    show('overview', '');
  }

  function simplifyAll() {
    simplifyDrawer();
    simplifyHome();
    simplifyAccount();
    simplifyAdmin();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', simplifyAll);
  } else {
    simplifyAll();
  }
  /* Account/features hubs are built lazily after login or first open. */
  new MutationObserver(function () {
    simplifyAccount();
    simplifyAdmin();
  }).observe(document.body, { childList: true, subtree: false });
})();
