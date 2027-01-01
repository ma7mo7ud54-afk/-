/* Sikka simple UI: progressive disclosure for drawer, home, account and admin.
   Existing nodes/handlers are moved or hidden only; no feature is removed. */
(function () {
  'use strict';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function textOf(node) { return String(node && node.textContent || '').replace(/\s+/g, ' ').trim(); }

  function simplifyDrawer() {
    var drawer = document.getElementById('sideDrawer');
    var nav = $('.drawer-nav', drawer || document);
    if (!drawer || !nav || drawer.dataset.simpleUi) return;
    drawer.dataset.simpleUi = '1';

    var search = document.createElement('label');
    search.className = 'simple-search drawer-search';
    search.innerHTML = '<span aria-hidden="true">⌕</span>' +
      '<input type="search" placeholder="دوّر على خدمة…" aria-label="دوّر على خدمة في القائمة" autocomplete="off">';
    nav.parentNode.insertBefore(search, nav);

    var primary = document.createElement('div');
    primary.className = 'drawer-primary';
    primary.setAttribute('aria-label', 'أهم الخدمات');
    nav.parentNode.insertBefore(primary, nav);

    var groups = [
      ['وصّل حاجة وعروض وفلوس', ['growth', 'expansion', 'wallet', 'feature-money']],
      ['حسابي ومساعدة', ['saved', 'notifications', 'safety', 'settings', 'support', 'feature-family', 'feature-safety']],
      ['مشاوير وسجل', ['intercity', 'history']]
    ];
    var groupNodes = groups.map(function (group) {
      var details = document.createElement('details');
      details.className = 'drawer-group';
      details.innerHTML = '<summary>' + group[0] + '</summary>';
      nav.parentNode.insertBefore(details, nav);
      return { keys: group[1], node: details };
    });

    $all('.drawer-item', nav).forEach(function (item) {
      var action = item.getAttribute('data-drawer-action') || '';
      var key = action;
      if (item.hasAttribute('data-growth-open')) key = 'growth';
      if (item.hasAttribute('data-expansion-open')) key = 'expansion';
      if (item.dataset.featureDrawer) key = 'feature-' + item.dataset.featureDrawer;
      if (action === 'city') {
        item.querySelector('span:last-child').textContent = 'اطلب مشوار';
        primary.appendChild(item);
        return;
      }
      var group = groupNodes.filter(function (entry) { return entry.keys.indexOf(key) >= 0; })[0];
      (group ? group.node : primary).appendChild(item);
    });
    nav.hidden = true;

    var promo = document.getElementById('growthDrawerSlot');
    if (promo && groupNodes[0]) groupNodes[0].node.appendChild(promo);

    var driverBtn = document.getElementById('drawerDriverBtn');
    if (driverBtn) {
      var work = document.createElement('details');
      work.className = 'drawer-group';
      work.innerHTML = '<summary>اشتغل معانا</summary>';
      driverBtn.parentNode.insertBefore(work, driverBtn);
      work.appendChild(driverBtn);
      groupNodes.push({ keys: ['driver'], node: work });
    }

    var social = $('.drawer-social', drawer);
    if (social) {
      var share = document.createElement('details');
      share.className = 'drawer-group';
      share.innerHTML = '<summary>شارك Sikka مع أصحابك</summary>';
      social.parentNode.insertBefore(share, social);
      share.appendChild(social);
      groupNodes.push({ keys: ['share'], node: share });
    }

    search.querySelector('input').addEventListener('input', function (event) {
      var query = event.target.value.trim().toLowerCase();
      $all('.drawer-item, .drawer-driver-btn', drawer).forEach(function (item) {
        var match = !query || textOf(item).toLowerCase().indexOf(query) >= 0;
        item.hidden = !match;
        var group = item.closest('.drawer-group');
        if (group && query && match) group.open = true;
      });
      groupNodes.forEach(function (entry) {
        var any = $all('.drawer-item, .drawer-driver-btn', entry.node).some(function (item) { return !item.hidden; });
        entry.node.hidden = Boolean(query && !any);
        if (!query) entry.node.open = false;
      });
    });
  }

  function simplifyHome() {
    var dashboard = $('.home-dashboard');
    if (!dashboard || dashboard.dataset.simpleUi) return;
    dashboard.dataset.simpleUi = '1';
    var cards = $all(':scope > .home-card, :scope > .home-offer-slot', dashboard);
    if (cards.length < 5) return;

    var intro = document.createElement('div');
    intro.className = 'simple-intro home-simple-nav';
    intro.innerHTML = '<h3>عايز تعمل إيه؟</h3>' +
      '<p>دي أهم الحاجات دلوقتي. باقي الخدمات موجودة تحت لو احتجتها.</p>' +
      '<label class="simple-search"><span aria-hidden="true">⌕</span>' +
      '<input type="search" placeholder="دوّر على خدمة…" aria-label="دوّر على خدمة في الرئيسية" autocomplete="off"></label>';
    dashboard.insertBefore(intro, dashboard.firstChild);

    /* الطلب السريع وسجل الطلبات ظاهرين دايمًا في الرئيسية؛ الباقي بس ورا «المزيد». */
    var secondary = cards.filter(function (card) {
      return !card.classList.contains('home-quick-card') &&
        !card.classList.contains('home-history-card');
    });
    secondary.forEach(function (card) { card.classList.add('simple-secondary'); card.hidden = true; });
    var more = document.createElement('button');
    more.type = 'button';
    more.className = 'btn-outline simple-more-btn';
    more.textContent = 'المزيد من الخدمات';
    more.setAttribute('aria-expanded', 'false');
    dashboard.appendChild(more);
    more.addEventListener('click', function () {
      var open = more.getAttribute('aria-expanded') !== 'true';
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? 'اخفي الخدمات الزيادة' : 'المزيد من الخدمات';
      secondary.forEach(function (card) { card.hidden = !open; });
    });

    intro.querySelector('input').addEventListener('input', function (event) {
      var query = event.target.value.trim().toLowerCase();
      cards.forEach(function (card) {
        var match = !query || textOf(card).toLowerCase().indexOf(query) >= 0;
        card.hidden = !match || (!query && secondary.indexOf(card) >= 0 &&
          more.getAttribute('aria-expanded') !== 'true');
      });
      more.hidden = Boolean(query);
    });
  }

  function simplifyAccount() {
    var page = document.getElementById('accountPage');
    if (!page || page.dataset.simpleUi) return;
    page.dataset.simpleUi = '1';
    var sections = $all(':scope > .acct-card', page);
    if (sections.length < 4) return;
    var labels = [
      'صورتك وبياناتك الأساسية',
      'اشتغل معانا وطريقة الكسب',
      'مدينتك',
      'تعديل بياناتي وجهة الطوارئ',
      'الإيميل والموبايل',
      'كلمة المرور'
    ];
    sections.forEach(function (section, index) {
      if (index === 0) return; /* profile stays visible */
      var details = document.createElement('details');
      details.className = 'simple-disclosure acct-simple-section';
      details.innerHTML = '<summary>' + (labels[index] || textOf(section.querySelector('h3')) || 'إعدادات الحساب') + '</summary>' +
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

    var search = document.createElement('label');
    search.className = 'simple-search admin-search';
    search.innerHTML = '<span aria-hidden="true">⌕</span>' +
      '<input type="search" placeholder="دوّر في أقسام الإدارة…" aria-label="دوّر في أقسام الإدارة" autocomplete="off">';
    admin.insertBefore(search, nav.nextSibling);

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
    search.querySelector('input').addEventListener('input', function (event) {
      show('overview', event.target.value.trim().toLowerCase());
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
