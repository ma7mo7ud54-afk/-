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

  function verificationStatusPill(status) {
    const normalized = String(status || 'unverified').toLowerCase();
    const verified = normalized === 'verified';
    const pill = statusPill(normalized);
    pill.classList.add(
      'verification-status',
      verified ? 'is-verified' : 'is-unverified',
    );
    const lamp = el('span', 'verification-lamp');
    lamp.setAttribute('aria-hidden', 'true');
    const label = el('span', 'verification-status-label', statusText(normalized));
    pill.replaceChildren(lamp, label);
    pill.title = verified ? 'حالة التوثيق: موثّق' : 'حالة التوثيق: غير موثّق';
    pill.setAttribute('aria-label', pill.title);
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
    safety: ['featSafetyDetails', 'featLostDetails'],
    demand: ['featDemandDetails', 'featVerificationDetails'],
  };

  /* قاعدة كروت ملء البيانات: الكارت يفضل ظاهر لحد ما البيانات تتملّي،
     ولو مطلوب تأكيد/توثيق يفضل لحد التأكيد وبعدها يختفي. التعديل بعد
     كده من زر «تغيير البيانات» في كارت الحساب بس. */
  let verificationEditRequested = false;
  function syncVerificationCardVisibility(statusOverride) {
    const details = document.getElementById('featVerificationDetails');
    if (!details) return;
    const user = window.currentUser || {};
    const status = statusOverride || accountState.verificationStatus ||
      user.driver_verification_status;
    const confirmed = status === 'verified';
    details.hidden = user.role !== 'driver' || (confirmed && !verificationEditRequested);
    if (details.hidden) details.open = false;
  }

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
          <h2>عايز تعمل إيه؟</h2>
          <p>اختار مجموعة واحدة، وهنفتح لك اللي يخصها بس.</p>
        </div>
      </header>

      <details class="feat-details" id="featMoneyDetails" data-feature-section="money">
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

      <details class="feat-details sikka-data-card" id="featVerificationDetails" data-feature-section="verification" data-role-only="driver">
        <summary><span>توثيق السواق</span><small>بيانات وصفية فقط</small></summary>
        <div class="feat-details-body">
          <div class="feat-warning"><strong>تنبيه مهم:</strong> متبعتش صور بطاقة أو رخصة هنا. الرقم القومي الكامل (14 رقم) مطلوب من السائق وبيتحفظ في حسابه، ومش بيظهر غير للإدارة.</div>
          <div id="featVerificationStatus"></div>
          <form class="feat-form" id="featVerificationForm">
            <label>رقم رخصة القيادة
              <input id="featLicenseNumber" name="license_number" type="text" maxlength="40" autocomplete="off" placeholder="رقم الرخصة">
            </label>
            <label>تاريخ انتهاء الرخصة
              <input id="featLicenseExpiry" name="license_expiry" type="date">
            </label>
            <label>الرقم القومي الكامل (14 رقم)
              <input id="featNationalId" name="national_id" type="text" inputmode="numeric" maxlength="14" pattern="[0-9٠-٩]{14}" autocomplete="off" placeholder="الرقم القومي من البطاقة" dir="ltr">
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
    const user = window.currentUser || {};
    const isDriver = user.role === 'driver' || user.role === 'admin';
    $all('[data-driver-only]', hub).forEach((node) => { node.hidden = !isDriver; });
    syncVerificationCardVisibility();
    const demand = document.getElementById('featDemandDetails');
    if (demand) demand.hidden = !isDriver;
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
    $all('[data-open-feature]').forEach((chip) => {
      const active = chip.dataset.openFeature === group;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    $all('details.feat-details').forEach((details) => {
      details.open = ids.includes(details.id) && !details.hidden;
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
    if (group) openFeatureGroup(group, true);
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
    if (user.role === 'driver' || user.role === 'admin') jobs.push(loadVerification());
    if (force && state.heatCells.length) jobs.push(loadHeatmap());
    await Promise.allSettled(jobs);
  }

  function buildDrawerItems() {
    const nav = $('#sideDrawer .drawer-nav');
    if (!nav || nav.querySelector('[data-feature-drawer]')) return;
    const item = el('button', 'drawer-item feat-drawer-item');
    item.type = 'button';
    item.dataset.featureDrawer = 'overview';
    const iconWrap = el('span', 'drawer-icon feat-drawer-icon', '◈');
    iconWrap.setAttribute('aria-hidden', 'true');
    item.append(iconWrap, el('span', '', 'مزايا إضافية'));
    item.addEventListener('click', () => openHub('money'));
    nav.appendChild(item);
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
    if (!window.confirm('هتبعت طلب سحب ' + amount + ' جنيه إلى ' + (PROVIDER_TEXT[provider] || provider) + ' على ' + walletNumber + '. راجع الرقم كويس، أكمل؟')) return;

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
    if (status) {
      accountState.verificationStatus = status;
      if (window.currentUser) window.currentUser.driver_verification_status = status;
      if (status === 'verified' && !verificationEditRequested) {
        syncVerificationCardVisibility(status);
      }
    }
    const wrap = el('div', 'feat-stack');
    const row = el('div', 'feat-row-between');
    row.append(
      el('strong', '', 'حالة التوثيق الحالية'),
      verificationStatusPill(status || 'unverified'),
    );
    wrap.appendChild(row);
    if (!status) {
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
    const featNational = document.getElementById('featNationalId');
    if (featNational && user.has_national_id) {
      featNational.placeholder = 'محفوظ •••' + (user.national_id_last4 || '') + ' — اكتبه كامل لو عايز تغيّره';
    }
    setValue('featVerifyVehicleModel', firstValue(root, ['vehicle_model']) || user.vehicle_model);
    setValue('featVerifyVehicleColor', firstValue(root, ['vehicle_color']) || user.vehicle_color);
    setValue('featVerifyPlate', firstValue(root, ['plate_number']) || user.plate_number);
    setValue('featVerifyExperience', firstValue(root, ['years_experience', 'experience_years']));
    syncVerificationCardVisibility(status);
  }

  async function submitVerification(event) {
    event.preventDefault();
    if (!requireAuth()) return;
    const value = (id) => document.getElementById(id).value.trim();
    const nationalId = normalizeDigits(value('featNationalId')).replace(/[\s-]/g, '');
    if (nationalId && !/^[23]\d{13}$/.test(nationalId)) {
      toast('دخّل الرقم القومي الكامل (14 رقم) صح.');
      return;
    }
    if (!nationalId && !(window.currentUser || {}).has_national_id) {
      toast('الرقم القومي الكامل (14 رقم) مطلوب من السائق.');
      return;
    }
    const payload = {
      license_number: value('featLicenseNumber') || undefined,
      license_expiry: value('featLicenseExpiry') || undefined,
      national_id: nationalId || undefined,
      national_id_last4: nationalId ? nationalId.slice(-4) : undefined,
      license_last4: normalizeDigits(value('featLicenseNumber')).replace(/\D/g, '').slice(-4) || undefined,
      vehicle_model: value('featVerifyVehicleModel') || undefined,
      vehicle_color: value('featVerifyVehicleColor') || undefined,
      plate_number: value('featVerifyPlate') || undefined,
      vehicle_plate: value('featVerifyPlate') || undefined,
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
        verificationEditRequested = false;
        accountState.verificationStatus = 'pending';
        if (window.currentUser) window.currentUser.driver_verification_status = 'pending';
        toast('بيانات التوثيق اتبعتت للمراجعة، والكارت هيختفي بعد تأكيد التوثيق.');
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
          el('strong', '', (window.sikkaRidePlaceLabel(ride, 'pickup')) + ' ← ' + (window.sikkaRidePlaceLabel(ride, 'dest'))),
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
          if (!window.confirm('هتدفع حصتك من الأجرة من محفظة Sikka. أكمل؟')) return;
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
      if (typeof map.invalidateSize === 'function') {
        requestAnimationFrame(() => { try { map.invalidateSize({ animate: false }); } catch (_) { /* ignore */ } });
        setTimeout(() => { try { map.invalidateSize({ animate: false }); } catch (_) { /* ignore */ } }, 120);
      }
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
        <small id="featExtrasSummary">جدولة، محطات وتفضيلات</small>
      </summary>
      <div class="feat-rider-body">
        <div class="feat-form feat-rider-form">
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
        : 'جدولة، محطات وتفضيلات';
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
    const fare = num(document.getElementById('riderFare')?.value);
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
    if (card.dataset.enhanced === '1' && card.dataset.featSignature === signature) {
      if (ACTIVE_STATUSES.includes(status)) {
        const st = rideRt(rideId);
        st.lastSeenAt = Date.now();
        st.status = status;
        st.role = role;
        if (role === 'driver' && rt.sharing.rideId !== String(rideId)) ensureSharingLocation(rideId);
        connectRealtime();
      }
      return;
    }

    $all(':scope > .feat-card-tools, :scope > .feat-pin-banner, :scope > .feat-net-banner, ' +
      ':scope > .feat-ride-actions, :scope > .feat-chat-panel, :scope > .feat-live-panel, ' +
      ':scope > .feat-sharing-box', card)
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
    if (status === 'cancelled') cleanupRideRealtime(rideId, status);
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

    if (ACTIVE_STATUSES.includes(status)) buildRideRealtime(card, rideId, status, role);
    else if (['completed', 'cancelled'].includes(status)) cleanupRideRealtime(rideId, status);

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
    if (card.querySelector('.ride-rating-block')) return null;
    const existingText = card.textContent || '';
    if (role === 'rider' && /قيّم السواق|قيّم الكابتن|تقييمك:/.test(existingText)) return null;
    const existingRating = num(role === 'driver' ? card.dataset.riderRating : card.dataset.rating);
    const section = toolSection(role === 'driver' ? 'تقييم الراكب' : 'تقييم الكابتن');
    if (existingRating) {
      section.appendChild(el('p', 'feat-note', 'تقييمك: ' + '★'.repeat(existingRating) + '☆'.repeat(Math.max(0, 5 - existingRating))));
      if (role === 'rider' && card.dataset.ratingComment) {
        section.appendChild(el('p', 'feat-note', 'تعليقك: ' + card.dataset.ratingComment));
      }
      return section;
    }
    let selectedRating = 0;
    const stars = el('div', 'feat-stars');
    stars.setAttribute('role', 'group');
    stars.setAttribute('aria-label', role === 'driver' ? 'تقييم الراكب من 5' : 'تقييم الكابتن من 5');
    const commentInput = el('textarea', 'ride-rating-comment mobile-rating-comment');
    if (commentInput) {
      commentInput.rows = 3;
      commentInput.maxLength = 500;
      commentInput.placeholder = role === 'driver' ? 'اكتب رسالتك عن الراكب (اختياري)...' : 'اكتب رسالتك عن الكابتن (اختياري)...';
      commentInput.setAttribute('aria-label', 'تعليقك عن الكابتن');
    }
    const submit = role === 'rider'
      ? button('إرسال التقييم', 'feat-btn feat-btn-primary', async (event) => {
        if (!selectedRating) { toast('اختار عدد النجوم الأول.'); return; }
        await withBusy(event.currentTarget, async () => {
          try {
            await api('/api/rides/' + encodeURIComponent(rideId) + '/rate', {
              method: 'POST',
              body: { rating: selectedRating, comment: commentInput.value.trim() },
            });
            toast('تقييمك للكابتن اتسجل، شكرًا.');
            callGlobal('loadRides');
          } catch (error) {
            toast(friendlyError(error, 'معرفناش نسجل التقييم.'));
          }
        }, 'جاري إرسال التقييم...');
      })
      : null;
    if (submit) submit.disabled = true;
    for (let rating = 1; rating <= 5; rating += 1) {
      const star = button('★', 'feat-star', async (event) => {
        const clickedStar = event.currentTarget;
        const allStars = $all('.feat-star', stars);
        if (role === 'rider') {
          selectedRating = rating;
          allStars.forEach((item, index) => item.classList.toggle('is-selected', index < rating));
          if (submit) submit.disabled = false;
          clickedStar?.blur?.();
          return;
        }
        allStars.forEach((item) => { item.disabled = true; });
        try {
          await api('/api/rides/' + encodeURIComponent(rideId) + '/rate-rider', {
            method: 'POST', body: { rating },
          });
          allStars.forEach((item, index) => item.classList.toggle('is-selected', index < rating));
          toast('تقييمك اتسجل، شكرًا.');
          callGlobal('loadDriverRides');
        } catch (error) {
          allStars.forEach((item) => { item.disabled = false; });
          toast(friendlyError(error, 'معرفناش نسجل التقييم.'));
        }
        clickedStar?.blur?.();
      });
      star.setAttribute('aria-label', rating + ' من 5');
      stars.appendChild(star);
    }
    section.appendChild(stars);
    if (commentInput) section.append(commentInput, submit);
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
    driverRating: null,
    driverRatingsCount: 0,
    driverReviews: [],
    complaints: [],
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


  /* ---------- بيانات الراكب والسائق بتتملي من الصفحة الرئيسية ----------
     كل بيانات الحساب (شخصية + طوارئ + مدينة + صورة، وللسائق طريقة
     الكسب والعربية واللوحة وبيانات التوثيق) بتتملي هنا في الرئيسية،
     وتتحفظ وتظهر في «حسابي» تحت «بياناتي المحفوظة»، وأي تغيير بعد
     كده من زر «تغيير البيانات» في حسابي. */
  let homeProfileSignature = '';
  let homePlatePhotoDataUrl = '';
  let homeLicensePhotoDataUrl = '';
  let homeProfileLoadedFor = '';

  function homeProfileMissing(user) {
    const missing = [];
    if (!user.full_name) missing.push('الاسم');
    if (!(accountState.avatar || user.avatar_data_url)) missing.push('الصورة الشخصية');
    if (!(accountState.city || user.city)) missing.push('المدينة');
    if (!user.emergency_contact_name || !user.emergency_contact_phone) missing.push('جهة الطوارئ');
    if (user.role === 'driver') {
      if (!user.has_national_id) missing.push('الرقم القومي الكامل (14 رقم)');
      if (!(accountState.driverTypes.length || (Array.isArray(user.driver_types) && user.driver_types.length))) missing.push('طريقة الكسب');
      if (!user.vehicle_model || !user.vehicle_color || !user.plate_number) missing.push('بيانات العربية');
      if (!user.has_plate_photo) missing.push('صورة اللوحة');
      if (!user.has_driving_license_photo) missing.push('صورة رخصة القيادة');
      if (!user.vehicle_confirmed) missing.push('تأكيد بيانات العربية');
    }
    return missing;
  }

  function buildHomeProfileData(force) {
    const slot = document.getElementById('homeProfileData');
    if (!slot) return;
    if (!isAuthed()) { slot.replaceChildren(); homeProfileSignature = ''; return; }
    const user = accountState.user || window.currentUser || {};
    const isDriver = user.role === 'driver';
    const signature = [user.id, user.role, user.is_driver, user.full_name,
      accountState.city || user.city, (accountState.avatar || user.avatar_data_url) ? 'avatar' : '',
      user.emergency_contact_name, user.emergency_contact_phone,
      accountState.driverTypes.join(','), user.vehicle_model, user.vehicle_color,
      user.plate_number, user.has_plate_photo, user.has_driving_license_photo,
      user.vehicle_confirmed, user.has_national_id, user.national_id_last4,
      accountState.verificationStatus || user.driver_verification_status,
      user.cancellation_warning_count].join(':');
    if (!force && signature === homeProfileSignature && slot.children.length) return;
    // ما نعيدش بناء الفورم وهو بيكتب فيه إلا لو البيانات اتغيرت فعلًا.
    if (!force && slot.contains(document.activeElement) &&
        document.activeElement !== document.body) return;
    homeProfileSignature = signature;
    const missing = homeProfileMissing(user);
    const complete = missing.length === 0;
    if (complete) {
      /* البيانات كاملة ومؤكدة: الكارت يختفي خالص من الرئيسية،
         والتغيير من زر «تغيير البيانات» في كارت الحساب. */
      slot.replaceChildren();
      const identity = String(user.id || '') + ':' + (user.role || '');
      if (identity !== homeProfileLoadedFor) {
        homeProfileLoadedFor = identity;
        loadAccountProfile();
      }
      return;
    }
    const cityOptions = EGYPT_CITIES.map((city) =>
      `<option value="${city}"${city === (accountState.city || user.city) ? ' selected' : ''}>${city}</option>`).join('');
    const verificationStatus = accountState.verificationStatus ||
      user.driver_verification_status;
    const verificationFields = verificationStatus === 'verified' ? '' : `
            <details class="home-profile-verify">
              <summary>بيانات توثيق السائق</summary>
              <div class="feat-form">
                <label>رقم رخصة القيادة
                  <input id="homeLicenseNumber" type="text" maxlength="40" autocomplete="off" placeholder="رقم الرخصة">
                </label>
                <label>تاريخ انتهاء الرخصة
                  <input id="homeLicenseExpiry" type="date">
                </label>
                <label>سنوات الخبرة
                  <input id="homeVerifyExperience" type="number" min="0" max="70" step="1" inputmode="numeric" placeholder="مثال: 5">
                </label>
                <label class="feat-span-2">ملاحظات للمراجعة (اختياري)
                  <textarea id="homeVerifyNotes" rows="2" maxlength="500" placeholder="معلومة وصفية تساعد المراجعة، من غير صور أو أرقام مستندات كاملة"></textarea>
                </label>
                <button class="feat-btn" type="button" id="homeVerifySubmit">إرسال بيانات التوثيق</button>
              </div>
            </details>`;
    const driverFields = `
          <div class="feat-span-2 acct-vehicle">
            <h4>بيانات السائق والعربية</h4>
            <div class="feat-form">
              <label>طريقة الكسب
                <span class="home-profile-types">
                  <label><input type="checkbox" id="homeTypeCity" value="city"${accountState.driverTypes.includes('city') ? ' checked' : ''}> داخل المدينة</label>
                  <label><input type="checkbox" id="homeTypeIntercity" value="intercity"${accountState.driverTypes.includes('intercity') ? ' checked' : ''}> بين المدن</label>
                </span>
              </label>
              <label class="feat-span-2">الرقم القومي الكامل (14 رقم)
                <input id="homeNationalId" type="text" inputmode="numeric" maxlength="14" pattern="[0-9٠-٩]{14}" autocomplete="off" dir="ltr" placeholder="${user.has_national_id ? 'محفوظ •••' + (user.national_id_last4 || '') + ' — اكتبه كامل لو عايز تغيّره' : 'الرقم القومي من البطاقة'}">
                <small>مطلوب من السائق، ومن غيره بياناتك مش كاملة ومش هتقدر تقبل طلبات. بيتحفظ في حسابي ومش بيظهر غير للإدارة.</small>
              </label>
              <label>موديل العربية
                <input id="homeVehicleModel" type="text" maxlength="60" placeholder="مثال: هيونداي فيرنا">
              </label>
              <label>لون العربية
                <input id="homeVehicleColor" type="text" maxlength="60" placeholder="مثال: أبيض">
              </label>
              <label>رقم اللوحة
                <input id="homePlateNumber" type="text" maxlength="60" placeholder="مثال: أ ب ج 1234">
              </label>
              <div class="acct-plate-photo">
                <span>صورة لوحة العربية</span>
                <img id="homePlatePreview" alt="صورة لوحة العربية" width="420" height="240" decoding="async" hidden>
                <label class="feat-btn acct-plate-btn">صوّر اللوحة
                  <input id="homePlatePhotoInput" type="file" accept="image/*" capture="environment" hidden>
                </label>
                <small id="homePlateStatus">${user.has_plate_photo ? 'صورة اللوحة محفوظة في حسابك، تقدر تستبدلها لو غيّرت الرقم.' : 'لازم تصوّر اللوحة واضحة عشان بيانات عربيتك تتأكد.'}</small>
              </div>
              <div class="acct-plate-photo">
                <span>صورة رخصة القيادة (مطلوبة)</span>
                <img id="homeLicensePreview" alt="صورة رخصة القيادة" width="420" height="280" decoding="async" hidden>
                <label class="feat-btn acct-plate-btn">صوّر رخصة القيادة
                  <input id="homeLicensePhotoInput" type="file" accept="image/*" capture="environment" hidden>
                </label>
                <small id="homeLicenseStatus">${user.has_driving_license_photo ? 'صورة رخصة القيادة محفوظة في حسابك، تقدر تستبدلها من تغيير البيانات.' : 'لازم تصوّر رخصة القيادة واضحة، ومن غيرها بياناتك مش كاملة ومش هتقدر تقبل طلبات.'}</small>
              </div>
            </div>
            ${verificationFields}
          </div>`;
    slot.innerHTML = `
      <details class="home-card home-card-wide home-profile-card sikka-data-card" id="homeProfileCard" open>
        <summary>
          <span>
            <small class="home-kicker">${isDriver ? 'بيانات السائق' : 'بيانات الراكب'}</small>
            <strong>كمّل بياناتك من هنا</strong>
            <small>${'ناقص: ' + missing.join('، ') + '. املأها هنا وهتتحفظ في حسابي، والكارت هيختفي بعد اكتمالها وتأكيدها لو مطلوب تأكيد، ومش هتقدر تطلب أو تقبل طلب غير لما تكمل كل بياناتك.'}</small>
          </span>
        </summary>
        <form class="feat-form home-profile-form" id="homeProfileForm">
          <div class="feat-span-2 home-profile-photo">
            <span id="homeAvatarInitials">${accountInitials(user.full_name)}</span>
            <img id="homeAvatarImg" alt="صورتك الشخصية" width="84" height="84" decoding="async" hidden>
            <label class="feat-btn">الصورة الشخصية
              <input id="homeAvatarInput" type="file" accept="image/*" hidden>
            </label>
            <small>${accountState.avatar ? 'صورتك محفوظة في حسابك.' : 'حط صورة واضحة عشان الطرف التاني يعرفك.'}</small>
          </div>
          <label class="feat-span-2">الاسم بالكامل
            <input id="homeFullName" type="text" maxlength="80" autocomplete="name" required placeholder="اسمك زي ما هيظهر للسواقين والركاب">
          </label>
          <label>مدينتك
            <select id="homeCity">
              <option value="">اختار مدينتك</option>
              ${cityOptions}
            </select>
          </label>
          <label>اسم جهة الطوارئ
            <input id="homeEmergencyName" type="text" maxlength="80" autocomplete="off" placeholder="اسم شخص قريب منك">
          </label>
          <label>رقم موبايل جهة الطوارئ
            <input id="homeEmergencyPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="01xxxxxxxxx">
          </label>
          ${isDriver ? driverFields : ''}
          <p class="acct-msg feat-span-2" id="homeProfileMsg" aria-live="polite" hidden></p>
          <button class="feat-btn feat-btn-primary feat-span-2" type="submit" id="homeProfileSave">حفظ البيانات في حسابي</button>
        </form>
      </details>`;
    const set = (id, value) => { const node = document.getElementById(id); if (node) node.value = value || ''; };
    set('homeFullName', user.full_name);
    set('homeEmergencyName', user.emergency_contact_name);
    set('homeEmergencyPhone', user.emergency_contact_phone);
    set('homeVehicleModel', user.vehicle_model);
    set('homeVehicleColor', user.vehicle_color);
    set('homePlateNumber', user.plate_number);
    const avatarImg = document.getElementById('homeAvatarImg');
    if (avatarImg && accountState.avatar) {
      avatarImg.src = accountState.avatar;
      avatarImg.hidden = false;
      document.getElementById('homeAvatarInitials').hidden = true;
    }
    if (homePlatePhotoDataUrl) {
      const preview = document.getElementById('homePlatePreview');
      if (preview) { preview.src = homePlatePhotoDataUrl; preview.hidden = false; }
    }
    if (homeLicensePhotoDataUrl) {
      const preview = document.getElementById('homeLicensePreview');
      if (preview) { preview.src = homeLicensePhotoDataUrl; preview.hidden = false; }
    }
    document.getElementById('homeAvatarInput')?.addEventListener('change', async (event) => {
      await handleAvatarFile(event.currentTarget);
      homeProfileSignature = '';
      buildHomeProfileData(true);
    });
    document.getElementById('homePlatePhotoInput')?.addEventListener('change', async (event) => {
      const input = event.currentTarget;
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      try {
        homePlatePhotoDataUrl = await fileToPlateDataUrl(file);
        const preview = document.getElementById('homePlatePreview');
        preview.src = homePlatePhotoDataUrl;
        preview.hidden = false;
        document.getElementById('homePlateStatus').textContent = 'صورة اللوحة جاهزة، دوس حفظ البيانات.';
      } catch (error) {
        setAcctMsg('homeProfileMsg', error.message, true);
      }
    });
    document.getElementById('homeLicensePhotoInput')?.addEventListener('change', async (event) => {
      const input = event.currentTarget;
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      try {
        homeLicensePhotoDataUrl = await fileToPlateDataUrl(file);
        const preview = document.getElementById('homeLicensePreview');
        preview.src = homeLicensePhotoDataUrl;
        preview.hidden = false;
        document.getElementById('homeLicenseStatus').textContent = 'صورة رخصة القيادة جاهزة، دوس حفظ البيانات.';
      } catch (error) {
        setAcctMsg('homeProfileMsg', error.message, true);
      }
    });
    document.getElementById('homeVerifySubmit')?.addEventListener('click', submitHomeVerification);
    document.getElementById('homeProfileForm')?.addEventListener('submit', submitHomeProfileData);
    // أول مرة بس لكل حساب: هات البيانات المحفوظة عشان الفورم يتملي بيها.
    const identity = String(user.id || '') + ':' + (user.role || '');
    if (identity !== homeProfileLoadedFor) {
      homeProfileLoadedFor = identity;
      loadAccountProfile();
    }
  }

  async function submitHomeVerification(event) {
    const value = (id) => (document.getElementById(id)?.value || '').trim();
    const user = accountState.user || window.currentUser || {};
    const nationalId = normalizeDigits(value('homeNationalId')).replace(/[\s-]/g, '');
    if (nationalId && !/^[23]\d{13}$/.test(nationalId)) {
      setAcctMsg('homeProfileMsg', 'دخّل الرقم القومي الكامل (14 رقم) صح.', true);
      return;
    }
    if (!nationalId && !user.has_national_id) {
      setAcctMsg('homeProfileMsg', 'الرقم القومي الكامل (14 رقم) مطلوب من السائق.', true);
      return;
    }
    const payload = {
      license_number: value('homeLicenseNumber') || undefined,
      license_last4: normalizeDigits(value('homeLicenseNumber')).replace(/\D/g, '').slice(-4) || undefined,
      license_expiry: value('homeLicenseExpiry') || undefined,
      national_id: nationalId || undefined,
      national_id_last4: nationalId ? nationalId.slice(-4) : (user.national_id_last4 || undefined),
      vehicle_model: value('homeVehicleModel') || user.vehicle_model || undefined,
      vehicle_color: value('homeVehicleColor') || user.vehicle_color || undefined,
      plate_number: value('homePlateNumber') || user.plate_number || undefined,
      vehicle_plate: value('homePlateNumber') || user.plate_number || undefined,
      years_experience: num(value('homeVerifyExperience')) ?? undefined,
      notes: value('homeVerifyNotes') || undefined,
    };
    if (!Object.values(payload).some((item) => item !== undefined)) {
      setAcctMsg('homeProfileMsg', 'اكتب بيانات توثيق واحدة على الأقل قبل الإرسال.', true);
      return;
    }
    await withBusy(event.currentTarget, async () => {
      try {
        await api('/api/features/driver-verification', { method: 'POST', body: payload });
        accountState.verificationStatus = 'pending';
        if (window.currentUser) window.currentUser.driver_verification_status = 'pending';
        syncVerificationCardVisibility('pending');
        setAcctMsg('homeProfileMsg', 'بيانات التوثيق اتبعتت للمراجعة واتحفظت في حسابك، وكارت التوثيق هيختفي بعد تأكيده.', false);
        toast('بيانات التوثيق اتبعتت للمراجعة.');
      } catch (error) {
        setAcctMsg('homeProfileMsg', friendlyError(error, 'معرفناش نبعت بيانات التوثيق.'), true);
      }
    }, 'جاري الإرسال...');
  }

  async function submitHomeProfileData(event) {
    event.preventDefault();
    const value = (id) => (document.getElementById(id)?.value || '').trim();
    const name = value('homeFullName');
    if (!name) {
      setAcctMsg('homeProfileMsg', 'اكتب اسمك بالكامل قبل الحفظ.', true);
      return;
    }
    const emergencyName = value('homeEmergencyName');
    const emergencyPhone = cleanPhone(value('homeEmergencyPhone'));
    if ((emergencyName && !emergencyPhone) || (!emergencyName && emergencyPhone)) {
      setAcctMsg('homeProfileMsg', 'دخّل اسم ورقم جهة الطوارئ مع بعض، أو سيبهم فاضيين.', true);
      return;
    }
    if (emergencyPhone && !isEgyptianMobile(emergencyPhone)) {
      setAcctMsg('homeProfileMsg', 'رقم جهة الطوارئ لازم يكون موبايل مصري صحيح من 11 رقم.', true);
      return;
    }
    const user = accountState.user || window.currentUser || {};
    const wasDriver = user.role === 'driver';
    const vehicle = {
      vehicle_model: value('homeVehicleModel'),
      vehicle_color: value('homeVehicleColor'),
      plate_number: value('homePlateNumber'),
    };
    const nationalId = normalizeDigits(value('homeNationalId')).replace(/[\s-]/g, '');
    const wantsDriver = wasDriver;
    if (wantsDriver && !Object.values(vehicle).every(Boolean)) {
      setAcctMsg('homeProfileMsg', 'بيانات العربية مطلوبة كاملة: الموديل واللون ورقم اللوحة.', true);
      return;
    }
    if (wantsDriver && nationalId && !/^[23]\d{13}$/.test(nationalId)) {
      setAcctMsg('homeProfileMsg', 'دخّل الرقم القومي الكامل (14 رقم) صح.', true);
      return;
    }
    if (wantsDriver && !nationalId && !user.has_national_id) {
      setAcctMsg('homeProfileMsg', 'الرقم القومي الكامل (14 رقم) مطلوب من السائق، ومن غيره بياناتك مش كاملة.', true);
      return;
    }
    if (wantsDriver && !homePlatePhotoDataUrl && !user.has_plate_photo) {
      setAcctMsg('homeProfileMsg', 'صوّر لوحة العربية الأول عشان بيانات السائق تتأكد.', true);
      return;
    }
    if (wantsDriver && !homeLicensePhotoDataUrl && !user.has_driving_license_photo) {
      setAcctMsg('homeProfileMsg', 'صوّر رخصة القيادة الأول، دي مطلوبة من السائق ومن غيرها بياناتك مش كاملة.', true);
      return;
    }
    const types = [];
    if (document.getElementById('homeTypeCity')?.checked) types.push('city');
    if (document.getElementById('homeTypeIntercity')?.checked) types.push('intercity');
    if (wantsDriver && !types.length) {
      setAcctMsg('homeProfileMsg', 'اختار طريقة كسب واحدة على الأقل: داخل المدينة أو بين المدن.', true);
      return;
    }
    const submit = document.getElementById('homeProfileSave');
    await withBusy(submit, async () => {
      try {
        let current = user;
        const settingsBody = { full_name: name };
        if (wantsDriver) {
          Object.assign(settingsBody, vehicle);
          if (nationalId) settingsBody.national_id = nationalId;
          if (homePlatePhotoDataUrl) settingsBody.plate_photo_data_url = homePlatePhotoDataUrl;
          if (homeLicensePhotoDataUrl) {
            settingsBody.driving_license_photo_data_url = homeLicensePhotoDataUrl;
          }
        }
        const settings = await api('/api/account/settings', { method: 'PATCH', body: settingsBody });
        current = settings.user || current;
        if (wantsDriver && !current.vehicle_confirmed) {
          const confirmed = await api('/api/account/driver/vehicle/confirm', {
            method: 'POST',
            body: Object.assign({}, vehicle, {
              plate_photo_data_url: homePlatePhotoDataUrl || undefined,
              driving_license_photo_data_url: homeLicensePhotoDataUrl || undefined,
            }),
          });
          current = confirmed.user || current;
        }
        if (wantsDriver) {
          await api('/api/features/profile/driver-types', { method: 'POST', body: { types } });
          accountState.driverTypes = types;
        }
        const city = value('homeCity');
        if (city && city !== (accountState.city || current.city)) {
          const cityData = await api('/api/features/profile/city', { method: 'POST', body: { city } });
          const root = (cityData && (cityData.profile || cityData.data)) || cityData || {};
          accountState.city = firstValue(root, ['city']) || city;
          if (root.user) current = root.user;
        }
        if (emergencyName !== (current.emergency_contact_name || '') ||
            emergencyPhone !== (current.emergency_contact_phone || '')) {
          const emergency = await api('/api/account/emergency-contact', {
            method: 'PATCH',
            body: { name: emergencyName, phone: emergencyPhone },
          });
          current = emergency.user || current;
        }
        homePlatePhotoDataUrl = '';
        homeLicensePhotoDataUrl = '';
        mergeAccountUser(current);
        if (typeof window.refreshDriverVehicleCard === 'function') window.refreshDriverVehicleCard();
        if (typeof window.showHome === 'function') window.showHome(window.currentUser);
        homeProfileSignature = '';
        buildHomeProfileData(true);
        setAcctMsg('homeProfileMsg', 'بياناتك اتحفظت في حسابي بنجاح.', false);
        toast('بياناتك اتحفظت في حسابي.');
        callGlobal('refreshDrawerProfile');
      } catch (error) {
        setAcctMsg('homeProfileMsg', friendlyError(error, 'معرفناش نحفظ بياناتك، حاول تاني.'), true);
      }
    }, 'جاري الحفظ...');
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
          <h2 class="acct-title"><span class="acct-title-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><circle cx="12" cy="8.2" r="3.7"/><path d="M4.8 20c1.2-3.4 3.9-5 7.2-5s6 1.6 7.2 5"/></svg></span><span>حسابي</span></h2>
          <p>بياناتك المحفوظة هنا، ولو عايز تغيّر أي حاجة دوس «تغيير البيانات».</p>
        </div>
        <span id="acctVerifyPill"></span>
      </header>

      <div id="acctLoadState"></div>
      <nav class="section-chips acct-links" aria-label="وظائف حسابي">
        <button type="button" data-drawer-action="saved" data-role-only="rider">أماكن محفوظة</button>
        <button type="button" data-drawer-action="notifications"><span class="acct-link-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10.3 21a2 2 0 0 0 3.4 0"/></svg></span><span>الإشعارات</span></button>
        <button type="button" data-drawer-action="safety"><span class="acct-link-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M12 3l7 3v5c0 4.6-2.9 8-7 10-4.1-2-7-5.4-7-10V6Z"/><path d="m9 12 2 2 4-4"/></svg></span><span>الأمان</span></button>
        <button type="button" data-acct-scroll="acctComplaintsCard"><span class="acct-link-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.3 0-2.6-.3-3.7-.8L3 21l1.8-5.8A8.5 8.5 0 1 1 21 11.5Z"/><path d="M12 7.5v5M12 16h.01"/></svg></span><span>الشكاوى</span></button>
      </nav>

      <section class="acct-card sikka-data-card acct-profile-card" aria-label="الصورة الشخصية">
        <div class="acct-avatar-wrap">
          <button class="acct-avatar" id="acctAvatarBtn" type="button" aria-label="تغيير الصورة الشخصية">
            <span id="acctAvatarInitials">S</span>
            <img id="acctAvatarImg" alt="صورتك الشخصية" width="116" height="116" decoding="async" hidden>
          </button>
          <button class="feat-btn feat-btn-danger acct-delete-photo" id="acctDeletePhoto" type="button" hidden>حذف الصورة</button>
          <button class="acct-avatar-camera" id="acctCameraBtn" type="button" aria-label="التقط صورة بالكاميرا" title="الكاميرا">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.4"/></svg>
          </button>
        </div>
        <div class="acct-profile-text">
          <h3 id="acctName">عميل Sikka</h3>
          <p class="acct-meta" id="acctMeta"></p>
        </div>
        <div class="acct-avatar-alert" id="acctAvatarAlert" role="alert" hidden>
          <strong>حط صورة واضحة — من غيرها عروضك ممكن تقل لأن السائقين مش شايفينك</strong>
        </div>
        <input id="acctGalleryInput" type="file" accept="image/*" hidden>
        <input id="acctCameraInput" type="file" accept="image/*" capture="user" hidden>
      </section>

      <section class="acct-card sikka-data-card" id="acctSavedDataCard" aria-label="بياناتي المحفوظة">
        <h3>بياناتي المحفوظة</h3>
        <p class="feat-note">دي البيانات اللي مليتها من الصفحة الرئيسية ومحفوظة في حسابك. التغيير من الزر اللي تحت بس.</p>
        <dl class="acct-saved-list" id="acctSavedDataList"></dl>
        <button class="feat-btn feat-btn-primary" id="acctChangeDataBtn" type="button" aria-expanded="false">تغيير البيانات</button>
      </section>

      <section class="acct-card sikka-data-card" id="acctDriverRatingCard" aria-label="تقييمات الركاب" data-role-only="driver">
        <h3 class="acct-card-title"><img class="acct-card-icon" src="data:image/webp;base64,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" alt="" width="44" height="44" loading="lazy" decoding="async">تقييمات الركاب ليك</h3>
        <div class="acct-driver-rating-summary">
          <span class="acct-driver-rating-score" id="acctDriverRatingScore">—</span>
          <span>
            <span class="acct-driver-rating-stars" id="acctDriverRatingStars">☆☆☆☆☆</span><br>
            <small id="acctDriverRatingCount">لسه مفيش تقييمات</small>
          </span>
        </div>
        <div class="acct-driver-reviews" id="acctDriverReviews">
          <p class="feat-note">تقييمات الركاب وتعليقاتهم هتظهر هنا بعد رحلاتك المكتملة.</p>
        </div>
      </section>

      <section class="acct-card sikka-data-card" aria-label="طريقة الكسب" data-role-only="driver" data-acct-edit="1">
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
        </div>
        <p class="acct-msg" id="acctTypesMsg" aria-live="polite" hidden></p>
        <div class="acct-actions">
          <button class="feat-btn feat-btn-primary" id="acctSaveTypes" type="button">حفظ طريقة الكسب</button>
          <button class="feat-btn" id="acctVerifyLink" type="button">توثيق السواق</button>
        </div>
      </section>

      <section class="acct-card sikka-data-card" aria-label="المدينة" data-acct-edit="1">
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

      <section class="acct-card sikka-data-card" id="acctDataCard" aria-label="تعديل البيانات" data-acct-edit="1">
        <h3>تعديل بياناتي</h3>
        <form class="feat-form" id="acctSettingsForm">
          <label class="feat-span-2">الاسم بالكامل
            <input id="acctFullName" type="text" maxlength="80" autocomplete="name" required placeholder="اسمك زي ما هيظهر للسواقين والركاب">
          </label>
          <div class="feat-span-2 acct-vehicle" id="acctVehicleBox" data-role-only="driver">
            <h4>بيانات العربية</h4>
            <div class="feat-form">
              <label class="feat-span-2">الرقم القومي الكامل (14 رقم)
                <input id="acctNationalId" type="text" inputmode="numeric" maxlength="14" pattern="[0-9٠-٩]{14}" autocomplete="off" dir="ltr" placeholder="الرقم القومي من البطاقة">
                <small id="acctNationalIdHint">مطلوب من السائق، ومن غيره بياناتك مش كاملة ومش هتقدر تقبل طلبات.</small>
              </label>
              <label>موديل العربية
                <input id="acctVehicleModel" type="text" maxlength="60" placeholder="مثال: هيونداي فيرنا">
              </label>
              <label>لون العربية
                <input id="acctVehicleColor" type="text" maxlength="60" placeholder="مثال: أبيض">
              </label>
              <label>رقم اللوحة
                <input id="acctPlateNumber" type="text" maxlength="60" placeholder="رقم اللوحة">
              </label>
              <div class="acct-plate-photo">
                <span>صورة لوحة العربية</span>
                <img id="acctPlatePreview" alt="صورة لوحة العربية" width="420" height="240" decoding="async" hidden>
                <label class="feat-btn acct-plate-btn">صوّر اللوحة / غيّر صورتها
                  <input id="acctPlatePhotoInput" type="file" accept="image/*" capture="environment" hidden>
                </label>
                <small id="acctPlateStatus">بعد تأكيد بيانات العربية، أي تعديل عليها من هنا بس. لو غيّرت رقم اللوحة لازم تصوّر اللوحة الجديدة.</small>
              </div>
              <div class="acct-plate-photo">
                <span>صورة رخصة القيادة (مطلوبة)</span>
                <img id="acctLicensePreview" alt="صورة رخصة القيادة" width="420" height="280" decoding="async" hidden>
                <label class="feat-btn acct-plate-btn">صوّر / غيّر رخصة القيادة
                  <input id="acctLicensePhotoInput" type="file" accept="image/*" capture="environment" hidden>
                </label>
                <small id="acctLicenseStatus">لازم تصوّر رخصة القيادة واضحة، ومن غيرها بياناتك مش كاملة ومش هتقدر تقبل طلبات.</small>
              </div>
            </div>
          </div>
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

      <section class="acct-card sikka-data-card" aria-label="تغيير الإيميل والموبايل" data-acct-edit="1">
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

      <section class="acct-card sikka-data-card" aria-label="تغيير كلمة المرور" data-acct-edit="1">
        <h3>كلمة المرور</h3>
        <p class="feat-note">كلمة مرورك الحالية: <bdi dir="ltr">••••••••</bdi> — محفوظة مشفّرة على السيرفر ومحدش يقدر يشوفها، ولا حتى الأدمن.</p>
        <div class="acct-code-actions">
          <button class="feat-btn" type="button" id="acctShowPassword">إظهار كلمة المرور الحالية</button>
          <button class="feat-btn feat-btn-primary" type="button" id="acctChangePasswordByEmail">تغيير كلمة المرور عن طريق كود الإيميل</button>
        </div>
        <p class="feat-note">هنبعت كود تأكيد على إيميلك باسم Sikka، وبعدها اختار كلمة مرور جديدة تعرفها.</p>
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
              <button class="acct-eye" type="button" data-eye-for="acctNewPassword" aria-label="إظهار كلمة المرور" aria-pressed="false" title="إظهار كلمة المرور"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path class="eye-open" d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle class="eye-open" cx="12" cy="12" r="3"/><path class="eye-closed" d="M4 4l16 16"/></svg></button>
            </span>
          </label>
          <label>تأكيد كلمة المرور
            <span class="acct-pass-wrap">
              <input id="acctConfirmPassword" type="password" autocomplete="new-password" minlength="8" placeholder="اكتبها تاني">
              <button class="acct-eye" type="button" data-eye-for="acctConfirmPassword" aria-label="إظهار كلمة المرور" aria-pressed="false" title="إظهار كلمة المرور"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path class="eye-open" d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle class="eye-open" cx="12" cy="12" r="3"/><path class="eye-closed" d="M4 4l16 16"/></svg></button>
            </span>
          </label>
          <div class="acct-code-actions feat-span-2">
            <button class="feat-btn feat-btn-primary" type="submit">تغيير كلمة المرور</button>
            <button class="feat-btn" type="button" id="acctResendPassword">إعادة إرسال الكود</button>
          </div>
        </form>
        <p class="acct-msg" id="acctPasswordMsg" aria-live="polite" hidden></p>
      </section>

      <section class="acct-card sikka-data-card" id="acctComplaintsCard" aria-label="الشكاوى">
        <h3 class="acct-card-title"><img class="acct-card-icon" src="data:image/webp;base64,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" alt="" width="42" height="44" loading="lazy" decoding="async">الشكاوى</h3>
        <p class="feat-note">ابعت شكواك للأدمن من هنا، وتابع حالتها ورده في نفس القسم. القسم متاح للعميل والسائق.</p>
        <form class="feat-form" id="acctComplaintForm">
          <label>نوع الشكوى
            <select id="acctComplaintCategory">
              <option value="general">عام</option>
              <option value="ride">مشكلة في رحلة</option>
              <option value="payment">الدفع</option>
              <option value="account">الحساب</option>
              <option value="safety">أمان</option>
            </select>
          </label>
          <label class="feat-span-2">شكواك
            <textarea id="acctComplaintMessage" required minlength="5" maxlength="2000" rows="4" placeholder="اكتب الشكوى بالتفصيل..."></textarea>
          </label>
          <div class="acct-code-actions feat-span-2">
            <button class="feat-btn feat-btn-primary" type="submit" id="acctComplaintSubmit">إرسال الشكوى للأدمن</button>
            <button class="feat-btn" type="button" id="acctComplaintsRefresh">تحديث الحالات</button>
          </div>
        </form>
        <p class="acct-msg" id="acctComplaintMsg" aria-live="polite" hidden></p>
        <div class="acct-complaints-list" id="acctComplaintsList">
          <p class="feat-note">جاري تحميل شكاواك...</p>
        </div>
      </section>

      <button class="acct-logout logout-action" id="acctLogout" type="button"><span class="logout-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg></span><span>تسجيل الخروج</span></button>
    `;

    const app = $('.app') || document.body;
    app.appendChild(page);
    // المحتوى اللي كان تحت كارت صفحة البداية بقى هنا في حسابي.
    const about = document.getElementById('aboutSikkaSections');
    if (about && !page.contains(about)) {
      about.hidden = false;
      const logout = page.querySelector('#acctLogout');
      if (logout) page.insertBefore(about, logout);
      else page.appendChild(about);
    }
    bindAccountPage(page);
    renderCityGrid('');
    return page;
  }

  function bindAccountPage(page) {
    acct('acctBack').addEventListener('click', () => goScreen('home'));

    acct('acctChangeDataBtn').addEventListener('click', () => {
      const pageEl = acct('accountPage');
      const editing = !pageEl.classList.contains('acct-editing');
      pageEl.classList.toggle('acct-editing', editing);
      acct('acctChangeDataBtn').setAttribute('aria-expanded', String(editing));
      acct('acctChangeDataBtn').textContent = editing ? 'إخفاء تغيير البيانات' : 'تغيير البيانات';
      if (!editing) {
        verificationEditRequested = false;
        syncVerificationCardVisibility();
      }
      syncAcctEditVisibility();
      if (editing) {
        const first = pageEl.querySelector('[data-acct-edit="1"]');
        const wrapper = first && (first.closest('details.acct-simple-section') || first);
        if (wrapper) wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    syncAcctEditVisibility();
    setTimeout(syncAcctEditVisibility, 0);

    const galleryInput = acct('acctGalleryInput');
    const cameraInput = acct('acctCameraInput');
    const openGallery = () => {
      if (!acct('accountPage').classList.contains('acct-editing')) {
        toast('دوس «تغيير البيانات» الأول عشان تغيّر صورتك.');
        return;
      }
      galleryInput.click();
    };
    acct('acctAvatarBtn').addEventListener('click', openGallery);
    acct('acctCameraBtn').addEventListener('click', () => {
      if (!acct('accountPage').classList.contains('acct-editing')) {
        toast('دوس «تغيير البيانات» الأول عشان تغيّر صورتك.');
        return;
      }
      cameraInput.click();
    });
    galleryInput.addEventListener('change', () => handleAvatarFile(galleryInput));
    cameraInput.addEventListener('change', () => handleAvatarFile(cameraInput));
    acct('acctDeletePhoto').addEventListener('click', deleteAvatar);

    acct('acctSaveTypes').addEventListener('click', saveDriverTypes);
    acct('acctVerifyLink').addEventListener('click', () => {
      verificationEditRequested = true;
      openHub('safety');
      syncVerificationCardVisibility();
      const details = document.getElementById('featVerificationDetails');
      if (details && !details.hidden) {
        details.open = true;
        setTimeout(() => details.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
      }
    });
    acct('acctChangeCity').addEventListener('click', () => {
      const picker = acct('acctCityPicker');
      picker.hidden = !picker.hidden;
      if (!picker.hidden) acct('acctCitySearch').focus();
    });
    acct('acctCitySearch').addEventListener('input', (event) => renderCityGrid(event.target.value));

    acct('acctSettingsForm').addEventListener('submit', submitAccountSettings);
    acct('acctPlatePhotoInput')?.addEventListener('change', handleAcctPlatePhoto);
    acct('acctLicensePhotoInput')?.addEventListener('change', handleAcctLicensePhoto);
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
    acct('acctShowPassword').addEventListener('click', () => {
      // كلمة المرور محفوظة bcrypt hash: مستحيل إظهارها حتى بعد كود الإيميل.
      // البديل الآمن: كود إيميل باسم المنصة وتعيين كلمة مرور جديدة معروفة.
      setAcctMsg('acctPasswordMsg', 'لأمانك كلمة المرور الحالية محفوظة مشفّرة ومش بتتخزن صريحة، فمحدش يقدر يظهرها ولا حتى الأدمن. هنبعتلك كود على إيميلك باسم Sikka عشان تعيّن كلمة مرور جديدة تعرفها.', false);
      sendPasswordCode(null, false);
    });
    acct('acctChangePasswordByEmail').addEventListener('click', () => {
      acct('acctPasswordEmail').scrollIntoView({ behavior: 'smooth', block: 'center' });
      sendPasswordCode(null, false);
    });

    // عين كلمة المرور بتشتغل بـdelegation واحدة في app.js لكل الخانات.
    acct('acctComplaintForm').addEventListener('submit', submitComplaint);
    acct('acctComplaintsRefresh').addEventListener('click', () => loadComplaints(true));
    $all('[data-acct-scroll]', page).forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = acct(btn.dataset.acctScroll);
        if (!target) return;
        const wrapper = target.closest('details.acct-simple-section');
        if (wrapper) wrapper.open = true;
        (wrapper || target).scrollIntoView({ behavior: 'smooth', block: 'start' });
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
      const [profileResult, accountResult] = await Promise.allSettled([
        api('/api/features/profile'),
        api('/api/account/profile'),
      ]);
      if (profileResult.status === 'rejected' && accountResult.status === 'rejected') {
        throw profileResult.reason;
      }
      applyAccountProfile(
        profileResult.status === 'fulfilled' ? profileResult.value : {},
        accountResult.status === 'fulfilled' ? accountResult.value : {},
      );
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
      loadComplaints(false);
    }
  }

  const COMPLAINT_STATUS = { open: 'مفتوحة', in_progress: 'قيد المراجعة', resolved: 'اتحلت' };
  const COMPLAINT_CATEGORY = {
    general: 'عام', ride: 'مشكلة في رحلة', payment: 'الدفع',
    account: 'الحساب', safety: 'أمان',
  };

  function renderComplaints() {
    const list = acct('acctComplaintsList');
    if (!list) return;
    list.replaceChildren();
    if (!accountState.complaints.length) {
      list.appendChild(el('p', 'feat-note', 'مفيش شكاوى لحد دلوقتي.'));
      return;
    }
    accountState.complaints.forEach((item) => {
      const card = el('article', 'acct-complaint');
      const head = el('div', 'acct-complaint-head');
      head.append(
        el('strong', '', '#' + item.id + ' — ' + (COMPLAINT_CATEGORY[item.category] || 'شكوى')),
        el('span', 'acct-complaint-status acct-complaint-status-' + item.status,
          COMPLAINT_STATUS[item.status] || item.status),
      );
      card.appendChild(head);
      card.appendChild(el('p', '', item.message || ''));
      if (item.created_at) {
        card.appendChild(el('small', 'feat-note', formatDate(item.created_at)));
      }
      if (item.admin_reply) {
        card.appendChild(el('p', 'acct-complaint-reply', 'رد الأدمن: ' + item.admin_reply));
      }
      list.appendChild(card);
    });
  }

  async function loadComplaints(showMessage) {
    const list = acct('acctComplaintsList');
    if (!list || !isAuthed()) return;
    try {
      const data = await api('/api/account/support');
      accountState.complaints = asArray(data, ['messages', 'complaints']);
      renderComplaints();
      if (showMessage) setAcctMsg('acctComplaintMsg', 'حالات الشكاوى اتحدّثت.', false);
    } catch (error) {
      list.replaceChildren(el('p', 'feat-error',
        friendlyError(error, 'معرفناش نحمّل الشكاوى دلوقتي.')));
    }
  }

  async function submitComplaint(event) {
    event.preventDefault();
    const message = acct('acctComplaintMessage').value.trim();
    if (message.length < 5) {
      setAcctMsg('acctComplaintMsg', 'اكتب شكوى واضحة (5 حروف على الأقل).', true);
      return;
    }
    await withBusy(acct('acctComplaintSubmit'), async () => {
      try {
        const data = await api('/api/account/support', {
          method: 'POST',
          body: { category: acct('acctComplaintCategory').value, message },
        });
        acct('acctComplaintMessage').value = '';
        setAcctMsg('acctComplaintMsg',
          data.info || 'وصلت شكواك للأدمن، وحالتها هتظهر هنا.', false);
        await loadComplaints(false);
      } catch (error) {
        setAcctMsg('acctComplaintMsg',
          friendlyError(error, 'معرفناش نبعت الشكوى، حاول تاني.'), true);
      }
    }, 'جاري إرسال الشكوى...');
  }

  function applyAccountProfile(data, accountData) {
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
    const accountRoot = accountData || {};
    accountState.driverRating = num(accountRoot.rating);
    accountState.driverRatingsCount = Number(accountRoot.ratings_count || 0);
    accountState.driverReviews = Array.isArray(accountRoot.driver_reviews)
      ? accountRoot.driver_reviews : [];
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

    const meta = [
      user.role === 'driver' ? 'سواق على Sikka' : 'عميل على Sikka',
      accountState.city ? 'مدينتك: ' + accountState.city : '',
      user.email || '',
      user.phone || '',
    ].filter(Boolean).join(' • ');
    acct('acctMeta').textContent = meta;

    const pillBox = acct('acctVerifyPill');
    pillBox.replaceChildren();
    if (user.role === 'driver') {
      pillBox.appendChild(verificationStatusPill(
        accountState.verificationStatus || user.driver_verification_status || 'unverified',
      ));
    }

    acct('acctTypeCity').checked = accountState.driverTypes.includes('city');
    acct('acctTypeIntercity').checked = accountState.driverTypes.includes('intercity');
    const isDriver = user.role === 'driver';
    document.body.dataset.sikkaRole = isDriver ? 'driver' : user.role === 'admin' ? 'admin' : 'rider';
    acct('acctActivation').hidden = isDriver;

    const ratingScore = acct('acctDriverRatingScore');
    if (ratingScore) {
      const avg = accountState.driverRating;
      ratingScore.textContent = avg == null ? '—' : avg.toFixed(2);
      const full = avg == null ? 0 : Math.max(0, Math.min(5, Math.round(avg)));
      acct('acctDriverRatingStars').textContent = '★'.repeat(full) + '☆'.repeat(5 - full);
      acct('acctDriverRatingCount').textContent = accountState.driverRatingsCount
        ? 'متوسط تقييمك من ' + accountState.driverRatingsCount + ' تقييم من الركاب'
        : 'لسه مفيش تقييمات من الركاب';
      const reviewsBox = acct('acctDriverReviews');
      reviewsBox.replaceChildren();
      if (!accountState.driverReviews.length) {
        reviewsBox.appendChild(el('p', 'feat-note',
          'تقييمات الركاب وتعليقاتهم هتظهر هنا بعد رحلاتك المكتملة.'));
      } else {
        accountState.driverReviews.forEach((review) => {
          const card = el('article', 'acct-driver-review');
          const stars = Math.max(0, Math.min(5, Number(review.rating) || 0));
          card.appendChild(el('strong', '',
            '★'.repeat(stars) + '☆'.repeat(5 - stars)
            + (review.rider_name ? ' — ' + review.rider_name : '')));
          if (review.comment) card.appendChild(el('p', '', review.comment));
          if (review.created_at) {
            card.appendChild(el('small', 'feat-note', formatDate(review.created_at)));
          }
          reviewsBox.appendChild(card);
        });
      }
    }

    acct('acctCityCurrent').textContent = accountState.city || 'لسه مخترتش مدينة';
    renderCityGrid(acct('acctCitySearch').value || '');

    acct('acctFullName').value = user.full_name || '';
    acct('acctVehicleBox').hidden = !isDriver;
    acct('acctNationalId').value = '';
    acct('acctNationalId').placeholder = user.has_national_id
      ? 'محفوظ •••' + (user.national_id_last4 || '') + ' — اكتبه كامل لو عايز تغيّره'
      : 'الرقم القومي من البطاقة';
    acct('acctVehicleModel').value = user.vehicle_model || '';
    acct('acctVehicleColor').value = user.vehicle_color || '';
    acct('acctPlateNumber').value = user.plate_number || '';
    const licenseStatus = acct('acctLicenseStatus');
    if (licenseStatus && !acctLicensePhotoDataUrl) {
      licenseStatus.textContent = user.has_driving_license_photo
        ? 'صورة رخصة القيادة محفوظة في حسابك، تقدر تستبدلها من هنا.'
        : 'لازم تصوّر رخصة القيادة واضحة، ومن غيرها بياناتك مش كاملة ومش هتقدر تقبل طلبات.';
    }
    const plateStatus = acct('acctPlateStatus');
    if (plateStatus && !acctPlatePhotoDataUrl) {
      plateStatus.textContent = user.vehicle_confirmed
        ? 'بيانات سيارتك مؤكدة، وأي تعديل عليها من هنا بس. لو غيّرت رقم اللوحة لازم تصوّر اللوحة الجديدة.'
        : 'بعد تأكيد بيانات العربية، أي تعديل عليها من هنا بس. لو غيّرت رقم اللوحة لازم تصوّر اللوحة الجديدة.';
    }
    acct('acctEmergencyName').value = user.emergency_contact_name || '';
    acct('acctEmergencyPhone').value = user.emergency_contact_phone || '';

    acct('acctCurrentEmail').textContent = user.email || '—';
    acct('acctCurrentPhone').textContent = user.phone || '—';
    if (user.email && !acct('acctPasswordEmail').value) {
      acct('acctPasswordEmail').value = user.email;
    }
    renderSavedAccountData(user);
    syncAcctEditVisibility();
    syncVerificationCardVisibility();
    buildHomeProfileData(false);
  }

  function closeAccountEditing(scrollToSaved) {
    const page = acct('accountPage');
    if (!page) return;
    page.classList.remove('acct-editing');
    const btn = acct('acctChangeDataBtn');
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.textContent = 'تغيير البيانات';
    }
    verificationEditRequested = false;
    syncVerificationCardVisibility();
    syncAcctEditVisibility();
    if (scrollToSaved) {
      const saved = acct('acctSavedDataCard');
      const wrapper = saved && (saved.closest('details.acct-simple-section') || saved);
      if (wrapper) wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function syncAcctEditVisibility() {
    const page = acct('accountPage');
    if (!page) return;
    const editing = page.classList.contains('acct-editing');
    page.querySelectorAll('section.acct-card[data-acct-edit="1"]').forEach((card) => {
      const wrapper = card.closest('details.acct-simple-section') || card;
      /* الإخفاء على زر القسم بس؛ الكارت نفسه لازم يفضل ظاهرًا عشان
         لما القسم يتفتح يلاقي محتواه فعليًا مش زرًا فاضيًا. */
      card.hidden = false;
      wrapper.hidden = !editing;
    });
    const deletePhoto = acct('acctDeletePhoto');
    if (deletePhoto) deletePhoto.hidden = !editing || !accountState.avatar;
    const cameraBtn = acct('acctCameraBtn');
    if (cameraBtn) cameraBtn.hidden = !editing;
  }

  function savedDataRows(user) {
    const isDriver = user.role === 'driver';
    const typeText = accountState.driverTypes.map((type) =>
      type === 'city' ? 'داخل المدينة' : 'بين المدن').join(' + ');
    const rows = [
      ['الاسم بالكامل', user.full_name],
      ['نوع الحساب', user.role === 'driver' ? 'سائق' : user.role === 'admin' ? 'أدمن' : 'راكب'],
      ['الصورة الشخصية', accountState.avatar ? 'محفوظة' : 'لسه ما اتحطتش'],
      ['المدينة', accountState.city || user.city],
      ['الإيميل', user.email],
      ['رقم الموبايل', user.phone],
      ['جهة الطوارئ', [user.emergency_contact_name, user.emergency_contact_phone].filter(Boolean).join(' — ')],
    ];
    if (isDriver) {
      rows.push(
        ['الرقم القومي', user.has_national_id ? 'محفوظ •••' + (user.national_id_last4 || '') : 'لسه ما اتملاش'],
        ['طريقة الكسب', typeText],
        ['موديل العربية', user.vehicle_model],
        ['لون العربية', user.vehicle_color],
        ['رقم اللوحة', user.plate_number],
        ['صورة اللوحة', user.has_plate_photo ? 'محفوظة' : 'لسه ما اتصوّرتش'],
        ['صورة رخصة القيادة', user.has_driving_license_photo ? 'محفوظة' : 'لسه ما اتصوّرتش'],
        ['إنذارات الإلغاء', `${user.cancellation_warning_count || 0} من 6`],
        ['تأكيد بيانات العربية', user.vehicle_confirmed ? 'مؤكدة' : 'لسه ما اتأكدتش'],
        ['حالة التوثيق', accountState.verificationStatus || user.driver_verification_status || 'unverified', 'verification'],
      );
    }
    return rows;
  }

  function renderSavedAccountData(user) {
    const list = acct('acctSavedDataList');
    if (!list) return;
    list.replaceChildren();
    savedDataRows(user || {}).forEach(([label, value, kind]) => {
      const row = el('div', 'acct-saved-row');
      const detail = el('dd');
      if (kind === 'verification') detail.appendChild(verificationStatusPill(value));
      else detail.textContent = value || 'لسه ما اتملاش';
      row.append(el('dt', '', label), detail);
      list.appendChild(row);
    });
  }

  let drawerAvatarApplying = false;
  let acctPlatePhotoDataUrl = '';
  let acctLicensePhotoDataUrl = '';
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
          img.width = 60;
          img.height = 60;
          img.decoding = 'async';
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
    const btn = acct('acctAvatarBtn') || document.getElementById('homeProfileSave');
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
        closeAccountEditing(false);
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
          setAcctMsg('acctTypesMsg', 'اختيارك اتحفظ، بس لازم تدخل بيانات العربية عشان تستقبل مشاوير.', true);
          acct('acctActivation').scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          setAcctMsg('acctTypesMsg', 'اتحفظت طريقة كسبك بنجاح.', false);
          closeAccountEditing(true);
          toast('اتحفظت طريقة كسبك.');
        }
      } catch (error) {
        const message = friendlyError(error, 'معرفناش نحفظ طريقة الكسب.');
        if (/بيانات العربية/.test(message)) {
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
        closeAccountEditing(true);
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

  async function fileToPlateDataUrl(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('معرفناش نقرا الصورة دي، جرّب صورة تانية.'));
        img.src = url;
      });
      let scale = Math.min(1, 1280 / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
      let quality = 0.82;
      let dataUrl = '';
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
        canvas.height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        dataUrl = canvas.toDataURL('image/jpeg', quality);
        const bytes = Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);
        if (bytes <= 350 * 1024) break;
        if (quality > 0.45) quality -= 0.12; else scale *= 0.75;
      }
      return dataUrl;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function handleAcctPlatePhoto(event) {
    const input = event.currentTarget;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type || '')) {
      setAcctMsg('acctSettingsMsg', 'اختار صورة اللوحة بس.', true);
      return;
    }
    try {
      acctPlatePhotoDataUrl = await fileToPlateDataUrl(file);
      const preview = acct('acctPlatePreview');
      preview.src = acctPlatePhotoDataUrl;
      preview.hidden = false;
      acct('acctPlateStatus').textContent = 'صورة اللوحة الجديدة جاهزة، دوس حفظ البيانات.';
    } catch (error) {
      setAcctMsg('acctSettingsMsg', error.message, true);
    }
  }

  async function handleAcctLicensePhoto(event) {
    const input = event.currentTarget;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type || '')) {
      setAcctMsg('acctSettingsMsg', 'اختار صورة رخصة القيادة بس.', true);
      return;
    }
    try {
      acctLicensePhotoDataUrl = await fileToPlateDataUrl(file);
      const preview = acct('acctLicensePreview');
      preview.src = acctLicensePhotoDataUrl;
      preview.hidden = false;
      acct('acctLicenseStatus').textContent = 'صورة رخصة القيادة الجديدة جاهزة، دوس حفظ البيانات.';
    } catch (error) {
      setAcctMsg('acctSettingsMsg', error.message, true);
    }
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
    if (user.role === 'driver') {
      const nationalId = normalizeDigits(acct('acctNationalId').value).replace(/[\s-]/g, '');
      if (nationalId && !/^[23]\d{13}$/.test(nationalId)) {
        setAcctMsg('acctSettingsMsg', 'دخّل الرقم القومي الكامل (14 رقم) صح.', true);
        return;
      }
      if (!nationalId && !user.has_national_id) {
        setAcctMsg('acctSettingsMsg', 'الرقم القومي الكامل (14 رقم) مطلوب من السائق.', true);
        return;
      }
      if (nationalId) body.national_id = nationalId;
      body.vehicle_model = acct('acctVehicleModel').value.trim();
      body.vehicle_color = acct('acctVehicleColor').value.trim();
      body.plate_number = acct('acctPlateNumber').value.trim();
      if (acctPlatePhotoDataUrl) body.plate_photo_data_url = acctPlatePhotoDataUrl;
      if (!acctLicensePhotoDataUrl && !user.has_driving_license_photo) {
        setAcctMsg('acctSettingsMsg', 'صوّر رخصة القيادة الأول، دي مطلوبة من السائق.', true);
        return;
      }
      if (acctLicensePhotoDataUrl) {
        body.driving_license_photo_data_url = acctLicensePhotoDataUrl;
      }
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        const data = await api('/api/account/settings', { method: 'PATCH', body });
        acctPlatePhotoDataUrl = '';
        acctLicensePhotoDataUrl = '';
        mergeAccountUser(data.user);
        if (typeof window.refreshDriverVehicleCard === 'function') window.refreshDriverVehicleCard();
        setAcctMsg('acctSettingsMsg', 'بياناتك اتحفظت بنجاح.', false);
        closeAccountEditing(true);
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
        if (name && phone) closeAccountEditing(true);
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
        closeAccountEditing(true);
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
        closeAccountEditing(true);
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
        closeAccountEditing(true);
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

  /* ------------- realtime: ride chat, in-app call, live location -------------
   * Backend contract assumed (coordinator owns the server side):
   *   GET  /api/rides/:id/messages            -> { messages: [...] }
   *   POST /api/rides/:id/messages { body }   -> { message: {...} }
   *   POST /api/rides/:id/calls
   *   POST /api/calls/:callId/accept|reject|end
   *   POST /api/calls/:callId/signal { kind: 'offer'|'answer'|'ice', payload }
   *   GET  /api/rides/:id/call/ice-servers    -> { iceServers: [...] }
   *   POST /api/rides/:id/location { lat, lng, heading, speed }
   *   SSE events: ride_message, ride_call, ride_call_signal, ride_location
   * app.js owns its own EventSource and does not expose it, so features.js opens
   * a second connection with its own ticket. If the coordinator later forwards
   * events from app.js, set window.SIKKA_DISABLE_FEATURES_SSE = true before this
   * file loads and call window.sikkaRealtime.handleEvent(type, data) instead.
   * The Leaflet maps in app.js/rides.js are module-scoped `let`s, not on window,
   * so the rider gets a small live map inside the ride card; if a map instance
   * is exposed (window.sikkaMap / window.trackMap / window.rideMap) the car
   * marker is drawn there too. */

  const rt = {
    es: null,
    esRetry: null,
    rides: new Map(), // rideId -> per-ride chat/live state (survives card re-renders)
    sharing: { rideId: null, watchId: null, timer: null, lastSentAt: 0, lastPos: null, paused: false, error: '' },
    call: null,
    iceServers: null,
    iceHasTurn: false,
    carMarkers: new Map(), // rideId -> { map, marker } on an exposed host map
    miniMaps: new Map(), // rideId -> { map, marker, container }
    reconcileTimer: null,
  };

  function refreshAllMiniMaps() {
    rt.miniMaps.forEach((mini) => refreshMiniMapSize(mini));
  }
  window.addEventListener('resize', refreshAllMiniMaps);
  window.addEventListener('orientationchange', () => setTimeout(refreshAllMiniMaps, 250));
  window.visualViewport?.addEventListener('resize', refreshAllMiniMaps);
  window.addEventListener('sikka:drawer-toggle', refreshAllMiniMaps);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshAllMiniMaps();
  });

  const QUICK_REPLIES = {
    rider: ['أنا وصلت', 'أنا في الطريق', 'أنا واقف عند...', 'أنا نازل دلوقتي', 'استناني دقيقتين لو سمحت'],
    driver: ['أنا وصلت', 'أنا في الطريق', 'أنا واقف عند...', 'أنا قريب منك، دقيقتين وأوصل', 'تمام، أنا مستنيك'],
  };

  function rideRt(rideId) {
    const key = String(rideId);
    if (!rt.rides.has(key)) {
      rt.rides.set(key, {
        rideId: key, role: 'rider', status: '', lastSeenAt: 0,
        messages: [], loaded: false, loading: false, loadError: '',
        unread: 0, chatOpen: false, liveOpen: false, draft: '',
        live: null, // { lat, lng, heading, speed, etaMin, distanceKm, at }
      });
    }
    return rt.rides.get(key);
  }

  function maskPhones(text) {
    return normalizeDigits(text).replace(/(?:\+?20)?01[0125]\d{8}/g, '••• رقم مخفي •••');
  }

  function containsPhone(text) {
    return /(?:\+?20)?01[0125]\d{8}/.test(normalizeDigits(text).replace(/[\s()-]/g, ''));
  }

  function dispatchRt(name, detail) {
    try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch (_) { /* old engines */ }
  }

  /* ------------------------------ SSE connection ------------------------------ */

  function connectRealtime() {
    if (rt.es || rt.esConnecting || !isAuthed() || typeof EventSource === 'undefined') return;
    if (window.SIKKA_DISABLE_FEATURES_SSE) return; // coordinator forwards events instead
    rt.esConnecting = true;
    api('/api/events/ticket', { method: 'POST' }).then((data) => {
      rt.esConnecting = false;
      if (!data || !data.ticket || rt.es || !isAuthed()) return;
      const es = new EventSource('/api/events?ticket=' + encodeURIComponent(data.ticket));
      rt.es = es;
      ['ride_message', 'ride_message_read', 'ride_call', 'ride_call_signal', 'ride_location', 'ride'].forEach((type) => {
        es.addEventListener(type, (event) => {
          let payload = {};
          try { payload = JSON.parse(event.data); } catch (_) { return; }
          handleRealtimeEvent(type, payload);
        });
      });
      es.onerror = () => {
        try { es.close(); } catch (_) { /* already closed */ }
        if (rt.es === es) rt.es = null;
        clearTimeout(rt.esRetry);
        if (isAuthed()) rt.esRetry = setTimeout(connectRealtime, 5000);
      };
    }).catch(() => {
      rt.esConnecting = false;
      clearTimeout(rt.esRetry);
      if (isAuthed()) rt.esRetry = setTimeout(connectRealtime, 8000);
    });
  }

  function disconnectRealtime() {
    clearTimeout(rt.esRetry);
    if (rt.es) { try { rt.es.close(); } catch (_) { /* ignore */ } rt.es = null; }
  }

  function handleRealtimeEvent(type, data) {
    if (!data || typeof data !== 'object') return;
    const kind = type || data.type || data.event;
    if (kind === 'ride_message') onRideMessage(data);
    else if (kind === 'ride_call') onRideCallEvent(data);
    else if (kind === 'ride_call_signal') onCallSignal(data);
    else if (kind === 'ride_location') onDriverLocation(data);
    else if (kind === 'ride') {
      const rideId = data.ride_id || data.rideId || (data.ride && data.ride.id);
      const status = normalizeStatus(data.status || (data.ride && data.ride.status) || '');
      if (rideId && ['completed', 'cancelled'].includes(status)) cleanupRideRealtime(String(rideId), status);
      else if (rideId && ACTIVE_STATUSES.includes(status)) {
        const st = rideRt(String(rideId));
        st.status = status;
        st.lastSeenAt = Date.now();
        const user = window.currentUser || {};
        if (user.role === 'driver') ensureSharingLocation(String(rideId));
        else fetchLatestDriverLocation(String(rideId));
      }
    }
  }

  function cleanupRideRealtime(rideId, status) {
    const st = rt.rides.get(String(rideId));
    if (st) { st.status = status || st.status; st.chatOpen = false; st.liveOpen = false; }
    if (rt.sharing.rideId === String(rideId)) stopSharingLocation('انتهت الرحلة، وقفنا مشاركة موقعك.');
    if (rt.call && rt.call.rideId === String(rideId)) endCall('الرحلة انتهت', false);
    removeCarMarker(String(rideId));
    const mini = rt.miniMaps.get(String(rideId));
    if (mini) {
      try { mini.resizeObserver?.disconnect(); } catch (_) { /* ignore */ }
      try { mini.map.remove(); } catch (_) { /* ignore */ }
      rt.miniMaps.delete(String(rideId));
    }
  }

  // Cards disappear transiently while lists re-render; only stop sharing /
  // calling when the active card has been gone for a while, or on logout.
  function reconcileRealtime() {
    const now = Date.now();
    // غياب الكارت من الشاشة ما يوقفش التتبع: السائق ممكن يتنقل بين
    // الشاشات والمشوار شغال. التتبع بيقف بس لما المشوار يخلص/يتلغي
    // (حدث ride أو رد 409 من السيرفر) أو تسجيل الخروج.
    if (!isAuthed()) {
      if (rt.sharing.rideId) stopSharingLocation('');
      if (rt.call) endCall('', false);
      disconnectRealtime();
    } else {
      connectRealtime();
    }
  }

  /* ------------------------------ ride card actions ------------------------------ */

  function buildRideRealtime(card, rideId, status, role) {
    const st = rideRt(rideId);
    st.role = role;
    st.status = status;
    st.lastSeenAt = Date.now();
    connectRealtime();

    const bar = el('div', 'feat-ride-actions');
    bar.dataset.featActionsRide = rideId;

    const chatBtn = button('', 'feat-btn feat-ride-action feat-chat-open');
    chatBtn.append(el('span', '', '💬 محادثة الرحلة'));
    const badge = el('span', 'feat-unread-badge');
    badge.hidden = !st.unread;
    badge.textContent = st.unread > 99 ? '99+' : String(st.unread);
    badge.setAttribute('aria-label', 'رسائل غير مقروءة');
    chatBtn.appendChild(badge);
    chatBtn.setAttribute('aria-expanded', String(Boolean(st.chatOpen)));
    chatBtn.addEventListener('click', () => toggleChat(rideId));
    bar.appendChild(chatBtn);

    const callBtn = button('📞 مكالمة داخل التطبيق', 'feat-btn feat-ride-action feat-call-open', () => startCall(rideId, role));
    bar.appendChild(callBtn);

    if (role === 'rider') {
      const liveBtn = button('', 'feat-btn feat-ride-action feat-live-open');
      liveBtn.append(el('span', 'feat-live-btn-label', '🚕 موقع السواق لحظة بلحظة'));
      liveBtn.setAttribute('aria-expanded', String(Boolean(st.liveOpen)));
      liveBtn.addEventListener('click', () => toggleLivePanel(rideId));
      bar.appendChild(liveBtn);
    }

    card.appendChild(bar);
    card.appendChild(buildChatPanel(rideId, role));
    if (role === 'rider') card.appendChild(buildLivePanel(rideId));
    if (role === 'driver') {
      card.appendChild(buildSharingIndicator(rideId));
      ensureSharingLocation(rideId); // auto-send while the ride is active
    }
    updateChatBadges(rideId);
    if (st.live) renderLivePanels(rideId);
  }

  function toggleChat(rideId) {
    const st = rideRt(rideId);
    st.chatOpen = !st.chatOpen;
    $all('[data-feat-chat-ride="' + CSS.escape(String(rideId)) + '"]').forEach((panel) => {
      panel.hidden = !st.chatOpen;
    });
    $all('[data-feat-actions-ride="' + CSS.escape(String(rideId)) + '"] .feat-chat-open')
      .forEach((btn) => btn.setAttribute('aria-expanded', String(st.chatOpen)));
    if (st.chatOpen) {
      markChatRead(rideId);
      if (!st.loaded && !st.loading) loadMessages(rideId);
      else renderChatPanels(rideId);
      const input = $('.feat-chat-input', $('[data-feat-chat-ride="' + CSS.escape(String(rideId)) + '"]'));
      if (input) setTimeout(() => input.focus({ preventScroll: true }), 60);
    }
  }

  async function fetchLatestDriverLocation(rideId) {
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/location');
      if (data && data.driver) onDriverLocation(data);
      else if (data && data.status) {
        const st = rideRt(rideId);
        st.status = normalizeStatus(data.status);
        renderLivePanels(rideId);
      }
    } catch (_) { /* SSE والتحديث الدوري هيكملوا */ }
  }

  function toggleLivePanel(rideId) {
    const st = rideRt(rideId);
    st.liveOpen = !st.liveOpen;
    $all('[data-feat-live-ride="' + CSS.escape(String(rideId)) + '"]').forEach((panel) => {
      panel.hidden = !st.liveOpen;
    });
    if (st.liveOpen) {
      renderLivePanels(rideId);
      fetchLatestDriverLocation(rideId);
      clearInterval(st.livePollTimer);
      st.livePollTimer = setInterval(() => {
        if (!st.liveOpen) { clearInterval(st.livePollTimer); return; }
        fetchLatestDriverLocation(rideId);
      }, 5000);
    } else {
      clearInterval(st.livePollTimer);
    }
  }

  /* --------------------------------- chat --------------------------------- */

  function buildChatPanel(rideId, role) {
    const st = rideRt(rideId);
    const panel = el('section', 'feat-chat-panel');
    panel.dataset.featChatRide = rideId;
    panel.hidden = !st.chatOpen;
    panel.setAttribute('aria-label', 'محادثة الرحلة');

    const head = el('div', 'feat-chat-head');
    head.append(
      el('strong', '', role === 'driver' ? 'محادثة مع الراكب' : 'محادثة مع السواق'),
      el('small', '', 'من غير أرقام موبايل — الرسائل جوه Sikka بس')
    );
    panel.appendChild(head);

    const list = el('div', 'feat-chat-messages');
    list.setAttribute('aria-live', 'polite');
    panel.appendChild(list);

    const errorBox = el('div', 'feat-chat-error');
    errorBox.hidden = true;
    panel.appendChild(errorBox);

    const chips = el('div', 'feat-chat-chips');
    (QUICK_REPLIES[role] || QUICK_REPLIES.rider).forEach((text) => {
      chips.appendChild(button(text, 'feat-chat-chip', () => {
        const input = $('.feat-chat-input', panel);
        if (!input) return;
        input.value = text; // editable before sending, never auto-sent
        st.draft = text;
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) { /* ignore */ }
      }));
    });
    panel.appendChild(chips);

    const form = el('form', 'feat-chat-form');
    const input = el('input', 'feat-chat-input');
    input.type = 'text';
    input.maxLength = 500;
    input.placeholder = 'اكتب رسالتك هنا...';
    input.value = st.draft || '';
    input.setAttribute('aria-label', 'رسالتك');
    input.addEventListener('input', () => { st.draft = input.value; });
    const send = el('button', 'feat-btn feat-btn-primary feat-chat-send', 'إرسال');
    send.type = 'submit';
    form.append(input, send);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      sendChatMessage(rideId, input, send);
    });
    panel.appendChild(form);

    renderChatPanel(panel, rideId);
    return panel;
  }

  function normalizeMessage(raw, rideId, myRole) {
    if (!raw || typeof raw !== 'object') return null;
    const body = firstValue(raw, ['body', 'text', 'message', 'content']);
    if (body === undefined) return null;
    const senderId = firstValue(raw, ['sender_id', 'senderId', 'user_id', 'from_id']);
    const senderRole = String(firstValue(raw, ['sender_role', 'senderRole', 'role', 'from_role']) || '').toLowerCase();
    const me = currentUserId();
    let mine = false;
    if (senderId !== undefined && me) mine = String(senderId) === me;
    else if (senderRole) mine = senderRole === myRole || (myRole === 'rider' && senderRole === 'passenger');
    return {
      id: firstValue(raw, ['id', 'message_id']) !== undefined ? String(firstValue(raw, ['id', 'message_id'])) : null,
      rideId: String(firstValue(raw, ['ride_id', 'rideId']) || rideId),
      body: String(body),
      mine,
      createdAt: firstValue(raw, ['created_at', 'createdAt', 'sent_at']) || null,
      status: 'sent',
    };
  }

  function mergeMessages(rideId, incoming) {
    const st = rideRt(rideId);
    const byId = new Map(st.messages.filter((m) => m.id).map((m) => [m.id, m]));
    incoming.forEach((msg) => {
      if (!msg) return;
      if (msg.id && byId.has(msg.id)) {
        Object.assign(byId.get(msg.id), msg, { status: 'sent' });
      } else {
        // Drop a matching optimistic copy once the server echo arrives.
        const optimistic = st.messages.findIndex((m) => !m.id && m.mine === msg.mine && m.body === msg.body);
        if (optimistic >= 0 && msg.id) st.messages.splice(optimistic, 1);
        st.messages.push(msg);
        if (msg.id) byId.set(msg.id, msg);
      }
    });
    st.messages.sort((a, b) => {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (ta !== tb) return ta - tb;
      return String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
    });
  }

  function lastReadId(rideId) {
    try { return localStorage.getItem('sikka_chat_read:' + rideId); } catch (_) { return null; }
  }

  function markChatRead(rideId) {
    const st = rideRt(rideId);
    st.unread = 0;
    const ids = st.messages.filter((m) => m.id).map((m) => m.id);
    const upToId = ids.length ? ids[ids.length - 1] : null;
    if (upToId) {
      try { localStorage.setItem('sikka_chat_read:' + rideId, upToId); } catch (_) { /* ignore */ }
    }
    updateChatBadges(rideId);
    // إيصال قراءة حقيقي على السيرفر، مع منع تكرار نفس الطلب عند إعادة الرسم.
    if (isAuthed() && st.readReceiptSentFor !== upToId) {
      st.readReceiptSentFor = upToId;
      api('/api/rides/' + encodeURIComponent(rideId) + '/messages/read', {
        method: 'POST',
        body: upToId ? { up_to_id: Number(upToId) } : {},
      }).catch(() => { st.readReceiptSentFor = null; });
    }
  }

  function recomputeUnread(rideId) {
    const st = rideRt(rideId);
    if (st.chatOpen) { markChatRead(rideId); return; }
    const read = lastReadId(rideId);
    if (!read) { st.unread = st.messages.filter((m) => !m.mine).length; }
    else {
      const idx = st.messages.findIndex((m) => m.id === read);
      st.unread = idx >= 0
        ? st.messages.slice(idx + 1).filter((m) => !m.mine).length
        : st.messages.filter((m) => !m.mine).length;
    }
    updateChatBadges(rideId);
  }

  function updateChatBadges(rideId) {
    const st = rideRt(rideId);
    $all('[data-feat-actions-ride="' + CSS.escape(String(rideId)) + '"] .feat-unread-badge')
      .forEach((badge) => {
        badge.hidden = !st.unread;
        badge.textContent = st.unread > 99 ? '99+' : String(st.unread);
      });
  }

  async function loadMessages(rideId) {
    const st = rideRt(rideId);
    if (st.loading) return;
    st.loading = true;
    st.loadError = '';
    renderChatPanels(rideId);
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/messages');
      const raw = asArray(data, ['messages', 'items', 'chat']);
      mergeMessages(rideId, raw.map((m) => normalizeMessage(m, rideId, st.role)));
      st.loaded = true;
      recomputeUnread(rideId);
    } catch (error) {
      st.loadError = friendlyError(error, 'معرفناش نحمّل رسائل الرحلة. المحادثة ممكن تكون لسه مش مفعّلة على السيرفر.');
    } finally {
      st.loading = false;
      renderChatPanels(rideId);
    }
  }

  async function sendChatMessage(rideId, input, sendBtn) {
    const st = rideRt(rideId);
    const text = (input ? input.value : st.draft || '').trim();
    if (!text) return;
    if (containsPhone(text)) {
      toast('لأمانك، المحادثة هنا من غير أرقام موبايل. اكتب رسالتك من غير الرقم.');
      return;
    }
    const optimistic = {
      id: null, rideId: String(rideId), body: text, mine: true,
      createdAt: new Date().toISOString(), status: 'sending',
    };
    st.messages.push(optimistic);
    st.draft = '';
    if (input) input.value = '';
    renderChatPanels(rideId);
    await deliverChatMessage(rideId, optimistic, sendBtn);
  }

  async function deliverChatMessage(rideId, message, sendBtn) {
    const st = rideRt(rideId);
    message.status = 'sending';
    renderChatPanels(rideId);
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId) + '/messages', {
        method: 'POST',
        body: { body: message.body, text: message.body, message: message.body },
      });
      const saved = normalizeMessage(data && (data.message || data.data || data), rideId, st.role);
      if (saved && saved.id) {
        message.id = saved.id;
        message.createdAt = saved.createdAt || message.createdAt;
      }
      message.status = 'sent';
      st.loaded = true;
      st.loadError = '';
    } catch (error) {
      message.status = 'failed';
      st.loadError = friendlyError(error, 'الرسالة ما اتبعتتش. اتأكد من النت ودوس «حاول تاني» على الرسالة.');
    }
    renderChatPanels(rideId);
    if (sendBtn && sendBtn.isConnected) sendBtn.disabled = false;
  }

  function onRideMessage(data) {
    const raw = data.message && typeof data.message === 'object' ? data.message : data;
    const rideId = String(firstValue(raw, ['ride_id', 'rideId']) || firstValue(data, ['ride_id', 'rideId']) || '');
    if (!rideId) return;
    const st = rideRt(rideId);
    const msg = normalizeMessage(raw, rideId, st.role);
    if (!msg) return;
    const isNew = !msg.id || !st.messages.some((m) => m.id === msg.id);
    mergeMessages(rideId, [msg]);
    st.loaded = true;
    if (isNew && !msg.mine) {
      // رسالة الشات إشعار منصة: نفس صوت الإشعارات الجديد (والتكرار
      // مع Push/SSE بيتمنع بمهلة الـ3 ثواني جوه دالة الصوت).
      if (typeof window.playSikkaNotificationSound === 'function') window.playSikkaNotificationSound();
      if (st.chatOpen) markChatRead(rideId);
      else {
        st.unread += 1;
        updateChatBadges(rideId);
        toast('💬 رسالة جديدة في رحلتك');
      }
    }
    renderChatPanels(rideId);
    dispatchRt('sikka:ride-message', { rideId, message: msg });
  }

  function renderChatPanels(rideId) {
    $all('[data-feat-chat-ride="' + CSS.escape(String(rideId)) + '"]')
      .forEach((panel) => renderChatPanel(panel, rideId));
  }

  function renderChatPanel(panel, rideId) {
    const st = rideRt(rideId);
    const list = $('.feat-chat-messages', panel);
    const errorBox = $('.feat-chat-error', panel);
    if (!list) return;

    list.replaceChildren();
    if (st.loading && !st.messages.length) {
      list.appendChild(el('p', 'feat-chat-empty', 'جاري تحميل الرسائل...'));
    } else if (!st.messages.length) {
      list.appendChild(el('p', 'feat-chat-empty',
        st.loadError ? 'لسه مفيش رسائل معروضة.' : 'لسه مفيش رسائل. ابدأ برسالة سريعة من تحت 👇'));
    }
    st.messages.forEach((msg) => {
      const bubble = el('div', 'feat-chat-bubble ' + (msg.mine ? 'is-mine' : 'is-theirs'));
      bubble.appendChild(el('p', 'feat-chat-text', maskPhones(msg.body)));
      const meta = el('small', 'feat-chat-meta');
      const time = msg.createdAt
        ? new Date(msg.createdAt).toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' })
        : '';
      meta.textContent = [msg.mine ? 'أنت' : (st.role === 'driver' ? 'الراكب' : 'السواق'), time,
        msg.status === 'sending' ? 'بيتبعت...' : msg.status === 'failed' ? 'ما اتبعتتش' : '']
        .filter(Boolean).join(' • ');
      bubble.appendChild(meta);
      if (msg.status === 'failed') {
        bubble.appendChild(button('حاول تاني', 'feat-btn feat-btn-small feat-chat-retry',
          () => deliverChatMessage(rideId, msg, null)));
      }
      list.appendChild(bubble);
    });
    list.scrollTop = list.scrollHeight;

    if (errorBox) {
      errorBox.replaceChildren();
      errorBox.hidden = !st.loadError;
      if (st.loadError) {
        errorBox.append(
          el('p', 'feat-error', st.loadError),
          button('إعادة تحميل الرسائل', 'feat-btn feat-btn-small', () => loadMessages(rideId))
        );
      }
    }
  }

  /* --------------------------- in-app voice call (WebRTC) ---------------------------
   * Internet call inside Sikka only — never a mobile/carrier call, and no phone
   * numbers are shown or needed. Production on strict NATs needs a TURN server;
   * without TURN from /api/rides/:id/call/ice-servers we fall back to STUN and say so. */

  const FALLBACK_ICE = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];

  async function loadIceServers(rideId) {
    if (rt.iceServers) return rt.iceServers;
    try {
      const data = await api('/api/rides/' + encodeURIComponent(rideId || (rt.call && rt.call.rideId) || '') + '/call/ice-servers');
      const servers = asArray(data, ['iceServers', 'ice_servers', 'servers']);
      const valid = servers.filter((s) => s && (s.urls || s.url));
      if (valid.length) {
        rt.iceServers = valid;
        rt.iceHasTurn = valid.some((s) => String(s.urls || s.url).toLowerCase().includes('turn'));
        return rt.iceServers;
      }
    } catch (_) { /* endpoint optional until backend ships it */ }
    rt.iceServers = FALLBACK_ICE;
    rt.iceHasTurn = false;
    return rt.iceServers;
  }

  function buildCallOverlay() {
    let overlay = document.getElementById('featCallOverlay');
    if (overlay) return overlay;
    overlay = el('div', 'feat-call-overlay');
    overlay.id = 'featCallOverlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'مكالمة داخل تطبيق Sikka');
    overlay.innerHTML = `
      <div class="feat-call-card">
        <div class="feat-call-avatar" aria-hidden="true">🚕</div>
        <h3 class="feat-call-title">مكالمة داخل التطبيق</h3>
        <p class="feat-call-status">جاري الاتصال...</p>
        <p class="feat-call-timer" hidden>00:00</p>
        <p class="feat-call-note">مكالمة صوتية بالإنترنت جوه Sikka، مش مكالمة موبايل، ومن غير ما رقمك يظهر.</p>
        <p class="feat-call-turn" hidden>تنبيه: مفيش خادم TURN مفعّل، فالمكالمة ممكن ما توصلش على بعض الشبكات. للإنتاج لازم TURN.</p>
        <div class="feat-call-actions">
          <button type="button" class="feat-call-btn feat-call-accept" hidden>قبول</button>
          <button type="button" class="feat-call-btn feat-call-reject" hidden>رفض</button>
          <button type="button" class="feat-call-btn feat-call-mute" hidden>كتم الميكروفون</button>
          <button type="button" class="feat-call-btn feat-call-end" hidden>إنهاء المكالمة</button>
        </div>
        <audio class="feat-call-audio" autoplay playsinline></audio>
      </div>`;
    document.body.appendChild(overlay);
    $('.feat-call-accept', overlay).addEventListener('click', acceptCall);
    $('.feat-call-reject', overlay).addEventListener('click', () => endCall('رفضت المكالمة', true, 'reject'));
    $('.feat-call-end', overlay).addEventListener('click', () => endCall('انتهت المكالمة', true, 'end'));
    $('.feat-call-mute', overlay).addEventListener('click', toggleMute);
    return overlay;
  }

  function showCallUI(state, title, statusText) {
    const overlay = buildCallOverlay();
    overlay.hidden = false;
    $('.feat-call-title', overlay).textContent = title;
    $('.feat-call-status', overlay).textContent = statusText;
    $('.feat-call-turn', overlay).hidden = rt.iceHasTurn;
    $('.feat-call-accept', overlay).hidden = state !== 'incoming';
    $('.feat-call-reject', overlay).hidden = state !== 'incoming';
    $('.feat-call-end', overlay).hidden = state === 'incoming';
    $('.feat-call-mute', overlay).hidden = !(state === 'connecting' || state === 'in-call');
    $('.feat-call-timer', overlay).hidden = state !== 'in-call';
  }

  function hideCallUI() {
    const overlay = document.getElementById('featCallOverlay');
    if (overlay) overlay.hidden = true;
  }

  function peerLabel(role) {
    return role === 'driver' ? 'الراكب' : 'السواق';
  }

  async function getMicStream() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('المتصفح ده مش بيدعم المكالمات الصوتية جوه التطبيق.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (error) {
      if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
        throw new Error('الميكروفون مقفول. اسمح لـSikka باستخدام الميكروفون من إعدادات المتصفح عشان تقدر تتكلم.');
      }
      if (error && error.name === 'NotFoundError') {
        throw new Error('مفيش ميكروفون متاح على الجهاز ده.');
      }
      throw new Error('معرفناش نشغّل الميكروفون، حاول تاني.');
    }
  }

  function createPeerConnection(call) {
    const pc = new RTCPeerConnection({ iceServers: rt.iceServers || FALLBACK_ICE });
    call.pc = pc;
    call.stream.getTracks().forEach((track) => pc.addTrack(track, call.stream));
    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate) {
        sendCallSignal(call, { type: 'ice', candidate: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate });
      }
    });
    pc.addEventListener('track', (event) => {
      const overlay = buildCallOverlay();
      const audio = $('.feat-call-audio', overlay);
      if (audio && event.streams && event.streams[0]) {
        audio.srcObject = event.streams[0];
        audio.play().catch(() => { /* user gesture on accept/start usually covers this */ });
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      if (!rt.call || rt.call !== call) return;
      if (pc.connectionState === 'connected') {
        call.state = 'in-call';
        call.connectedAt = Date.now();
        showCallUI('in-call', 'مكالمة مع ' + peerLabel(call.role), 'المكالمة شغالة');
        startCallTimer(call);
      } else if (pc.connectionState === 'failed') {
        endCall('المكالمة ما وصلتش. جرّب تاني، أو استخدم محادثة الرحلة.', true, 'end');
      } else if (pc.connectionState === 'disconnected') {
        showCallUI(call.state === 'in-call' ? 'in-call' : 'connecting',
          'مكالمة مع ' + peerLabel(call.role), 'الاتصال بيقطّع، بنحاول نرجّعه...');
      }
    });
    return pc;
  }

  function startCallTimer(call) {
    clearInterval(call.timer);
    call.timer = setInterval(() => {
      const overlay = document.getElementById('featCallOverlay');
      if (!overlay || !call.connectedAt) return;
      const sec = Math.floor((Date.now() - call.connectedAt) / 1000);
      $('.feat-call-timer', overlay).textContent =
        String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    }, 1000);
  }

  function ringIncoming(start) {
    const call = rt.call;
    if (!call) return;
    if (!start) {
      clearInterval(call.ringTimer);
      if (call.ringCtx) { try { call.ringCtx.close(); } catch (_) { /* ignore */ } call.ringCtx = null; }
      if (navigator.vibrate) navigator.vibrate(0);
      return;
    }
    if (navigator.vibrate) navigator.vibrate([400, 200, 400, 200, 400]);
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      call.ringCtx = new Ctx();
      const beep = () => {
        if (!rt.call || rt.call.state !== 'incoming') return;
        const osc = call.ringCtx.createOscillator();
        const gain = call.ringCtx.createGain();
        osc.frequency.value = 880;
        gain.gain.value = 0.04;
        osc.connect(gain).connect(call.ringCtx.destination);
        osc.start();
        osc.stop(call.ringCtx.currentTime + 0.35);
      };
      beep();
      call.ringTimer = setInterval(beep, 1600);
    } catch (_) { /* ringing sound is best-effort; vibration + UI still show */ }
  }

  async function sendCallSignal(call, payload) {
    try {
      const kind = payload.type;
      const signalPayload = kind === 'ice'
        ? (payload.candidate || null)
        : { type: kind, sdp: payload.sdp };
      await api('/api/calls/' + encodeURIComponent(call.callId) + '/signal', {
        method: 'POST',
        body: { kind, payload: signalPayload },
      });
    } catch (_) {
      if (rt.call === call && payload.type !== 'ice') {
        toast('إشارة المكالمة ما وصلتش للسيرفر، اتأكد من النت.');
      }
    }
  }

  async function startCall(rideId, role) {
    if (rt.call) { toast('في مكالمة شغالة بالفعل.'); return; }
    if (typeof RTCPeerConnection === 'undefined') {
      toast('المتصفح ده مش بيدعم المكالمات جوه التطبيق، استخدم محادثة الرحلة.');
      return;
    }
    const call = {
      rideId: String(rideId), role, callId: null, state: 'calling',
      pc: null, stream: null, queuedSignals: [], queuedIce: [],
      timer: null, ringTimer: null, ringCtx: null, timeout: null, muted: false, connectedAt: null,
    };
    rt.call = call;
    showCallUI('calling', 'مكالمة مع ' + peerLabel(role), 'بنجهّز المكالمة...');
    try {
      call.stream = await getMicStream();
      await loadIceServers(rideId);
      showCallUI('calling', 'مكالمة مع ' + peerLabel(role), 'بنتصل بـ' + peerLabel(role) + '...');
      const started = await api('/api/rides/' + encodeURIComponent(rideId) + '/calls', { method: 'POST', body: {} });
      call.callId = firstValue(started, ['call_id', 'callId', 'id']) ||
        (started && started.call && started.call.id) || null;
      const pc = createPeerConnection(call);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendCallSignal(call, { type: 'offer', sdp: pc.localDescription.sdp });
      call.timeout = setTimeout(() => {
        if (rt.call === call && call.state !== 'in-call') {
          endCall(peerLabel(role) + ' ما ردش. جرّب محادثة الرحلة.', true, 'end');
        }
      }, 45000);
    } catch (error) {
      const message = error && error.message && hasArabic(error.message)
        ? error.message
        : 'المكالمة داخل التطبيق لسه مش مفعّلة أو ما وصلتش. استخدم محادثة الرحلة دلوقتي.';
      endCall(message, false);
    }
  }

  function onCallInvite(data) {
    const rideId = String(firstValue(data, ['ride_id', 'rideId']) || '');
    if (!rideId) return;
    if (rt.call) {
      const busyCallId = (data.call && data.call.id) || firstValue(data, ['call_id', 'callId']);
      if (busyCallId) api('/api/calls/' + encodeURIComponent(busyCallId) + '/reject', {
        method: 'POST', body: { reason: 'busy' },
      }).catch(() => { /* busy auto-reject is best-effort */ });
      return;
    }
    const st = rideRt(rideId);
    rt.call = {
      rideId, role: st.role, callId: (data.call && data.call.id) || firstValue(data, ['call_id', 'callId', 'id']) || null,
      state: 'incoming', pc: null, stream: null, queuedSignals: [], queuedIce: [],
      timer: null, ringTimer: null, ringCtx: null, timeout: null, muted: false, connectedAt: null,
    };
    loadIceServers(rideId).then(() => {
      if (rt.call && rt.call.state === 'incoming') {
        showCallUI('incoming', 'مكالمة من ' + peerLabel(st.role), peerLabel(st.role) + ' بيتصل بيك جوه التطبيق');
      }
    });
    showCallUI('incoming', 'مكالمة من ' + peerLabel(st.role), peerLabel(st.role) + ' بيتصل بيك جوه التطبيق');
    ringIncoming(true);
    rt.call.timeout = setTimeout(() => {
      if (rt.call && rt.call.state === 'incoming') endCall('المكالمة فاتتك.', true, 'reject');
    }, 45000);
    dispatchRt('sikka:call-invite', { rideId });
  }

  async function acceptCall() {
    const call = rt.call;
    if (!call || call.state !== 'incoming') return;
    ringIncoming(false);
    clearTimeout(call.timeout);
    call.state = 'connecting';
    showCallUI('connecting', 'مكالمة مع ' + peerLabel(call.role), 'بنوصّل المكالمة...');
    try {
      call.stream = await getMicStream();
      await loadIceServers(call.rideId);
      await api('/api/calls/' + encodeURIComponent(call.callId) + '/accept', {
        method: 'POST', body: {},
      });
      createPeerConnection(call);
      const queued = call.queuedSignals.splice(0);
      for (const signal of queued) await applyCallSignal(call, signal);
      call.timeout = setTimeout(() => {
        if (rt.call === call && call.state !== 'in-call') {
          endCall('المكالمة ما اكتملتش، جرّب تاني أو استخدم المحادثة.', true, 'end');
        }
      }, 45000);
    } catch (error) {
      const message = error && error.message && hasArabic(error.message)
        ? error.message : 'معرفناش نقبل المكالمة، جرّب تاني.';
      endCall(message, true, 'reject');
    }
  }

  function toggleMute() {
    const call = rt.call;
    if (!call || !call.stream) return;
    call.muted = !call.muted;
    call.stream.getAudioTracks().forEach((track) => { track.enabled = !call.muted; });
    const overlay = buildCallOverlay();
    $('.feat-call-mute', overlay).textContent = call.muted ? 'إلغاء الكتم' : 'كتم الميكروفون';
    $('.feat-call-mute', overlay).setAttribute('aria-pressed', String(call.muted));
  }

  async function applyCallSignal(call, data) {
    const type = String(data.kind || data.signal_type || (data.payload && data.payload.type) || '').toLowerCase();
    const sdp = data.sdp || (data.payload && data.payload.sdp);
    if (type === 'offer') {
      if (!call.pc) { call.queuedSignals.push(data); return; }
      await call.pc.setRemoteDescription({ type: 'offer', sdp });
      const answer = await call.pc.createAnswer();
      await call.pc.setLocalDescription(answer);
      await sendCallSignal(call, { type: 'answer', sdp: call.pc.localDescription.sdp });
      await flushQueuedIce(call);
    } else if (type === 'answer') {
      if (!call.pc) { call.queuedSignals.push(data); return; }
      await call.pc.setRemoteDescription({ type: 'answer', sdp });
      await flushQueuedIce(call);
    } else if (type === 'ice' || type === 'candidate') {
      const candidate = data.candidate || data.ice_candidate || (data.payload && data.payload.candidate ? data.payload : null);
      if (!candidate) return;
      if (!call.pc || !call.pc.remoteDescription) { call.queuedIce.push(candidate); return; }
      try { await call.pc.addIceCandidate(candidate); } catch (_) { /* stale candidate */ }
    }
  }

  async function flushQueuedIce(call) {
    const queued = call.queuedIce.splice(0);
    for (const candidate of queued) {
      try { await call.pc.addIceCandidate(candidate); } catch (_) { /* stale candidate */ }
    }
  }

  function onRideCallEvent(data) {
    const type = String(data.type || '').toLowerCase();
    if (type === 'ride_call_incoming') { onCallInvite(data); return; }
    if (!rt.call) return;
    if (type === 'ride_call_accepted') {
      showCallUI('connecting', 'مكالمة مع ' + peerLabel(rt.call.role), 'اتقبلت المكالمة، بنوصّل الصوت...');
    } else if (type === 'ride_call_rejected') {
      endCall(peerLabel(rt.call.role) + ' رفض المكالمة.', false);
    } else if (type === 'ride_call_ended') {
      endCall('الطرف التاني أنهى المكالمة', false);
    }
  }

  function onCallSignal(data) {
    const rideId = String(firstValue(data, ['ride_id', 'rideId']) || (rt.call && rt.call.rideId) || '');
    const type = String(data.kind || data.signal_type || '').toLowerCase();
    if (!rt.call || (rideId && rt.call.rideId !== rideId)) {
      // An offer with no invite seen yet still means someone is calling.
      if (type === 'offer' && rideId && !rt.call) {
        onCallInvite(data);
        if (rt.call) rt.call.queuedSignals.push(data);
      }
      return;
    }
    if (['end', 'ended', 'hangup'].includes(type)) { endCall('الطرف التاني أنهى المكالمة', false); return; }
    if (['reject', 'rejected', 'declined', 'busy'].includes(type)) {
      endCall(type === 'busy' ? peerLabel(rt.call.role) + ' مشغول دلوقتي.' : peerLabel(rt.call.role) + ' رفض المكالمة.', false);
      return;
    }
    if (type === 'accepted') {
      showCallUI('connecting', 'مكالمة مع ' + peerLabel(rt.call.role), 'اتقبلت المكالمة، بنوصّل الصوت...');
      return;
    }
    applyCallSignal(rt.call, data).catch(() => {
      if (rt.call) endCall('حصلت مشكلة في توصيل المكالمة، جرّب تاني.', true, 'end');
    });
  }

  function endCall(message, notify, action) {
    const call = rt.call;
    if (!call) { hideCallUI(); return; }
    rt.call = null;
    ringIncoming(false);
    clearTimeout(call.timeout);
    clearInterval(call.timer);
    if (notify) {
      const endpoint = action === 'reject' ? 'reject' : 'end';
      if (call.callId) api('/api/calls/' + encodeURIComponent(call.callId) + '/' + endpoint, {
        method: 'POST', body: {},
      }).catch(() => { /* the other side also times out */ });
    }
    if (call.pc) { try { call.pc.close(); } catch (_) { /* ignore */ } }
    if (call.stream) call.stream.getTracks().forEach((track) => track.stop());
    const overlay = document.getElementById('featCallOverlay');
    if (overlay) {
      const audio = $('.feat-call-audio', overlay);
      if (audio) audio.srcObject = null;
    }
    hideCallUI();
    if (message) toast(message);
    dispatchRt('sikka:call-ended', { rideId: call.rideId });
  }

  /* ------------------------------ live location ------------------------------ */

  function buildSharingIndicator(rideId) {
    const box = el('div', 'feat-sharing-box');
    box.dataset.featSharingRide = rideId;
    renderSharingIndicator(box, rideId);
    return box;
  }

  function renderSharingIndicators(rideId) {
    $all('[data-feat-sharing-ride="' + CSS.escape(String(rideId)) + '"]')
      .forEach((box) => renderSharingIndicator(box, rideId));
  }

  function renderSharingIndicator(box, rideId) {
    const sharing = rt.sharing;
    const mine = sharing.rideId === String(rideId);
    box.replaceChildren();
    const text = el('p', 'feat-sharing-text');
    if (sharing.error && mine) {
      text.textContent = '📍 ' + sharing.error;
    } else if (mine && sharing.paused) {
      text.textContent = '📍 مشاركة موقعك واقفة. الراكب مش شايف العربية على الخريطة.';
    } else if (mine) {
      text.textContent = '📍 التتبع شغال: موقعك بيتبعت للراكب كل 5 ثواني طول المشوار، وبيقف لوحده لما المشوار يخلص أو يتلغي.';
    } else {
      text.textContent = '📍 موقعك هيتبعت للراكب أثناء الرحلة النشطة بس.';
    }
    box.appendChild(text);
    if (mine) {
      // التتبع إلزامي طول المشوار ومفيش إيقاف مؤقت.
    } else {
      box.appendChild(button('بدء مشاركة الموقع', 'feat-btn feat-btn-small', () => ensureSharingLocation(rideId)));
    }
  }

  function stopWatchingPosition() {
    if (rt.sharing.watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(rt.sharing.watchId);
    }
    rt.sharing.watchId = null;
    clearInterval(rt.sharing.timer);
    rt.sharing.timer = null;
  }

  function stopSharingLocation(message) {
    if (typeof window.sikkaStopDriverTracking === 'function') window.sikkaStopDriverTracking();
    stopWatchingPosition();
    rt.sharing.rideId = null;
    rt.sharing.paused = false;
    rt.sharing.lastPos = null;
    rt.sharing.error = '';
    if (message) toast(message);
  }

  function ensureSharingLocation(rideId) {
    // محرك التتبع المركزي في driver.js هو المسؤول عن الإرسال طول المشوار.
    if (typeof window.sikkaStartDriverTracking === 'function') {
      rt.sharing.rideId = String(rideId);
      rt.sharing.paused = false;
      rt.sharing.error = '';
      window.sikkaStartDriverTracking(rideId);
      renderSharingIndicators(rideId);
      return;
    }
    const sharing = rt.sharing;
    if (sharing.rideId === String(rideId) && !sharing.paused && sharing.watchId !== null) return;
    if (!navigator.geolocation) {
      sharing.rideId = String(rideId);
      sharing.error = 'المتصفح ده مش بيدعم تحديد الموقع، فالراكب مش هيشوف العربية لحظة بلحظة.';
      renderSharingIndicators(rideId);
      return;
    }
    if (sharing.rideId && sharing.rideId !== String(rideId)) stopSharingLocation('');
    sharing.rideId = String(rideId);
    sharing.paused = false;
    sharing.error = '';
    stopWatchingPosition();

    sharing.watchId = navigator.geolocation.watchPosition(
      (position) => {
        const prev = sharing.lastPos;
        const pos = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          heading: position.coords.heading,
          speed: position.coords.speed,
          at: Date.now(),
        };
        if ((pos.heading === null || pos.heading === undefined || Number.isNaN(pos.heading)) && prev) {
          pos.heading = bearingDegrees(prev, pos);
        }
        sharing.lastPos = pos;
        if (Date.now() - sharing.lastSentAt >= 4500) sendLiveLocation(rideId);
        renderSharingIndicators(rideId);
      },
      (error) => {
        sharing.error = error && error.code === 1
          ? 'إذن الموقع مقفول. اسمح لـSikka بالموقع عشان الراكب يشوف العربية على الخريطة.'
          : 'مش قادرين نحدد موقعك دلوقتي، هنحاول تاني لوحدنا.';
        renderSharingIndicators(rideId);
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
    // Resend the freshest fix every ~5s even if the GPS watch goes quiet.
    sharing.timer = setInterval(() => {
      if (sharing.paused || sharing.rideId !== String(rideId)) return;
      if (sharing.lastPos && Date.now() - sharing.lastPos.at < 30000) sendLiveLocation(rideId);
    }, 5000);
    renderSharingIndicators(rideId);
  }

  async function sendLiveLocation(rideId) {
    const sharing = rt.sharing;
    if (!sharing.lastPos || sharing.paused || sharing.rideId !== String(rideId)) return;
    sharing.lastSentAt = Date.now();
    const pos = sharing.lastPos;
    try {
      await api('/api/rides/' + encodeURIComponent(rideId) + '/location', {
        method: 'POST',
        body: {
          lat: pos.lat,
          lng: pos.lng,
          heading: pos.heading === null || pos.heading === undefined || Number.isNaN(pos.heading)
            ? null : Math.round(pos.heading),
          speed: pos.speed === null || pos.speed === undefined || Number.isNaN(pos.speed)
            ? null : Number(pos.speed.toFixed(2)),
        },
      });
      if (sharing.error) { sharing.error = ''; renderSharingIndicators(rideId); }
    } catch (_) {
      sharing.error = 'موقعك مش بيتبعت دلوقتي (نت أو سيرفر)، هنفضل نحاول كل 5 ثواني.';
      renderSharingIndicators(rideId);
    }
  }

  function bearingDegrees(from, to) {
    const rad = Math.PI / 180;
    const dLng = (to.lng - from.lng) * rad;
    const lat1 = from.lat * rad;
    const lat2 = to.lat * rad;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }

  function haversineKm(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function buildLivePanel(rideId) {
    const st = rideRt(rideId);
    const panel = el('section', 'feat-live-panel');
    panel.dataset.featLiveRide = rideId;
    panel.hidden = !st.liveOpen;
    panel.setAttribute('aria-label', 'موقع السواق لحظة بلحظة');
    const head = el('div', 'feat-live-head');
    head.append(el('strong', '', '🚕 العربية في الطريق'), el('span', 'feat-live-eta', ''));
    const mapBox = el('div', 'feat-live-map');
    mapBox.setAttribute('aria-label', 'خريطة موقع العربية');
    const status = el('p', 'feat-live-status', 'مستنيين أول موقع من السواق...');
    panel.append(head, mapBox, status);
    return panel;
  }

  function riderTargetPoint(status) {
    try {
      if (window.SikkaRide && typeof window.SikkaRide.points === 'function') {
        const points = window.SikkaRide.points() || {};
        const raw = status === 'started' ? points.dest : points.pickup;
        if (Array.isArray(raw) && raw.length >= 2) return { lat: Number(raw[0]), lng: Number(raw[1]) };
        if (raw && raw.lat !== undefined) return { lat: Number(raw.lat), lng: Number(raw.lng) };
      }
    } catch (_) { /* points are a bonus, server ETA still works */ }
    return null;
  }

  function computeEta(rideId) {
    const st = rideRt(rideId);
    const live = st.live;
    if (!live) return { etaMin: null, distanceKm: null };
    let distanceKm = live.distanceKm;
    const target = riderTargetPoint(st.status);
    if (distanceKm === null && target && Number.isFinite(target.lat)) {
      distanceKm = haversineKm(live, target) * 1.3; // rough road factor
    }
    let etaMin = live.etaMin;
    if (etaMin === null && distanceKm !== null) {
      const speedKmh = live.speed && live.speed > 2 ? live.speed * 3.6 : 25;
      etaMin = Math.max(1, Math.round((distanceKm / Math.max(8, speedKmh)) * 60));
    }
    return { etaMin, distanceKm };
  }

  function etaText(rideId) {
    const st = rideRt(rideId);
    const { etaMin, distanceKm } = computeEta(rideId);
    const parts = [];
    if (distanceKm !== null && distanceKm !== undefined) {
      parts.push(distanceKm < 1
        ? 'على بعد ' + Math.max(50, Math.round(distanceKm * 1000 / 50) * 50) + ' متر تقريبًا'
        : 'على بعد ' + distanceKm.toFixed(1) + ' كم تقريبًا');
    }
    if (etaMin !== null && etaMin !== undefined) {
      parts.push(st.status === 'started'
        ? 'الوصول المتوقع بعد حوالي ' + etaMin + ' دقيقة'
        : 'السواق يوصل بعد حوالي ' + etaMin + ' دقيقة');
    }
    return parts.join(' • ');
  }

  function onDriverLocation(data) {
    const rideId = String(firstValue(data, ['ride_id', 'rideId']) || '');
    // السيرفر بيبعت الإحداثيات متداخلة جوه data.driver والـETA جوه data.eta.
    const driverPoint = (data && typeof data.driver === 'object' && data.driver) || {};
    const etaObj = (data && typeof data.eta === 'object' && data.eta) || {};
    const lat = num(firstValue(data, ['lat', 'latitude'])) ?? num(driverPoint.lat);
    const lng = num(firstValue(data, ['lng', 'lon', 'longitude'])) ?? num(driverPoint.lng);
    if (!rideId || lat === null || lng === null) return;
    const st = rideRt(rideId);
    const etaSeconds = num(firstValue(data, ['eta_seconds', 'etaSeconds']));
    st.live = {
      lat, lng,
      heading: num(firstValue(data, ['heading', 'bearing'])) ?? num(driverPoint.heading),
      speed: num(firstValue(data, ['speed', 'speed_mps'])) ?? num(driverPoint.speed_mps),
      etaMin: num(firstValue(data, ['eta_minutes', 'eta_min', 'etaMinutes'])) ??
        num(etaObj.eta_minutes) ??
        (etaSeconds !== null ? Math.max(1, Math.round(etaSeconds / 60)) : null),
      distanceKm: num(firstValue(data, ['distance_km', 'distanceKm'])) ?? num(etaObj.distance_km) ??
        (() => {
          const meters = num(firstValue(data, ['distance_m', 'distance_meters']));
          return meters === null ? null : meters / 1000;
        })(),
      at: Date.now(),
    };
    if (data.status) st.status = normalizeStatus(data.status);
    renderLivePanels(rideId);
    drawCarOnHostMap(rideId);
    const trackInfo = document.getElementById('trackInfo');
    const trackScreen = document.getElementById('track');
    if (trackInfo && trackScreen && trackScreen.classList.contains('active')) {
      const text = etaText(rideId);
      if (text) trackInfo.textContent = '🚕 ' + text;
    }
    dispatchRt('sikka:driver-location', { rideId, live: st.live, eta: computeEta(rideId) });
  }

  function carIcon(heading) {
    const L = window.L;
    const deg = heading === null || heading === undefined ? 0 : Math.round(heading);
    return L.divIcon({
      className: 'feat-car-divicon',
      html: '<span class="feat-car-marker" style="transform:rotate(' + deg + 'deg)" aria-hidden="true">' +
        '<svg viewBox="0 0 40 40" width="38" height="38"><path d="M20 2 L31 14 L29 34 Q29 38 25 38 L15 38 Q11 38 11 34 L9 14 Z" fill="#e11d48" stroke="#fff" stroke-width="2.5"/>' +
        '<path d="M14 16 Q20 12 26 16 L25 22 L15 22 Z" fill="#1b1216"/></svg></span>',
      iconSize: [38, 38],
      iconAnchor: [19, 19],
    });
  }

  function drawCarOnHostMap(rideId) {
    const L = window.L;
    const st = rideRt(rideId);
    if (!L || !st.live || typeof L.marker !== 'function') return;
    const map = findLeafletMap() ||
      [window.trackMap, window.sikkaTrackMap].find((m) => m && typeof m.addLayer === 'function') || null;
    if (!map) return; // mini-map inside the card covers this until app.js exposes its map
    try {
      const existing = rt.carMarkers.get(rideId);
      if (existing && existing.map === map) {
        existing.marker.setLatLng([st.live.lat, st.live.lng]);
        existing.marker.setIcon(carIcon(st.live.heading));
      } else {
        if (existing) { try { existing.map.removeLayer(existing.marker); } catch (_) { /* ignore */ } }
        const marker = L.marker([st.live.lat, st.live.lng], { icon: carIcon(st.live.heading), interactive: false });
        marker.addTo(map);
        rt.carMarkers.set(rideId, { map, marker });
      }
    } catch (_) { /* host map is optional */ }
  }

  function removeCarMarker(rideId) {
    const existing = rt.carMarkers.get(rideId);
    if (existing) {
      try { existing.map.removeLayer(existing.marker); } catch (_) { /* ignore */ }
      rt.carMarkers.delete(rideId);
    }
  }

  function renderLivePanels(rideId) {
    const st = rideRt(rideId);
    const text = etaText(rideId);
    $all('[data-feat-live-ride="' + CSS.escape(String(rideId)) + '"]').forEach((panel) => {
      const eta = $('.feat-live-eta', panel);
      const status = $('.feat-live-status', panel);
      if (eta) eta.textContent = text;
      if (status) {
        if (!st.live) {
          status.textContent = 'مستنيين أول موقع من السواق... لو اتأخر، ابعتله في محادثة الرحلة.';
        } else {
          const ageSec = Math.max(0, Math.round((Date.now() - st.live.at) / 1000));
          status.textContent = (text ? text + ' • ' : '') +
            (ageSec < 15 ? 'الموقع بيتحدث لحظة بلحظة' : 'آخر تحديث من ' + ageSec + ' ثانية');
        }
      }
      if (!panel.hidden) ensureMiniMap(panel, rideId);
    });
    $all('[data-feat-actions-ride="' + CSS.escape(String(rideId)) + '"] .feat-live-btn-label')
      .forEach((label) => {
        label.textContent = text ? '🚕 ' + text : '🚕 موقع السواق لحظة بلحظة';
      });
  }

  function refreshMiniMapSize(mini) {
    if (!mini || !mini.map || !mini.container) return;
    const run = () => {
      if (!mini.container.isConnected || mini.container.clientWidth < 1 || mini.container.clientHeight < 1) return;
      try { mini.map.invalidateSize({ animate: false }); } catch (_) { /* ignore */ }
    };
    requestAnimationFrame(run);
    setTimeout(run, 90);
    setTimeout(run, 340);
  }

  function ensureMiniMap(panel, rideId) {
    const L = window.L;
    const st = rideRt(rideId);
    const container = $('.feat-live-map', panel);
    if (!container) return;
    if (!L || typeof L.map !== 'function') {
      container.replaceChildren(el('p', 'feat-live-nomap',
        st.live ? 'الخريطة مش متاحة دلوقتي، بس وقت الوصول المتوقع ظاهر فوق.' : 'الخريطة هتظهر أول ما يوصل موقع السواق.'));
      return;
    }
    const existing = rt.miniMaps.get(rideId);
    if (existing && existing.container !== container) {
      try { existing.resizeObserver?.disconnect(); } catch (_) { /* ignore */ }
      try { existing.map.remove(); } catch (_) { /* card was re-rendered */ }
      rt.miniMaps.delete(rideId);
    }
    const center = st.live ? [st.live.lat, st.live.lng] : null;
    if (!rt.miniMaps.has(rideId)) {
      if (!center) {
        container.replaceChildren(el('p', 'feat-live-nomap', 'الخريطة هتظهر أول ما يوصل موقع السواق.'));
        return;
      }
      container.replaceChildren();
      const map = (window.SikkaEgyptMap?.restrict || ((m) => m))(L.map(container, window.SikkaEgyptMap?.options({ zoomControl: false, attributionControl: false }) || { zoomControl: false, attributionControl: false, minZoom: 5, maxBounds: [[21.99, 24.70], [31.67, 36.90]], maxBoundsViscosity: 1.0, worldCopyJump: false }).setView(center, 15));
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { minZoom: 5, maxZoom: 19, bounds: window.SikkaEgyptMap?.bounds || [[21.99, 24.70], [31.67, 36.90]] }).addTo(map);
      const marker = L.marker(center, { icon: carIcon(st.live.heading), interactive: false }).addTo(map);
      const target = riderTargetPoint(st.status);
      if (target && Number.isFinite(target.lat)) {
        L.circleMarker([target.lat, target.lng], {
          radius: 8, color: '#fff', weight: 3, fillColor: '#171114', fillOpacity: 1,
        }).addTo(map);
      }
      const mini = { map, marker, container, resizeObserver: null };
      if (typeof ResizeObserver !== 'undefined') {
        mini.resizeObserver = new ResizeObserver(() => refreshMiniMapSize(mini));
        mini.resizeObserver.observe(container);
      }
      rt.miniMaps.set(rideId, mini);
      refreshMiniMapSize(mini);
    } else if (center) {
      const mini = rt.miniMaps.get(rideId);
      refreshMiniMapSize(mini);
      mini.marker.setLatLng(center);
      mini.marker.setIcon(carIcon(st.live.heading));
      mini.map.panTo(center, { animate: true });
    }
  }

  /* ------------------------------ init / observer ------------------------------ */

  function buildAll() {
    watchDrawerAvatar();
    buildDrawerItems();
    buildHub();
    buildAccountPage();
    buildHomeProfileData(false);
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
    connectRealtime();
    if (!rt.reconcileTimer) rt.reconcileTimer = setInterval(reconcileRealtime, 5000);
    const initialUser = window.currentUser || {};
    state.identityKey = [initialUser.id || '', initialUser.role || '', isAuthed() ? 'auth' : 'guest'].join('|');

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
      stopSharingLocation('');
      if (rt.call) endCall('', false);
      disconnectRealtime();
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
        disconnectRealtime();
        stopSharingLocation('');
        if (rt.call) endCall('', false);
        rt.rides.clear();
        buildAll();
        connectRealtime();
        if (isAuthed()) refreshFeatureOptions(true);
      }
    }, 2500);
  }

  window.enhanceSikkaCards = enhanceSikkaCards;
  window.openSikkaFeatures = openHub;
  window.openSikkaAccount = openAccountPage;
  window.refreshSikkaFeatureOptions = refreshFeatureOptions;
  window.loadSikkaDemandHeatmap = loadHeatmap;
  // Integration surface for app.js/coordinator (see contract comment above).
  window.sikkaRealtime = {
    handleEvent: handleRealtimeEvent,
    connect: connectRealtime,
    disconnect: disconnectRealtime,
    openChat: (rideId) => { if (!rideRt(rideId).chatOpen) toggleChat(rideId); },
    startCall,
    endCall: () => endCall('انتهت المكالمة', true, 'end'),
    liveLocation: (rideId) => {
      const st = rt.rides.get(String(rideId));
      return st && st.live ? Object.assign({}, st.live, computeEta(rideId)) : null;
    },
    stopSharing: () => stopSharingLocation(''),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
