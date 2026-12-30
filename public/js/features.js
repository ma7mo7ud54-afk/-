/*
 * Sikka advanced features.
 * This file is intentionally self-contained: it builds its drawer entries,
 * hub screen, rider options and ride-card tools without requiring markup
 * changes beyond loading features.css/features.js.
 */
(function () {
  'use strict';

  const ACTIVE_STATUSES = ['accepted', 'arrived', 'started'];
  const PREF_PRICES = { ac: 5, large_luggage: 10, pet: 10, wheelchair: 0, quiet: 0 };
  const STATUS_TEXT = {
    requested: 'تم الطلب', available: 'متاحة', accepted: 'السواق جاي',
    arrived: 'السواق وصل', started: 'الرحلة شغالة', in_progress: 'الرحلة شغالة',
    completed: 'خلصت', cancelled: 'اتلغت', canceled: 'اتلغت',
    pending: 'قيد الانتظار', approved: 'تمت الموافقة', rejected: 'مرفوض',
    paid: 'مدفوعة', unpaid: 'غير مدفوعة', processing: 'قيد التنفيذ',
    open: 'مفتوحة', in_progress_review: 'قيد المراجعة', resolved: 'اتحلت',
    closed: 'مقفولة', active: 'مفعّلة', declined: 'مرفوضة',
    verified: 'موثّق', unverified: 'غير موثّق', under_review: 'قيد المراجعة',
    sent: 'تم الإرسال', delivered: 'تم التسليم', failed: 'فشلت',
  };

  const state = {
    overview: null,
    favorites: [],
    family: [],
    lostItems: [],
    withdrawals: [],
    heatCells: [],
    heatLayer: null,
    audio: new Map(),
    identityKey: '',
    optionsLoading: null,
    inflight: new Map(),
  };

  if (!Array.isArray(window.sikkaStops)) window.sikkaStops = [];

  /* ----------------------------- small helpers ----------------------------- */

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function $all(selector, root) {
    return Array.from((root || document).querySelectorAll(selector));
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(label, className, onClick) {
    const btn = el('button', className || 'feat-btn', label);
    btn.type = 'button';
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  function toast(message) {
    if (typeof window.showToast === 'function') window.showToast(message);
    else if (typeof showToast === 'function') showToast(message);
  }

  function hasArabic(text) {
    return /[\u0600-\u06FF]/.test(String(text || ''));
  }

  function friendlyError(error, fallback) {
    const message = error && error.message ? String(error.message) : '';
    if (hasArabic(message)) return message;
    if (/401|unauthori[sz]ed|token|session/i.test(message)) {
      return 'انتهت جلسة الدخول، سجّل دخولك من جديد وحاول مرة تانية.';
    }
    if (/403|forbidden|permission/i.test(message)) {
      return 'مش مسموح تنفيذ الطلب ده من حسابك الحالي.';
    }
    if (/404|not found/i.test(message)) return 'البيانات المطلوبة مش موجودة أو اتغيّرت.';
    if (/failed to fetch|network|load failed/i.test(message)) {
      return 'مقدرناش نوصل للسيرفر، اتأكد من النت وحاول تاني.';
    }
    return fallback || 'حصلت مشكلة، حاول تاني بعد شوية.';
  }

  function showError(container, error, fallback) {
    if (!container) return;
    container.replaceChildren(el('p', 'feat-error', friendlyError(error, fallback)));
  }

  function showEmpty(container, message) {
    if (container) container.replaceChildren(el('p', 'feat-empty', message));
  }

  function showLoading(container, message) {
    if (container) container.replaceChildren(el('p', 'feat-loading', message || 'جاري التحميل...'));
  }

  async function withBusy(btn, action, busyLabel) {
    if (!btn || btn.disabled) return undefined;
    const oldLabel = btn.textContent;
    btn.disabled = true;
    btn.classList.add('is-busy');
    if (busyLabel) btn.textContent = busyLabel;
    try {
      return await action();
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
      if (busyLabel && btn.isConnected) btn.textContent = oldLabel;
    }
  }

  function isAuthed() {
    if (window.currentUser) return true;
    try { return Boolean(localStorage.getItem('sikka_token')); } catch (_) { return false; }
  }

  function currentUserId() {
    const id = window.currentUser && window.currentUser.id;
    return id === undefined || id === null ? null : String(id);
  }

  function normalizeDigits(value) {
    return String(value || '')
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  }

  function cleanPhone(value) {
    return normalizeDigits(value).replace(/[\s()-]/g, '').trim();
  }

  function isEgyptianMobile(value) {
    return /^01[0125]\d{8}$/.test(cleanPhone(value));
  }

  function num(value) {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(normalizeDigits(value).replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function firstValue(source, keys) {
    if (!source || typeof source !== 'object') return undefined;
    for (const key of keys) {
      if (source[key] !== undefined && source[key] !== null && source[key] !== '') return source[key];
    }
    return undefined;
  }

  function nestedValue(source, paths) {
    for (const path of paths) {
      let value = source;
      for (const part of path.split('.')) {
        if (!value || typeof value !== 'object') { value = undefined; break; }
        value = value[part];
      }
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
  }

  function asArray(data, keys) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    for (const key of keys || []) {
      if (Array.isArray(data[key])) return data[key];
      if (data.data && Array.isArray(data.data[key])) return data.data[key];
    }
    if (Array.isArray(data.data)) return data.data;
    if (Array.isArray(data.items)) return data.items;
    return [];
  }

  function moneyFrom(source, names) {
    if (!source || typeof source !== 'object') return null;
    for (const name of names) {
      const cents = num(source[name + '_cents']);
      if (cents !== null) return cents / 100;
      const value = num(source[name]);
      if (value !== null) return value;
    }
    return null;
  }

  function formatMoney(value) {
    const amount = num(value);
    if (amount === null) return '—';
    return amount.toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' جنيه';
  }

  function formatNumber(value) {
    const amount = num(value);
    return amount === null ? '—' : amount.toLocaleString('ar-EG', { maximumFractionDigits: 2 });
  }

  function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function statusText(status) {
    if (!status) return 'غير معروف';
    return STATUS_TEXT[String(status).toLowerCase()] || String(status);
  }

  function statusPill(status) {
    const pill = el('span', 'feat-pill feat-pill-' + String(status || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, ''), statusText(status));
    return pill;
  }

  function keyValueRows(container, rows) {
    const visible = rows.filter((row) => row && row[1] !== undefined && row[1] !== null && row[1] !== '' && row[1] !== '—');
    if (!visible.length) return false;
    const grid = el('div', 'feat-stat-grid');
    visible.forEach(([label, value]) => {
      const card = el('div', 'feat-stat');
      card.append(el('span', 'feat-stat-label', label), el('strong', 'feat-stat-value', value));
      grid.appendChild(card);
    });
    container.replaceChildren(grid);
    return true;
  }

  function callGlobal(name) {
    try {
      if (typeof window[name] === 'function') window[name]();
    } catch (_) { /* a refresh helper must never break a completed action */ }
  }

  function goScreen(id) {
    if (typeof window.showScreen === 'function') window.showScreen(id);
    else if (typeof showScreen === 'function') showScreen(id);
    else {
      $all('.screen').forEach((screen) => screen.classList.toggle('active', screen.id === id));
      window.scrollTo(0, 0);
    }
  }

  function closeDrawer() {
    if (typeof window.closeDrawer === 'function') { window.closeDrawer(); return; }
    const drawer = document.getElementById('sideDrawer');
    const backdrop = document.getElementById('drawerBackdrop');
    if (drawer) { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); }
    if (backdrop) { backdrop.classList.remove('show'); backdrop.hidden = true; }
  }

  /*
   * The coordinator described authFetch as returning a Response, while the
   * current implementation returns parsed JSON. Support both contracts.
   */
  async function api(path, options) {
    const opts = Object.assign({}, options || {});
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers = Object.assign({}, opts.headers || {}, { 'Content-Type': 'application/json' });
      opts.body = JSON.stringify(opts.body);
    }

    let result;
    try {
      if (typeof window.authFetch === 'function') {
        result = await window.authFetch(path, opts);
      } else if (typeof authFetch === 'function') {
        result = await authFetch(path, opts);
      } else {
        const headers = Object.assign({}, opts.headers || {});
        try {
          const token = localStorage.getItem('sikka_token');
          if (token) headers.Authorization = 'Bearer ' + token;
        } catch (_) { /* ignore storage restrictions */ }
        result = await fetch(path, Object.assign({}, opts, { headers }));
      }
    } catch (error) {
      throw new Error(friendlyError(error));
    }

    if (result && typeof result.json === 'function' && ('ok' in result || 'status' in result)) {
      let data = {};
      try { data = await result.json(); } catch (_) { data = {}; }
      if (!result.ok) {
        const message = data && (data.error || data.message);
        throw new Error(hasArabic(message) ? message : friendlyError(new Error(String(result.status || ''))));
      }
      return data || {};
    }
    return result || {};
  }

  function requireAuth(container) {
    if (isAuthed()) return true;
    if (container) {
      const box = el('div', 'feat-empty');
      box.append(el('p', '', 'سجّل دخولك الأول عشان تستخدم مزايا Sikka المتقدمة.'));
      const login = button('تسجيل الدخول', 'feat-btn feat-btn-primary', () => goScreen('login'));
      box.appendChild(login);
      container.replaceChildren(box);
    } else {
      toast('سجّل دخولك الأول عشان تستخدم المزايا دي.');
    }
    return false;
  }

  function dedupeLoad(key, factory) {
    if (state.inflight.has(key)) return state.inflight.get(key);
    const promise = Promise.resolve().then(factory).finally(() => state.inflight.delete(key));
    state.inflight.set(key, promise);
    return promise;
  }

  async function copyText(text, successMessage) {
    const value = String(text || '').trim();
    if (!value) { toast('مفيش حاجة جاهزة للنسخ لسه.'); return; }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const area = el('textarea', 'feat-copy-helper');
        area.value = value;
        area.setAttribute('readonly', '');
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      toast(successMessage || 'اتنسخ بنجاح.');
    } catch (_) {
      toast('معرفناش ننسخ تلقائيًا، انسخه يدويًا: ' + value);
    }
  }

  /* ------------------------------ hub screen ------------------------------ */

  const FEATURE_GROUPS = {
    money: ['featMoneyDetails', 'featWithdrawDetails'],
    family: ['featFamilyDetails', 'featFavoritesDetails'],
    safety: ['featSafetyDetails', 'featLostDetails', 'featVerificationDetails'],
    demand: ['featDemandDetails'],
  };

  function buildHub() {
    if (document.getElementById('featuresHub')) return document.getElementById('featuresHub');

    const hub = el('section', 'screen feat-screen');
    hub.id = 'featuresHub';
    hub.setAttribute('aria-label', 'مزايا Sikka المتقدمة');
    hub.innerHTML = `
      <header class="feat-hero">
        <button class="feat-back" id="featHubBack" type="button" aria-label="رجوع">→</button>
        <div class="feat-hero-text">
          <span class="feat-eyebrow">Sikka Safe Speed</span>
          <h2>مزايا Sikka المتقدمة</h2>
          <p>الفلوس والولاء، العائلة والمفضلة، والأمان — كلها في مكان واحد.</p>
        </div>
        <button class="feat-btn feat-btn-ghost" id="featRefreshAll" type="button">تحديث</button>
      </header>

      <nav class="feat-chip-nav" aria-label="أقسام المزايا">
        <button type="button" data-open-feature="money">السعر والولاء</button>
        <button type="button" data-open-feature="family">العائلة والمفضلة</button>
        <button type="button" data-open-feature="safety">الأمان المتقدم</button>
        <button type="button" data-open-feature="demand">مناطق الطلب العالي</button>
      </nav>

      <details class="feat-details" id="featMoneyDetails" data-feature-section="money" open>
        <summary><span>المحفظة ونقاط الولاء والإحالة</span><small>رصيدك ومكافآتك</small></summary>
        <div class="feat-details-body">
          <div id="featMoneyStats"></div>
          <div class="feat-subsection">
            <h3>نقاط الولاء</h3>
            <div id="featLoyaltyBox"></div>
          </div>
          <div class="feat-subsection">
            <h3>كود الإحالة</h3>
            <div id="featReferralBox"></div>
          </div>
        </div>
      </details>

      <details class="feat-details" id="featWithdrawDetails" data-feature-section="withdrawals">
        <summary><span>السحب لمحفظة مصرية</span><small>طلب جديد وحالة طلباتك</small></summary>
        <div class="feat-details-body">
          <form class="feat-form" id="featWithdrawForm">
            <label>المبلغ بالجنيه
              <input id="featWithdrawAmount" name="amount" type="number" min="1" step="0.01" inputmode="decimal" required placeholder="مثال: 100">
            </label>
            <label>نوع المحفظة
              <select id="featWithdrawProvider" name="wallet_provider" required>
                <option value="vodafone_cash">فودافون كاش</option>
                <option value="orange_cash">أورانج كاش</option>
                <option value="etisalat_cash">اتصالات كاش</option>
                <option value="we_pay">WE Pay</option>
                <option value="instapay">إنستاباي</option>
              </select>
            </label>
            <label>رقم المحفظة / حساب إنستاباي
              <input id="featWithdrawNumber" name="wallet_number" type="text" inputmode="tel" autocomplete="tel" required placeholder="01xxxxxxxxx">
            </label>
            <label>اسم صاحب المحفظة (اختياري)
              <input id="featWithdrawName" name="account_name" type="text" autocomplete="name" placeholder="الاسم المسجل على المحفظة">
            </label>
            <p class="feat-note">راجع الرقم كويس قبل الإرسال. حالة الطلب هتظهر تحت وهتتحدث من الإدارة.</p>
            <button class="feat-btn feat-btn-primary" type="submit">طلب السحب</button>
          </form>
          <div class="feat-subsection">
            <div class="feat-row-between"><h3>طلبات السحب</h3><button class="feat-btn feat-btn-small" id="featWithdrawRefresh" type="button">تحديث الحالة</button></div>
            <div id="featWithdrawList"></div>
          </div>
        </div>
      </details>

      <details class="feat-details" id="featVerificationDetails" data-feature-section="verification">
        <summary><span>توثيق السواق</span><small>بيانات وصفية فقط</small></summary>
        <div class="feat-details-body">
          <div class="feat-warning"><strong>تنبيه مهم:</strong> متبعتش صور بطاقة أو رخصة أو أي مستندات هنا. اكتب البيانات الوصفية المطلوبة بس، وآخر 4 أرقام من الرقم القومي فقط لو اتطلبت.</div>
          <div id="featVerificationStatus"></div>
          <form class="feat-form" id="featVerificationForm">
            <label>رقم رخصة القيادة
              <input id="featLicenseNumber" name="license_number" type="text" maxlength="40" autocomplete="off" placeholder="رقم الرخصة">
            </label>
            <label>تاريخ انتهاء الرخصة
              <input id="featLicenseExpiry" name="license_expiry" type="date">
            </label>
            <label>آخر 4 أرقام من الرقم القومي
              <input id="featNationalIdLast4" name="national_id_last4" type="text" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off" placeholder="1234">
            </label>
            <label>موديل العربية
              <input id="featVerifyVehicleModel" name="vehicle_model" type="text" maxlength="80" placeholder="مثال: هيونداي النترا 2020">
            </label>
            <label>لون العربية
              <input id="featVerifyVehicleColor" name="vehicle_color" type="text" maxlength="40" placeholder="مثال: أبيض">
            </label>
            <label>رقم اللوحة
              <input id="featVerifyPlate" name="plate_number" type="text" maxlength="30" placeholder="رقم اللوحة">
            </label>
            <label>سنوات الخبرة
              <input id="featVerifyExperience" name="years_experience" type="number" min="0" max="70" step="1" inputmode="numeric" placeholder="مثال: 5">
            </label>
            <label class="feat-span-2">ملاحظات للمراجعة (اختياري)
              <textarea id="featVerifyNotes" name="notes" rows="3" maxlength="500" placeholder="أي معلومة وصفية تساعد المراجعة، من غير صور أو أرقام مستندات كاملة"></textarea>
            </label>
            <button class="feat-btn feat-btn-primary" type="submit">إرسال بيانات التوثيق</button>
          </form>
        </div>
      </details>

      <details class="feat-details" id="featFamilyDetails" data-feature-section="family">
        <summary><span>العائلة والدفع بالنيابة</span><small>دعوات وحد شهري ورحلات</small></summary>
        <div class="feat-details-body">
          <form class="feat-form" id="featFamilyForm">
            <label>رقم موبايل فرد العائلة
              <input id="featFamilyPhone" name="phone" type="tel" inputmode="tel" autocomplete="tel" required placeholder="01xxxxxxxxx">
            </label>
            <label>الحد الشهري بالجنيه
              <input id="featFamilyLimit" name="monthly_limit" type="number" min="1" step="1" inputmode="numeric" required placeholder="مثال: 500">
            </label>
            <p class="feat-note">الدعوة مش هتتفعل غير لما الطرف التاني يقبلها. تقدر تعدّل الحد أو تلغي الربط بعد كده.</p>
            <button class="feat-btn feat-btn-primary" type="submit">إرسال دعوة عائلة</button>
          </form>
          <div class="feat-subsection"><h3>روابط العائلة والدعوات</h3><div id="featFamilyList"></div></div>
          <div class="feat-subsection"><h3>رحلات العائلة</h3><div id="featFamilyRides"></div></div>
        </div>
      </details>

      <details class="feat-details" id="featFavoritesDetails" data-feature-section="favorites">
        <summary><span>السواقين المفضلين</span><small>اختيار أسرع في رحلاتك الجاية</small></summary>
        <div class="feat-details-body">
          <p class="feat-note">تقدر تضيف سواق من بطاقة رحلة سابقة، أو برقم حسابه لو معاك الرقم.</p>
          <form class="feat-inline-form" id="featFavoriteAddForm">
            <label>رقم حساب السواق
              <input id="featFavoriteDriverId" type="number" min="1" step="1" inputmode="numeric" placeholder="Driver ID">
            </label>
            <button class="feat-btn feat-btn-primary" type="submit">إضافة للمفضلة</button>
          </form>
          <div id="featFavoritesList"></div>
        </div>
      </details>

      <details class="feat-details" id="featLostDetails" data-feature-section="lost">
        <summary><span>بلاغات الحاجات المفقودة</span><small>متابعة ورسائل</small></summary>
        <div class="feat-details-body">
          <p class="feat-note">لإنشاء بلاغ جديد افتح بطاقة الرحلة واختار «حاجة ضاعت». هنا تقدر تتابع البلاغات وتبعت رسائل.</p>
          <div id="featLostList"></div>
        </div>
      </details>

      <details class="feat-details" id="featSafetyDetails" data-feature-section="safety">
        <summary><span>تنبيهاتي وتقسيماتي</span><small>تنبيهات الأمان وحصص الأجرة</small></summary>
        <div class="feat-details-body">
          <div id="featAlertsBox"></div>
          <form class="feat-inline-form" id="featSplitLookupForm">
            <label>رقم الرحلة لعرض التقسيم
              <input id="featSplitRideId" type="number" min="1" step="1" inputmode="numeric" placeholder="Ride ID">
            </label>
            <button class="feat-btn feat-btn-primary" type="submit">عرض التقسيم</button>
          </form>
          <div id="featSplitLookupResult"></div>
          <p class="feat-note">زر تنبيه الأمان والتسجيل الصوتي بموافقة الطرفين بيظهروا داخل بطاقة الرحلة أثناء الرحلة.</p>
        </div>
      </details>

      <details class="feat-details" id="featDemandDetails" data-feature-section="demand">
        <summary><span>خريطة الطلب العالي للسواق</span><small>مناطق تقريبية من غير عناوين دقيقة</small></summary>
        <div class="feat-details-body">
          <div class="feat-row-between">
            <p class="feat-note">المناطق تقريبية ومبنية على تجميع الطلبات، ومش بتعرض عنوان عميل دقيق.</p>
            <button class="feat-btn feat-btn-primary" id="featHeatRefresh" type="button">تحديث المناطق</button>
          </div>
          <div id="featHeatList"></div>
        </div>
      </details>
    `;

    const app = $('.app') || document.body;
    app.appendChild(hub);
    bindHub(hub);
    return hub;
  }

  function bindHub(hub) {
    $('#featHubBack', hub).addEventListener('click', () => goScreen('home'));
    $('#featRefreshAll', hub).addEventListener('click', (event) => {
      withBusy(event.currentTarget, () => loadHub(true), 'جاري التحديث...');
    });
    $all('[data-open-feature]', hub).forEach((chip) => {
      chip.addEventListener('click', () => openFeatureGroup(chip.dataset.openFeature, true));
    });
    $all('details.feat-details', hub).forEach((details) => {
      details.addEventListener('toggle', () => {
        if (details.open) loadFeatureSection(details.dataset.featureSection);
      });
    });

    $('#featWithdrawForm', hub).addEventListener('submit', submitWithdrawal);
    $('#featWithdrawRefresh', hub).addEventListener('click', (event) => {
      withBusy(event.currentTarget, loadWithdrawals, 'جاري التحديث...');
    });
    $('#featVerificationForm', hub).addEventListener('submit', submitVerification);
    $('#featFamilyForm', hub).addEventListener('submit', submitFamilyInvite);
    $('#featFavoriteAddForm', hub).addEventListener('submit', submitFavoriteById);
    $('#featSplitLookupForm', hub).addEventListener('submit', submitSplitLookup);
    $('#featHeatRefresh', hub).addEventListener('click', (event) => {
      withBusy(event.currentTarget, loadHeatmap, 'جاري التحميل...');
    });
  }

  function openFeatureGroup(group, scroll) {
    const ids = FEATURE_GROUPS[group] || FEATURE_GROUPS.money;
    ids.forEach((id) => {
      const details = document.getElementById(id);
      if (details) details.open = true;
    });
    if (scroll) {
      const first = document.getElementById(ids[0]);
      if (first) setTimeout(() => first.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
  }

  function openHub(group) {
    buildHub();
    closeDrawer();
    goScreen('featuresHub');
    openFeatureGroup(group || 'money', true);
    loadHub(false);
  }

  function loadFeatureSection(section) {
    if (!isAuthed()) return;
    if (section === 'money') loadMoney();
    else if (section === 'withdrawals') loadWithdrawals();
    else if (section === 'verification') loadVerification();
    else if (section === 'family') { loadFamily(); loadFamilyRides(); }
    else if (section === 'favorites') loadFavorites();
    else if (section === 'lost') loadLostItems();
    else if (section === 'safety') loadMoney();
    else if (section === 'demand' && !state.heatCells.length) loadHeatmap();
  }

  async function loadHub(force) {
    buildHub();
    const moneyBox = document.getElementById('featMoneyStats');
    if (!requireAuth(moneyBox)) return;
    const jobs = [loadMoney(), loadWithdrawals(), loadFamily(), loadFamilyRides(), loadFavorites(), loadLostItems()];
    const user = window.currentUser || {};
    if (user.role === 'driver' || user.is_driver) jobs.push(loadVerification());
    if (force && state.heatCells.length) jobs.push(loadHeatmap());
    await Promise.allSettled(jobs);
  }

  function buildDrawerItems() {
    const nav = $('#sideDrawer .drawer-nav');
    if (!nav || nav.querySelector('[data-feature-drawer]')) return;
    const items = [
      ['money', 'السعر والولاء', '◈'],
      ['family', 'العائلة والمفضلة', '◎'],
      ['safety', 'الأمان المتقدم', '⬢'],
    ];
    items.forEach(([group, label, icon]) => {
      const item = el('button', 'drawer-item feat-drawer-item');
      item.type = 'button';
      item.dataset.featureDrawer = group;
      const iconWrap = el('span', 'drawer-icon feat-drawer-icon', icon);
      iconWrap.setAttribute('aria-hidden', 'true');
      item.append(iconWrap, el('span', '', label));
      item.addEventListener('click', () => openHub(group));
      nav.appendChild(item);
    });
  }

  /* ------------------------- money, loyalty, referral ------------------------- */

  function loadMoney() { return dedupeLoad('money', loadMoneyInternal); }

  async function loadMoneyInternal() {
    const statsBox = document.getElementById('featMoneyStats');
    const loyaltyBox = document.getElementById('featLoyaltyBox');
    const referralBox = document.getElementById('featReferralBox');
    if (!statsBox || !requireAuth(statsBox)) return;

    showLoading(statsBox, 'جاري تحميل بيانات الفلوس...');
    showLoading(loyaltyBox, 'جاري تحميل نقاط الولاء...');
    showLoading(referralBox, 'جاري تحميل كود الإحالة...');

    const [overviewResult, loyaltyResult, referralResult] = await Promise.allSettled([
      api('/api/features/money/overview'),
      api('/api/features/loyalty'),
      api('/api/features/referral'),
    ]);

    if (overviewResult.status === 'fulfilled') {
      state.overview = overviewResult.value;
      renderMoneyOverview(overviewResult.value);
      renderAlertsAndSplits(overviewResult.value);
    } else {
      showError(statsBox, overviewResult.reason, 'معرفناش نحمّل ملخص الفلوس.');
      renderAlertsAndSplits(null);
    }

    if (loyaltyResult.status === 'fulfilled') renderLoyalty(loyaltyResult.value);
    else showError(loyaltyBox, loyaltyResult.reason, 'معرفناش نحمّل نقاط الولاء.');

    if (referralResult.status === 'fulfilled') renderReferral(referralResult.value);
    else showError(referralBox, referralResult.reason, 'معرفناش نحمّل كود الإحالة.');
  }

  function renderMoneyOverview(data) {
    const box = document.getElementById('featMoneyStats');
    if (!box) return;
    const root = data && data.data && typeof data.data === 'object' ? data.data : data || {};
    const wallet = root.wallet || root.money || root;
    const loyalty = root.loyalty || {};
    const referral = root.referral || {};

    const rendered = keyValueRows(box, [
      ['رصيد المحفظة', formatMoney(moneyFrom(wallet, ['balance', 'wallet_balance', 'available_balance']))],
      ['المتاح للسحب', formatMoney(moneyFrom(wallet, ['available_for_withdrawal', 'withdrawable_balance', 'available']))],
      ['قيد الانتظار', formatMoney(moneyFrom(wallet, ['pending_balance', 'pending', 'held_balance']))],
      ['أرباح السواق', formatMoney(moneyFrom(root, ['driver_earnings', 'earnings', 'total_earnings']))],
      ['عمولة مستحقة', formatMoney(moneyFrom(root, ['commission_due', 'cash_commission_due', 'commission']))],
      ['نقاط الولاء', formatNumber(firstValue(loyalty, ['points', 'balance', 'points_balance']))],
      ['أرباح الإحالة', formatMoney(moneyFrom(referral, ['earnings', 'total_earnings', 'reward']))],
      ['عدد الإحالات', formatNumber(firstValue(referral, ['referrals_count', 'count', 'total_referrals']))],
    ]);
    if (!rendered) showEmpty(box, 'لسه مفيش بيانات مالية متاحة للعرض.');
  }

  function renderLoyalty(data) {
    const box = document.getElementById('featLoyaltyBox');
    if (!box) return;
    const root = data && data.loyalty ? data.loyalty : data && data.data ? data.data : data || {};
    const points = firstValue(root, ['points', 'balance', 'points_balance', 'available_points']);
    const wrap = el('div', 'feat-stack');
    const rendered = keyValueRows(wrap, [
      ['النقاط المتاحة', formatNumber(points)],
      ['المستوى', firstValue(root, ['tier', 'level', 'tier_name'])],
      ['قيمة النقاط', formatMoney(moneyFrom(root, ['points_value', 'value', 'cash_value']))],
      ['نقاط هتنتهي قريب', formatNumber(firstValue(root, ['expiring_points', 'points_expiring_soon']))],
      ['سعر استبدال النقطة', firstValue(root, ['point_value', 'egp_per_point'])],
    ]);
    if (!rendered) wrap.appendChild(el('p', 'feat-empty', 'لسه مفيش نقاط ولاء في حسابك.'));

    const history = asArray(root, ['history', 'transactions', 'entries', 'events']);
    if (history.length) {
      const list = el('div', 'feat-list');
      history.slice(0, 8).forEach((item) => {
        const row = el('div', 'feat-list-item');
        const title = firstValue(item, ['description', 'title', 'reason', 'type']) || 'حركة نقاط';
        const delta = firstValue(item, ['points', 'points_delta', 'amount']);
        row.append(
          el('strong', '', title),
          el('span', 'feat-muted', (delta !== undefined ? formatNumber(delta) + ' نقطة' : '') + (item.created_at ? ' • ' + formatDate(item.created_at) : ''))
        );
        list.appendChild(row);
      });
      wrap.appendChild(list);
    }
    box.replaceChildren(wrap);
  }

  function renderReferral(data) {
    const box = document.getElementById('featReferralBox');
    if (!box) return;
    const root = data && data.referral ? data.referral : data && data.data ? data.data : data || {};
    const code = firstValue(root, ['code', 'referral_code', 'invite_code']);
    const link = firstValue(root, ['link', 'referral_link', 'invite_link', 'url']);
    const wrap = el('div', 'feat-stack');

    if (code || link) {
      const codeRow = el('div', 'feat-code-row');
      codeRow.appendChild(el('code', 'feat-code', code || link));
      codeRow.appendChild(button('نسخ الكود', 'feat-btn feat-btn-primary', () => copyText(code || link, 'كود الإحالة اتنسخ.')));
      if (link && code) {
        codeRow.appendChild(button('نسخ الرابط', 'feat-btn', () => copyText(link, 'رابط الإحالة اتنسخ.')));
      }
      wrap.appendChild(codeRow);
    } else {
      wrap.appendChild(el('p', 'feat-empty', 'كود الإحالة لسه مش جاهز في حسابك.'));
    }

    const stats = el('div');
    if (keyValueRows(stats, [
      ['عدد اللي سجلوا بكودك', formatNumber(firstValue(root, ['referrals_count', 'count', 'total_referrals', 'signups']))],
      ['رحلات مكتملة من الإحالات', formatNumber(firstValue(root, ['completed_rides', 'rides_count']))],
      ['مكافآت الإحالة', formatMoney(moneyFrom(root, ['earnings', 'total_earnings', 'reward', 'rewards']))],
      ['مكافأة كل إحالة', formatMoney(moneyFrom(root, ['reward_per_referral', 'bonus']))],
    ])) wrap.appendChild(stats);
    box.replaceChildren(wrap);
  }

  /* ------------------------------- withdrawals ------------------------------- */

  const PROVIDER_TEXT = {
    vodafone_cash: 'فودافون كاش', orange_cash: 'أورانج كاش',
    etisalat_cash: 'اتصالات كاش', we_pay: 'WE Pay', instapay: 'إنستاباي',
  };

  async function submitWithdrawal(event) {
    event.preventDefault();
    if (!requireAuth()) return;
    const amount = num(document.getElementById('featWithdrawAmount').value);
    const provider = document.getElementById('featWithdrawProvider').value;
    const walletNumber = document.getElementById('featWithdrawNumber').value.trim();
    const accountName = document.getElementById('featWithdrawName').value.trim();

    if (!amount || amount <= 0) { toast('اكتب مبلغ سحب صحيح أكبر من صفر.'); return; }
    if (provider !== 'instapay' && !isEgyptianMobile(walletNumber)) {
      toast('رقم المحفظة لازم يكون رقم موبايل مصري صحيح من 11 رقم.');
      return;
    }
    if (!walletNumber) { toast('اكتب رقم المحفظة أو حساب إنستاباي.'); return; }

    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        await api('/api/features/withdrawals', {
          method: 'POST',
          body: {
            amount,
            amount_cents: Math.round(amount * 100),
            provider,
            wallet_provider: provider,
            phone: cleanPhone(walletNumber),
            wallet_number: provider === 'instapay' ? walletNumber : cleanPhone(walletNumber),
            account_name: accountName || undefined,
          },
        });
        toast('طلب السحب اتبعت، تابع حالته من هنا.');
        event.currentTarget.reset();
        await Promise.allSettled([loadWithdrawals(), loadMoney()]);
        callGlobal('loadWallet');
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نبعت طلب السحب.'));
      }
    }, 'جاري إرسال الطلب...');
  }

  function loadWithdrawals() { return dedupeLoad('withdrawals', loadWithdrawalsInternal); }

  async function loadWithdrawalsInternal() {
    const box = document.getElementById('featWithdrawList');
    if (!box || !requireAuth(box)) return;
    showLoading(box, 'جاري تحميل طلبات السحب...');
    try {
      const data = await api('/api/features/withdrawals');
      state.withdrawals = asArray(data, ['withdrawals', 'requests', 'items']);
      renderWithdrawals();
    } catch (error) {
      showError(box, error, 'معرفناش نحمّل طلبات السحب.');
    }
  }

  function renderWithdrawals() {
    const box = document.getElementById('featWithdrawList');
    if (!box) return;
    if (!state.withdrawals.length) { showEmpty(box, 'لسه معملتش طلبات سحب.'); return; }
    const list = el('div', 'feat-list');
    state.withdrawals.forEach((item) => {
      const provider = firstValue(item, ['wallet_provider', 'provider', 'method']);
      const number = firstValue(item, ['wallet_number', 'phone', 'account_number', 'destination']);
      const row = el('article', 'feat-list-item');
      const head = el('div', 'feat-row-between');
      head.append(el('strong', '', formatMoney(moneyFrom(item, ['amount', 'requested_amount']))), statusPill(item.status));
      row.appendChild(head);
      row.appendChild(el('p', 'feat-muted', [
        PROVIDER_TEXT[provider] || provider,
        number ? 'الحساب: ' + number : '',
        item.created_at ? formatDate(item.created_at) : '',
      ].filter(Boolean).join(' • ')));
      const note = firstValue(item, ['admin_note', 'rejection_reason', 'note', 'reason']);
      if (note) row.appendChild(el('p', 'feat-note', note));
      list.appendChild(row);
    });
    box.replaceChildren(list);
  }

  /* --------------------------- driver verification --------------------------- */

  function loadVerification() { return dedupeLoad('verification', loadVerificationInternal); }

  async function loadVerificationInternal() {
    const box = document.getElementById('featVerificationStatus');
    if (!box || !requireAuth(box)) return;
    showLoading(box, 'جاري تحميل حالة التوثيق...');
    try {
      const data = await api('/api/features/driver-verification');
      renderVerification(data);
    } catch (error) {
      showError(box, error, 'معرفناش نحمّل حالة توثيق السواق.');
    }
  }

  function renderVerification(data) {
    const box = document.getElementById('featVerificationStatus');
    if (!box) return;
    const root = data && (data.verification || data.driver_verification || data.data) || data || {};
    const status = firstValue(root, ['status', 'verification_status', 'state']);
    const wrap = el('div', 'feat-stack');
    if (status) {
      const row = el('div', 'feat-row-between');
      row.append(el('strong', '', 'حالة التوثيق الحالية'), statusPill(status));
      wrap.appendChild(row);
    } else {
      wrap.appendChild(el('p', 'feat-empty', 'لسه مبعتش بيانات توثيق، أو الحالة مش ظاهرة دلوقتي.'));
    }
    const note = firstValue(root, ['admin_note', 'review_note', 'rejection_reason', 'note']);
    if (note) wrap.appendChild(el('p', 'feat-note', 'ملاحظة المراجعة: ' + note));
    const updated = firstValue(root, ['updated_at', 'reviewed_at', 'submitted_at', 'created_at']);
    if (updated) wrap.appendChild(el('p', 'feat-muted', 'آخر تحديث: ' + formatDate(updated)));
    box.replaceChildren(wrap);

    const setValue = (id, value) => {
      const input = document.getElementById(id);
      if (input && value !== undefined && value !== null && !input.value) input.value = value;
    };
    const user = window.currentUser || {};
    setValue('featLicenseNumber', firstValue(root, ['license_number']));
    setValue('featLicenseExpiry', String(firstValue(root, ['license_expiry', 'license_expires_at']) || '').slice(0, 10));
    setValue('featNationalIdLast4', firstValue(root, ['national_id_last4']));
    setValue('featVerifyVehicleModel', firstValue(root, ['vehicle_model']) || user.vehicle_model);
    setValue('featVerifyVehicleColor', firstValue(root, ['vehicle_color']) || user.vehicle_color);
    setValue('featVerifyPlate', firstValue(root, ['plate_number']) || user.plate_number);
    setValue('featVerifyExperience', firstValue(root, ['years_experience', 'experience_years']));
  }

  async function submitVerification(event) {
    event.preventDefault();
    if (!requireAuth()) return;
    const value = (id) => document.getElementById(id).value.trim();
    const last4 = normalizeDigits(value('featNationalIdLast4'));
    if (last4 && !/^\d{4}$/.test(last4)) {
      toast('اكتب آخر 4 أرقام بس من الرقم القومي، مش الرقم كله.');
      return;
    }
    const payload = {
      license_number: value('featLicenseNumber') || undefined,
      license_expiry: value('featLicenseExpiry') || undefined,
      national_id_last4: last4 || undefined,
      vehicle_model: value('featVerifyVehicleModel') || undefined,
      vehicle_color: value('featVerifyVehicleColor') || undefined,
      plate_number: value('featVerifyPlate') || undefined,
      years_experience: num(value('featVerifyExperience')) ?? undefined,
      notes: value('featVerifyNotes') || undefined,
    };
    if (!Object.values(payload).some((item) => item !== undefined)) {
      toast('اكتب بيانات وصفية واحدة على الأقل قبل الإرسال.');
      return;
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/features/driver-verification', { method: 'POST', body: payload });
        toast('بيانات التوثيق اتبعتت للمراجعة.');
        if (data && Object.keys(data).length) renderVerification(data);
        else await loadVerification();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نبعت بيانات التوثيق.'));
      }
    }, 'جاري الإرسال...');
  }

  /* --------------------------------- family --------------------------------- */

  function familyIds(item) {
    const inviterId = firstValue(item, ['inviter_id', 'owner_id', 'payer_id', 'sponsor_id', 'created_by']);
    const inviteeId = firstValue(item, ['invitee_id', 'member_id', 'beneficiary_id', 'rider_id', 'user_id']);
    return {
      inviterId: inviterId === undefined ? null : String(inviterId),
      inviteeId: inviteeId === undefined ? null : String(inviteeId),
    };
  }

  function familyDirection(item) {
    const direction = String(firstValue(item, ['direction', 'relation', 'role']) || '').toLowerCase();
    if (['incoming', 'received', 'invitee', 'member', 'beneficiary'].includes(direction)) return 'incoming';
    if (['outgoing', 'sent', 'inviter', 'owner', 'payer', 'sponsor'].includes(direction)) return 'outgoing';
    const me = currentUserId();
    const ids = familyIds(item);
    if (me && ids.inviteeId === me) return 'incoming';
    if (me && ids.inviterId === me) return 'outgoing';
    if (item.is_invitee || item.received_by_me) return 'incoming';
    if (item.is_inviter || item.created_by_me) return 'outgoing';
    return 'unknown';
  }

  function familyOtherName(item) {
    const direction = familyDirection(item);
    if (direction === 'incoming') {
      return firstValue(item, ['inviter_name', 'owner_name', 'payer_name', 'sponsor_name', 'name']) || 'فرد من العائلة';
    }
    return firstValue(item, ['invitee_name', 'member_name', 'beneficiary_name', 'name', 'phone', 'invitee_phone']) || 'فرد من العائلة';
  }

  function familyLimit(item) {
    return moneyFrom(item, ['monthly_limit', 'limit', 'monthly_cap', 'cap']);
  }

  async function submitFamilyInvite(event) {
    event.preventDefault();
    if (!requireAuth()) return;
    const phone = cleanPhone(document.getElementById('featFamilyPhone').value);
    const limit = num(document.getElementById('featFamilyLimit').value);
    if (!isEgyptianMobile(phone)) { toast('اكتب رقم موبايل مصري صحيح من 11 رقم.'); return; }
    if (!limit || limit <= 0) { toast('اكتب حد شهري صحيح أكبر من صفر.'); return; }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        await api('/api/features/family', {
          method: 'POST',
          body: {
            phone,
            invitee_phone: phone,
            monthly_limit: limit,
            monthly_limit_cents: Math.round(limit * 100),
          },
        });
        toast('دعوة العائلة اتبعتت، هتتفعل بعد قبول الطرف التاني.');
        event.currentTarget.reset();
        await loadFamily();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نبعت دعوة العائلة.'));
      }
    }, 'جاري إرسال الدعوة...');
  }

  function loadFamily() { return dedupeLoad('family', loadFamilyInternal); }

  async function loadFamilyInternal() {
    const box = document.getElementById('featFamilyList');
    if (box) showLoading(box, 'جاري تحميل روابط العائلة...');
    if (!isAuthed()) { if (box) requireAuth(box); return []; }
    try {
      const data = await api('/api/features/family');
      state.family = asArray(data, ['family', 'links', 'members', 'invitations', 'invites']);
      renderFamily();
      populateFamilyPayers();
      return state.family;
    } catch (error) {
      if (box) showError(box, error, 'معرفناش نحمّل روابط العائلة.');
      return [];
    }
  }

  function renderFamily() {
    const box = document.getElementById('featFamilyList');
    if (!box) return;
    if (!state.family.length) { showEmpty(box, 'لسه مفيش دعوات أو روابط عائلة.'); return; }

    const list = el('div', 'feat-list');
    state.family.forEach((item) => {
      const direction = familyDirection(item);
      const status = String(item.status || 'pending').toLowerCase();
      const row = el('article', 'feat-list-item');
      const head = el('div', 'feat-row-between');
      const title = direction === 'incoming'
        ? familyOtherName(item) + ' دعاك للدفع من حسابه'
        : 'دعوة إلى ' + familyOtherName(item);
      head.append(el('strong', '', title), statusPill(status));
      row.appendChild(head);

      const spent = moneyFrom(item, ['spent_this_month', 'monthly_spent', 'spent']);
      const remaining = moneyFrom(item, ['remaining_this_month', 'monthly_remaining', 'remaining']);
      row.appendChild(el('p', 'feat-muted', [
        'الحد الشهري: ' + formatMoney(familyLimit(item)),
        spent !== null ? 'المستخدم: ' + formatMoney(spent) : '',
        remaining !== null ? 'المتبقي: ' + formatMoney(remaining) : '',
        item.created_at ? formatDate(item.created_at) : '',
      ].filter(Boolean).join(' • ')));

      const actions = el('div', 'feat-actions');
      if (direction === 'incoming' && status === 'pending') {
        actions.append(
          button('قبول الدعوة', 'feat-btn feat-btn-primary', (event) => respondFamily(item.id, true, event.currentTarget)),
          button('رفض', 'feat-btn feat-btn-danger', (event) => respondFamily(item.id, false, event.currentTarget))
        );
      }

      if (direction !== 'incoming' && ['pending', 'accepted', 'active'].includes(status)) {
        const limitWrap = el('label', 'feat-mini-field', 'تعديل الحد');
        const limitInput = el('input');
        limitInput.type = 'number';
        limitInput.min = '1';
        limitInput.step = '1';
        limitInput.inputMode = 'numeric';
        if (familyLimit(item) !== null) limitInput.value = familyLimit(item);
        limitWrap.appendChild(limitInput);
        actions.append(
          limitWrap,
          button('حفظ الحد', 'feat-btn', (event) => updateFamilyLimit(item.id, limitInput, event.currentTarget))
        );
      }

      if (!['declined', 'rejected', 'cancelled'].includes(status)) {
        actions.appendChild(button(direction === 'incoming' ? 'إلغاء الربط' : 'حذف الدعوة', 'feat-btn feat-btn-danger', (event) => {
          deleteFamily(item.id, event.currentTarget);
        }));
      }
      if (actions.children.length) row.appendChild(actions);
      list.appendChild(row);
    });
    box.replaceChildren(list);
  }

  async function respondFamily(id, accepted, btn) {
    await withBusy(btn, async () => {
      try {
        await api('/api/features/family/' + encodeURIComponent(id) + '/respond', {
          method: 'POST',
          body: { accepted, status: accepted ? 'accepted' : 'declined' },
        });
        toast(accepted ? 'قبلت دعوة العائلة.' : 'رفضت دعوة العائلة.');
        await Promise.allSettled([loadFamily(), loadFamilyRides()]);
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نسجل ردك على الدعوة.'));
      }
    }, 'جاري الحفظ...');
  }

  async function updateFamilyLimit(id, input, btn) {
    const limit = num(input.value);
    if (!limit || limit <= 0) { toast('اكتب حد شهري صحيح أكبر من صفر.'); return; }
    await withBusy(btn, async () => {
      try {
        await api('/api/features/family/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { monthly_limit: limit, monthly_limit_cents: Math.round(limit * 100) },
        });
        toast('الحد الشهري اتحدّث.');
        await loadFamily();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نحدّث الحد الشهري.'));
      }
    }, 'جاري الحفظ...');
  }

  async function deleteFamily(id, btn) {
    if (!window.confirm('متأكد إنك عايز تلغي رابط العائلة ده؟')) return;
    await withBusy(btn, async () => {
      try {
        await api('/api/features/family/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('رابط العائلة اتلغى.');
        await Promise.allSettled([loadFamily(), loadFamilyRides()]);
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نلغي رابط العائلة.'));
      }
    }, 'جاري الإلغاء...');
  }

  function loadFamilyRides() { return dedupeLoad('family-rides', loadFamilyRidesInternal); }

  async function loadFamilyRidesInternal() {
    const box = document.getElementById('featFamilyRides');
    if (!box || !requireAuth(box)) return;
    showLoading(box, 'جاري تحميل رحلات العائلة...');
    try {
      const data = await api('/api/features/family/rides');
      const rides = asArray(data, ['rides', 'family_rides', 'items']);
      if (!rides.length) { showEmpty(box, 'لسه مفيش رحلات عائلة.'); return; }
      const list = el('div', 'feat-list');
      rides.forEach((ride) => {
        const row = el('article', 'feat-list-item');
        const head = el('div', 'feat-row-between');
        head.append(
          el('strong', '', (ride.pickup_label || 'الانطلاق') + ' ← ' + (ride.dest_label || 'الوجهة')),
          statusPill(ride.status)
        );
        row.appendChild(head);
        row.appendChild(el('p', 'feat-muted', [
          ride.rider_name ? 'الراكب: ' + ride.rider_name : '',
          ride.payer_name ? 'الدافع: ' + ride.payer_name : '',
          'الأجرة: ' + formatMoney(moneyFrom(ride, ['final_price', 'price', 'amount', 'fare'])),
          ride.created_at ? formatDate(ride.created_at) : '',
        ].filter(Boolean).join(' • ')));
        list.appendChild(row);
      });
      box.replaceChildren(list);
    } catch (error) {
      showError(box, error, 'معرفناش نحمّل رحلات العائلة.');
    }
  }

  /* ------------------------------- favorites ------------------------------- */

  function normalizeFavorite(item) {
    const driver = item && item.driver && typeof item.driver === 'object' ? item.driver : {};
    const driverId = firstValue(item, ['driver_id', 'favorite_driver_id']) ?? driver.id;
    const recordId = firstValue(item, ['favorite_id', 'id']);
    const car = [
      firstValue(item, ['vehicle_model']) || driver.vehicle_model,
      firstValue(item, ['vehicle_color']) || driver.vehicle_color,
      firstValue(item, ['plate_number']) || driver.plate_number,
    ].filter(Boolean).join(' • ');
    return {
      raw: item,
      recordId,
      driverId,
      name: firstValue(item, ['driver_name', 'full_name', 'name']) || driver.full_name || driver.name || 'سواق مفضل',
      rating: firstValue(item, ['rating', 'driver_rating', 'rating_avg']) ?? driver.rating,
      car,
    };
  }

  function loadFavorites() { return dedupeLoad('favorites', loadFavoritesInternal); }

  async function loadFavoritesInternal() {
    const box = document.getElementById('featFavoritesList');
    if (box) showLoading(box, 'جاري تحميل السواقين المفضلين...');
    if (!isAuthed()) { if (box) requireAuth(box); return []; }
    try {
      const data = await api('/api/features/favorite-drivers');
      state.favorites = asArray(data, ['favorites', 'favorite_drivers', 'drivers']).map(normalizeFavorite);
      renderFavorites();
      populatePreferredDrivers();
      return state.favorites;
    } catch (error) {
      if (box) showError(box, error, 'معرفناش نحمّل السواقين المفضلين.');
      return [];
    }
  }

  function renderFavorites() {
    const box = document.getElementById('featFavoritesList');
    if (!box) return;
    if (!state.favorites.length) { showEmpty(box, 'لسه مضفتش سواقين للمفضلة.'); return; }
    const list = el('div', 'feat-list');
    state.favorites.forEach((favorite) => {
      const row = el('article', 'feat-list-item');
      const head = el('div', 'feat-row-between');
      head.append(
        el('strong', '', favorite.name),
        button('إزالة', 'feat-btn feat-btn-danger feat-btn-small', (event) => deleteFavorite(favorite, event.currentTarget))
      );
      row.appendChild(head);
      row.appendChild(el('p', 'feat-muted', [
        favorite.rating !== undefined && favorite.rating !== null ? 'التقييم: ' + formatNumber(favorite.rating) + ' ★' : '',
        favorite.car,
      ].filter(Boolean).join(' • ') || 'سواقك المفضل على Sikka'));
      list.appendChild(row);
    });
    box.replaceChildren(list);
  }

  async function addFavorite(driverId, btn) {
    const id = num(driverId);
    if (!id || id <= 0) { toast('رقم حساب السواق مش متاح في البطاقة دي.'); return false; }
    let ok = false;
    await withBusy(btn, async () => {
      try {
        await api('/api/features/favorite-drivers', { method: 'POST', body: { driver_id: id } });
        toast('السواق اتضاف للمفضلة.');
        ok = true;
        await loadFavorites();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نضيف السواق للمفضلة.'));
      }
    }, 'جاري الإضافة...');
    return ok;
  }

  async function submitFavoriteById(event) {
    event.preventDefault();
    if (!requireAuth()) return;
    const input = document.getElementById('featFavoriteDriverId');
    const submit = event.currentTarget.querySelector('[type="submit"]');
    if (await addFavorite(input.value, submit)) input.value = '';
  }

  async function deleteFavorite(favorite, btn) {
    const id = favorite.recordId ?? favorite.driverId;
    if (id === undefined || id === null) { toast('معرفناش نحدد سجل المفضلة المطلوب حذفه.'); return; }
    if (!window.confirm('تشيل ' + favorite.name + ' من المفضلة؟')) return;
    await withBusy(btn, async () => {
      try {
        await api('/api/features/favorite-drivers/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('السواق اتشال من المفضلة.');
        await loadFavorites();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نشيل السواق من المفضلة.'));
      }
    }, 'جاري الحذف...');
  }

  /* ------------------------------ lost items ------------------------------ */

  function lostMessages(item) {
    return asArray(item, ['messages', 'thread', 'replies']);
  }

  function loadLostItems() { return dedupeLoad('lost-items', loadLostItemsInternal); }

  async function loadLostItemsInternal() {
    const box = document.getElementById('featLostList');
    if (!box || !requireAuth(box)) return;
    showLoading(box, 'جاري تحميل بلاغات المفقودات...');
    try {
      const data = await api('/api/features/lost-items');
      state.lostItems = asArray(data, ['lost_items', 'reports', 'items']);
      renderLostItems();
    } catch (error) {
      showError(box, error, 'معرفناش نحمّل بلاغات المفقودات.');
    }
  }

  function renderLostItems() {
    const box = document.getElementById('featLostList');
    if (!box) return;
    if (!state.lostItems.length) { showEmpty(box, 'لسه مفيش بلاغات حاجات مفقودة.'); return; }

    const list = el('div', 'feat-list');
    state.lostItems.forEach((item) => {
      const row = el('article', 'feat-list-item');
      const head = el('div', 'feat-row-between');
      head.append(
        el('strong', '', firstValue(item, ['item_description', 'description', 'title']) || 'حاجة مفقودة'),
        statusPill(item.status || 'open')
      );
      row.appendChild(head);
      row.appendChild(el('p', 'feat-muted', [
        item.ride_id ? 'رحلة رقم ' + item.ride_id : '',
        item.category ? 'النوع: ' + item.category : '',
        item.created_at ? formatDate(item.created_at) : '',
      ].filter(Boolean).join(' • ')));

      const messages = lostMessages(item);
      if (messages.length) {
        const thread = el('div', 'feat-thread');
        messages.forEach((message) => {
          const bubble = el('div', 'feat-message');
          const sender = firstValue(message, ['sender_name', 'author_name', 'from_name']);
          if (sender) bubble.appendChild(el('strong', '', sender));
          bubble.appendChild(el('p', '', firstValue(message, ['message', 'body', 'text']) || ''));
          if (message.created_at) bubble.appendChild(el('small', 'feat-muted', formatDate(message.created_at)));
          thread.appendChild(bubble);
        });
        row.appendChild(thread);
      } else {
        row.appendChild(el('p', 'feat-muted', 'لسه مفيش رسائل على البلاغ ده.'));
      }

      const form = el('form', 'feat-inline-form');
      const label = el('label', '', 'رسالة جديدة');
      const input = el('input');
      input.type = 'text';
      input.maxLength = 1000;
      input.placeholder = 'اكتب تفاصيل تساعد في العثور عليها';
      input.required = true;
      label.appendChild(input);
      const send = el('button', 'feat-btn feat-btn-primary', 'إرسال');
      send.type = 'submit';
      form.append(label, send);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        await sendLostMessage(item.id, input, send);
      });
      row.appendChild(form);

      const statusWrap = el('div', 'feat-actions');
      const statusLabel = el('label', 'feat-mini-field', 'حالة البلاغ');
      const select = el('select');
      [['open', 'مفتوح'], ['in_progress', 'قيد المتابعة'], ['resolved', 'اتلقت / اتحل'], ['closed', 'مقفول']]
        .forEach(([value, text]) => {
          const option = el('option', '', text);
          option.value = value;
          select.appendChild(option);
        });
      select.value = ['open', 'in_progress', 'resolved', 'closed'].includes(item.status) ? item.status : 'open';
      statusLabel.appendChild(select);
      statusWrap.append(
        statusLabel,
        button('تحديث الحالة', 'feat-btn feat-btn-small', (event) => updateLostStatus(item.id, select.value, event.currentTarget))
      );
      row.appendChild(statusWrap);
      list.appendChild(row);
    });
    box.replaceChildren(list);
  }

  async function sendLostMessage(id, input, btn) {
    const message = input.value.trim();
    if (!message) { toast('اكتب الرسالة الأول.'); return; }
    await withBusy(btn, async () => {
      try {
        await api('/api/features/lost-items/' + encodeURIComponent(id) + '/messages', {
          method: 'POST',
          body: { message, body: message },
        });
        toast('رسالتك اتبعتت.');
        input.value = '';
        await loadLostItems();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نبعت الرسالة.'));
      }
    }, 'جاري الإرسال...');
  }

  async function updateLostStatus(id, status, btn) {
    await withBusy(btn, async () => {
      try {
        await api('/api/features/lost-items/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { status },
        });
        toast('حالة بلاغ المفقودات اتحدّثت.');
        await loadLostItems();
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نحدّث حالة البلاغ.'));
      }
    }, 'جاري الحفظ...');
  }

  /* --------------------------- alerts and splits --------------------------- */

  function renderAlertsAndSplits(overview) {
    const box = document.getElementById('featAlertsBox');
    if (!box) return;
    const root = overview && overview.data && typeof overview.data === 'object' ? overview.data : overview || {};
    const alerts = asArray(root, ['safety_alerts', 'alerts', 'my_alerts']);
    const splits = asArray(root, ['splits', 'fare_splits', 'split_shares', 'my_splits']);
    const wrap = el('div', 'feat-stack');

    if (alerts.length) {
      wrap.appendChild(el('h3', '', 'تنبيهات الأمان'));
      const list = el('div', 'feat-list');
      alerts.slice(0, 10).forEach((alert) => {
        const row = el('article', 'feat-list-item');
        const head = el('div', 'feat-row-between');
        head.append(
          el('strong', '', firstValue(alert, ['title', 'type', 'alert_type']) || 'تنبيه أمان'),
          statusPill(alert.status || 'sent')
        );
        row.append(head, el('p', 'feat-muted', [
          alert.ride_id ? 'رحلة رقم ' + alert.ride_id : '',
          alert.message || '',
          alert.created_at ? formatDate(alert.created_at) : '',
        ].filter(Boolean).join(' • ')));
        list.appendChild(row);
      });
      wrap.appendChild(list);
    } else {
      wrap.appendChild(el('p', 'feat-empty', 'مفيش تنبيهات أمان معروضة في حسابك دلوقتي.'));
    }

    if (splits.length) {
      wrap.appendChild(el('h3', '', 'تقسيمات أجرة مرتبطة بيك'));
      const list = el('div', 'feat-list');
      splits.slice(0, 10).forEach((split) => {
        const rideId = firstValue(split, ['ride_id', 'id']);
        const row = el('article', 'feat-list-item');
        const head = el('div', 'feat-row-between');
        head.append(
          el('strong', '', rideId ? 'تقسيم رحلة رقم ' + rideId : 'تقسيم أجرة'),
          statusPill(split.status || 'pending')
        );
        row.appendChild(head);
        row.appendChild(el('p', 'feat-muted', [
          'الإجمالي: ' + formatMoney(moneyFrom(split, ['total', 'total_amount', 'amount', 'fare'])),
          split.created_at ? formatDate(split.created_at) : '',
        ].join(' • ')));
        if (rideId) {
          row.appendChild(button('عرض الحصص', 'feat-btn feat-btn-small', async (event) => {
            document.getElementById('featSplitRideId').value = rideId;
            await withBusy(event.currentTarget, () => loadSplitInto(rideId, document.getElementById('featSplitLookupResult')), 'جاري التحميل...');
          }));
        }
        list.appendChild(row);
      });
      wrap.appendChild(list);
    }
    box.replaceChildren(wrap);
  }

  async function submitSplitLookup(event) {
    event.preventDefault();
    if (!requireAuth()) return;
    const rideId = num(document.getElementById('featSplitRideId').value);
    if (!rideId || rideId <= 0) { toast('اكتب رقم رحلة صحيح.'); return; }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, () => loadSplitInto(rideId, document.getElementById('featSplitLookupResult')), 'جاري التحميل...');
  }

  function splitShares(data) {
    const root = data && (data.split || data.fare_split || data.data) || data || {};
    return {
      root,
      shares: asArray(root, ['shares', 'split_shares', 'participants', 'items']),
    };
  }

  async function loadSplitInto(rideId, container) {
    if (!container) return;
    showLoading(container, 'جاري تحميل تقسيم الأجرة...');
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/split');
      renderSplit(container, rideId, data);
    } catch (error) {
      showError(container, error, 'معرفناش نحمّل تقسيم الأجرة.');
    }
  }

  function shareIsMine(share) {
    if (share.is_mine || share.mine || share.is_current_user) return true;
    const me = currentUserId();
    const ownerId = firstValue(share, ['user_id', 'payer_id', 'participant_id']);
    if (me && ownerId !== undefined) return String(ownerId) === me;
    const myPhone = cleanPhone(window.currentUser && window.currentUser.phone);
    const sharePhone = cleanPhone(firstValue(share, ['phone', 'participant_phone', 'payer_phone']));
    if (myPhone && sharePhone) return myPhone === sharePhone;
    return null; // ownership not exposed; backend still authorizes payment
  }

  function renderSplit(container, rideId, data) {
    const { root, shares } = splitShares(data);
    const wrap = el('div', 'feat-stack');
    const total = moneyFrom(root, ['total', 'total_amount', 'amount', 'fare', 'price']);
    if (total !== null) wrap.appendChild(el('p', 'feat-note', 'إجمالي الأجرة المقسمة: ' + formatMoney(total)));
    if (!shares.length) {
      wrap.appendChild(el('p', 'feat-empty', 'لسه مفيش تقسيم أجرة للرحلة دي.'));
      container.replaceChildren(wrap);
      return;
    }
    const list = el('div', 'feat-list');
    shares.forEach((share) => {
      const status = String(share.status || (share.paid_at ? 'paid' : 'pending')).toLowerCase();
      const row = el('article', 'feat-list-item');
      const head = el('div', 'feat-row-between');
      head.append(
        el('strong', '', firstValue(share, ['name', 'participant_name', 'payer_name', 'phone', 'participant_phone']) || 'مشارك في التقسيم'),
        statusPill(status)
      );
      row.appendChild(head);
      row.appendChild(el('p', 'feat-muted', 'الحصة: ' + formatMoney(moneyFrom(share, ['amount', 'share_amount', 'due_amount']))));
      const mine = shareIsMine(share);
      if (share.id && !['paid', 'completed', 'cancelled'].includes(status) && mine !== false) {
        row.appendChild(button(mine ? 'ادفع حصتي' : 'دفع الحصة', 'feat-btn feat-btn-primary feat-btn-small', async (event) => {
          await withBusy(event.currentTarget, async () => {
            try {
              await api('/api/split-shares/' + encodeURIComponent(share.id) + '/pay', { method: 'POST', body: {} });
              toast('حصتك اتدفعت.');
              await loadSplitInto(rideId, container);
              callGlobal('loadWallet');
              callGlobal('loadRides');
            } catch (error) {
              toast(friendlyError(error, 'معرفناش ندفع الحصة.'));
            }
          }, 'جاري الدفع...');
        }));
      }
      list.appendChild(row);
    });
    wrap.appendChild(list);
    container.replaceChildren(wrap);
  }

  /* ------------------------------ demand heatmap ------------------------------ */

  function buildDriverDemandButton() {
    const screen = document.getElementById('drivers');
    const list = document.getElementById('driversList');
    if (!screen || !list || document.getElementById('featDriverDemandBtn')) return;
    const wrap = el('div', 'feat-driver-demand');
    const btn = button('عرض مناطق الطلب العالي', 'feat-btn feat-btn-primary', () => openHub('demand'));
    btn.id = 'featDriverDemandBtn';
    wrap.appendChild(btn);
    list.parentNode.insertBefore(wrap, list);
  }

  function loadHeatmap() { return dedupeLoad('heatmap', loadHeatmapInternal); }

  async function loadHeatmapInternal() {
    const box = document.getElementById('featHeatList');
    if (!box || !requireAuth(box)) return;
    showLoading(box, 'جاري تحميل مناطق الطلب...');
    try {
      const data = await api('/api/driver/demand-heatmap');
      state.heatCells = asArray(data, ['cells', 'areas', 'points', 'heatmap'])
        .map((cell) => ({
          lat: num(firstValue(cell, ['lat', 'latitude', 'center_lat'])),
          lng: num(firstValue(cell, ['lng', 'lon', 'longitude', 'center_lng'])),
          count: num(firstValue(cell, ['count', 'requests', 'demand', 'ride_count'])) || 0,
          label: firstValue(cell, ['label', 'area', 'name', 'zone']),
        }))
        .filter((cell) => cell.lat !== null && cell.lng !== null)
        .sort((a, b) => b.count - a.count);
      renderHeatmap();
      drawHeatmapCircles();
    } catch (error) {
      showError(box, error, 'معرفناش نحمّل مناطق الطلب العالي.');
    }
  }

  function renderHeatmap() {
    const box = document.getElementById('featHeatList');
    if (!box) return;
    if (!state.heatCells.length) { showEmpty(box, 'مفيش مناطق طلب عالي ظاهرة دلوقتي.'); return; }
    const max = Math.max.apply(null, state.heatCells.map((cell) => cell.count).concat([1]));
    const list = el('div', 'feat-heat-grid');
    state.heatCells.slice(0, 30).forEach((cell, index) => {
      const card = el('article', 'feat-heat-card');
      const approximate = 'منطقة تقريبية ' + (index + 1) + ' • ' + cell.lat.toFixed(2) + ', ' + cell.lng.toFixed(2);
      card.append(
        el('strong', '', cell.label || approximate),
        el('span', 'feat-heat-count', formatNumber(cell.count) + ' طلب')
      );
      const bar = el('div', 'feat-heat-bar');
      const fill = el('span');
      fill.style.width = Math.max(8, Math.round((cell.count / max) * 100)) + '%';
      bar.appendChild(fill);
      card.appendChild(bar);
      if (cell.label) card.appendChild(el('small', 'feat-muted', approximate));
      list.appendChild(card);
    });
    box.replaceChildren(list);
  }

  function findLeafletMap() {
    const candidates = [
      window.sikkaMap, window.rideMap, window.driverMap, window.map,
      window.SikkaMap, window.SikkaRide && window.SikkaRide.map,
    ];
    return candidates.find((candidate) => candidate && typeof candidate.addLayer === 'function') || null;
  }

  function drawHeatmapCircles() {
    const L = window.L;
    const map = findLeafletMap();
    if (!L || !map || typeof L.layerGroup !== 'function' || typeof L.circle !== 'function') return;
    try {
      if (state.heatLayer && typeof map.removeLayer === 'function') map.removeLayer(state.heatLayer);
      state.heatLayer = L.layerGroup();
      state.heatCells.forEach((cell) => {
        const circle = L.circle([cell.lat, cell.lng], {
          radius: Math.min(2500, 450 + cell.count * 90),
          color: '#e11d48',
          weight: 2,
          fillColor: '#e11d48',
          fillOpacity: Math.min(0.55, 0.18 + cell.count * 0.03),
        });
        if (typeof circle.bindPopup === 'function') {
          circle.bindPopup((cell.label || 'منطقة طلب تقريبية') + ' — ' + cell.count + ' طلب');
        }
        circle.addTo(state.heatLayer);
      });
      state.heatLayer.addTo(map);
    } catch (_) {
      /* the card list remains the reliable fallback */
    }
  }

  /* ----------------------------- rider advanced panel ----------------------------- */

  function buildRiderPanel() {
    if (document.getElementById('featRiderPanel')) return;
    const sheet = document.getElementById('riderSheet');
    const requestBtn = document.getElementById('requestBtn');
    if (!sheet && !requestBtn) return;

    const panel = el('details', 'feat-rider-panel');
    panel.id = 'featRiderPanel';
    panel.innerHTML = `
      <summary>
        <span>خيارات متقدمة للرحلة</span>
        <small id="featExtrasSummary">سعر، جدولة، محطات وتفضيلات</small>
      </summary>
      <div class="feat-rider-body">
        <div class="feat-form feat-rider-form">
          <label>سعرك المقترح للرحلة (جنيه)
            <input id="featRiderFare" type="number" min="1" step="1" inputmode="numeric" placeholder="سيبه فاضي للسعر المقترح من Sikka">
          </label>
          <label>جدولة الرحلة
            <input id="featSchedule" type="datetime-local">
          </label>

          <div class="feat-span-2 feat-stops-box">
            <div class="feat-row-between">
              <strong>محطات إضافية</strong>
              <span class="feat-price-note">كل محطة +5 جنيه</span>
            </div>
            <div id="featStopsList"></div>
            <button class="feat-btn" id="featAddStop" type="button">إضافة وجهة الخريطة الحالية كمحطة</button>
            <p class="feat-note">حرّك الخريطة أو اختار الوجهة الأول، وبعدين ضيفها كمحطة. تقدر تحذف أي محطة قبل الطلب.</p>
          </div>

          <fieldset class="feat-span-2 feat-prefs">
            <legend>تفضيلات الرحلة</legend>
            <label><input type="checkbox" name="featPref" value="ac"><span>عربية مكيفة</span><b>+5 جنيه</b></label>
            <label><input type="checkbox" name="featPref" value="large_luggage"><span>شنط كبيرة</span><b>+10 جنيه</b></label>
            <label><input type="checkbox" name="featPref" value="pet"><span>معايا حيوان أليف</span><b>+10 جنيه</b></label>
            <label><input type="checkbox" name="featPref" value="wheelchair"><span>كرسي متحرك / مساعدة حركة</span><b>مجانًا</b></label>
            <label><input type="checkbox" name="featPref" value="quiet"><span>رحلة هادية</span><b>مجانًا</b></label>
          </fieldset>

          <label>سواق مفضل
            <select id="featPreferredDriver">
              <option value="">من غير تفضيل</option>
            </select>
          </label>
          <label>نقاط ولاء للاستبدال
            <input id="featLoyaltyPoints" type="number" min="0" step="1" inputmode="numeric" placeholder="0">
          </label>
          <label class="feat-span-2">الدفع من حساب عائلة وافقت عليه
            <select id="featFamilyPayer">
              <option value="">أنا هدفع بنفسي</option>
            </select>
          </label>
        </div>
        <div class="feat-row-between feat-rider-actions">
          <span class="feat-note" id="featExtrasTotal">إضافات التفضيلات والمحطات: 0 جنيه</span>
          <button class="feat-btn feat-btn-small" id="featRefreshOptions" type="button">تحديث المفضلة والعائلة</button>
        </div>
      </div>
    `;

    if (requestBtn && requestBtn.parentNode) requestBtn.parentNode.insertBefore(panel, requestBtn);
    else sheet.appendChild(panel);

    const schedule = $('#featSchedule', panel);
    const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
    schedule.min = now.toISOString().slice(0, 16);

    panel.addEventListener('toggle', () => {
      if (panel.open) refreshFeatureOptions(false);
    });
    panel.addEventListener('change', updateExtrasSummary);
    $('#featAddStop', panel).addEventListener('click', addCurrentDestinationAsStop);
    $('#featRefreshOptions', panel).addEventListener('click', (event) => {
      withBusy(event.currentTarget, () => refreshFeatureOptions(true), 'جاري التحديث...');
    });

    renderStops();
    updateExtrasSummary();
    populatePreferredDrivers();
    populateFamilyPayers();
  }

  function updateExtrasSummary() {
    const prefs = $all('input[name="featPref"]:checked');
    const prefTotal = prefs.reduce((sum, input) => sum + (PREF_PRICES[input.value] || 0), 0);
    const stopsTotal = (window.sikkaStops || []).length * 5;
    const total = prefTotal + stopsTotal;
    const totalBox = document.getElementById('featExtrasTotal');
    const summary = document.getElementById('featExtrasSummary');
    if (totalBox) totalBox.textContent = 'إضافات التفضيلات والمحطات: ' + formatMoney(total);
    if (summary) {
      summary.textContent = total > 0
        ? 'إضافات مختارة: +' + formatMoney(total)
        : 'سعر، جدولة، محطات وتفضيلات';
    }
  }

  function renderStops() {
    const list = document.getElementById('featStopsList');
    if (!list) return;
    window.sikkaStops = (window.sikkaStops || []).filter((stop) => (
      stop && num(stop.lat) !== null && num(stop.lng) !== null
    )).map((stop) => ({ lat: Number(stop.lat), lng: Number(stop.lng), label: stop.label || 'محطة إضافية' }));

    if (!window.sikkaStops.length) {
      showEmpty(list, 'مفيش محطات إضافية لسه.');
    } else {
      const wrap = el('div', 'feat-list feat-stops');
      window.sikkaStops.forEach((stop, index) => {
        const row = el('div', 'feat-list-item feat-stop-item');
        row.append(
          el('span', 'feat-stop-number', index + 1),
          el('span', 'feat-stop-label', stop.label),
          button('حذف', 'feat-btn feat-btn-danger feat-btn-small', () => {
            window.sikkaStops.splice(index, 1);
            renderStops();
            updateExtrasSummary();
          })
        );
        wrap.appendChild(row);
      });
      list.replaceChildren(wrap);
    }
    updateExtrasSummary();
  }

  function normalizeDestination(destination) {
    if (!destination) return null;
    if (Array.isArray(destination) && destination.length >= 2) {
      return { lat: num(destination[0]), lng: num(destination[1]), label: destination[2] || 'محطة إضافية' };
    }
    if (typeof destination !== 'object') return null;
    const lat = num(firstValue(destination, ['lat', 'latitude', 'dest_lat', 'destination_lat']));
    const lng = num(firstValue(destination, ['lng', 'lon', 'longitude', 'dest_lng', 'destination_lng']));
    const label = firstValue(destination, ['label', 'name', 'address', 'dest_label', 'destination_label']);
    return { lat, lng, label: label || 'محطة إضافية' };
  }

  async function addCurrentDestinationAsStop(event) {
    const btn = event.currentTarget;
    await withBusy(btn, async () => {
      if (typeof window.getSikkaDestination !== 'function') {
        toast('حدد وجهة على الخريطة الأول، وبعدين ضيفها كمحطة.');
        return;
      }
      let destination;
      try {
        destination = normalizeDestination(await window.getSikkaDestination());
      } catch (_) {
        destination = null;
      }
      if (!destination || destination.lat === null || destination.lng === null ||
          Math.abs(destination.lat) > 90 || Math.abs(destination.lng) > 180) {
        toast('لسه مفيش وجهة محددة على الخريطة عشان نضيفها كمحطة.');
        return;
      }
      const duplicate = window.sikkaStops.some((stop) => (
        Math.abs(stop.lat - destination.lat) < 0.00001 &&
        Math.abs(stop.lng - destination.lng) < 0.00001
      ));
      if (duplicate) { toast('المحطة دي مضافة قبل كده.'); return; }
      window.sikkaStops.push(destination);
      renderStops();
      toast('المحطة اتضافت. تكلفة المحطة الإضافية 5 جنيه.');
    }, 'جاري إضافة المحطة...');
  }

  function populatePreferredDrivers() {
    const select = document.getElementById('featPreferredDriver');
    if (!select) return;
    const selected = select.value;
    select.replaceChildren();
    const empty = el('option', '', state.favorites.length ? 'من غير تفضيل' : 'مفيش سواقين مفضلين لسه');
    empty.value = '';
    select.appendChild(empty);
    state.favorites.forEach((favorite) => {
      if (favorite.driverId === undefined || favorite.driverId === null) return;
      const option = el('option', '', favorite.name + (favorite.rating ? ' — ' + formatNumber(favorite.rating) + ' ★' : ''));
      option.value = favorite.driverId;
      select.appendChild(option);
    });
    if ($all('option', select).some((option) => option.value === selected)) select.value = selected;
  }

  function populateFamilyPayers() {
    const select = document.getElementById('featFamilyPayer');
    if (!select) return;
    const selected = select.value;
    const me = currentUserId();
    select.replaceChildren();
    const empty = el('option', '', 'أنا هدفع بنفسي');
    empty.value = '';
    select.appendChild(empty);

    state.family.forEach((item) => {
      const status = String(item.status || '').toLowerCase();
      if (!['accepted', 'active'].includes(status)) return;
      const direction = familyDirection(item);
      const ids = familyIds(item);
      const payerId = ids.inviterId || firstValue(item, ['payer_id', 'owner_id']);
      // Only invitations accepted by me make the inviter an eligible payer.
      if (direction === 'outgoing') return;
      if (me && payerId && String(payerId) === me) return;
      if (!payerId) return;
      const option = el('option', '', familyOtherName(item) + ' — حد شهري ' + formatMoney(familyLimit(item)));
      option.value = payerId;
      select.appendChild(option);
    });
    if ($all('option', select).some((option) => option.value === selected)) select.value = selected;
  }

  async function refreshFeatureOptions(force) {
    if (!isAuthed()) return;
    if (state.optionsLoading && !force) return state.optionsLoading;
    state.optionsLoading = Promise.allSettled([loadFavorites(), loadFamily()])
      .finally(() => { state.optionsLoading = null; });
    return state.optionsLoading;
  }

  function cleanId(value) {
    if (value === null || value === undefined || value === '') return undefined;
    const numeric = num(value);
    return numeric !== null && Number.isInteger(numeric) ? numeric : String(value);
  }

  window.collectSikkaFeatures = function collectSikkaFeatures() {
    const fare = num(document.getElementById('featRiderFare')?.value);
    const scheduleValue = document.getElementById('featSchedule')?.value;
    const scheduleDate = scheduleValue ? new Date(scheduleValue) : null;
    const loyalty = num(document.getElementById('featLoyaltyPoints')?.value);
    const preferences = $all('input[name="featPref"]:checked')
      .map((input) => input.value)
      .filter((value) => Object.prototype.hasOwnProperty.call(PREF_PRICES, value));
    const stops = (window.sikkaStops || [])
      .map((stop) => ({ lat: num(stop.lat), lng: num(stop.lng), label: stop.label || 'محطة إضافية' }))
      .filter((stop) => stop.lat !== null && stop.lng !== null);

    return {
      rider_fare: fare !== null && fare > 0 ? fare : undefined,
      scheduled_for: scheduleDate && !Number.isNaN(scheduleDate.getTime()) ? scheduleDate.toISOString() : undefined,
      stops,
      preferences,
      preferred_driver_id: cleanId(document.getElementById('featPreferredDriver')?.value),
      loyalty_points_to_redeem: loyalty !== null && loyalty > 0 ? Math.floor(loyalty) : undefined,
      family_payer_id: cleanId(document.getElementById('featFamilyPayer')?.value),
    };
  };

  /* ------------------------------ ride cards ------------------------------ */

  function normalizeStatus(status) {
    const value = String(status || '').toLowerCase();
    if (value === 'available') return 'requested';
    if (value === 'in_progress' || value === 'ongoing') return 'started';
    if (value === 'done' || value === 'finished') return 'completed';
    if (value === 'canceled') return 'cancelled';
    return value;
  }

  function inferRideId(card) {
    const direct = card.dataset.rideId || card.dataset.id || card.getAttribute('data-ride');
    if (direct) return direct;
    const descendant = card.querySelector('[data-ride-id]');
    if (descendant && !descendant.closest('.feat-card-tools')) return descendant.dataset.rideId;
    const attributed = $all('[data-ride-id], [onclick]', card)
      .filter((node) => !node.closest('.feat-card-tools'));
    for (const node of attributed) {
      const text = [node.dataset.rideId, node.getAttribute('onclick')].filter(Boolean).join(' ');
      const match = text.match(/(?:rides?\/|ride[_-]?id\s*[:=]\s*|\(\s*)(\d+)/i);
      if (match) return match[1];
    }
    return null;
  }

  function inferRideStatus(card, listId) {
    const direct = card.dataset.rideStatus || card.dataset.status;
    if (direct) return normalizeStatus(direct);
    const badge = card.querySelector('[class*="status-"]');
    if (badge) {
      const match = badge.className.match(/status-([a-z_]+)/i);
      if (match) return normalizeStatus(match[1]);
    }
    const text = card.textContent || '';
    if (/الرحلة شغالة|بدأت الرحلة|في الرحلة/.test(text)) return 'started';
    if (/وصلت لنقطة|السواق وصل/.test(text)) return 'arrived';
    if (/في الطريق للراكب|السواق جاي/.test(text)) return 'accepted';
    if (/خلصت|مكتملة/.test(text)) return 'completed';
    if (/اتلغت|ملغية/.test(text)) return 'cancelled';
    if (listId === 'driversList') return 'requested';
    if (/تم الطلب|مستنية سواق|بانتظار/.test(text)) return 'requested';
    return '';
  }

  function inferRideRole(card, listId) {
    const direct = String(card.dataset.rideRole || card.dataset.role || card.dataset.perspective || '').toLowerCase();
    if (direct.includes('driver')) return 'driver';
    if (direct.includes('rider') || direct.includes('passenger')) return 'rider';
    if (listId === 'ridesList') return 'rider';
    if (listId === 'driverRidesList' || listId === 'driversList') return 'driver';
    const text = card.textContent || '';
    if (/كـسائق|كـسواق|بصفتك سواق/.test(text)) return 'driver';
    if (/كـراكب|بصفتك راكب/.test(text)) return 'rider';
    return window.currentUser && window.currentUser.role === 'driver' ? 'driver' : 'rider';
  }

  function cardMoney(card, names) {
    for (const name of names) {
      const cents = num(card.dataset[name + 'Cents']);
      if (cents !== null) return cents / 100;
      const value = num(card.dataset[name]);
      if (value !== null) return value;
    }
    return null;
  }

  function driverNetProfit(card) {
    let net = cardMoney(card, ['netProfit', 'driverNet', 'driverNetProfit', 'netEarnings', 'estimatedNet', 'estimatedNetProfit', 'driverEarning', 'netAmount', 'driverNetAmount']);
    const gross = cardMoney(card, ['price', 'fare', 'gross', 'grossPrice', 'finalPrice']);
    let commission = cardMoney(card, ['commission', 'commissionAmount', 'platformFee']);
    const commissionPercent = num(card.dataset.commissionPercent || card.dataset.commissionRate);
    if (commission === null && gross !== null && commissionPercent !== null) {
      commission = gross * (commissionPercent > 1 ? commissionPercent / 100 : commissionPercent);
    }
    if (net === null && gross !== null && commission !== null) net = gross - commission;
    return { net, gross, commission };
  }

  function enhanceSikkaCards() {
    const listIds = ['ridesList', 'driverRidesList', 'driversList', 'historyList'];
    listIds.forEach((listId) => {
      const list = document.getElementById(listId);
      if (!list) return;
      const candidates = new Set($all(':scope > .card, :scope > .ride-item, :scope > [data-ride-id], :scope > article', list));
      $all('[data-ride-id]', list).forEach((node) => {
        const card = node.closest('.card, .ride-item, article') || node;
        if (card.parentElement === list) candidates.add(card);
      });
      candidates.forEach((card) => enhanceRideCard(card, listId));
    });
  }

  function enhanceRideCard(card, listId) {
    if (!card || card.closest('#featuresHub')) return;
    const rideId = inferRideId(card);
    if (!rideId) return; // coordinator can add data-ride-id; observer will retry
    const status = inferRideStatus(card, listId);
    const role = inferRideRole(card, listId);
    const pin = card.dataset.ridePin || card.dataset.pin || card.dataset.startPin || '';
    const driverId = card.dataset.driverId || card.querySelector('[data-driver-id]')?.dataset.driverId || '';
    const profit = driverNetProfit(card);
    const signature = [rideId, status, role, pin, driverId, profit.net, profit.gross, profit.commission, listId].join('|');
    if (card.dataset.enhanced === '1' && card.dataset.featSignature === signature) return;

    $all(':scope > .feat-card-tools, :scope > .feat-pin-banner, :scope > .feat-net-banner', card)
      .forEach((node) => node.remove());
    card.dataset.enhanced = '1';
    card.dataset.featSignature = signature;

    if (role === 'rider' && pin && !['completed', 'cancelled'].includes(status)) {
      const banner = el('div', 'feat-pin-banner');
      banner.append(
        el('span', '', 'كود بدء الرحلة PIN'),
        el('strong', 'feat-pin-code', pin),
        el('small', '', 'قول الكود للسواق لما يوصل، ومتشاركهوش قبل كده.')
      );
      card.appendChild(banner);
    }

    if (role === 'driver' && listId === 'driversList' && profit.net !== null) {
      const banner = el('div', 'feat-net-banner');
      banner.append(el('span', '', 'صافي ربحك التقريبي'), el('strong', '', formatMoney(profit.net)));
      if (profit.gross !== null || profit.commission !== null) {
        banner.appendChild(el('small', '', [
          profit.gross !== null ? 'الأجرة: ' + formatMoney(profit.gross) : '',
          profit.commission !== null ? 'عمولة Sikka: ' + formatMoney(profit.commission) : '',
        ].filter(Boolean).join(' • ')));
      }
      card.appendChild(banner);
    }

    const isAvailableForDriver = role === 'driver' && listId === 'driversList' && status === 'requested';
    if (isAvailableForDriver || status === 'cancelled') return;

    const tools = el('details', 'feat-card-tools');
    tools.dataset.rideId = rideId;
    const summary = el('summary');
    summary.append(el('span', '', 'أدوات الرحلة والأمان'), el('small', '', 'تقسيم، إكرامية، مفقودات وتنبيه'));
    tools.appendChild(summary);
    const body = el('div', 'feat-card-tools-body');
    tools.appendChild(body);

    let lazyLoaded = false;
    tools.addEventListener('toggle', () => {
      if (!tools.open || lazyLoaded) return;
      lazyLoaded = true;
      const splitBox = $('.feat-card-split-result', body);
      if (splitBox) loadSplitInto(rideId, splitBox);
      const audioBox = $('.feat-audio-box', body);
      if (audioBox) loadAudioConsent(rideId, role);
      if (role === 'rider' && driverId) refreshFeatureOptions(false);
    });

    if (role === 'rider' && ['requested', 'accepted', 'arrived', 'started', 'completed'].includes(status)) {
      body.appendChild(buildSplitTool(rideId));
    }
    if (role === 'rider' && status === 'completed') body.appendChild(buildTipTool(rideId));
    if (status === 'completed') {
      const ratingTool = buildRatingTool(card, rideId, role);
      if (ratingTool) body.appendChild(ratingTool);
    }
    if (role === 'rider' && driverId && ['accepted', 'arrived', 'started', 'completed'].includes(status)) {
      body.appendChild(buildFavoriteTool(driverId));
    }
    if (['started', 'completed'].includes(status)) body.appendChild(buildLostTool(card, rideId));
    if (ACTIVE_STATUSES.includes(status)) {
      body.appendChild(buildSafetyTool(rideId));
      body.appendChild(buildAudioTool(rideId, role));
    }

    if (body.children.length) card.appendChild(tools);
  }

  function toolSection(title, description) {
    const section = el('section', 'feat-tool');
    section.appendChild(el('h4', '', title));
    if (description) section.appendChild(el('p', 'feat-note', description));
    return section;
  }

  function buildSplitTool(rideId) {
    const section = toolSection('تقسيم الأجرة', 'اكتب أرقام المشاركين مفصولة بفاصلة أو مسافة. كل مشارك هيدفع حصته من حسابه.');
    const form = el('form', 'feat-inline-form');
    const label = el('label', '', 'أرقام الموبايل');
    const input = el('input');
    input.type = 'text';
    input.inputMode = 'tel';
    input.placeholder = '010xxxxxxxx, 011xxxxxxxx';
    input.required = true;
    label.appendChild(input);
    const submit = el('button', 'feat-btn feat-btn-primary', 'إنشاء التقسيم');
    submit.type = 'submit';
    form.append(label, submit);
    const result = el('div', 'feat-card-split-result');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const phones = normalizeDigits(input.value)
        .split(/[\s,،;]+/)
        .map(cleanPhone)
        .filter(Boolean);
      const uniquePhones = Array.from(new Set(phones));
      if (!uniquePhones.length || uniquePhones.some((phone) => !isEgyptianMobile(phone))) {
        toast('اكتب أرقام موبايل مصرية صحيحة مفصولة بفاصلة.');
        return;
      }
      await withBusy(submit, async () => {
        try {
          const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/split', {
            method: 'POST',
            body: {
              phones: uniquePhones,
              participants: uniquePhones.map((phone) => ({ phone })),
            },
          });
          toast('تقسيم الأجرة اتعمل.');
          if (splitShares(data).shares.length) renderSplit(result, rideId, data);
          else await loadSplitInto(rideId, result);
        } catch (error) {
          toast(friendlyError(error, 'معرفناش نعمل تقسيم الأجرة.'));
        }
      }, 'جاري إنشاء التقسيم...');
    });
    const refresh = button('تحديث حالة الحصص', 'feat-btn feat-btn-small', async (event) => {
      await withBusy(event.currentTarget, () => loadSplitInto(rideId, result), 'جاري التحديث...');
    });
    section.append(form, refresh, result);
    return section;
  }

  function buildTipTool(rideId) {
    const section = toolSection('إكرامية للسواق', 'الإكرامية اختيارية وبتتخصم من محفظتك الداخلية حسب قواعد المنصة.');
    const form = el('form', 'feat-inline-form');
    const label = el('label', '', 'المبلغ بالجنيه');
    const input = el('input');
    input.type = 'number';
    input.min = '1';
    input.step = '1';
    input.inputMode = 'numeric';
    input.placeholder = 'مثال: 10';
    input.required = true;
    label.appendChild(input);
    const submit = el('button', 'feat-btn feat-btn-primary', 'إرسال الإكرامية');
    submit.type = 'submit';
    form.append(label, submit);
    const quick = el('div', 'feat-actions');
    [5, 10, 20].forEach((amount) => {
      quick.appendChild(button(amount + ' جنيه', 'feat-btn feat-btn-small', () => { input.value = amount; }));
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const amount = num(input.value);
      if (!amount || amount <= 0) { toast('اكتب مبلغ إكرامية صحيح.'); return; }
      await withBusy(submit, async () => {
        try {
          await api('/api/rides/' + encodeURIComponent(rideId) + '/tip', {
            method: 'POST',
            body: { amount, amount_cents: Math.round(amount * 100) },
          });
          toast('شكرًا، الإكرامية وصلت للسواق.');
          input.value = '';
          callGlobal('loadWallet');
          callGlobal('loadRides');
        } catch (error) {
          toast(friendlyError(error, 'معرفناش نبعت الإكرامية.'));
        }
      }, 'جاري الإرسال...');
    });
    section.append(quick, form);
    return section;
  }

  function buildRatingTool(card, rideId, role) {
    const existingText = card.textContent || '';
    if (role === 'rider' && /قيّم السواق|تقييمك:/.test(existingText)) return null;
    const existingRating = num(role === 'driver' ? card.dataset.riderRating : card.dataset.rating);
    const section = toolSection(role === 'driver' ? 'تقييم الراكب' : 'تقييم السواق');
    if (existingRating) {
      section.appendChild(el('p', 'feat-note', 'تقييمك: ' + '★'.repeat(existingRating) + '☆'.repeat(Math.max(0, 5 - existingRating))));
      return section;
    }
    const stars = el('div', 'feat-stars');
    stars.setAttribute('role', 'group');
    stars.setAttribute('aria-label', role === 'driver' ? 'تقييم الراكب من 5' : 'تقييم السواق من 5');
    for (let rating = 1; rating <= 5; rating += 1) {
      const star = button('★', 'feat-star', async (event) => {
        const allStars = $all('.feat-star', stars);
        allStars.forEach((item) => { item.disabled = true; });
        try {
          const path = role === 'driver'
            ? '/api/rides/' + encodeURIComponent(rideId) + '/rate-rider'
            : '/api/rides/' + encodeURIComponent(rideId) + '/rate';
          await api(path, { method: 'POST', body: { rating } });
          allStars.forEach((item, index) => item.classList.toggle('is-selected', index < rating));
          toast('تقييمك اتسجل، شكرًا.');
          if (role === 'driver') callGlobal('loadDriverRides');
          else callGlobal('loadRides');
        } catch (error) {
          allStars.forEach((item) => { item.disabled = false; });
          toast(friendlyError(error, 'معرفناش نسجل التقييم.'));
        }
        event.currentTarget.blur();
      });
      star.setAttribute('aria-label', rating + ' من 5');
      stars.appendChild(star);
    }
    section.appendChild(stars);
    return section;
  }

  function buildFavoriteTool(driverId) {
    const section = toolSection('السواق المفضل', 'ضيفه للمفضلة عشان تختاره بسرعة في رحلة جاية.');
    const already = state.favorites.some((favorite) => String(favorite.driverId) === String(driverId));
    const btn = button(already ? 'السواق ده في المفضلة' : 'إضافة السواق للمفضلة', 'feat-btn', async (event) => {
      if (await addFavorite(driverId, event.currentTarget)) {
        event.currentTarget.textContent = 'السواق ده في المفضلة';
        event.currentTarget.disabled = true;
      }
    });
    btn.disabled = already;
    section.appendChild(btn);
    return section;
  }

  function buildLostTool(card, rideId) {
    const section = toolSection('حاجة ضاعت في الرحلة؟', 'ابعت بلاغ وصفّي، وبعدها تابع الرسائل من قسم المفقودات.');
    const form = el('form', 'feat-form feat-compact-form');
    const categoryLabel = el('label', '', 'نوع الحاجة');
    const category = el('select');
    [['phone', 'موبايل'], ['wallet', 'محفظة / فلوس'], ['keys', 'مفاتيح'], ['bag', 'شنطة'], ['documents', 'أوراق'], ['other', 'حاجة تانية']]
      .forEach(([value, text]) => {
        const option = el('option', '', text);
        option.value = value;
        category.appendChild(option);
      });
    categoryLabel.appendChild(category);
    const descLabel = el('label', '', 'وصف الحاجة');
    const description = el('textarea');
    description.rows = 3;
    description.maxLength = 1000;
    description.required = true;
    description.placeholder = 'لونها، شكلها، وأي علامة مميزة';
    descLabel.appendChild(description);
    const submit = el('button', 'feat-btn feat-btn-primary', 'إرسال بلاغ مفقودات');
    submit.type = 'submit';
    form.append(categoryLabel, descLabel, submit);
    const messageBox = el('div', 'feat-lost-message-box');

    const renderMessageForm = (lostId) => {
      messageBox.replaceChildren();
      if (!lostId) return;
      const msgForm = el('form', 'feat-inline-form');
      const label = el('label', '', 'رسالة على البلاغ');
      const input = el('input');
      input.type = 'text';
      input.maxLength = 1000;
      input.placeholder = 'اكتب رسالة للمتابعة';
      input.required = true;
      label.appendChild(input);
      const send = el('button', 'feat-btn', 'إرسال رسالة');
      send.type = 'submit';
      msgForm.append(label, send);
      msgForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        await sendLostMessage(lostId, input, send);
      });
      messageBox.append(
        el('p', 'feat-note', 'رقم بلاغك: ' + lostId),
        msgForm,
        button('فتح كل بلاغات المفقودات', 'feat-btn feat-btn-small', () => openHub('safety'))
      );
    };

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = description.value.trim();
      if (!text) { toast('اكتب وصف الحاجة المفقودة.'); return; }
      await withBusy(submit, async () => {
        try {
          const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/lost-item', {
            method: 'POST',
            body: {
              category: category.value,
              description: text,
              item_description: text,
            },
          });
          const lostId = nestedValue(data, ['lost_item.id', 'report.id', 'item.id', 'id']);
          if (lostId) card.dataset.lostItemId = lostId;
          toast('بلاغ المفقودات اتبعت.');
          description.value = '';
          renderMessageForm(lostId);
          loadLostItems();
        } catch (error) {
          toast(friendlyError(error, 'معرفناش نبعت بلاغ المفقودات.'));
        }
      }, 'جاري إرسال البلاغ...');
    });

    section.append(form, messageBox);
    if (card.dataset.lostItemId) renderMessageForm(card.dataset.lostItemId);
    return section;
  }

  function buildSafetyTool(rideId) {
    const section = toolSection('تنبيه أمان', 'استخدمه لو حاسس بخطر أو محتاج تدخل فوري من فريق Sikka.');
    const form = el('form', 'feat-form feat-compact-form');
    const typeLabel = el('label', '', 'نوع التنبيه');
    const type = el('select');
    [['unsafe_driving', 'قيادة غير آمنة'], ['route_problem', 'مشكلة في الطريق'], ['harassment', 'مضايقة أو تهديد'], ['accident', 'حادث'], ['other', 'مشكلة أمان تانية']]
      .forEach(([value, text]) => {
        const option = el('option', '', text);
        option.value = value;
        type.appendChild(option);
      });
    typeLabel.appendChild(type);
    const noteLabel = el('label', '', 'تفاصيل قصيرة (اختياري)');
    const note = el('textarea');
    note.rows = 2;
    note.maxLength = 500;
    note.placeholder = 'اكتب اللي بيحصل باختصار';
    noteLabel.appendChild(note);
    const submit = el('button', 'feat-btn feat-btn-danger', 'إرسال تنبيه أمان الآن');
    submit.type = 'submit';
    form.append(typeLabel, noteLabel, submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!window.confirm('تبعت تنبيه أمان لفريق Sikka عن الرحلة دي؟')) return;
      await withBusy(submit, async () => {
        try {
          await api('/api/rides/' + encodeURIComponent(rideId) + '/safety-alert', {
            method: 'POST',
            body: {
              type: type.value,
              alert_type: type.value,
              message: note.value.trim() || undefined,
            },
          });
          toast('تنبيه الأمان اتبعت لفريق Sikka.');
          note.value = '';
        } catch (error) {
          toast(friendlyError(error, 'معرفناش نبعت تنبيه الأمان. لو في خطر فوري اتصل بالطوارئ.'));
        }
      }, 'جاري إرسال التنبيه...');
    });
    section.appendChild(form);
    return section;
  }

  /* ----------------------- local audio with dual consent ----------------------- */

  function audioState(rideId) {
    const key = String(rideId);
    if (!state.audio.has(key)) {
      state.audio.set(key, {
        consent: { mine: false, other: false, both: false, loaded: false },
        recorder: null,
        stream: null,
        chunks: [],
        startedAt: null,
        timer: null,
        blob: null,
        url: null,
        duration: 0,
        sessionId: null,
        stopping: false,
      });
    }
    return state.audio.get(key);
  }

  function normalizeAudioConsent(data, role) {
    const root = data && (data.consent || data.audio_consent || data.data) || data || {};
    let mine = firstValue(root, ['my_consent', 'mine', 'consented_by_me', 'current_user_consented']);
    let other = firstValue(root, ['other_consent', 'other_party_consented', 'counterparty_consented']);
    const rider = firstValue(root, ['rider_consented', 'rider_consent']);
    const driver = firstValue(root, ['driver_consented', 'driver_consent']);
    if (mine === undefined) mine = role === 'driver' ? driver : rider;
    if (other === undefined) other = role === 'driver' ? rider : driver;

    const consents = asArray(root, ['consents', 'participants', 'users']);
    if (consents.length) {
      const me = currentUserId();
      consents.forEach((entry) => {
        const consented = Boolean(firstValue(entry, ['consented', 'consent', 'accepted', 'approved']));
        const entryUser = firstValue(entry, ['user_id', 'id']);
        const entryRole = String(firstValue(entry, ['role', 'participant_role']) || '').toLowerCase();
        if ((me && String(entryUser) === me) || entryRole === role) mine = consented;
        else other = consented;
      });
    }

    const both = Boolean(
      firstValue(root, ['both_consented', 'both', 'ready', 'can_record']) ||
      (mine && other)
    );
    return { mine: Boolean(mine), other: Boolean(other), both, loaded: true };
  }

  function buildAudioTool(rideId, role) {
    const section = toolSection(
      'تسجيل صوتي للأمان',
      'التسجيل بيبدأ بس بعد موافقة الراكب والسواق، وبيفضل على جهازك فقط ومش بيترفع للسيرفر. الحد الأقصى 5 دقائق.'
    );
    section.classList.add('feat-audio-box');
    section.dataset.featAudioRide = rideId;
    section.dataset.featAudioRole = role;

    const status = el('p', 'feat-audio-status', 'جاري التحقق من موافقة الطرفين لما تفتح الأدوات...');
    const consentLabel = el('label', 'feat-consent-label');
    const consent = el('input', 'feat-audio-consent');
    consent.type = 'checkbox';
    consentLabel.append(consent, el('span', '', 'أنا موافق على التسجيل الصوتي المحلي أثناء الرحلة'));
    consent.addEventListener('change', () => submitAudioConsent(rideId, role, consent));

    const timer = el('div', 'feat-audio-timer', '00:00 / 05:00');
    const actions = el('div', 'feat-actions');
    const start = button('بدء التسجيل', 'feat-btn feat-btn-primary feat-audio-start', (event) => startAudioRecording(rideId, role, event.currentTarget));
    const stop = button('إيقاف التسجيل', 'feat-btn feat-audio-stop', () => stopAudioRecording(rideId, false));
    const download = el('a', 'feat-btn feat-audio-download', 'تنزيل التسجيل');
    download.hidden = true;
    const remove = button('حذف التسجيل', 'feat-btn feat-btn-danger feat-audio-delete', () => deleteAudioRecording(rideId));
    remove.hidden = true;
    actions.append(start, stop, download, remove);

    const player = el('audio', 'feat-audio-player');
    player.controls = true;
    player.hidden = true;
    const note = el('p', 'feat-warning feat-audio-note', 'التسجيل محلي فقط: Sikka مش هتستلم الملف الصوتي. نزّله بنفسك لو محتاجه، واحذفه من الجهاز بعد ما تخلص.');

    const refreshConsent = button('تحديث حالة موافقة الطرفين', 'feat-btn feat-btn-small feat-audio-refresh', async (event) => {
      await withBusy(event.currentTarget, () => loadAudioConsent(rideId, role), 'جاري التحقق...');
    });
    section.append(status, consentLabel, refreshConsent, timer, actions, player, note);
    updateAudioUI(rideId);
    return section;
  }

  function updateAudioUI(rideId) {
    const audio = audioState(rideId);
    const recording = Boolean(audio.recorder && audio.recorder.state === 'recording');
    const elapsed = recording && audio.startedAt
      ? Math.min(300, Math.floor((Date.now() - audio.startedAt) / 1000))
      : Math.round(audio.duration || 0);
    const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const ss = String(elapsed % 60).padStart(2, '0');

    $all('[data-feat-audio-ride="' + CSS.escape(String(rideId)) + '"]').forEach((box) => {
      const status = $('.feat-audio-status', box);
      const consent = $('.feat-audio-consent', box);
      const start = $('.feat-audio-start', box);
      const stop = $('.feat-audio-stop', box);
      const download = $('.feat-audio-download', box);
      const remove = $('.feat-audio-delete', box);
      const player = $('.feat-audio-player', box);
      const timer = $('.feat-audio-timer', box);

      if (status) {
        if (recording) status.textContent = 'التسجيل شغال دلوقتي على جهازك فقط.';
        else if (!audio.consent.loaded) status.textContent = 'افتح الأدوات للتحقق من موافقة الطرفين.';
        else if (audio.consent.both) status.textContent = 'الطرفين وافقوا، تقدر تبدأ التسجيل المحلي.';
        else if (audio.consent.mine) status.textContent = 'موافقتك مسجلة، مستنيين موافقة الطرف التاني.';
        else if (audio.consent.other) status.textContent = 'الطرف التاني وافق، لسه محتاجين موافقتك.';
        else status.textContent = 'لسه مفيش موافقة كاملة من الطرفين.';
      }
      if (consent) {
        consent.checked = audio.consent.mine;
        consent.disabled = recording;
      }
      if (start) start.disabled = recording || !audio.consent.both;
      if (stop) stop.disabled = !recording;
      if (timer) timer.textContent = mm + ':' + ss + ' / 05:00';
      if (download) {
        download.hidden = !audio.url;
        if (audio.url) {
          download.href = audio.url;
          download.download = 'sikka-ride-' + rideId + '-audio.webm';
        }
      }
      if (remove) remove.hidden = !audio.blob || recording;
      if (player) {
        player.hidden = !audio.url;
        if (audio.url && player.src !== audio.url) player.src = audio.url;
        if (!audio.url) player.removeAttribute('src');
      }
    });
  }

  async function loadAudioConsent(rideId, role) {
    const audio = audioState(rideId);
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/audio-consent');
      audio.consent = normalizeAudioConsent(data, role);
    } catch (error) {
      audio.consent.loaded = true;
      toast(friendlyError(error, 'معرفناش نتحقق من موافقة التسجيل.'));
    }
    updateAudioUI(rideId);
  }

  async function submitAudioConsent(rideId, role, checkbox) {
    const audio = audioState(rideId);
    const desired = checkbox.checked;
    checkbox.disabled = true;
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/audio-consent', {
        method: 'POST',
        body: { consented: desired, consent: desired },
      });
      const normalized = normalizeAudioConsent(data, role);
      // Some APIs return only {ok:true}; in that case preserve known other-side state.
      if (data && Object.keys(data).length > 1) audio.consent = normalized;
      else {
        audio.consent.mine = desired;
        audio.consent.both = Boolean(desired && audio.consent.other);
        audio.consent.loaded = true;
      }
      toast(desired ? 'موافقتك على التسجيل اتسجلت.' : 'سحبت موافقتك على التسجيل.');
      if (desired && !audio.consent.both) await loadAudioConsent(rideId, role);
    } catch (error) {
      checkbox.checked = audio.consent.mine;
      toast(friendlyError(error, 'معرفناش نسجل موافقة التسجيل.'));
    } finally {
      checkbox.disabled = false;
      updateAudioUI(rideId);
    }
  }

  async function startAudioRecording(rideId, role, btn) {
    const audio = audioState(rideId);
    if (!audio.consent.both) {
      toast('التسجيل محتاج موافقة الراكب والسواق الأول.');
      await loadAudioConsent(rideId, role);
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('المتصفح ده مش بيدعم التسجيل الصوتي المحلي.');
      return;
    }
    await withBusy(btn, async () => {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const session = await api('/api/rides/' + encodeURIComponent(rideId) + '/audio-session', {
          method: 'POST',
          body: { action: 'started', started_at: new Date().toISOString(), local_only: true },
        });
        audio.sessionId = nestedValue(session, ['session.id', 'audio_session.id', 'session_id', 'id']) || null;
        if (audio.url) URL.revokeObjectURL(audio.url);
        audio.blob = null;
        audio.url = null;
        audio.chunks = [];
        audio.duration = 0;
        audio.stopping = false;
        audio.stream = stream;
        audio.recorder = new MediaRecorder(stream);
        audio.startedAt = Date.now();
        audio.recorder.addEventListener('dataavailable', (event) => {
          if (event.data && event.data.size) audio.chunks.push(event.data);
        });
        audio.recorder.addEventListener('stop', () => finishAudioRecording(rideId), { once: true });
        audio.recorder.start(1000);
        audio.timer = setInterval(() => {
          updateAudioUI(rideId);
          if (Date.now() - audio.startedAt >= 300000) stopAudioRecording(rideId, true);
        }, 500);
        toast('بدأ التسجيل المحلي. الملف مش هيترفع للسيرفر.');
      } catch (error) {
        if (stream) stream.getTracks().forEach((track) => track.stop());
        audio.stream = null;
        audio.recorder = null;
        const denied = error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
        toast(denied
          ? 'لازم تسمح للمتصفح باستخدام الميكروفون عشان التسجيل يشتغل.'
          : friendlyError(error, 'معرفناش نبدأ التسجيل الصوتي.'));
      }
      updateAudioUI(rideId);
    }, 'جاري بدء التسجيل...');
    updateAudioUI(rideId);
  }

  function stopAudioRecording(rideId, reachedLimit) {
    const audio = audioState(rideId);
    if (!audio.recorder || audio.recorder.state !== 'recording' || audio.stopping) return;
    audio.stopping = true;
    audio.duration = Math.min(300, Math.max(0, (Date.now() - audio.startedAt) / 1000));
    if (reachedLimit) toast('التسجيل وقف عند حد 5 دقائق.');
    try { audio.recorder.stop(); } catch (_) { finishAudioRecording(rideId); }
  }

  async function finishAudioRecording(rideId) {
    const audio = audioState(rideId);
    if (audio.timer) clearInterval(audio.timer);
    audio.timer = null;
    if (audio.stream) audio.stream.getTracks().forEach((track) => track.stop());
    const mimeType = audio.recorder && audio.recorder.mimeType ? audio.recorder.mimeType : 'audio/webm';
    if (audio.chunks.length) {
      audio.blob = new Blob(audio.chunks, { type: mimeType });
      if (audio.url) URL.revokeObjectURL(audio.url);
      audio.url = URL.createObjectURL(audio.blob);
    }
    audio.recorder = null;
    audio.stream = null;
    audio.startedAt = null;
    audio.stopping = false;
    updateAudioUI(rideId);
    try {
      await api('/api/rides/' + encodeURIComponent(rideId) + '/audio-session', {
        method: 'POST',
        body: {
          action: 'stopped',
          session_id: audio.sessionId || undefined,
          duration_seconds: Math.round(audio.duration || 0),
          local_only: true,
        },
      });
    } catch (_) {
      toast('التسجيل محفوظ على جهازك، بس معرفناش نسجل انتهاء الجلسة عند السيرفر.');
    }
    updateAudioUI(rideId);
  }

  function deleteAudioRecording(rideId) {
    const audio = audioState(rideId);
    if (audio.recorder && audio.recorder.state === 'recording') {
      toast('وقف التسجيل الأول قبل حذفه.');
      return;
    }
    if (!window.confirm('تحذف التسجيل المحلي ده من جهازك؟')) return;
    if (audio.url) URL.revokeObjectURL(audio.url);
    audio.blob = null;
    audio.url = null;
    audio.chunks = [];
    audio.duration = 0;
    updateAudioUI(rideId);
    toast('التسجيل المحلي اتحذف.');
  }

  /* ------------------------------ account page ------------------------------ */

  const EGYPT_CITIES = [
    'القاهرة', 'الجيزة', 'الإسكندرية', 'شبرا الخيمة', 'مدينة نصر', 'مصر الجديدة',
    'حلوان', '6 أكتوبر', 'الشيخ زايد', 'العاشر من رمضان', 'بنها', 'المنصورة',
    'طنطا', 'المحلة الكبرى', 'الزقازيق', 'الإسماعيلية', 'بورسعيد', 'السويس',
    'دمياط', 'كفر الشيخ', 'دمنهور', 'شبين الكوم', 'الفيوم', 'بني سويف',
    'المنيا', 'أسيوط', 'سوهاج', 'قنا', 'الأقصر', 'أسوان', 'الغردقة',
    'شرم الشيخ', 'العريش', 'مرسى مطروح', 'العاصمة الإدارية', 'التجمع الخامس',
  ];

  const accountState = {
    user: null,
    avatar: null,
    city: null,
    driverTypes: [],
    verificationStatus: null,
    pendingEmail: '',
    pendingPhone: '',
    loading: false,
  };

  function acct(id) { return document.getElementById(id); }

  function accountInitials(name) {
    const parts = String(name || 'S').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] && parts[0][0]) || 'S') + ((parts[1] && parts[1][0]) || '');
  }

  function setAcctMsg(id, message, isError) {
    const node = acct(id);
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('is-error', Boolean(isError));
    node.hidden = !message;
  }

  function buildAccountPage() {
    const existing = acct('accountPage');
    if (existing) return existing;

    const page = el('section', 'screen feat-screen acct-screen');
    page.id = 'accountPage';
    page.setAttribute('aria-label', 'حسابي على Sikka');
    page.dir = 'rtl';
    page.innerHTML = `
      <header class="feat-hero acct-hero">
        <button class="feat-back" id="acctBack" type="button" aria-label="رجوع">→</button>
        <div class="feat-hero-text">
          <span class="feat-eyebrow">Sikka Safe Speed</span>
          <h2>حسابي</h2>
          <p>صورتك ومدينتك وبياناتك وطريقة كسبك — كلها في مكان واحد.</p>
        </div>
        <span id="acctVerifyPill"></span>
      </header>

      <div id="acctLoadState"></div>

      <section class="acct-card acct-profile-card" aria-label="الصورة الشخصية">
        <div class="acct-avatar-wrap">
          <button class="acct-avatar" id="acctAvatarBtn" type="button" aria-label="تغيير الصورة الشخصية">
            <span id="acctAvatarInitials">S</span>
            <img id="acctAvatarImg" alt="صورتك الشخصية" hidden>
          </button>
          <button class="acct-avatar-camera" id="acctCameraBtn" type="button" aria-label="التقط صورة بالكاميرا" title="الكاميرا">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.4"/></svg>
          </button>
        </div>
        <div class="acct-profile-text">
          <h3 id="acctName">عميل Sikka</h3>
          <p class="acct-meta" id="acctMeta"></p>
          <div class="acct-avatar-actions">
            <button class="feat-btn feat-btn-primary" id="acctChangePhoto" type="button">غيّر الصورة</button>
            <button class="feat-btn" id="acctGalleryBtn" type="button">من المعرض</button>
            <button class="feat-btn feat-btn-danger" id="acctDeletePhoto" type="button" hidden>حذف الصورة</button>
          </div>
        </div>
        <div class="acct-avatar-alert" id="acctAvatarAlert" role="alert" hidden>
          <strong>حط صورة واضحة — من غيرها عروضك ممكن تقل لأن السائقين مش شايفينك</strong>
          <button class="feat-btn acct-alert-btn" id="acctAlertPhoto" type="button">غيّر الصورة</button>
        </div>
        <input id="acctGalleryInput" type="file" accept="image/*" hidden>
        <input id="acctCameraInput" type="file" accept="image/*" capture="user" hidden>
      </section>

      <section class="acct-card" aria-label="طريقة الكسب">
        <h3>إزاي عايز تكسب معانا؟</h3>
        <p class="feat-note">اختار نوع المشاوير اللي تستقبلها كسواق، تقدر تفعّل الاتنين مع بعض.</p>
        <div class="acct-type-grid">
          <label class="acct-type-card">
            <input type="checkbox" id="acctTypeCity" value="city">
            <span class="acct-type-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M4 21V8l6-4v17M10 21V11l7-3v13M3 21h18"/><path d="M7 9h.01M7 13h.01M7 17h.01M14 13h.01M14 17h.01"/></svg>
            </span>
            <strong>سواق داخل المدينة</strong>
            <small>مشاوير قصيرة وسريعة جوه مدينتك</small>
          </label>
          <label class="acct-type-card">
            <input type="checkbox" id="acctTypeIntercity" value="intercity">
            <span class="acct-type-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5S9.6 5.8 12 3.5Z"/></svg>
            </span>
            <strong>سواق بين المدن</strong>
            <small>سفريات ومشاوير طويلة بين المحافظات</small>
          </label>
        </div>
        <div class="acct-activation" id="acctActivation" hidden>
          <p>عشان تستقبل مشاوير كسواق لازم تفعّل وضع السائق وتدخل بيانات العربية الأول.</p>
          <button class="feat-btn feat-btn-primary" id="acctActivateBtn" type="button">فعّل وضع السائق وبيانات العربية</button>
        </div>
        <p class="acct-msg" id="acctTypesMsg" aria-live="polite" hidden></p>
        <div class="acct-actions">
          <button class="feat-btn feat-btn-primary" id="acctSaveTypes" type="button">حفظ طريقة الكسب</button>
          <button class="feat-btn" id="acctVerifyLink" type="button">توثيق السواق</button>
          <button class="feat-btn" id="acctVehicleLink" type="button">بيانات العربية</button>
        </div>
      </section>

      <section class="acct-card" aria-label="المدينة">
        <div class="feat-row-between">
          <div>
            <h3>مدينتك الحالية</h3>
            <p class="acct-city-current" id="acctCityCurrent">لسه مخترتش مدينة</p>
          </div>
          <button class="feat-btn feat-btn-primary" id="acctChangeCity" type="button">غيّر المدينة</button>
        </div>
        <div id="acctCityPicker" hidden>
          <label class="acct-search-label">ابحث عن مدينتك
            <input id="acctCitySearch" type="search" placeholder="اكتب اسم المدينة..." autocomplete="off">
          </label>
          <div class="acct-city-grid" id="acctCityGrid"></div>
        </div>
        <p class="acct-msg" id="acctCityMsg" aria-live="polite" hidden></p>
      </section>

      <section class="acct-card" id="acctDataCard" aria-label="تعديل البيانات">
        <h3>تعديل بياناتي</h3>
        <form class="feat-form" id="acctSettingsForm">
          <label class="feat-span-2">الاسم بالكامل
            <input id="acctFullName" type="text" maxlength="80" autocomplete="name" required placeholder="اسمك زي ما هيظهر للسواقين والركاب">
          </label>
          <div class="feat-span-2 acct-vehicle" id="acctVehicleBox">
            <h4>بيانات العربية</h4>
            <div class="feat-form">
              <label>موديل العربية
                <input id="acctVehicleModel" type="text" maxlength="60" placeholder="مثال: هيونداي فيرنا">
              </label>
              <label>لون العربية
                <input id="acctVehicleColor" type="text" maxlength="60" placeholder="مثال: أبيض">
              </label>
              <label>رقم اللوحة
                <input id="acctPlateNumber" type="text" maxlength="60" placeholder="رقم اللوحة">
              </label>
            </div>
          </div>
          <p class="feat-note" id="acctVehicleHint" hidden>بيانات العربية بتظهر هنا بعد تفعيل وضع السائق.</p>
          <p class="acct-msg feat-span-2" id="acctSettingsMsg" aria-live="polite" hidden></p>
          <button class="feat-btn feat-btn-primary" type="submit">حفظ البيانات</button>
        </form>

        <div class="acct-subform">
          <h4>جهة الطوارئ</h4>
          <form class="feat-form" id="acctEmergencyForm">
            <label>اسم جهة الطوارئ
              <input id="acctEmergencyName" type="text" maxlength="80" autocomplete="off" placeholder="اسم شخص قريب منك">
            </label>
            <label>رقم موبايلها
              <input id="acctEmergencyPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="01xxxxxxxxx">
            </label>
            <p class="feat-note">دخّل الاسم والرقم مع بعض، أو سيبهم فاضيين لحذف جهة الطوارئ.</p>
            <p class="acct-msg feat-span-2" id="acctEmergencyMsg" aria-live="polite" hidden></p>
            <button class="feat-btn" type="submit">حفظ جهة الطوارئ</button>
          </form>
        </div>
      </section>

      <section class="acct-card" aria-label="تغيير الإيميل والموبايل">
        <h3>الإيميل والموبايل</h3>

        <div class="acct-subform">
          <h4>تغيير الإيميل</h4>
          <p class="feat-note">إيميلك الحالي: <bdi id="acctCurrentEmail">—</bdi></p>
          <form class="feat-form" id="acctEmailForm">
            <label class="feat-span-2">الإيميل الجديد
              <input id="acctNewEmail" type="email" autocomplete="email" placeholder="example@mail.com" dir="ltr">
            </label>
            <button class="feat-btn feat-btn-primary" type="submit" id="acctSendEmailCode">ابعت كود التأكيد</button>
          </form>
          <form class="feat-form acct-code-form" id="acctEmailCodeForm" hidden>
            <label>كود التأكيد
              <input id="acctEmailCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="الكود اللي وصلك" dir="ltr">
            </label>
            <div class="acct-code-actions">
              <button class="feat-btn feat-btn-primary" type="submit">تأكيد الإيميل</button>
              <button class="feat-btn" type="button" id="acctResendEmail">إعادة إرسال الكود</button>
            </div>
          </form>
          <p class="acct-msg" id="acctEmailMsg" aria-live="polite" hidden></p>
        </div>

        <div class="acct-subform">
          <h4>تغيير رقم الموبايل</h4>
          <p class="feat-note">رقمك الحالي: <bdi id="acctCurrentPhone">—</bdi></p>
          <form class="feat-form" id="acctPhoneForm">
            <label class="feat-span-2">رقم الموبايل الجديد
              <input id="acctNewPhone" type="tel" inputmode="tel" autocomplete="tel" placeholder="01xxxxxxxxx" dir="ltr">
            </label>
            <button class="feat-btn feat-btn-primary" type="submit" id="acctSendPhoneCode">ابعت كود التأكيد</button>
          </form>
          <form class="feat-form acct-code-form" id="acctPhoneCodeForm" hidden>
            <label>كود التأكيد
              <input id="acctPhoneCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="الكود اللي وصلك" dir="ltr">
            </label>
            <div class="acct-code-actions">
              <button class="feat-btn feat-btn-primary" type="submit">تأكيد الرقم</button>
              <button class="feat-btn" type="button" id="acctResendPhone">إعادة إرسال الكود</button>
            </div>
          </form>
          <p class="acct-msg" id="acctPhoneMsg" aria-live="polite" hidden></p>
        </div>
      </section>

      <section class="acct-card" aria-label="تغيير كلمة المرور">
        <h3>تغيير كلمة المرور</h3>
        <p class="feat-note">هنبعت كود تأكيد على إيميلك، وبعدها اختار كلمة مرور جديدة.</p>
        <form class="feat-form" id="acctPasswordCodeForm">
          <label class="feat-span-2">إيميل حسابك
            <input id="acctPasswordEmail" type="email" autocomplete="email" placeholder="example@mail.com" dir="ltr">
          </label>
          <button class="feat-btn feat-btn-primary" type="submit" id="acctSendPasswordCode">ابعت كود التأكيد</button>
        </form>
        <form class="feat-form acct-code-form" id="acctPasswordForm" hidden>
          <label class="feat-span-2">كود التأكيد
            <input id="acctPasswordCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="الكود اللي وصلك على الإيميل" dir="ltr">
          </label>
          <label>كلمة المرور الجديدة
            <span class="acct-pass-wrap">
              <input id="acctNewPassword" type="password" autocomplete="new-password" minlength="8" placeholder="8 حروف على الأقل">
              <button class="acct-eye" type="button" data-eye-for="acctNewPassword" aria-label="إظهار أو إخفاء كلمة المرور">إظهار</button>
            </span>
          </label>
          <label>تأكيد كلمة المرور
            <span class="acct-pass-wrap">
              <input id="acctConfirmPassword" type="password" autocomplete="new-password" minlength="8" placeholder="اكتبها تاني">
              <button class="acct-eye" type="button" data-eye-for="acctConfirmPassword" aria-label="إظهار أو إخفاء تأكيد كلمة المرور">إظهار</button>
            </span>
          </label>
          <div class="acct-code-actions feat-span-2">
            <button class="feat-btn feat-btn-primary" type="submit">تغيير كلمة المرور</button>
            <button class="feat-btn" type="button" id="acctResendPassword">إعادة إرسال الكود</button>
          </div>
        </form>
        <p class="acct-msg" id="acctPasswordMsg" aria-live="polite" hidden></p>
      </section>

      <button class="acct-logout" id="acctLogout" type="button">تسجيل الخروج</button>
    `;

    const app = $('.app') || document.body;
    app.appendChild(page);
    bindAccountPage(page);
    renderCityGrid('');
    return page;
  }

  function bindAccountPage(page) {
    acct('acctBack').addEventListener('click', () => goScreen('home'));

    const galleryInput = acct('acctGalleryInput');
    const cameraInput = acct('acctCameraInput');
    const openGallery = () => galleryInput.click();
    acct('acctAvatarBtn').addEventListener('click', openGallery);
    acct('acctChangePhoto').addEventListener('click', openGallery);
    acct('acctGalleryBtn').addEventListener('click', openGallery);
    acct('acctAlertPhoto').addEventListener('click', openGallery);
    acct('acctCameraBtn').addEventListener('click', () => cameraInput.click());
    galleryInput.addEventListener('change', () => handleAvatarFile(galleryInput));
    cameraInput.addEventListener('change', () => handleAvatarFile(cameraInput));
    acct('acctDeletePhoto').addEventListener('click', deleteAvatar);

    acct('acctSaveTypes').addEventListener('click', saveDriverTypes);
    acct('acctActivateBtn').addEventListener('click', () => goScreen('driverActivate'));
    acct('acctVerifyLink').addEventListener('click', () => {
      openHub('safety');
      const details = document.getElementById('featVerificationDetails');
      if (details) {
        details.open = true;
        setTimeout(() => details.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
      }
    });
    acct('acctVehicleLink').addEventListener('click', () => {
      const user = accountState.user || window.currentUser || {};
      if (user.is_driver || user.role === 'driver') {
        acct('acctVehicleBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
        acct('acctVehicleModel').focus({ preventScroll: true });
      } else {
        goScreen('driverActivate');
      }
    });

    acct('acctChangeCity').addEventListener('click', () => {
      const picker = acct('acctCityPicker');
      picker.hidden = !picker.hidden;
      if (!picker.hidden) acct('acctCitySearch').focus();
    });
    acct('acctCitySearch').addEventListener('input', (event) => renderCityGrid(event.target.value));

    acct('acctSettingsForm').addEventListener('submit', submitAccountSettings);
    acct('acctEmergencyForm').addEventListener('submit', submitEmergencyContact);
    acct('acctEmailForm').addEventListener('submit', (event) => { event.preventDefault(); sendEmailCode(event); });
    acct('acctEmailCodeForm').addEventListener('submit', confirmEmailCode);
    acct('acctResendEmail').addEventListener('click', () => sendEmailCode(null, true));
    acct('acctPhoneForm').addEventListener('submit', (event) => { event.preventDefault(); sendPhoneCode(event); });
    acct('acctPhoneCodeForm').addEventListener('submit', confirmPhoneCode);
    acct('acctResendPhone').addEventListener('click', () => sendPhoneCode(null, true));
    acct('acctPasswordCodeForm').addEventListener('submit', (event) => { event.preventDefault(); sendPasswordCode(event); });
    acct('acctPasswordForm').addEventListener('submit', submitNewPassword);
    acct('acctResendPassword').addEventListener('click', () => sendPasswordCode(null, true));

    $all('[data-eye-for]', page).forEach((eye) => {
      eye.addEventListener('click', () => {
        const input = acct(eye.dataset.eyeFor);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        eye.textContent = show ? 'إخفاء' : 'إظهار';
        input.focus();
      });
    });

    acct('acctLogout').addEventListener('click', accountLogout);
  }

  function openAccountPage() {
    buildAccountPage();
    closeDrawer();
    if (!isAuthed()) {
      toast('سجّل دخولك الأول عشان تفتح حسابك.');
      goScreen('login');
      return;
    }
    goScreen('accountPage');
    loadAccountProfile();
  }

  async function loadAccountProfile() {
    if (accountState.loading) return;
    accountState.loading = true;
    const loadBox = acct('acctLoadState');
    if (loadBox) showLoading(loadBox, 'جاري تحميل بيانات حسابك...');
    try {
      const data = await api('/api/features/profile');
      applyAccountProfile(data);
      if (loadBox) loadBox.replaceChildren();
    } catch (error) {
      // لسه نعرض اللي نعرفه من الجلسة الحالية بدل صفحة فاضية.
      applyAccountProfile({});
      if (loadBox) {
        const box = el('div', 'feat-error');
        box.append(el('p', '', friendlyError(error, 'معرفناش نحمّل بيانات حسابك دلوقتي.')));
        box.appendChild(button('حاول تاني', 'feat-btn feat-btn-small', () => loadAccountProfile()));
        loadBox.replaceChildren(box);
      }
    } finally {
      accountState.loading = false;
    }
  }

  function applyAccountProfile(data) {
    const root = (data && (data.profile || data.data)) || data || {};
    const user = root.user || (data && data.user) || window.currentUser || {};
    accountState.user = user;
    if (user && user.id !== undefined) {
      window.currentUser = Object.assign({}, window.currentUser || {}, user);
    }
    accountState.avatar = firstValue(root, ['avatar_data_url']) || user.avatar_data_url || null;
    accountState.city = firstValue(root, ['city']) || user.city || null;
    const types = root.driver_types || user.driver_types;
    accountState.driverTypes = Array.isArray(types) ? types : [];
    accountState.verificationStatus =
      firstValue(root, ['driver_verification_status']) || user.driver_verification_status || null;
    renderAccountPage();
    updateDrawerAvatar();
  }

  function renderAccountPage() {
    const user = accountState.user || window.currentUser || {};
    const name = user.full_name || 'عميل Sikka';
    acct('acctName').textContent = name;
    acct('acctAvatarInitials').textContent = accountInitials(name);

    const img = acct('acctAvatarImg');
    if (accountState.avatar) {
      img.src = accountState.avatar;
      img.hidden = false;
      acct('acctAvatarInitials').hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      acct('acctAvatarInitials').hidden = false;
    }
    acct('acctAvatarAlert').hidden = Boolean(accountState.avatar);
    acct('acctDeletePhoto').hidden = !accountState.avatar;
    acct('acctChangePhoto').textContent = accountState.avatar ? 'غيّر الصورة' : 'حط صورة';

    const meta = [
      user.role === 'driver' || user.is_driver ? 'سواق على Sikka' : 'راكب على Sikka',
      accountState.city ? 'مدينتك: ' + accountState.city : '',
      user.email || '',
      user.phone || '',
    ].filter(Boolean).join(' • ');
    acct('acctMeta').textContent = meta;

    const pillBox = acct('acctVerifyPill');
    pillBox.replaceChildren();
    if (accountState.verificationStatus) {
      pillBox.appendChild(statusPill(accountState.verificationStatus));
    }

    acct('acctTypeCity').checked = accountState.driverTypes.includes('city');
    acct('acctTypeIntercity').checked = accountState.driverTypes.includes('intercity');
    const isDriver = Boolean(user.is_driver || user.role === 'driver');
    acct('acctActivation').hidden = isDriver;

    acct('acctCityCurrent').textContent = accountState.city || 'لسه مخترتش مدينة';
    renderCityGrid(acct('acctCitySearch').value || '');

    acct('acctFullName').value = user.full_name || '';
    acct('acctVehicleBox').hidden = !isDriver;
    acct('acctVehicleHint').hidden = isDriver;
    acct('acctVehicleModel').value = user.vehicle_model || '';
    acct('acctVehicleColor').value = user.vehicle_color || '';
    acct('acctPlateNumber').value = user.plate_number || '';
    acct('acctEmergencyName').value = user.emergency_contact_name || '';
    acct('acctEmergencyPhone').value = user.emergency_contact_phone || '';

    acct('acctCurrentEmail').textContent = user.email || '—';
    acct('acctCurrentPhone').textContent = user.phone || '—';
    if (user.email && !acct('acctPasswordEmail').value) {
      acct('acctPasswordEmail').value = user.email;
    }
  }

  let drawerAvatarApplying = false;
  function updateDrawerAvatar() {
    const avatarEl = document.getElementById('drawerAvatar');
    const user = accountState.user || window.currentUser || {};
    const nameEl = document.getElementById('drawerName');
    if (nameEl && user.full_name) nameEl.textContent = user.full_name;
    if (!avatarEl) return;
    drawerAvatarApplying = true;
    try {
      if (accountState.avatar) {
        if (!avatarEl.querySelector('img')) {
          const img = el('img');
          img.src = accountState.avatar;
          img.alt = '';
          avatarEl.replaceChildren(img);
        } else {
          avatarEl.querySelector('img').src = accountState.avatar;
        }
      } else {
        avatarEl.textContent = accountInitials(user.full_name);
      }
    } finally {
      drawerAvatarApplying = false;
    }
  }

  function watchDrawerAvatar() {
    const avatarEl = document.getElementById('drawerAvatar');
    if (!avatarEl || avatarEl.dataset.acctWatched || typeof MutationObserver === 'undefined') return;
    avatarEl.dataset.acctWatched = '1';
    // refreshDrawerProfile بيرجع الأحرف الأولى كل مرة القائمة تفتح؛
    // نرجّع الصورة مكانها لو موجودة.
    new MutationObserver(() => {
      if (drawerAvatarApplying || !accountState.avatar) return;
      if (!avatarEl.querySelector('img')) updateDrawerAvatar();
    }).observe(avatarEl, { childList: true, characterData: true, subtree: true });
  }

  /* ------------------------------ avatar upload ------------------------------ */

  async function fileToAvatarDataUrl(file) {
    let source;
    let objectUrl = null;
    if (typeof createImageBitmap === 'function') {
      try { source = await createImageBitmap(file); } catch (_) { source = null; }
    }
    if (!source) {
      objectUrl = URL.createObjectURL(file);
      source = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('الصورة دي مش صالحة، جرّب صورة تانية.'));
        image.src = objectUrl;
      });
    }
    try {
      const width = source.naturalWidth || source.width;
      const height = source.naturalHeight || source.height;
      if (!width || !height) throw new Error('الصورة دي مش صالحة، جرّب صورة تانية.');
      const side = Math.min(width, height);
      const size = Math.min(512, side);
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
      let dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      if (dataUrl.length > 700000) dataUrl = canvas.toDataURL('image/jpeg', 0.65);
      if (dataUrl.length > 700000) dataUrl = canvas.toDataURL('image/jpeg', 0.5);
      return dataUrl;
    } finally {
      if (source && typeof source.close === 'function') source.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  async function handleAvatarFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type || '')) {
      toast('اختار ملف صورة بس.');
      return;
    }
    const btn = acct('acctChangePhoto');
    await withBusy(btn, async () => {
      try {
        const imageDataUrl = await fileToAvatarDataUrl(file);
        const data = await api('/api/features/profile/avatar', {
          method: 'POST',
          body: { image_data_url: imageDataUrl },
        });
        const root = (data && (data.profile || data.data)) || data || {};
        accountState.avatar =
          firstValue(root, ['avatar_data_url']) ||
          (root.user && root.user.avatar_data_url) ||
          imageDataUrl;
        if (root.user) {
          accountState.user = root.user;
          window.currentUser = Object.assign({}, window.currentUser || {}, root.user);
        }
        renderAccountPage();
        updateDrawerAvatar();
        toast('صورتك اتحدّثت، كده السائقين هيشوفوك أوضح.');
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نرفع الصورة، جرّب صورة تانية.'));
      }
    }, 'جاري رفع الصورة...');
  }

  async function deleteAvatar(event) {
    if (!window.confirm('تحذف صورتك الشخصية؟')) return;
    await withBusy(event.currentTarget, async () => {
      try {
        await api('/api/features/profile/avatar', { method: 'DELETE' });
        accountState.avatar = null;
        renderAccountPage();
        updateDrawerAvatar();
        toast('الصورة اتحذفت.');
      } catch (error) {
        toast(friendlyError(error, 'معرفناش نحذف الصورة.'));
      }
    }, 'جاري الحذف...');
  }

  /* --------------------------- driver types + city --------------------------- */

  async function saveDriverTypes(event) {
    const types = [];
    if (acct('acctTypeCity').checked) types.push('city');
    if (acct('acctTypeIntercity').checked) types.push('intercity');
    if (!types.length) {
      setAcctMsg('acctTypesMsg', 'اختار طريقة كسب واحدة على الأقل: داخل المدينة أو بين المدن.', true);
      return;
    }
    await withBusy(event.currentTarget, async () => {
      try {
        const data = await api('/api/features/profile/driver-types', {
          method: 'POST',
          body: { types },
        });
        accountState.driverTypes = types;
        if (data && data.needs_driver_activation) {
          acct('acctActivation').hidden = false;
          setAcctMsg('acctTypesMsg', 'اختيارك اتحفظ، بس لازم تفعّل وضع السائق وتدخل بيانات العربية عشان تستقبل مشاوير.', true);
          acct('acctActivation').scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          setAcctMsg('acctTypesMsg', 'اتحفظت طريقة كسبك بنجاح.', false);
          toast('اتحفظت طريقة كسبك.');
        }
      } catch (error) {
        const message = friendlyError(error, 'معرفناش نحفظ طريقة الكسب.');
        if (/تفعيل|فعّل|وضع السائق|بيانات العربية/.test(message)) {
          acct('acctActivation').hidden = false;
        }
        setAcctMsg('acctTypesMsg', message, true);
      }
    }, 'جاري الحفظ...');
  }

  function renderCityGrid(filter) {
    const grid = acct('acctCityGrid');
    if (!grid) return;
    const query = String(filter || '').trim();
    const cities = EGYPT_CITIES.filter((city) => !query || city.includes(query));
    grid.replaceChildren();
    if (!cities.length) {
      grid.appendChild(el('p', 'feat-empty', 'مفيش مدينة بالاسم ده في القائمة، جرّب كتابة تانية.'));
      return;
    }
    cities.forEach((city) => {
      const chip = button(city, 'acct-city-chip' + (city === accountState.city ? ' is-current' : ''), (event) => {
        saveCity(city, event.currentTarget);
      });
      if (city === accountState.city) chip.setAttribute('aria-current', 'true');
      grid.appendChild(chip);
    });
  }

  async function saveCity(city, chip) {
    await withBusy(chip, async () => {
      try {
        const data = await api('/api/features/profile/city', {
          method: 'POST',
          body: { city },
        });
        const root = (data && (data.profile || data.data)) || data || {};
        accountState.city = firstValue(root, ['city']) || city;
        if (root.user) {
          accountState.user = root.user;
          window.currentUser = Object.assign({}, window.currentUser || {}, root.user);
        }
        acct('acctCityCurrent').textContent = accountState.city;
        acct('acctCityPicker').hidden = true;
        renderAccountPage();
        setAcctMsg('acctCityMsg', 'مدينتك بقت ' + accountState.city + '.', false);
        toast('اتحدّثت مدينتك إلى ' + accountState.city + '.');
      } catch (error) {
        setAcctMsg('acctCityMsg', friendlyError(error, 'معرفناش نحفظ المدينة.'), true);
      }
    }, 'جاري الحفظ...');
  }

  /* ------------------------- settings + emergency ------------------------- */

  function mergeAccountUser(user) {
    if (!user) return;
    accountState.user = user;
    window.currentUser = Object.assign({}, window.currentUser || {}, user);
    if (user.avatar_data_url !== undefined) accountState.avatar = user.avatar_data_url || accountState.avatar;
    if (user.city) accountState.city = user.city;
    renderAccountPage();
    updateDrawerAvatar();
  }

  async function submitAccountSettings(event) {
    event.preventDefault();
    const name = acct('acctFullName').value.trim();
    if (!name) {
      setAcctMsg('acctSettingsMsg', 'اكتب اسمك بالكامل قبل الحفظ.', true);
      return;
    }
    const user = accountState.user || window.currentUser || {};
    const body = { full_name: name };
    if (user.is_driver || user.role === 'driver') {
      body.vehicle_model = acct('acctVehicleModel').value.trim();
      body.vehicle_color = acct('acctVehicleColor').value.trim();
      body.plate_number = acct('acctPlateNumber').value.trim();
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/account/settings', { method: 'PATCH', body });
        mergeAccountUser(data.user);
        setAcctMsg('acctSettingsMsg', 'بياناتك اتحفظت بنجاح.', false);
        toast('بياناتك اتحفظت.');
        callGlobal('refreshDrawerProfile');
        setTimeout(updateDrawerAvatar, 350);
      } catch (error) {
        setAcctMsg('acctSettingsMsg', friendlyError(error, 'معرفناش نحفظ بياناتك.'), true);
      }
    }, 'جاري الحفظ...');
  }

  async function submitEmergencyContact(event) {
    event.preventDefault();
    const name = acct('acctEmergencyName').value.trim();
    const phone = cleanPhone(acct('acctEmergencyPhone').value);
    if ((name && !phone) || (!name && phone)) {
      setAcctMsg('acctEmergencyMsg', 'دخّل اسم ورقم جهة الطوارئ مع بعض، أو سيبهم فاضيين للحذف.', true);
      return;
    }
    if (phone && !isEgyptianMobile(phone)) {
      setAcctMsg('acctEmergencyMsg', 'رقم جهة الطوارئ لازم يكون موبايل مصري صحيح من 11 رقم.', true);
      return;
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/account/emergency-contact', {
          method: 'PATCH',
          body: { name, phone },
        });
        mergeAccountUser(data.user);
        setAcctMsg('acctEmergencyMsg', name ? 'جهة الطوارئ اتحفظت.' : 'جهة الطوارئ اتحذفت.', false);
        toast(name ? 'جهة الطوارئ اتحفظت.' : 'جهة الطوارئ اتحذفت.');
      } catch (error) {
        setAcctMsg('acctEmergencyMsg', friendlyError(error, 'معرفناش نحفظ جهة الطوارئ.'), true);
      }
    }, 'جاري الحفظ...');
  }

  /* ---------------------- email / phone / password codes ---------------------- */

  function startResendCountdown(btn) {
    if (!btn) return;
    if (btn._acctTimer) clearInterval(btn._acctTimer);
    let seconds = 60;
    btn.disabled = true;
    btn.textContent = 'إعادة الإرسال بعد ' + seconds + ' ثانية';
    btn._acctTimer = setInterval(() => {
      seconds -= 1;
      if (seconds <= 0) {
        clearInterval(btn._acctTimer);
        btn._acctTimer = null;
        btn.disabled = false;
        btn.textContent = 'إعادة إرسال الكود';
      } else {
        btn.textContent = 'إعادة الإرسال بعد ' + seconds + ' ثانية';
      }
    }, 1000);
  }

  function serverMessage(data, fallback) {
    const message = data && (data.message || data.info);
    return hasArabic(message) ? message : fallback;
  }

  async function sendEmailCode(event, isResend) {
    const email = (isResend && accountState.pendingEmail
      ? accountState.pendingEmail
      : acct('acctNewEmail').value.trim().toLowerCase());
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAcctMsg('acctEmailMsg', 'اكتب إيميل جديد صحيح الأول.', true);
      return;
    }
    const btn = isResend ? acct('acctResendEmail') : acct('acctSendEmailCode');
    await withBusy(btn, async () => {
      try {
        const data = await api('/api/features/profile/change-email', {
          method: 'POST',
          body: { email },
        });
        accountState.pendingEmail = email;
        acct('acctEmailCodeForm').hidden = false;
        setAcctMsg('acctEmailMsg', serverMessage(data, 'بعتنا كود تأكيد على إيميلك الجديد، دخّله هنا عشان نكمّل التغيير.'), false);
        startResendCountdown(acct('acctResendEmail'));
        acct('acctEmailCode').focus();
      } catch (error) {
        setAcctMsg('acctEmailMsg', friendlyError(error, 'معرفناش نبعت كود تأكيد الإيميل.'), true);
      }
    }, 'جاري إرسال الكود...');
  }

  async function confirmEmailCode(event) {
    event.preventDefault();
    const code = normalizeDigits(acct('acctEmailCode').value).trim();
    if (!code) {
      setAcctMsg('acctEmailMsg', 'دخّل كود التأكيد اللي وصلك على الإيميل الجديد.', true);
      return;
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/features/profile/change-email/confirm', {
          method: 'POST',
          body: { code },
        });
        if (data.user) mergeAccountUser(data.user);
        else if (accountState.user) {
          accountState.user = Object.assign({}, accountState.user, { email: accountState.pendingEmail });
          window.currentUser = Object.assign({}, window.currentUser || {}, { email: accountState.pendingEmail });
          renderAccountPage();
        }
        accountState.pendingEmail = '';
        acct('acctNewEmail').value = '';
        acct('acctEmailCode').value = '';
        acct('acctEmailCodeForm').hidden = true;
        setAcctMsg('acctEmailMsg', serverMessage(data, 'إيميلك اتغيّر بنجاح.'), false);
        toast('إيميلك اتغيّر بنجاح.');
      } catch (error) {
        setAcctMsg('acctEmailMsg', friendlyError(error, 'الكود مش صحيح أو انتهت صلاحيته، جرّب تاني.'), true);
      }
    }, 'جاري التأكيد...');
  }

  async function sendPhoneCode(event, isResend) {
    const phone = cleanPhone(isResend && accountState.pendingPhone
      ? accountState.pendingPhone
      : acct('acctNewPhone').value);
    if (!isEgyptianMobile(phone)) {
      setAcctMsg('acctPhoneMsg', 'اكتب رقم موبايل مصري جديد صحيح من 11 رقم.', true);
      return;
    }
    const btn = isResend ? acct('acctResendPhone') : acct('acctSendPhoneCode');
    await withBusy(btn, async () => {
      try {
        const data = await api('/api/features/profile/change-phone', {
          method: 'POST',
          body: { phone },
        });
        accountState.pendingPhone = phone;
        acct('acctPhoneCodeForm').hidden = false;
        setAcctMsg('acctPhoneMsg', serverMessage(data, 'بعتنا كود تأكيد لرقمك الجديد، دخّله هنا عشان نكمّل التغيير.'), false);
        startResendCountdown(acct('acctResendPhone'));
        acct('acctPhoneCode').focus();
      } catch (error) {
        setAcctMsg('acctPhoneMsg', friendlyError(error, 'معرفناش نبعت كود تأكيد الرقم.'), true);
      }
    }, 'جاري إرسال الكود...');
  }

  async function confirmPhoneCode(event) {
    event.preventDefault();
    const code = normalizeDigits(acct('acctPhoneCode').value).trim();
    if (!code) {
      setAcctMsg('acctPhoneMsg', 'دخّل كود التأكيد اللي وصلك على رقمك الجديد.', true);
      return;
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/features/profile/change-phone/confirm', {
          method: 'POST',
          body: { code },
        });
        if (data.user) mergeAccountUser(data.user);
        else if (accountState.user) {
          accountState.user = Object.assign({}, accountState.user, { phone: accountState.pendingPhone });
          window.currentUser = Object.assign({}, window.currentUser || {}, { phone: accountState.pendingPhone });
          renderAccountPage();
        }
        accountState.pendingPhone = '';
        acct('acctNewPhone').value = '';
        acct('acctPhoneCode').value = '';
        acct('acctPhoneCodeForm').hidden = true;
        setAcctMsg('acctPhoneMsg', serverMessage(data, 'رقم موبايلك اتغيّر بنجاح.'), false);
        toast('رقم موبايلك اتغيّر بنجاح.');
      } catch (error) {
        setAcctMsg('acctPhoneMsg', friendlyError(error, 'الكود مش صحيح أو انتهت صلاحيته، جرّب تاني.'), true);
      }
    }, 'جاري التأكيد...');
  }

  async function sendPasswordCode(event, isResend) {
    const email = acct('acctPasswordEmail').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAcctMsg('acctPasswordMsg', 'اكتب إيميل حسابك صحيح الأول.', true);
      return;
    }
    const btn = isResend ? acct('acctResendPassword') : acct('acctSendPasswordCode');
    await withBusy(btn, async () => {
      try {
        const data = await api('/api/features/profile/password-code', {
          method: 'POST',
          body: { email },
        });
        acct('acctPasswordForm').hidden = false;
        setAcctMsg('acctPasswordMsg', serverMessage(data, 'بعتنا كود تأكيد على إيميلك، دخّله واختار كلمة مرور جديدة.'), false);
        startResendCountdown(acct('acctResendPassword'));
        acct('acctPasswordCode').focus();
      } catch (error) {
        setAcctMsg('acctPasswordMsg', friendlyError(error, 'معرفناش نبعت كود تغيير كلمة المرور.'), true);
      }
    }, 'جاري إرسال الكود...');
  }

  async function submitNewPassword(event) {
    event.preventDefault();
    const email = acct('acctPasswordEmail').value.trim().toLowerCase();
    const code = normalizeDigits(acct('acctPasswordCode').value).trim();
    const newPassword = acct('acctNewPassword').value;
    const confirmPassword = acct('acctConfirmPassword').value;
    if (!code) {
      setAcctMsg('acctPasswordMsg', 'دخّل كود التأكيد اللي وصلك على الإيميل.', true);
      return;
    }
    if (newPassword.length < 8) {
      setAcctMsg('acctPasswordMsg', 'كلمة المرور الجديدة لازم تكون 8 حروف على الأقل.', true);
      return;
    }
    if (newPassword !== confirmPassword) {
      setAcctMsg('acctPasswordMsg', 'تأكيد كلمة المرور مش زي الجديدة.', true);
      return;
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/features/profile/password', {
          method: 'POST',
          body: {
            email,
            code,
            new_password: newPassword,
            confirm_password: confirmPassword,
          },
        });
        acct('acctPasswordCode').value = '';
        acct('acctNewPassword').value = '';
        acct('acctConfirmPassword').value = '';
        acct('acctPasswordForm').hidden = true;
        setAcctMsg('acctPasswordMsg', serverMessage(data, 'كلمة المرور اتغيّرت بنجاح.'), false);
        toast('كلمة المرور اتغيّرت بنجاح.');
      } catch (error) {
        setAcctMsg('acctPasswordMsg', friendlyError(error, 'معرفناش نغيّر كلمة المرور، اتأكد من الكود وحاول تاني.'), true);
      }
    }, 'جاري التغيير...');
  }

  /* --------------------------- logout + drawer hook --------------------------- */

  function accountLogout() {
    if (!window.confirm('متأكد إنك عايز تسجّل خروج من حسابك؟')) return;
    accountState.avatar = null;
    accountState.user = null;
    accountState.pendingEmail = '';
    accountState.pendingPhone = '';
    if (typeof window.logout === 'function') window.logout();
    else if (typeof logout === 'function') logout();
    else {
      window.currentUser = null;
      try { localStorage.removeItem('sikka_token'); } catch (_) { /* ignore */ }
      closeDrawer();
      goScreen('welcome');
    }
  }

  let drawerProfileHooked = false;
  function hookDrawerProfile() {
    if (drawerProfileHooked) return;
    drawerProfileHooked = true;
    watchDrawerAvatar();
    document.addEventListener('click', (event) => {
      const target = event.target;
      const profileHead = target && typeof target.closest === 'function'
        ? target.closest('#drawerProfile')
        : null;
      if (!profileHead) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      openAccountPage();
    }, true);
  }

  /* ------------------------------ init / observer ------------------------------ */

  function buildAll() {
    watchDrawerAvatar();
    buildDrawerItems();
    buildHub();
    buildAccountPage();
    buildRiderPanel();
    buildDriverDemandButton();
    enhanceSikkaCards();
  }

  let buildScheduled = false;
  function scheduleBuild() {
    if (buildScheduled) return;
    buildScheduled = true;
    setTimeout(() => {
      buildScheduled = false;
      buildAll();
    }, 60);
  }

  function init() {
    hookDrawerProfile();
    buildAll();
    if (isAuthed()) refreshFeatureOptions(false);

    if (typeof MutationObserver !== 'undefined' && document.body) {
      const observer = new MutationObserver(scheduleBuild);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'data-ride-id', 'data-ride-status', 'data-ride-role', 'data-ride-pin',
          'data-driver-id', 'data-net-profit', 'data-driver-net', 'data-net-earnings',
          'data-price', 'data-commission', 'data-commission-percent',
        ],
      });
    }

    window.addEventListener('focus', () => {
      enhanceSikkaCards();
      if (isAuthed()) refreshFeatureOptions(false);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) enhanceSikkaCards();
    });
    window.addEventListener('beforeunload', () => {
      state.audio.forEach((audio) => {
        if (audio.stream) audio.stream.getTracks().forEach((track) => track.stop());
        if (audio.url) URL.revokeObjectURL(audio.url);
      });
    });

    // Login/logout and rider/driver mode switches do not emit a shared event.
    setInterval(() => {
      const user = window.currentUser || {};
      const key = [user.id || '', user.role || '', isAuthed() ? 'auth' : 'guest'].join('|');
      if (key !== state.identityKey) {
        state.identityKey = key;
        buildAll();
        if (isAuthed()) refreshFeatureOptions(true);
      }
    }, 2500);
  }

  window.enhanceSikkaCards = enhanceSikkaCards;
  window.openSikkaFeatures = openHub;
  window.openSikkaAccount = openAccountPage;
  window.refreshSikkaFeatureOptions = refreshFeatureOptions;
  window.loadSikkaDemandHeatmap = loadHeatmap;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
