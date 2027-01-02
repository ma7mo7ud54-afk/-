const API = '/api/auth';
const TOKEN_KEY = 'sikka_token';
// اللي سجل قبل كده يدخل على طول من غير أصوات البداية/كارت الترحيب؛
// الأصوات للجديد أول مرة بس (session-bootstrap.js + notification-sound.js).
function markRegisteredBefore() {
  try { localStorage.setItem('sikka_intro_sounds_seen', '1'); } catch {}
  document.documentElement.classList.remove('sikka-first-entry');
  document.documentElement.classList.add('sikka-no-intro');
}
window.markSikkaRegisteredBefore = markRegisteredBefore;
let pendingPhone = null;
let pendingEmail = null;
let pendingVerification = { phone_verified: false, email_verified: false };
window.currentUser = null;

// قفل الحساب بعد إنذارات تأخير الدفع: رسالة فوق المنصة كلها فيها
// زرارين بس، التواصل مع الإدارة والخروج من المنصة. السيرفر بيقفل
// كل API تاني، والواجهة هنا تمنع أي تنقل غير شاشة التواصل.
let sikkaAccountLock = null;
let sikkaAccountLockCheckAt = 0;
function accountLockMeta(lock) {
  const parts = [];
  if (lock?.closure_count) parts.push(`مرات الإغلاق: ${lock.closure_count} من 3`);
  if (Number(lock?.fine) > 0) parts.push(`غرامة إعادة التشغيل: ${Number(lock.fine).toFixed(2)} جنيه`);
  if (Number(lock?.unpaid_at_closure) > 0) {
    parts.push(`القيمة غير المحولة وقت القفل: ${Number(lock.unpaid_at_closure).toFixed(2)} جنيه`);
  }
  return parts.join(' • ');
}
function applyAccountLock(lock, options = {}) {
  if (!lock?.locked) return false;
  sikkaAccountLock = lock;
  if (window.currentUser) {
    window.currentUser.account_locked = true;
    window.currentUser.account_lock = lock;
  }
  document.body.classList.add('sikka-account-locked');
  const overlay = document.getElementById('accountLockOverlay');
  const title = document.getElementById('accountLockTitle');
  const message = document.getElementById('accountLockMessage');
  const meta = document.getElementById('accountLockMeta');
  if (title) title.textContent = lock.permanent ? 'حسابك مقفول نهائيًا' : 'حسابك مقفول';
  if (message) message.textContent = lock.message ||
    'مش هتقدر تستخدم أي حاجة في المنصة غير التواصل مع الإدارة أو الخروج منها.';
  if (meta) meta.textContent = accountLockMeta(lock);
  if (overlay) overlay.hidden = Boolean(options.supportOpen);
  const nav = document.getElementById('sikkaBottomNav');
  if (nav) nav.hidden = true;
  if (typeof window.closeDrawer === 'function') window.closeDrawer();
  if (!options.supportOpen) {
    document.getElementById('accountLockContactBtn')?.focus?.();
  }
  return true;
}
function clearAccountLock() {
  sikkaAccountLock = null;
  document.body.classList.remove('sikka-account-locked');
  const overlay = document.getElementById('accountLockOverlay');
  if (overlay) overlay.hidden = true;
  if (window.currentUser) {
    window.currentUser.account_locked = false;
    window.currentUser.account_lock = null;
  }
}
async function refreshAccountLock() {
  const now = Date.now();
  if (!sikkaAccountLock || now - sikkaAccountLockCheckAt < 5000) return;
  sikkaAccountLockCheckAt = now;
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return;
  try {
    const res = await fetch(API + '/me', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.user && !data.user.account_lock?.locked) {
      clearAccountLock();
      showHome(data.user);
    } else if (data.user?.account_lock?.locked) {
      applyAccountLock(data.user.account_lock);
    }
  } catch { /* القفل يفضل ظاهر لحد ما السيرفر يرد */ }
}
window.applySikkaAccountLock = applyAccountLock;
window.clearSikkaAccountLock = clearAccountLock;

// دفع المشاوير كاش فقط حاليًا والدفع أونلاين «قريبًا». المحفظة
// مفتوحة للسائق لعمليات تحويل عمولة المنصة، وقريبًا للراكب.
// كود السيرفر زي ما هو.
const SIKKA_CASH_ONLY = true;
window.SIKKA_CASH_ONLY = SIKKA_CASH_ONLY;
function showCashOnlySoon() {
  if (typeof showToast === 'function') showToast('الدفع كاش الآن — والدفع أونلاين قريبًا.');
}
window.showCashOnlySoon = showCashOnlySoon;
function enforceCashOnlyUi(root) {
  if (!SIKKA_CASH_ONLY) return;
  const scope = root && root.querySelectorAll ? root : document;
  scope.querySelectorAll('select[name="payment_method"], #paymentMethod').forEach((select) => {
    select.querySelectorAll('option[value="wallet"]').forEach((option) => option.remove());
    if (!select.querySelector('option[value="cash"]')) {
      const cash = document.createElement('option');
      cash.value = 'cash'; cash.textContent = 'كاش';
      select.prepend(cash);
    }
    select.value = 'cash';
  });
}
document.addEventListener('click', (e) => {
  if (!SIKKA_CASH_ONLY) return;
  const blocked = e.target.closest('[data-growth-open="topup"], [data-growth-open="subscriptions"], [data-growth-card="topup"], [data-growth-card="subscriptions"]');
  if (blocked) { e.preventDefault(); e.stopPropagation(); showCashOnlySoon(); }
}, true);
if (SIKKA_CASH_ONLY && typeof MutationObserver === 'function') {
  new MutationObserver(() => enforceCashOnlyUi(document)).observe(document.documentElement, { childList: true, subtree: true });
}

let eventSource = null;
let eventReconnectTimer = null;

// ---------- التنقل بين الشاشات ----------
let bottomNavWalletActive = false;
function showScreen(id) {
  // الحساب المقفول ما يتنقلش لأي حتة غير التواصل مع الإدارة.
  if (sikkaAccountLock && id !== 'support') {
    applyAccountLock(sikkaAccountLock);
    refreshAccountLock();
    return;
  }
  if (sikkaAccountLock && id === 'support') {
    const overlay = document.getElementById('accountLockOverlay');
    if (overlay) overlay.hidden = true;
  }
  // نوع الحساب ثابت: شاشات الراكب للراكب بس وشاشات الكابتن للسائق بس.
  const fixedRole = window.currentUser?.role;
  if ((fixedRole === 'driver' && ['ride', 'rides'].includes(id)) ||
      (fixedRole === 'rider' && ['drivers', 'driverRides'].includes(id))) {
    id = 'home';
    setTimeout(() => showToast(fixedRole === 'driver'
      ? 'طلب المشاوير لحسابات الركاب بس، وحساب السائق ثابت'
      : 'طلبات الكباتن لحسابات السائقين بس، وحساب الراكب ثابت'), 0);
  }
  // المحفظة قريبًا للراكب ومفتوحة للسائق بعمليات التحويل.
  if (fixedRole === 'rider' && id === 'walletPage') id = 'home';
  // أي تنقل فعلي ينهي حالة استعادة الجلسة ويخفي شاشة الانتظار
  document.documentElement.classList.remove('sikka-restoring');
  if (typeof window.hideSikkaSplash === 'function') window.hideSikkaSplash();
  const previous = document.querySelector('.screen.active');
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active', 'screen-enter'));
  const next = document.getElementById(id);
  if (!next) return;
  next.classList.add('active');
  // انتقال ناعم خفيف عند تغيير القسم فعلًا (بيتلغي مع تقليل الحركة في CSS)
  if (previous && previous !== next) {
    void next.offsetWidth;
    next.classList.add('screen-enter');
  }
  window.scrollTo(0, 0);
  // أي تنقل يقفل شيت «عايز تعمل إيه؟» عشان ما يفضلش فوق شاشة تانية
  try { window.SikkaExpansion?.close?.(); } catch {}
  if (id === 'settings') setTimeout(() => window.loadSikkaSettings?.(), 0);
  if (id !== 'home') bottomNavWalletActive = false;
  updateBottomNav(id);
  if (id === 'ride') setTimeout(initRideMap, 50);
}

// ---------- شريط التنقل السفلي (بعد تسجيل الدخول فقط) ----------
const BOTTOM_NAV_HIDDEN_SCREENS = new Set([
  'landing', 'welcome', 'register', 'login', 'forgotPassword',
  'resetPassword', 'verify', 'sharedRide',
]);
const BOTTOM_NAV_ACTIVE_BY_SCREEN = {
  home: 'home',
  rides: 'rides', history: 'rides', driverRides: 'rides', track: 'rides',
  ride: 'ride', drivers: 'ride',
  walletPage: 'wallet',
  accountPage: 'account', settings: 'account',
};
function syncWalletSoonBadge() {
  const item = document.querySelector('[data-bottom-nav="wallet"]');
  const badge = document.getElementById('walletSoonBadge');
  if (!item || !badge) return;
  const rider = window.currentUser?.role === 'rider';
  badge.hidden = !rider;
  item.classList.toggle('wallet-soon', rider);
  if (rider) {
    item.setAttribute('aria-disabled', 'true');
    item.setAttribute('aria-label', 'المحفظة قريبًا');
  } else {
    item.removeAttribute('aria-disabled');
    item.setAttribute('aria-label', 'المحفظة');
  }
}
window.syncWalletSoonBadge = syncWalletSoonBadge;
function updateBottomNav(screenId) {
  const nav = document.getElementById('sikkaBottomNav');
  if (!nav) return;
  syncWalletSoonBadge();
  const id = screenId || document.querySelector('.screen.active')?.id;
  const visible = Boolean(window.currentUser) && !sikkaAccountLock && !BOTTOM_NAV_HIDDEN_SCREENS.has(id);
  nav.hidden = !visible;
  document.body.classList.toggle('sikka-has-bottom-nav', visible);
  if (!visible) return;
  const active = bottomNavWalletActive && id === 'home'
    ? 'wallet'
    : BOTTOM_NAV_ACTIVE_BY_SCREEN[id];
  let activeItem = null;
  nav.querySelectorAll('[data-bottom-nav]').forEach((item) => {
    const isActive = item.dataset.bottomNav === active;
    item.classList.toggle('active', isActive);
    if (isActive) { item.setAttribute('aria-current', 'page'); activeItem = item; }
    else item.removeAttribute('aria-current');
  });
  moveBottomNavIndicator(nav, activeItem);
}
// مؤشر نشط بينزلق بسلاسة ورا الزر المختار بدل ما يظهر ويختفي فجأة
function moveBottomNavIndicator(nav, item) {
  const indicator = nav.querySelector('.sikka-bottom-nav-indicator');
  if (!indicator) return;
  if (!item || item.classList.contains('sikka-bottom-nav-center')) {
    indicator.classList.remove('visible');
    return;
  }
  const navRect = nav.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  if (!itemRect.width) { indicator.classList.remove('visible'); return; }
  indicator.style.width = `${itemRect.width}px`;
  indicator.style.transform = `translateX(${itemRect.left - navRect.left}px)`;
  indicator.classList.add('visible');
}
window.addEventListener('resize', () => {
  const nav = document.getElementById('sikkaBottomNav');
  if (nav && !nav.hidden) moveBottomNavIndicator(nav, nav.querySelector('[data-bottom-nav].active'));
});
window.updateSikkaBottomNav = updateBottomNav;

document.getElementById('sikkaBottomNav')?.addEventListener('click', (e) => {
  const item = e.target.closest('[data-bottom-nav]');
  if (!item || !window.currentUser) return;
  const target = item.dataset.bottomNav;
  // نبضة ضغط لطيفة على الزر (والعربية في زر النص بتتحرك حركة خفيفة)
  item.classList.remove('nav-pressed');
  void item.offsetWidth;
  item.classList.add('nav-pressed');
  setTimeout(() => item.classList.remove('nav-pressed'), 450);
  bottomNavWalletActive = target === 'wallet' && window.currentUser.role !== 'rider';
  if (typeof window.closeDrawer === 'function') window.closeDrawer();
  if (target === 'home') {
    showScreen('home');
  } else if (target === 'rides') {
    if (window.currentUser.role === 'driver') {
      showScreen('driverRides');
      if (typeof loadDriverRides === 'function') setTimeout(loadDriverRides, 50);
    } else {
      showScreen('rides');
      if (typeof loadRides === 'function') setTimeout(loadRides, 50);
    }
  } else if (target === 'ride') {
    if (window.currentUser.role === 'driver') {
      showScreen('drivers');
      if (typeof loadAvailableRides === 'function') setTimeout(loadAvailableRides, 50);
    } else {
      showScreen('ride');
    }
  } else if (target === 'wallet') {
    openSikkaWallet();
  } else if (target === 'account') {
    if (typeof window.openSikkaAccount === 'function') window.openSikkaAccount();
    else showScreen('settings');
  }
});

document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-go]');
  if (target) {
    e.preventDefault();
    // من الـlanding: «سجّل كسواق» يفتح إنشاء الحساب ودور السواق مختار
    if (target.dataset.registerRole) {
      const radio = document.querySelector(`#registerForm input[name="role"][value="${target.dataset.registerRole}"]`);
      if (radio) radio.checked = true;
    }
    bottomNavWalletActive = false;
    showScreen(target.dataset.go);
    if (target.dataset.go === 'register') syncRegisterNationalId();
  }
});

// ---------- طلب للسيرفر ----------
async function post(path, body) {
  let res;
  try {
    res = await fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('مقدرناش نوصل للسيرفر، اتأكد من النت وحاول تاني');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'حصلت مشكلة، حاول تاني');
    err.data = data;
    throw err;
  }
  return data;
}

// منع الضغط المتكرر أثناء تنفيذ طلب، مع إظهار حالة تحميل واضحة.
function setButtonLoading(button, loading, loadingText) {
  if (!button) return;
  if (loading) {
    if (!button.dataset.originalText) button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (loadingText) button.textContent = loadingText;
  } else {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.dataset.originalText) button.textContent = button.dataset.originalText;
  }
}

async function runOnce(owner, button, loadingText, action) {
  if (!owner || owner.dataset.busy === 'true') return;
  owner.dataset.busy = 'true';
  setButtonLoading(button, true, loadingText);
  try {
    return await action();
  } finally {
    delete owner.dataset.busy;
    setButtonLoading(button, false);
  }
}

// صور العربيات المنشورة SVG. لو فشل أي تحميل، نخفي الصورة المكسورة
// ونسيب الأيقونة/الخلفية الاحتياطية، مع تسجيل الخطأ بدل إخفائه بصمت.
document.querySelectorAll('[data-car-fallback]').forEach((image) => {
  const slot = image.closest('[data-car-image-slot]');
  const markLoaded = () => {
    image.classList.remove('image-failed');
    delete image.dataset.imageError;
    if (slot) {
      image.hidden = false;
      slot.classList.add('has-image');
    }
  };
  const markFailed = () => {
    if (image.dataset.imageError !== 'true') {
      console.warn('تعذر تحميل صورة العربية:', image.getAttribute('src'));
    }
    image.dataset.imageError = 'true';
    image.classList.add('image-failed');
    image.hidden = true;
    slot?.classList.remove('has-image');
  };
  image.addEventListener('load', markLoaded);
  image.addEventListener('error', markFailed);
  // صورة SVG قد تعرف أبعادها قبل اكتمال التحميل؛ إظهارها هنا يمنع
  // بقاء صورة زر المشوار مخفية منتظرة حدث load وهي نفسها hidden/lazy.
  if (image.naturalWidth > 0) markLoaded();
  else if (image.complete && image.getAttribute('src')) markFailed();
});

// ---------- إظهار/إخفاء كلمة المرور ----------
// Delegation واحدة لكل الخانات الحالية والديناميكية (الدخول/الاستعادة/الحساب)،
// فالعين ما بتتوقفش لو الكارت اتبنى بعد تحميل app.js أو اتبدل في الـDOM.
document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-password-toggle], [data-eye-for]');
  if (!button) return;
  const field = button.closest('.password-field, .acct-pass-wrap');
  const input = button.dataset.eyeFor
    ? document.getElementById(button.dataset.eyeFor)
    : field?.querySelector('input[type="password"], input[type="text"]');
  if (!input) return;
  e.preventDefault();
  const willShow = input.type === 'password';
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.type = willShow ? 'text' : 'password';
  button.classList.toggle('is-visible', willShow);
  button.setAttribute('aria-pressed', String(willShow));
  const label = willShow ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
  button.setAttribute('aria-label', label);
  button.title = label;
  input.focus({ preventScroll: true });
  try { input.setSelectionRange(start, end); } catch { /* بعض المتصفحات تمنعها مؤقتًا */ }
});

function prefillIdentifier(identifier) {
  const value = String(identifier || '').trim();
  if (!value) return;
  for (const selector of [
    '#loginForm [name="identifier"]',
    '#forgotPasswordForm [name="identifier"]',
    '#resetPasswordForm [name="identifier"]',
  ]) {
    const input = document.querySelector(selector);
    if (input) input.value = value;
  }
}

// ---------- إنشاء حساب ----------
// الرقم القومي وصورة رخصة القيادة يظهروا ويبقوا مطلوبين لما يختار
// «أنا سائق» بس.
let registerLicensePhotoDataUrl = '';
const DRIVER_TERMS_VERSION = '2027-01-02-v1';
let driverTermsAccepted = false;
async function registerLicenseFileToDataUrl(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('معرفناش نقرا صورة الرخصة، جرّب صورة تانية.'));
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
function syncRegisterNationalId() {
  const form = document.getElementById('registerForm');
  const field = document.getElementById('registerNationalIdField');
  const licenseField = document.getElementById('registerLicenseField');
  const termsSection = document.getElementById('driverTermsSection');
  if (!form || !field) return;
  const isDriver = form.role.value === 'driver';
  field.hidden = !isDriver;
  if (licenseField) licenseField.hidden = !isDriver;
  if (termsSection) termsSection.hidden = !isDriver;
  if (form.national_id) form.national_id.required = isDriver;
  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.disabled = isDriver && !driverTermsAccepted;
}
document.getElementById('driverTermsAgreeBtn')?.addEventListener('click', (event) => {
  driverTermsAccepted = !driverTermsAccepted;
  const button = event.currentTarget;
  button.classList.toggle('is-agreed', driverTermsAccepted);
  button.setAttribute('aria-pressed', String(driverTermsAccepted));
  button.textContent = driverTermsAccepted
    ? '✓ وافقت على هذه الشروط' : 'أنا أوافق على هذه الشروط';
  const status = document.getElementById('driverTermsStatus');
  if (status) status.textContent = driverTermsAccepted
    ? 'تمام، تقدر تكمل إنشاء حساب السائق.'
    : 'لازم توافق على الشروط عشان تقدر تنشأ حساب سائق.';
  document.getElementById('registerError').textContent = '';
  syncRegisterNationalId();
});
document.getElementById('registerLicensePhotoInput')?.addEventListener('change', async (event) => {
  const input = event.currentTarget;
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  try {
    registerLicensePhotoDataUrl = await registerLicenseFileToDataUrl(file);
    const preview = document.getElementById('registerLicensePreview');
    preview.src = registerLicensePhotoDataUrl;
    preview.hidden = false;
    document.getElementById('registerLicenseStatus').textContent =
      'صورة رخصة القيادة جاهزة، كمّل إنشاء الحساب.';
    document.getElementById('registerError').textContent = '';
  } catch (err) {
    document.getElementById('registerError').textContent = err.message;
  }
});
document.querySelectorAll('#registerForm input[name="role"]').forEach((radio) => {
  radio.addEventListener('change', syncRegisterNationalId);
});
syncRegisterNationalId();

document.getElementById('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('registerError');
  const accountActions = document.getElementById('registerAccountActions');
  errorEl.textContent = '';
  accountActions.hidden = true;

  const body = {
    full_name: form.full_name.value.trim(),
    phone: form.phone.value.trim(),
    email: form.email.value.trim(),
    password: form.password.value,
    role: form.role.value,
    national_id: form.role.value === 'driver'
      ? form.national_id.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[\s-]/g, '')
      : undefined,
    referral_code: form.referral_code?.value.trim() || undefined,
    driving_license_photo_data_url: form.role.value === 'driver'
      ? registerLicensePhotoDataUrl || undefined : undefined,
    driver_terms_accepted: form.role.value === 'driver'
      ? driverTermsAccepted : undefined,
    driver_terms_version: form.role.value === 'driver'
      ? DRIVER_TERMS_VERSION : undefined,
  };
  if (form.role.value === 'driver' && !registerLicensePhotoDataUrl) {
    errorEl.textContent = 'صوّر رخصة القيادة الأول عشان تسجل كسائق';
    return;
  }
  if (form.role.value === 'driver' && !driverTermsAccepted) {
    errorEl.textContent = 'اقرأ شروط السائق واضغط «أنا أوافق على هذه الشروط» الأول';
    document.getElementById('driverTermsSection')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  await runOnce(form, submitButton, 'جاري إنشاء الحساب وإرسال الأكواد...', async () => {
    try {
      const data = await post('/register', body);
      if (data.needs_verification) showVerify(data);
    } catch (err) {
      if (err.data && err.data.needs_verification) {
        showVerify(err.data);
        document.getElementById('verifyError').textContent = err.message;
      } else {
        errorEl.textContent = err.message;
        if (err.data?.account_exists) {
          prefillIdentifier(body.phone);
          accountActions.hidden = false;
        }
      }
    }
  });
});

// كود إحالة من رابط دعوة ?ref=SIKKA-XXXXXX
try {
  const refCode = new URLSearchParams(location.search).get('ref');
  const refInput = document.querySelector('#registerForm input[name="referral_code"]');
  if (refCode && refInput) refInput.value = refCode.trim().toUpperCase();
} catch {}

document.getElementById('registerGoLogin').addEventListener('click', () => showScreen('login'));
document.getElementById('registerGoRecovery').addEventListener('click', () => showScreen('forgotPassword'));

// ---------- تسجيل الدخول ----------
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('loginError');
  errorEl.textContent = '';

  const submitButton = form.querySelector('button[type="submit"]');
  await runOnce(form, submitButton, 'جاري تسجيل الدخول...', async () => {
    try {
      const data = await post('/login', {
        identifier: form.identifier.value.trim(),
        password: form.password.value,
      });
      markRegisteredBefore(); // حساب موجود قبل كده: مفيش صوت ترحيب
      saveSession(data);
    } catch (err) {
      if (err.data && err.data.needs_verification) {
        showVerify(err.data);
        document.getElementById('verifyError').textContent = err.message;
      } else {
        errorEl.textContent = err.message;
      }
    }
  });
});

// ---------- استعادة كلمة المرور ----------
async function requestRecovery(identifier, owner, button) {
  const errorEl = document.getElementById('forgotPasswordError');
  const infoEl = document.getElementById('forgotPasswordInfo');
  errorEl.textContent = '';
  infoEl.textContent = '';
  let result = null;
  await runOnce(owner, button, 'جاري إرسال كود الاستعادة...', async () => {
    try {
      result = await post('/forgot-password', { identifier });
      prefillIdentifier(identifier);
      document.getElementById('resetPasswordInfo').textContent = result.message
        || 'دخّل كود الاستعادة اللي وصلك واختار كلمة مرور جديدة.';
      document.getElementById('resetPasswordError').textContent = '';
      showScreen('resetPassword');
    } catch (err) {
      errorEl.textContent = err.message;
      document.getElementById('resetPasswordError').textContent = err.message;
    }
  });
  return result;
}

document.getElementById('forgotPasswordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  await requestRecovery(
    form.identifier.value.trim(),
    form,
    form.querySelector('button[type="submit"]'),
  );
});

document.getElementById('resendRecoveryBtn').addEventListener('click', async (e) => {
  const form = document.getElementById('resetPasswordForm');
  await requestRecovery(form.identifier.value.trim(), e.currentTarget, e.currentTarget);
});

document.getElementById('resetPasswordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('resetPasswordError');
  errorEl.textContent = '';
  const fields = form.elements;
  if (fields.password.value !== fields.confirm_password.value) {
    errorEl.textContent = 'تأكيد كلمة السر مش زي كلمة السر الجديدة';
    return;
  }
  const submitButton = form.querySelector('button[type="submit"]');
  await runOnce(form, submitButton, 'جاري تعيين كلمة المرور...', async () => {
    try {
      const data = await post('/reset-password', {
        identifier: fields.identifier.value.trim(),
        code: fields.code.value.trim(),
        password: fields.password.value,
        confirm_password: fields.confirm_password.value,
      });
      fields.code.value = '';
      fields.password.value = '';
      fields.confirm_password.value = '';
      markRegisteredBefore();
      saveSession(data);
      showToast(data.message || 'تم تعيين كلمة مرور جديدة');
    } catch (err) {
      // ما نعرضش أخطاء برمجية داخلية للمستخدم؛ الرسالة لازم تبقى مفهومة.
      errorEl.textContent = /Cannot read properties|TypeError|ReferenceError/.test(String(err?.message || ''))
        ? 'حصلت مشكلة مؤقتة في تعيين كلمة المرور، حدّث الصفحة وحاول تاني'
        : err.message;
    }
  });
});

// ---------- شاشة كودي التحقق: واتساب وإيميل ----------
function updateVerifyState(verification) {
  if (verification) pendingVerification = { ...pendingVerification, ...verification };
  const whatsappDone = pendingVerification.phone_verified === true;
  const emailDone = pendingVerification.email_verified === true;

  const whatsappStatus = document.getElementById('whatsappStatus');
  whatsappStatus.textContent = whatsappDone ? '✓ اتأكد' : 'لسه ما اتأكدش';
  whatsappStatus.classList.toggle('done', whatsappDone);
  const emailStatus = document.getElementById('emailStatus');
  emailStatus.textContent = emailDone ? '✓ اتأكد' : 'لسه ما اتأكدش';
  emailStatus.classList.toggle('done', emailDone);

  for (const [formId, done] of [['verifyWhatsappForm', whatsappDone], ['verifyEmailForm', emailDone]]) {
    const form = document.getElementById(formId);
    form.querySelectorAll('input, button').forEach((el) => { el.disabled = done; });
  }
}

function showVerify(data) {
  const payload = typeof data === 'string' ? { phone: data } : (data || {});
  pendingPhone = payload.phone || pendingPhone;
  pendingEmail = payload.email || pendingEmail;
  document.getElementById('verifyPhone').textContent = pendingPhone || '';
  document.getElementById('verifyEmail').textContent = pendingEmail || '';
  document.getElementById('verifyError').textContent = '';
  document.getElementById('verifyInfo').textContent = '';
  document.getElementById('verifyWhatsappForm').code.value = '';
  document.getElementById('verifyEmailForm').code.value = '';
  updateVerifyState(payload.verification || { phone_verified: false, email_verified: false });
  showScreen('verify');
}

async function submitVerify(channel, form) {
  const errorEl = document.getElementById('verifyError');
  const infoEl = document.getElementById('verifyInfo');
  errorEl.textContent = '';
  infoEl.textContent = '';
  const submitButton = form.querySelector('button[type="submit"]');
  await runOnce(form, submitButton, 'جاري التأكيد...', async () => {
    try {
      const data = await post('/verify', {
        phone: pendingPhone,
        channel,
        code: form.code.value.trim(),
      });
      if (data.token) {
        saveSession(data);
        return;
      }
      if (data.email) pendingEmail = data.email;
      document.getElementById('verifyEmail').textContent = pendingEmail || '';
      updateVerifyState(data.verification);
      infoEl.textContent = data.message || 'تم التأكيد، كمّل الخطوة اللي فاضلة.';
    } catch (err) {
      if (err.data && err.data.verification) updateVerifyState(err.data.verification);
      errorEl.textContent = err.message;
    }
  });
  // إعادة تطبيق حالة التأكيد حتى يظل زر القناة المؤكدة معطّلًا.
  updateVerifyState();
}

document.getElementById('verifyWhatsappForm').addEventListener('submit', (e) => {
  e.preventDefault();
  submitVerify('whatsapp', e.target);
});
document.getElementById('verifyEmailForm').addEventListener('submit', (e) => {
  e.preventDefault();
  submitVerify('email', e.target);
});

document.querySelectorAll('[data-resend]').forEach((button) => {
  button.addEventListener('click', async () => {
    const channel = button.dataset.resend;
    const infoEl = document.getElementById('verifyInfo');
    const errorEl = document.getElementById('verifyError');
    errorEl.textContent = '';
    infoEl.textContent = '';
    await runOnce(button, button, 'جاري إرسال كود جديد...', async () => {
      try {
        const data = await post('/resend', { phone: pendingPhone, channel });
        if (data.verification) updateVerifyState(data.verification);
        infoEl.textContent = channel === 'email'
          ? 'تم إرسال كود جديد على الإيميل اللي دخلته.'
          : 'تم إرسال كود جديد على واتساب للرقم اللي دخلته.';
      } catch (err) {
        if (err.data && err.data.verification) updateVerifyState(err.data.verification);
        errorEl.textContent = err.message;
      }
    });
    updateVerifyState();
  });
});

// ---------- الجلسة ----------
function saveSession(data) {
  const { token, user } = data || {};
  if (!token || !user) throw new Error('حصلت مشكلة مؤقتة في تسجيل الدخول، حاول تاني');
  localStorage.setItem(TOKEN_KEY, token);
  persistStorage();
  showHome(user);
}

// اطلب من المتصفح يحتفظ ببيانات الموقع (الجلسة) وما يمسحهاش تلقائيًا.
function persistStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  } catch { /* مش متاح في المتصفح ده */ }
}

const SIKKA_WARNING_TYPES = [
  'commission_overdue_warning', 'commission_account_closed', 'commission_permanent_ban',
          'driver_near_pickup_warning', 'ride_cancel_warning', 'cancellation_permanent_ban',
];
window.SIKKA_WARNING_TYPES = SIKKA_WARNING_TYPES;
window.SIKKA_WARNING_ICON = '/assets/sikka-warning-v79.png';
function showToast(message, options = {}) {
  const box = document.getElementById('toastBox');
  if (!box || !message) return;
  const toast = document.createElement('div');
  toast.className = 'toast' + (options.warning ? ' toast-warning' : '');
  if (options.warning) {
    const icon = document.createElement('img');
    icon.src = window.SIKKA_WARNING_ICON;
    icon.alt = 'إنذار';
    icon.className = 'toast-warning-icon';
    const text = document.createElement('span');
    text.textContent = message;
    toast.append(icon, text);
  } else {
    toast.textContent = message;
  }
  box.appendChild(toast);
  setTimeout(() => toast.remove(), options.warning ? 12000 : 6000);
}
window.showToast = showToast;

async function authFetch(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: 'Bearer ' + localStorage.getItem(TOKEN_KEY) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.account_lock?.locked) applyAccountLock(data.account_lock);
    const err = new Error(data.error || 'حصلت مشكلة، حاول تاني');
    err.data = data;
    throw err;
  }
  return data;
}
window.authFetch = authFetch;


// صفحة محفظة مستقلة تفتح من زر المحفظة في الشريط السفلي أو القائمة
async function openSikkaWallet() {
  // المحفظة قريبًا للراكب، ومفتوحة للسائق لعمليات تحويل الفلوس
  // (عمولة المنصة)، ودفع المشاوير نفسه لسه كاش والدفع أونلاين قريبًا.
  syncWalletSoonBadge();
  if (window.currentUser?.role === 'rider') {
    bottomNavWalletActive = false;
    showToast('المحفظة قريبًا للركاب — الدفع كاش الآن.');
    return false;
  }
  bottomNavWalletActive = true;
  showScreen('walletPage');
  if (window.currentUser?.role !== 'driver') return;
  // driver.js بيتحمّل ثانويًا؛ لو المحفظة اتفتحت قبله ما نسيبش
  // «جاري حساب المستحق...» معلّقة، نستنى التحميل وبعدين نحسب.
  if (typeof window.loadCaptainCommission !== 'function'
      && typeof loadSikkaSecondary === 'function') {
    await loadSikkaSecondary();
  }
  if (typeof window.loadCaptainCommission === 'function') {
    window.loadCaptainCommission();
  } else {
    const body = document.getElementById('captainCommissionBody');
    if (body) {
      body.innerHTML = '<p class="error">معرفناش نحمّل حساب المستحق دلوقتي، اقفل المحفظة وافتحها تاني.</p>';
    }
  }
  return true;
}
window.openSikkaWallet = openSikkaWallet;

let walletLogCache = [];
let walletLogFilter = 'all';
function walletTxKind(tx) {
  const type = String(tx.type || '');
  if (/topup|top_up|recharge/.test(type)) return 'topup';
  if (['ride_debit', 'family_debit'].includes(type)) return 'payment';
  if (type === 'ride_credit') return 'earning';
  if (Number(tx.amount_cents) < 0) return 'payment';
  return 'other';
}
const WALLET_TX_LABELS = {
  payment: 'دفع للكابتن', topup: 'شحن محفظة', earning: 'أرباح مشوار', other: 'حركة محفظة',
};
const RIDE_STATUS_LABELS = {
  requested: 'مطلوب', accepted: 'مقبول', arrived: 'الكابتن وصل',
  started: 'بدأ', completed: 'مكتمل', cancelled: 'ملغي',
};
function renderWalletLog() {
  const box = document.getElementById('walletPaymentLog');
  if (!box) return;
  const rows = walletLogCache.filter((tx) => walletLogFilter === 'all'
    || walletTxKind(tx) === walletLogFilter
    || (walletLogFilter === 'payment' && walletTxKind(tx) === 'earning'));
  box.innerHTML = '';
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'wallet-log-empty';
    empty.textContent = walletLogFilter === 'topup'
      ? 'لسه ما شحنتش محفظتك. اشحن من زر «اشحن المحفظة» فوق.'
      : 'لسه مفيش عمليات دفع. أول مشوار تدفعه بالمحفظة هيظهر هنا بتاريخه ومبلغه.';
    box.appendChild(empty);
    return;
  }
  rows.forEach((tx) => {
    const kind = walletTxKind(tx);
    const amount = Number(tx.amount_cents || 0) / 100;
    const row = document.createElement('div');
    row.className = `wallet-log-item wallet-log-${kind}`;
    const icon = document.createElement('span');
    icon.className = 'wallet-log-icon';
    icon.textContent = kind === 'topup' ? '＋' : kind === 'payment' ? '−' : '✓';
    const main = document.createElement('div');
    main.className = 'wallet-log-main';
    const title = document.createElement('strong');
    title.textContent = WALLET_TX_LABELS[kind]
      + (tx.counterparty_name && kind === 'payment' ? ` — ${tx.counterparty_name}` : '')
      + (tx.counterparty_name && kind === 'earning' ? ` — من ${tx.counterparty_name}` : '');
    const sub = document.createElement('small');
    const route = tx.pickup_label || tx.dest_label
      ? `${window.sikkaRidePlaceLabel(tx, 'pickup')} ← ${window.sikkaRidePlaceLabel(tx, 'dest')}`
      : (tx.description || '');
    const when = tx.created_at
      ? new Date(tx.created_at).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' })
      : '';
    sub.textContent = [route, when].filter(Boolean).join(' • ');
    main.append(title, sub);
    const side = document.createElement('div');
    side.className = 'wallet-log-side';
    const value = document.createElement('strong');
    value.textContent = `${amount >= 0 ? '+' : '−'}${Math.abs(amount).toFixed(2)} جنيه`;
    const status = document.createElement('small');
    status.textContent = tx.ride_id
      ? `#${tx.ride_id}${tx.ride_status ? ' • ' + (RIDE_STATUS_LABELS[tx.ride_status] || tx.ride_status) : ''}`
      : 'تمت بنجاح';
    side.append(value, status);
    row.append(icon, main, side);
    box.appendChild(row);
  });
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-wallet-filter]');
  if (!btn) return;
  walletLogFilter = btn.dataset.walletFilter;
  document.querySelectorAll('[data-wallet-filter]').forEach((b) =>
    b.classList.toggle('active', b === btn));
  renderWalletLog();
});

async function loadWallet() {
  if (!localStorage.getItem(TOKEN_KEY)) return;
  try {
    const data = await authFetch('/api/wallet');
    const balance = Number(data.balance || 0).toFixed(2);
    const pageBalance = document.getElementById('walletPageBalance');
    if (pageBalance) pageBalance.textContent = `${balance} جنيه`;
    const pct = Number(data.commission_percent ?? 10);
    const commissionText = document.getElementById('walletCommissionText');
    if (commissionText) commissionText.textContent =
      `الكابتن بيستلم سعر المشوار بعد خصم عمولة المنصة (${pct}%) في محفظته على طول، وتقدر تشوف العملية في سجل الدفع تحت.`;
    const example = document.getElementById('walletExample');
    if (example) example.textContent =
      `مثال: مشوار بـ100 جنيه — بيتخصم 100 من محفظتك، الكابتن بيستلم ${(100 - pct).toFixed(0)}، وعمولة المنصة ${pct.toFixed(0)}.`;
    walletLogCache = data.transactions || [];
    renderWalletLog();
    const rideBalance = document.getElementById('rideWalletBalance');
    if (rideBalance) rideBalance.textContent = SIKKA_CASH_ONLY ? 'الدفع كاش الآن — والدفع أونلاين قريبًا.' : `رصيد المحفظة الداخلية: ${balance} جنيه`;
    const testTopup = document.getElementById('testTopupBtn');
    if (testTopup) testTopup.style.display = data.test_topup_enabled ? '' : 'none';
  } catch {}
}
window.loadWallet = loadWallet;

document.getElementById('testTopupBtn')?.addEventListener('click', async () => {
  const amount = Number(prompt('مبلغ الشحن التجريبي بالجنيه؟'));
  if (!amount) return;
  try {
    await authFetch('/api/wallet/test-topup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount }),
    });
    showToast('تم الشحن التجريبي');
    loadWallet();
  } catch (err) { alert(err.message); }
});

async function connectEvents() {
  if (!localStorage.getItem(TOKEN_KEY) || eventSource) return;
  try {
    const { ticket } = await authFetch('/api/events/ticket', { method: 'POST' });
    eventSource = new EventSource('/api/events?ticket=' + encodeURIComponent(ticket));
    eventSource.addEventListener('ride', (event) => {
      let data = {};
      try { data = JSON.parse(event.data); } catch {}
      if (data.message) {
        // إنذار عمولة المنصة جوه التطبيق: أيقونة مثلث التحذير وصوت الإنذار
        // المخصوص بدل صوت الإشعار العادي، ويبقى ظاهر وقت أطول.
        const warning = SIKKA_WARNING_TYPES.includes(data.type);
        showToast(data.message, { warning });
        if (warning && typeof window.playSikkaWarningSound === 'function') window.playSikkaWarningSound();
        else if (typeof window.playSikkaNotificationSound === 'function') window.playSikkaNotificationSound();
      }
      if (['commission_account_closed', 'commission_permanent_ban'].includes(data.type)) {
        applyAccountLock(data.account_lock || {
          locked: true,
          status: data.type === 'commission_permanent_ban' ? 'permanent' : 'closed',
          permanent: data.type === 'commission_permanent_ban',
          message: data.message,
        });
        disconnectEvents();
      }
      if (typeof window.updateNotifBadge === 'function' && data.unread_count !== undefined) window.updateNotifBadge(data.unread_count);
      if (typeof loadRides === 'function' && document.getElementById('rides').classList.contains('active')) loadRides();
      if (typeof loadAvailableRides === 'function' && document.getElementById('drivers').classList.contains('active')) loadAvailableRides();
      if (typeof loadDriverRides === 'function' && document.getElementById('driverRides').classList.contains('active')) loadDriverRides();
      if (data.type === 'ride_completed') loadWallet();
    });
    eventSource.onerror = () => {
      eventSource.close(); eventSource = null;
      clearTimeout(eventReconnectTimer);
      if (localStorage.getItem(TOKEN_KEY)) eventReconnectTimer = setTimeout(connectEvents, 5000);
    };
  } catch {
    clearTimeout(eventReconnectTimer);
    if (localStorage.getItem(TOKEN_KEY)) eventReconnectTimer = setTimeout(connectEvents, 5000);
  }
}
function disconnectEvents() {
  clearTimeout(eventReconnectTimer);
  if (eventSource) eventSource.close();
  eventSource = null;
}

function showHome(user) {
  window.currentUser = user;
  document.body.dataset.sikkaRole = user.role === 'driver' ? 'driver' : user.role === 'admin' ? 'admin' : 'rider';
  const welcomeName = document.getElementById('welcomeName');
  if (welcomeName) welcomeName.textContent = `أهلاً يا ${user.full_name || ''}`;
  const roleText = document.getElementById('roleText');
  if (roleText) roleText.textContent =
    user.role === 'driver' ? 'حسابك: سواق' : user.role === 'admin' ? 'حسابك: إدارة' : 'حسابك: راكب';
  // العنصر قد يغيب مع كاش HTML أقدم/أحدث؛ غيابه لا يجب أن يكسر الدخول أو الاستعادة.
  const adminActions = document.getElementById('adminActions');
  if (adminActions) adminActions.style.display = user.role === 'admin' ? '' : 'none';
  if (user.account_lock?.locked) {
    applyAccountLock(user.account_lock);
    return;
  }
  clearAccountLock();
  showScreen('home');
  loadWallet();
  connectEvents();
  if (typeof window.refreshDrawerProfile === 'function') window.refreshDrawerProfile();
}

async function logout() {
  clearAccountLock();
  if (typeof window.closeDrawer === 'function') window.closeDrawer();
  disconnectEvents();
  const token = localStorage.getItem(TOKEN_KEY);
  window.currentUser = null;

// قفل الحساب بعد إنذارات تأخير الدفع: رسالة فوق المنصة كلها فيها
// زرارين بس، التواصل مع الإدارة والخروج من المنصة. السيرفر بيقفل
// كل API تاني، والواجهة هنا تمنع أي تنقل غير شاشة التواصل.
let sikkaAccountLock = null;
let sikkaAccountLockCheckAt = 0;
function accountLockMeta(lock) {
  const parts = [];
  if (lock?.closure_count) parts.push(`مرات الإغلاق: ${lock.closure_count} من 3`);
  if (Number(lock?.fine) > 0) parts.push(`غرامة إعادة التشغيل: ${Number(lock.fine).toFixed(2)} جنيه`);
  if (Number(lock?.unpaid_at_closure) > 0) {
    parts.push(`القيمة غير المحولة وقت القفل: ${Number(lock.unpaid_at_closure).toFixed(2)} جنيه`);
  }
  return parts.join(' • ');
}
function applyAccountLock(lock, options = {}) {
  if (!lock?.locked) return false;
  sikkaAccountLock = lock;
  if (window.currentUser) {
    window.currentUser.account_locked = true;
    window.currentUser.account_lock = lock;
  }
  document.body.classList.add('sikka-account-locked');
  const overlay = document.getElementById('accountLockOverlay');
  const title = document.getElementById('accountLockTitle');
  const message = document.getElementById('accountLockMessage');
  const meta = document.getElementById('accountLockMeta');
  if (title) title.textContent = lock.permanent ? 'حسابك مقفول نهائيًا' : 'حسابك مقفول';
  if (message) message.textContent = lock.message ||
    'مش هتقدر تستخدم أي حاجة في المنصة غير التواصل مع الإدارة أو الخروج منها.';
  if (meta) meta.textContent = accountLockMeta(lock);
  if (overlay) overlay.hidden = Boolean(options.supportOpen);
  const nav = document.getElementById('sikkaBottomNav');
  if (nav) nav.hidden = true;
  if (typeof window.closeDrawer === 'function') window.closeDrawer();
  if (!options.supportOpen) {
    document.getElementById('accountLockContactBtn')?.focus?.();
  }
  return true;
}
function clearAccountLock() {
  sikkaAccountLock = null;
  document.body.classList.remove('sikka-account-locked');
  const overlay = document.getElementById('accountLockOverlay');
  if (overlay) overlay.hidden = true;
  if (window.currentUser) {
    window.currentUser.account_locked = false;
    window.currentUser.account_lock = null;
  }
}
async function refreshAccountLock() {
  const now = Date.now();
  if (!sikkaAccountLock || now - sikkaAccountLockCheckAt < 5000) return;
  sikkaAccountLockCheckAt = now;
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return;
  try {
    const res = await fetch(API + '/me', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.user && !data.user.account_lock?.locked) {
      clearAccountLock();
      showHome(data.user);
    } else if (data.user?.account_lock?.locked) {
      applyAccountLock(data.user.account_lock);
    }
  } catch { /* القفل يفضل ظاهر لحد ما السيرفر يرد */ }
}
window.applySikkaAccountLock = applyAccountLock;
window.clearSikkaAccountLock = clearAccountLock;
  delete document.body.dataset.sikkaRole;
  localStorage.removeItem(TOKEN_KEY);
  showScreen('landing');
  // إلغاء الجلسة على السيرفر ومسح كوكي التحديث، فالتوكن القديم ما يرجعش.
  try {
    await fetch(API + '/logout', {
      method: 'POST',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
  } catch { /* الجلسة المحلية اتمسحت خلاص */ }
}
window.logout = logout;
document.getElementById('logoutBtn')?.addEventListener('click', logout);
document.getElementById('riderLogoutBtn')?.addEventListener('click', logout);

// ---------- جلسة محفوظة: إعادة الفتح ترجع الحساب على طول ----------
// التوكن محفوظ 90 يوم وبيتجدد مع الاستخدام، وكوكي تحديث HttpOnly
// بترجع الجلسة حتى لو التخزين المحلي اتمسح. فشل الشبكة/بطء السيرفر
// ما يمسحش الجلسة أبدًا؛ المسح بس لو السيرفر رفضها فعلًا (401).
async function fetchSessionOnce(path, token) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), 12000) : null;
  try {
    const res = await fetch(API + path, {
      method: path === '/refresh' ? 'POST' : 'GET',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      signal: controller?.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

(async function restoreSession() {
  let token = localStorage.getItem(TOKEN_KEY);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      let { res, data } = token
        ? await fetchSessionOnce('/me', token)
        : await fetchSessionOnce('/refresh', null);
      // توكن وصول منتهي/ملغي: جرّب كوكي التحديث قبل ما نستسلم.
      if ((res.status === 401 || res.status === 403) && token) {
        ({ res, data } = await fetchSessionOnce('/refresh', null));
      }
      if (res.ok && data.user) {
        markRegisteredBefore();
        if (data.token) localStorage.setItem(TOKEN_KEY, data.token);
        persistStorage();
        showHome(data.user);
        return;
      }
      if (res.status === 401 || res.status === 403) {
        // السيرفر رفض الجلسة فعلًا: امسحها وارجع لصفحة التعريف.
        localStorage.removeItem(TOKEN_KEY);
        const active = document.querySelector('.screen.active')?.id;
        if (active === 'landing' || active === 'welcome') showScreen('landing');
        else document.documentElement.classList.remove('sikka-restoring');
        return;
      }
      throw new Error('session restore retry');
    } catch {
      // شبكة/سيرفر بيصحى: الجلسة تفضل محفوظة ونحاول تاني.
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        token = localStorage.getItem(TOKEN_KEY);
        continue;
      }
      document.documentElement.classList.remove('sikka-restoring');
      const active = document.querySelector('.screen.active')?.id;
      if (!window.currentUser && (active === 'landing' || active === 'welcome')) {
        showScreen('landing');
        showToast('جلستك محفوظة، بس النت بطيء دلوقتي. اقفل وافتح تاني وهترجع على طول.');
      }
    }
  }
})();

// زر تنزيل التطبيق في الـlanding: يستخدم نفس منطق pwa.js لو اتحمّل،
// ومواضع التنزيل الحالية (welcome/ride/drawer/drivers/history) زي ما هي.
document.getElementById('landingInstallBtn')?.addEventListener('click', () => {
  if (typeof window.installSikkaApp === 'function') window.installSikkaApp();
  else showToast('لتثبيت Sikka: من قائمة المتصفح اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».');
});

// فقاعة التواصل مع الأدمن: تفتح محادثة الدعم اللي الأدمن بيرد منها.
document.getElementById('adminContactBubble')?.addEventListener('click', async () => {
  if (!window.currentUser) {
    showToast('سجّل دخولك الأول عشان تتواصل مع الأدمن.');
    showScreen('login');
    return;
  }
  await loadSikkaSecondary();
  if (typeof window.openSikkaDrawerAction === 'function') window.openSikkaDrawerAction('support');
  else showScreen('support');
});

document.getElementById('accountLockContactBtn')?.addEventListener('click', async () => {
  if (!sikkaAccountLock) return;
  applyAccountLock(sikkaAccountLock, { supportOpen: true });
  await loadSikkaSecondary();
  if (typeof window.openSikkaDrawerAction === 'function') {
    window.openSikkaDrawerAction('support');
  } else {
    showScreen('support');
  }
});
document.getElementById('accountLockLogoutBtn')?.addEventListener('click', logout);

// ---------- تحميل أسرع: الأساسي أولًا والثانوي عند الحاجة/الخمول ----------
// notification-sound.js بيتحمّل مبكرًا من index.html قبل app.js، عشان
// دالة صوت الإشعار تبقى جاهزة قبل أي حدث SSE/Push وما يفوتش أول إشعار.
// شاشة الدخول والاستعادة تحتاج app.js فقط. باقي الملفات (~620KB قبل الضغط)
// كانت بتتنفذ قبل ما المستخدم يقدر يتفاعل؛ دلوقتي بتتحمل بعد الخمول،
// أو فورًا لو فيه جلسة/ضغطة على وظيفة ثانوية، وبنفس ترتيب الاعتماديات.
const SIKKA_SECONDARY_SCRIPTS = [
  'js/leaflet.js?v=104',
  'js/rides.js?v=104', 'js/driver.js?v=104', 'js/admin.js?v=104', 'js/drawer.js?v=104',
  'js/features.js?v=104', 'js/growth.js?v=104', 'js/expansion.js?v=104',
  'js/home-dashboard.js?v=104', 'js/simple-ui.js?v=104',
];
let sikkaSecondaryPromise = null;
function loadSikkaSecondary() {
  if (sikkaSecondaryPromise) return sikkaSecondaryPromise;
  sikkaSecondaryPromise = Promise.all(SIKKA_SECONDARY_SCRIPTS.map((src) => new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = false; // يحافظ على ترتيب التنفيذ الأصلي
    script.onload = resolve;
    script.onerror = resolve; // فشل ملف ثانوي لا يكسر الدخول
    document.body.appendChild(script);
  }))).then(() => {
    document.documentElement.classList.add('sikka-secondary-ready');
    window.dispatchEvent(new Event('sikka:secondary-ready'));
  });
  return sikkaSecondaryPromise;
}
window.loadSikkaSecondary = loadSikkaSecondary;
function scheduleSikkaSecondary() {
  if (localStorage.getItem(TOKEN_KEY)) {
    // جلسة محفوظة: حمّل الثانوي بعد أول رسم مباشرة من غير تعطيل الاستعادة.
    setTimeout(loadSikkaSecondary, 0);
  } else if ('requestIdleCallback' in window) {
    requestIdleCallback(loadSikkaSecondary, { timeout: 1800 });
  } else {
    setTimeout(loadSikkaSecondary, 1200);
  }
}
scheduleSikkaSecondary();
document.addEventListener('click', (e) => {
  const opener = e.target.closest(
    '[data-growth-open], [data-expansion-open], [data-drawer-action], [data-open-drawer], #riderMenuBtn',
  );
  if (!opener || document.documentElement.classList.contains('sikka-secondary-ready')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  loadSikkaSecondary().then(() => opener.click());
}, true);

let leafletPromise = null;
function ensureLeaflet() {
  if (window.L?.map) return Promise.resolve(window.L);
  if (!leafletPromise) {
    leafletPromise = loadSikkaSecondary().then(() => window.L || null);
  }
  return leafletPromise;
}
window.ensureSikkaLeaflet = ensureLeaflet;


// العنوان الحقيقي للمكان في كل الشاشات: لو رحلة قديمة لسه وصفها عام،
// نعرض إحداثياتها بدل «موقعي الحالي»/«وجهة محددة من الخريطة» لحد ما
// السيرفر يترجمها لاسم شارع/حي/مدينة ويحفظه.
const SIKKA_GENERIC_PLACE_LABELS = new Set([
  'موقعي الحالي', 'وجهة محددة من الخريطة', 'نقطة التقاط محددة من الخريطة',
  'نقطة الالتقاط', 'نقطة الانطلاق', 'الانطلاق', 'الوجهة', 'محطة في الطريق',
  'جاري تحديد اسم المكان...', 'جاري تحديد مكانك...',
]);
function sikkaIsGenericPlaceLabel(label) {
  const clean = String(label || '').trim().replace(/\s+/g, ' ');
  return !clean || SIKKA_GENERIC_PLACE_LABELS.has(clean)
    || /^(نقطة الانطلاق|نقطة الالتقاط|الوجهة|الانطلاق)\s*[—\-–:]/.test(clean);
}
function sikkaCoordinateLabel(lat, lng) {
  const a = Number(lat); const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b)
    ? `إحداثيات ${a.toFixed(5)}, ${b.toFixed(5)}` : 'مكان على الخريطة';
}
window.sikkaRidePlaceLabel = function sikkaRidePlaceLabel(ride, kind) {
  if (!ride) return 'مكان على الخريطة';
  const label = kind === 'dest' ? ride.dest_label : ride.pickup_label;
  if (!sikkaIsGenericPlaceLabel(label)) return label;
  return kind === 'dest'
    ? sikkaCoordinateLabel(ride.dest_lat, ride.dest_lng)
    : sikkaCoordinateLabel(ride.pickup_lat, ride.pickup_lng);
};

// ---------- شاشة طلب المشوار ----------
let map = null;
let myPos = null; // نقطة الالتقاط المختارة
let currentPos = null; // موقع العميل الحالي الفعلي
let destPos = null;
let destMarker = null;
let pickupMarker = null;
let currentMarker = null;
let walkingLine = null;
let walkingSeq = 0;
let locationWatchId = null;
let routeLine = null;
let pickupLabel = 'جاري تحديد مكانك...';
let destLabel = '';
let pickupAddressSeq = 0;
let destAddressSeq = 0;
let routeEstimate = null;
let routeRequestSeq = 0;
let placeSearchTimer = null;
let pickingPickup = false;
let rideType = 'city';
let destinationDragging = false;
let suppressMapClickUntil = 0;

// ---------- خريطة مصر بس ----------
// المشروع شغال داخل مصر فقط: الخريطة ما تطلعش بره حدود مصر، وأقل زوم
// بيبين مصر كلها على قد الشاشة (مش خريطة العالم)، واللي بره مصر متغطي
// بقناع بلون خلفية الخريطة فما يبانش غير مصر.
const EGYPT_BOUNDS = [[21.99, 24.70], [31.67, 36.90]];
// حدود مصر التقريبية (مع هامش صغير لبره عشان ما نقصش أي مدينة حدودية)
const EGYPT_OUTLINE = [
  [31.60, 25.05], [31.45, 27.20], [31.35, 29.90], [31.65, 30.80],
  [31.60, 31.90], [31.40, 32.35], [31.25, 33.90], [31.35, 34.30],
  [29.55, 34.95], [28.50, 34.55], [27.85, 34.45], [27.30, 33.95],
  [25.10, 35.00], [23.50, 35.80], [22.20, 36.70], [21.99, 36.90],
  [21.99, 24.99], [31.55, 24.99],
];
function isInEgypt(pos) {
  return Array.isArray(pos) && pos[0] >= EGYPT_BOUNDS[0][0] && pos[0] <= EGYPT_BOUNDS[1][0]
    && pos[1] >= EGYPT_BOUNDS[0][1] && pos[1] <= EGYPT_BOUNDS[1][1];
}
function egyptMapOptions(extra = {}) {
  return {
    ...extra,
    minZoom: 5,
    maxZoom: 19,
    maxBounds: EGYPT_BOUNDS,
    maxBoundsViscosity: 1.0,
    worldCopyJump: false,
  };
}
function restrictMapToEgypt(m) {
  if (!m || !window.L) return m;
  m.setMaxBounds(EGYPT_BOUNDS);
  m.options.maxBoundsViscosity = 1.0;
  m.options.worldCopyJump = false;
  // أقل زوم = الزوم اللي مصر كلها تبان فيه على قد الشاشة، ويتظبط مع
  // تغيير حجم الشاشة عشان ما ينفعش التصغير لخريطة العالم أبدًا.
  const fitMinZoom = () => {
    try {
      const size = m.getSize();
      if (!size || size.x < 10 || size.y < 10) return;
      // حساب يدوي عشان getBoundsZoom بيتحبس عند أقل زوم الحالي
      const nw = m.project([EGYPT_BOUNDS[1][0], EGYPT_BOUNDS[0][1]], 0);
      const se = m.project([EGYPT_BOUNDS[0][0], EGYPT_BOUNDS[1][1]], 0);
      const scale = Math.min(size.x / (se.x - nw.x), size.y / (se.y - nw.y));
      const z = Math.floor(Math.log2(scale));
      if (Number.isFinite(z)) m.setMinZoom(Math.max(5, Math.min(7, z)));
    } catch { /* الخريطة لسه بتتهيأ */ }
  };
  fitMinZoom();
  m.on('resize', fitMinZoom);
  if (!m._sikkaEgyptMask) {
    m._sikkaEgyptMask = L.polygon(
      [[[-85, -180], [-85, 180], [85, 180], [85, -180]], EGYPT_OUTLINE],
      { stroke: false, fillColor: '#eef3f0', fillOpacity: 1, interactive: false },
    ).addTo(m);
  }
  return m;
}
window.SikkaEgyptMap = { bounds: EGYPT_BOUNDS, outline: EGYPT_OUTLINE, isInEgypt, options: egyptMapOptions, restrict: restrictMapToEgypt };

let rideMapSizeTimers = [];
let rideMapResizeObserver = null;
function refreshRideMapSize() {
  if (!map) return;
  rideMapSizeTimers.forEach(clearTimeout);
  rideMapSizeTimers = [];
  const run = () => {
    const el = document.getElementById('map');
    if (!map || !el || el.clientWidth < 1 || el.clientHeight < 1) return;
    map.invalidateSize({ animate: false });
  };
  requestAnimationFrame(run);
  // Layout/fonts/sheet transitions can settle after the first frame.
  rideMapSizeTimers.push(setTimeout(run, 90), setTimeout(run, 340));
}
function observeRideMapSize() {
  if (rideMapResizeObserver || typeof ResizeObserver === 'undefined') return;
  const mapEl = document.getElementById('map');
  const rideScreen = document.getElementById('ride');
  if (!mapEl) return;
  rideMapResizeObserver = new ResizeObserver(() => refreshRideMapSize());
  rideMapResizeObserver.observe(mapEl);
  if (rideScreen) rideMapResizeObserver.observe(rideScreen);
}

// الضغط على الخريطة يُنزل اللوحة السفلية لتظهر الخريطة كاملة،
// والإفلات يعيد اللوحة تلقائيًا. تأخير قصير جدًا يمنع الوميض عند النقر السريع
// دون التأثير على سحب الخريطة أو اختيار نقطة بالضغط.
(function setupMapPressSheet() {
  const rideScreen = document.getElementById('ride');
  const mapEl = document.getElementById('map');
  if (!rideScreen || !mapEl) return;

  const activePointers = new Set();
  let showTimer = null;
  let sizeTimers = [];

  function scheduleMapSizeRefresh() {
    sizeTimers.forEach(clearTimeout);
    sizeTimers = [];
    refreshRideMapSize();
    // بعد انتهاء حركة اللوحة/تمدد الخريطة على الكمبيوتر
    sizeTimers.push(setTimeout(refreshRideMapSize, 300));
  }

  function setPressed(pressed) {
    if (rideScreen.classList.contains('map-pressed') === pressed) return;
    rideScreen.classList.toggle('map-pressed', pressed);
    scheduleMapSizeRefresh();
  }

  function pressStarted(id) {
    const wasEmpty = activePointers.size === 0;
    activePointers.add(id);
    if (!wasEmpty) return;
    clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      if (activePointers.size > 0) setPressed(true);
    }, 70);
  }

  function pressEnded(id) {
    if (id !== undefined) activePointers.delete(id);
    else activePointers.clear();
    if (activePointers.size > 0) return;
    clearTimeout(showTimer);
    setPressed(false);
  }

  function isMapSurface(event) {
    // أزرار وروابط Leaflet داخل الخريطة لا تُخفي اللوحة
    return !event.target.closest?.('.leaflet-control, button, a, input, select, textarea');
  }

  document.getElementById('riderSheet')?.addEventListener('transitionend', (event) => {
    if (event.propertyName === 'transform') refreshRideMapSize();
  });

  if (window.PointerEvent) {
    mapEl.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary && event.pointerType === 'mouse') return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (!isMapSurface(event)) return;
      pressStarted(event.pointerId);
    });
    window.addEventListener('pointerup', (event) => pressEnded(event.pointerId));
    window.addEventListener('pointercancel', (event) => pressEnded(event.pointerId));
    mapEl.addEventListener('pointerleave', (event) => {
      // خروج مؤشر الفأرة أثناء الضغط يعيد اللوحة؛ اللمس ينتهي بـ pointerup/cancel
      if (event.pointerType === 'mouse') pressEnded(event.pointerId);
    });
  } else {
    mapEl.addEventListener('touchstart', (event) => {
      if (!isMapSurface(event)) return;
      for (const touch of event.changedTouches) pressStarted(touch.identifier);
    }, { passive: true });
    const endTouch = (event) => {
      for (const touch of event.changedTouches) pressEnded(touch.identifier);
    };
    window.addEventListener('touchend', endTouch, { passive: true });
    window.addEventListener('touchcancel', endTouch, { passive: true });
    mapEl.addEventListener('mousedown', (event) => {
      if (event.button === 0 && isMapSurface(event)) pressStarted('mouse');
    });
    window.addEventListener('mouseup', () => pressEnded('mouse'));
  }

  window.addEventListener('blur', () => pressEnded());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pressEnded();
  });
})();

function clearWalkingGuide() {
  if (walkingLine) { walkingLine.remove(); walkingLine = null; }
}

// خط منقط رمادي من موقع العميل الحالي إلى نقطة الالتقاط من غير أرقام على الخريطة،
// مثل inDrive. يرسم خطًا مستقيمًا تقريبيًا فورًا ثم يستبدله بمسار مشي OSRM foot.
async function updateWalkingGuide() {
  const seq = ++walkingSeq;
  if (destinationDragging || !map || !currentPos || !myPos) { clearWalkingGuide(); return; }
  const straightMeters = distanceKm(currentPos, myPos) * 1000;
  if (straightMeters < 25) { clearWalkingGuide(); return; }

  const draw = (geometry, meters, approximate) => {
    clearWalkingGuide();
    walkingLine = L.polyline(geometry, {
      color: '#9aa0a6', weight: 4, opacity: 0.95,
      dashArray: '2 10', lineCap: 'round', interactive: false,
    }).addTo(map);
  };

  draw([currentPos, myPos], straightMeters, true);
  try {
    const estimate = await authFetch('/api/geo/route', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: 'foot',
        pickup: { lat: currentPos[0], lng: currentPos[1] },
        dest: { lat: myPos[0], lng: myPos[1] },
      }),
    });
    if (seq !== walkingSeq || !currentPos || !myPos) return;
    if (estimate?.geometry?.length > 1 && Number.isFinite(estimate.distance_km)) {
      draw(estimate.geometry, estimate.distance_km * 1000, estimate.source === 'fallback');
    }
  } catch {
    // يبقى الخط المستقيم التقريبي ظاهرًا
  }
}

function setCurrentPos(pos) {
  currentPos = pos;
  if (map) {
    if (currentMarker) currentMarker.setLatLng(currentPos);
    else {
      currentMarker = L.marker(currentPos, {
        interactive: false, keyboard: false,
        icon: L.divIcon({
          className: 'current-location-icon',
          html: '<span class="current-location-dot"></span>',
          iconSize: [26, 26], iconAnchor: [13, 13],
        }),
      }).addTo(map);
    }
  }
  updateWalkingGuide();
}

// اسم المكان الحقيقي لنقطة الخريطة/GPS: شارع وحي ومدينة من السيرفر،
// مش وصف عام. لو الخدمة وقعت نعرض الإحداثيات عشان المكان يفضل معروف.
async function resolvePlaceAddress(pos, label) {
  if (label && !sikkaIsGenericPlaceLabel(label)) return label;
  try {
    const data = await authFetch(`/api/geo/reverse?lat=${pos[0]}&lng=${pos[1]}`);
    if (data?.label && !sikkaIsGenericPlaceLabel(data.label)) return data.label;
  } catch { /* الإحداثيات تحت */ }
  return sikkaCoordinateLabel(pos[0], pos[1]);
}
window.sikkaResolvePlaceAddress = resolvePlaceAddress;

function setPickup(pos, label, center = false) {
  myPos = pos;
  const seq = ++pickupAddressSeq;
  pickupLabel = label && !sikkaIsGenericPlaceLabel(label) ? label : 'جاري تحديد اسم المكان...';
  const pickupRowText = document.getElementById('pickupRowText');
  if (pickupRowText) pickupRowText.textContent = pickupLabel;
  if (map) {
    if (pickupMarker) { pickupMarker.setLatLng(myPos); pickupMarker.setIcon(pickupPinIcon()); }
    else pickupMarker = L.marker(myPos, { icon: pickupPinIcon(), zIndexOffset: 900 }).addTo(map);
    pickupMarker.bindPopup(pickupLabel);
    if (center) map.setView(myPos, Math.max(map.getZoom(), 15));
  }
  if (sikkaIsGenericPlaceLabel(label)) {
    resolvePlaceAddress(pos, label).then((address) => {
      if (seq !== pickupAddressSeq || !myPos || myPos[0] !== pos[0] || myPos[1] !== pos[1]) return;
      pickupLabel = address;
      const rowText = document.getElementById('pickupRowText');
      if (rowText) rowText.textContent = address;
      if (pickupMarker) pickupMarker.bindPopup(address);
    });
  }
  updateWalkingGuide();
  updateRideInfo({ fit: false });
}

function locateMe(center = true) {
  const hint = document.getElementById('rideHint');
  if (!navigator.geolocation) {
    hint.textContent = 'المتصفح مش داعم تحديد الموقع، اختار نقطة الالتقاط من الخريطة';
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const here = [pos.coords.latitude, pos.coords.longitude];
      if (!isInEgypt(here)) {
        hint.textContent = 'سكة شغالة داخل مصر بس، اختار نقطة الالتقاط من الخريطة';
        updateRideInfo();
        return;
      }
      setCurrentPos(here);
      setPickup(here, null, center);
      hint.textContent = destPos ? `الوجهة: ${destLabel}` : 'ابحث عن وجهتك أو اسحب على الخريطة لتحديدها';
      // تتبع موقع العميل أثناء المشي لتحديث الخط المنقط دون تحريك نقطة الالتقاط
      if (locationWatchId === null && navigator.geolocation.watchPosition) {
        locationWatchId = navigator.geolocation.watchPosition(
          (next) => setCurrentPos([next.coords.latitude, next.coords.longitude]),
          () => {},
          { enableHighAccuracy: true, maximumAge: 10000 }
        );
      }
    },
    () => {
      hint.textContent = 'مقدرناش نحدد موقعك، اضغط بطاقة نقطة الالتقاط ثم اختار مكانها من الخريطة';
      updateRideInfo();
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
}


const DESTINATION_DRAG_COLOR = '#8a8f98'; // رمادي منقط أثناء السحب
const DESTINATION_SET_COLOR = '#e8112d'; // أحمر متوهج بعد تحديد الوجهة مثل الإعلان

// دبوس بداية GPS: نقطة زرقاء نابضة بهالة وشارة «البداية»، ظاهر دايمًا
function pickupPinIcon() {
  return L.divIcon({
    className: 'pickup-pin-icon',
    html: '<span class="pickup-pin gps-start-pin" aria-hidden="true"><span class="gps-start-halo"></span><span class="gps-start-dot"></span><span class="gps-start-label">البداية</span></span>',
    iconSize: [76, 76],
    iconAnchor: [38, 38],
  });
}

function destinationPinIcon(dragging = false) {
  return L.divIcon({
    className: 'destination-pin-icon',
    html: `<span class="destination-pin${dragging ? ' dragging' : ''}" aria-hidden="true"></span>`,
    iconSize: [42, 42],
    iconAnchor: [21, 40],
  });
}

function ensureDestinationMarker(pos, dragging = false) {
  if (!map) return null;
  if (destMarker) {
    destMarker.setLatLng(pos);
    destMarker.setIcon(destinationPinIcon(dragging));
  } else {
    destMarker = L.marker(pos, {
      icon: destinationPinIcon(dragging), interactive: false, keyboard: false, zIndexOffset: 1000,
    }).addTo(map);
  }
  return destMarker;
}

// مسار أحمر عريض متوهج مثل الإعلان: طبقة توهج شفافة تحت الخط الأساسي.
// أثناء السحب يبقى رماديًا منقطًا حتى الإفلات.
function drawRouteLine(points, color, dashed = false) {
  const layers = [];
  if (!dashed) {
    layers.push(L.polyline(points, {
      color, weight: 13, opacity: 0.32, lineCap: 'round', lineJoin: 'round',
      interactive: false, className: 'route-glow-line',
    }));
  }
  layers.push(L.polyline(points, {
    color, weight: dashed ? 6 : 6.5, opacity: 0.98,
    dashArray: dashed ? '2 10' : null, lineCap: 'round', lineJoin: 'round',
    interactive: false, className: dashed ? '' : 'route-main-line',
  }));
  return L.featureGroup(layers).addTo(map);
}

function drawDestinationGuide(pos, color) {
  if (!map || !pos) return;
  const start = myPos || currentPos || [map.getCenter().lat, map.getCenter().lng];
  if (routeLine) routeLine.remove();
  routeLine = drawRouteLine([start, pos], color, color === DESTINATION_DRAG_COLOR);
}

// الضغط والسحب على الخريطة يحرّك أيقونة الوجهة مع الإصبع/المؤشر ويخرج منها
// خط رمادي منقط من نقطة الالتقاط؛ عند الإفلات تتحدد الوجهة ويتحول الخط
// لأحمر متوهج. النقر القصير المباشر يحدد الوجهة فورًا أيضًا. سحب الخريطة
// نفسها معطّل لهذا الغرض، مع تحريك تلقائي عند الاقتراب من الحواف وبقاء
// التكبير بالقرص/العجلة/النقر المزدوج.
function setupDestinationDrag() {
  const mapEl = document.getElementById('map');
  if (!map || !mapEl || mapEl.dataset.destinationDragReady) return;
  mapEl.dataset.destinationDragReady = 'true';
  map.dragging.disable();

  let session = null;
  let pinchPointers = new Set();

  const isMapSurface = (event) => !event.target.closest?.(
    '.leaflet-control, .leaflet-popup, button, a, input, select, textarea'
  );
  const posFromEvent = (event) => {
    const latlng = map.mouseEventToLatLng(event);
    return [latlng.lat, latlng.lng];
  };

  function renderSession() {
    if (!session) return;
    if (session.target === 'pickup') {
      if (pickupMarker) { pickupMarker.setLatLng(session.pos); pickupMarker.setIcon(pickupPinIcon()); }
      else pickupMarker = L.marker(session.pos, { icon: pickupPinIcon(), interactive: false, keyboard: false, zIndexOffset: 900 }).addTo(map);
      const start = currentPos || destPos || [map.getCenter().lat, map.getCenter().lng];
      if (routeLine) routeLine.remove();
      routeLine = drawRouteLine([start, session.pos], DESTINATION_DRAG_COLOR, true);
    } else {
      ensureDestinationMarker(session.pos, true);
      drawDestinationGuide(session.pos, DESTINATION_DRAG_COLOR);
    }
  }

  function edgePanLoop() {
    if (!session) return;
    const rect = mapEl.getBoundingClientRect();
    const margin = 56;
    const maxSpeed = 14;
    let dx = 0;
    let dy = 0;
    if (session.clientX < rect.left + margin) dx = -Math.ceil(maxSpeed * (1 - Math.max(0, session.clientX - rect.left) / margin));
    else if (session.clientX > rect.right - margin) dx = Math.ceil(maxSpeed * (1 - Math.max(0, rect.right - session.clientX) / margin));
    if (session.clientY < rect.top + margin) dy = -Math.ceil(maxSpeed * (1 - Math.max(0, session.clientY - rect.top) / margin));
    else if (session.clientY > rect.bottom - margin) dy = Math.ceil(maxSpeed * (1 - Math.max(0, rect.bottom - session.clientY) / margin));
    if (dx || dy) {
      map.panBy([dx, dy], { animate: false });
      session.pos = posFromEvent(session);
      renderSession();
    }
    session.raf = requestAnimationFrame(edgePanLoop);
  }

  function restorePrevious() {
    if (!session) return;
    if (session.target === 'pickup') {
      if (myPos && pickupMarker) pickupMarker.setLatLng(myPos);
      if (routeLine) { routeLine.remove(); routeLine = null; }
      if (destPos) drawDestinationGuide(destPos, DESTINATION_SET_COLOR);
    } else if (session.previousDest) {
      ensureDestinationMarker(session.previousDest, false);
      drawDestinationGuide(session.previousDest, DESTINATION_SET_COLOR);
    } else {
      if (destMarker) { destMarker.remove(); destMarker = null; }
      if (routeLine) { routeLine.remove(); routeLine = null; }
    }
  }

  function finishSession(commit) {
    if (!session) return;
    const done = session;
    session = null;
    destinationDragging = false;
    if (done.raf) cancelAnimationFrame(done.raf);
    suppressMapClickUntil = Date.now() + 450;
    if (!commit) {
      // استعد الحالة السابقة دون تغيير الوجهة/نقطة الالتقاط
      session = done;
      restorePrevious();
      session = null;
      updateWalkingGuide();
      if (done.target !== 'pickup' && destPos) updateRideInfo({ fit: false });
      return;
    }
    if (done.target === 'pickup') {
      pickingPickup = false;
      document.getElementById('pickupRowBtn')?.classList.remove('picking');
      if (routeLine) { routeLine.remove(); routeLine = null; }
      setPickup(done.pos, null);
      document.getElementById('rideHint').textContent = destPos
        ? `الوجهة: ${destLabel}`
        : 'ابحث عن وجهتك أو اسحب على الخريطة لتحديدها';
    } else {
      setDestination(done.pos, null, { fit: false });
    }
    updateWalkingGuide();
  }

  mapEl.addEventListener('pointerdown', (event) => {
    if (!isMapSurface(event)) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (session) {
      // إصبع ثانٍ = قرص للتكبير: ألغِ سحب الوجهة واستعد الحالة السابقة
      pinchPointers.add(session.pointerId);
      pinchPointers.add(event.pointerId);
      finishSession(false);
      return;
    }
    if (pinchPointers.size) { pinchPointers.add(event.pointerId); return; }
    event.preventDefault();
    destinationDragging = true;
    walkingSeq += 1;
    routeRequestSeq += 1;
    clearWalkingGuide();
    session = {
      pointerId: event.pointerId,
      target: pickingPickup ? 'pickup' : 'destination',
      pos: posFromEvent(event),
      clientX: event.clientX,
      clientY: event.clientY,
      previousDest: destPos ? [...destPos] : null,
      raf: null,
    };
    renderSession();
    session.raf = requestAnimationFrame(edgePanLoop);
  });

  window.addEventListener('pointermove', (event) => {
    if (!session || event.pointerId !== session.pointerId) return;
    event.preventDefault();
    session.clientX = event.clientX;
    session.clientY = event.clientY;
    session.pos = posFromEvent(event);
    renderSession();
  }, { passive: false });

  const endPointer = (event, commit) => {
    pinchPointers.delete(event.pointerId);
    if (!session || event.pointerId !== session.pointerId) return;
    if (commit) {
      session.clientX = event.clientX;
      session.clientY = event.clientY;
      session.pos = posFromEvent(event);
      renderSession();
    }
    finishSession(commit);
  };
  window.addEventListener('pointerup', (event) => endPointer(event, true));
  window.addEventListener('pointercancel', (event) => endPointer(event, false));
  window.addEventListener('blur', () => finishSession(false));
  document.addEventListener('visibilitychange', () => { if (document.hidden) finishSession(false); });
  mapEl.addEventListener('contextmenu', (event) => event.preventDefault());
}

function initRideMap() {
  loadWallet();
  if (!window.L?.map) {
    ensureLeaflet().then((leaflet) => {
      if (leaflet && document.getElementById('ride')?.classList.contains('active')) initRideMap();
    });
    return;
  }
  if (map) {
    observeRideMapSize();
    refreshRideMapSize();
    return;
  }

  map = restrictMapToEgypt(L.map('map', egyptMapOptions({ zoomControl: false, doubleClickZoom: false })).setView([27.18, 31.18], 13));
  // الخريطة الفاتحة الأصلية: بلاطات OSM العادية من غير أي فلاتر غامقة،
  // الشوارع وأسماء الأماكن واضحة زي ما هي للعميل.
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    minZoom: 5,
    maxZoom: 19,
    bounds: EGYPT_BOUNDS,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  observeRideMapSize();
  refreshRideMapSize();
  setupDestinationDrag();
  // دبوس البداية ظاهر من أول لحظة عند مركز أسيوط، ثم ينتقل لموقع العميل
  // الحقيقي فور نجاح تحديد الموقع، ويفضل ظاهر لو الموقع اترفض.
  if (!myPos) setPickup([27.18, 31.18], null);
  locateMe(true);

  map.on('click', (e) => {
    if (Date.now() < suppressMapClickUntil) return;
    const pos = [e.latlng.lat, e.latlng.lng];
    if (!isInEgypt(pos)) {
      document.getElementById('rideHint').textContent = 'سكة شغالة داخل مصر بس، اختار مكان جوه مصر';
      return;
    }
    if (pickingPickup) {
      pickingPickup = false;
      document.getElementById('pickupRowBtn')?.classList.remove('picking');
      setPickup(pos, null);
      document.getElementById('rideHint').textContent = destPos ? `الوجهة: ${destLabel}` : 'ابحث عن وجهتك أو اسحب على الخريطة لتحديدها';
      return;
    }
    setDestination(pos, null);
  });
}

window.addEventListener('resize', refreshRideMapSize);
window.addEventListener('orientationchange', () => setTimeout(refreshRideMapSize, 250));
window.visualViewport?.addEventListener('resize', refreshRideMapSize);
window.addEventListener('sikka:drawer-toggle', refreshRideMapSize);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && document.getElementById('ride')?.classList.contains('active')) {
    refreshRideMapSize();
  }
});

document.getElementById('pickupRowBtn')?.addEventListener('click', () => {
  pickingPickup = !pickingPickup;
  document.getElementById('pickupRowBtn')?.classList.toggle('picking', pickingPickup);
  document.getElementById('rideHint').textContent = pickingPickup
    ? 'اضغط على الخريطة لاختيار نقطة الالتقاط'
    : 'ابحث عن وجهتك أو اسحب على الخريطة لتحديدها';
});


function selectRideType(type) {
  rideType = type === 'intercity' ? 'intercity' : 'city';
  document.querySelectorAll('[data-ride-type]').forEach((item) => {
    const active = item.dataset.rideType === rideType;
    item.classList.toggle('active', active);
    item.setAttribute('aria-selected', String(active));
  });
  document.getElementById('placeSearch').placeholder = rideType === 'intercity' ? 'رايح مدينة إيه وبكام؟' : 'رايح فين وبكام؟';
  document.getElementById('rideHint').textContent = rideType === 'intercity'
    ? 'ابحث عن مدينة الوجهة أو حددها من الخريطة'
    : 'ابحث عن وجهتك أو اسحب على الخريطة لتحديدها';
}
document.querySelectorAll('[data-ride-type]').forEach((button) => {
  button.addEventListener('click', () => selectRideType(button.dataset.rideType));
});

// واجهة صغيرة للقائمة الجانبية دون كسر منطق الخريطة
window.SikkaRide = {
  get map() { return map; },
  refreshMapSize: refreshRideMapSize,
  selectRideType,
  points: () => ({ pickup: myPos, dest: destPos, current: currentPos, pickupLabel, destLabel }),
  usePlace(place, as) {
    const pos = [Number(place.lat), Number(place.lng)];
    showScreen('ride');
    setTimeout(() => {
      initRideMap();
      if (map) map.setView(pos, 15);
      if (as === 'pickup') setPickup(pos, place.label || place.name, true);
      else {
        document.getElementById('placeSearch').value = place.label || place.name;
        setDestination(pos, place.label || place.name);
      }
    }, 80);
  },
};

function setDestination(pos, label, options = {}) {
  destPos = pos;
  const seq = ++destAddressSeq;
  destLabel = label && !sikkaIsGenericPlaceLabel(label) ? label : 'جاري تحديد اسم المكان...';
  if (map) {
    ensureDestinationMarker(destPos, false);
    drawDestinationGuide(destPos, DESTINATION_SET_COLOR);
  }
  const search = document.getElementById('placeSearch');
  if (search) search.value = destLabel;
  document.getElementById('rideHint').textContent = `الوجهة: ${destLabel}`;
  if (sikkaIsGenericPlaceLabel(label)) {
    resolvePlaceAddress(pos, label).then((address) => {
      if (seq !== destAddressSeq || !destPos || destPos[0] !== pos[0] || destPos[1] !== pos[1]) return;
      destLabel = address;
      const input = document.getElementById('placeSearch');
      if (input) input.value = address;
      document.getElementById('rideHint').textContent = `الوجهة: ${address}`;
    });
  }
  updateRideInfo(options);
}

document.getElementById('placeSearch').addEventListener('input', (e) => {
  clearTimeout(placeSearchTimer);
  const q = e.target.value.trim();
  const results = document.getElementById('placeResults');
  const msg = document.getElementById('placeSearchMsg');
  results.innerHTML = '';
  if (q.length < 3) { msg.textContent = q ? 'اكتب 3 حروف على الأقل' : ''; return; }
  msg.textContent = 'جاري البحث...';
  placeSearchTimer = setTimeout(async () => {
    try {
      const start = myPos || (map ? [map.getCenter().lat, map.getCenter().lng] : null);
      const params = new URLSearchParams({ q });
      if (start) { params.set('lat', start[0]); params.set('lng', start[1]); }
      const data = await authFetch('/api/geo/search?' + params);
      results.innerHTML = '';
      const egyptPlaces = (data.places || []).filter((place) => isInEgypt([Number(place.lat), Number(place.lng)]));
      msg.textContent = egyptPlaces.length ? 'اختار الوجهة:' : 'مفيش نتائج في مصر، جرّب اسم أوضح أو حدد من الخريطة';
      egyptPlaces.forEach((place) => {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'place-result'; btn.textContent = place.label;
        btn.addEventListener('click', () => {
          document.getElementById('placeSearch').value = place.label;
          results.innerHTML = ''; msg.textContent = '';
          if (map) map.setView([place.lat, place.lng], 15);
          setDestination([place.lat, place.lng], place.label);
        });
        results.appendChild(btn);
      });
    } catch (err) {
      msg.textContent = err.message;
    }
  }, 450);
});

function distanceKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function updateRideInfo(options = {}) {
  const info = document.getElementById('rideInfo');
  const btn = document.getElementById('requestBtn');
  if (!map) return;
  const start = myPos || [map.getCenter().lat, map.getCenter().lng];
  if (!destPos) {
    info.textContent = '';
    btn.disabled = true;
    routeEstimate = null;
    return;
  }
  const seq = ++routeRequestSeq;
  btn.disabled = true;
  info.textContent = 'جاري حساب الطريق والوقت...';
  const straightKm = distanceKm(start, destPos);
  let estimate = {
    source: 'fallback', distance_km: straightKm,
    duration_min: Math.max(3, (straightKm / 30) * 60),
    geometry: [start, destPos],
  };
  try {
    estimate = await authFetch('/api/geo/route', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pickup: { lat: start[0], lng: start[1] }, dest: { lat: destPos[0], lng: destPos[1] } }),
    });
  } catch {}
  if (seq !== routeRequestSeq) return;
  routeEstimate = estimate;
  if (routeLine) routeLine.remove();
  routeLine = drawRouteLine(estimate.geometry || [start, destPos], DESTINATION_SET_COLOR, false);
  // الوقت والمسافة في كارت الطلب تحت بس، من غير أرقام على الخريطة نفسها.
  if (options.fit !== false) {
    // الكارت الأبيض عائم فوق الخريطة على الموبايل: سيب مساحته تحت عشان
    // دبوسا الانطلاق والوصول يفضلوا ظاهرين فوقه
    const sheet = document.getElementById('riderSheet');
    const bottomPad = window.innerWidth < 768 && sheet ? sheet.offsetHeight + 36 : 45;
    map.fitBounds(routeLine.getBounds(), { paddingTopLeft: [35, 110], paddingBottomRight: [35, bottomPad] });
  }
  const mins = Math.max(1, Math.round(estimate.duration_min));
  info.textContent = `المسافة: ${Number(estimate.distance_km).toFixed(1)} كم — الوقت التقديري: ${mins} دقيقة — اكتب سعرك تحت والكابتن يقبل أو يعرض سعر تاني`;
  btn.disabled = !validRiderFareInput();
  onCouponFareChanged();
  document.getElementById('riderSheet')?.scrollTo({ top: document.getElementById('riderSheet').scrollHeight, behavior: 'smooth' });
  loadWallet();
}

window.getSikkaDestination = () => (destPos
  ? { lat: destPos[0], lng: destPos[1], label: destLabel || sikkaCoordinateLabel(destPos[0], destPos[1]) }
  : null);
function validRiderFareInput() {
  const v = Number(document.getElementById('riderFare')?.value);
  return Number.isInteger(v) && v > 0 ? v : null;
}
document.addEventListener('input', (e) => {
  if (e.target?.id !== 'riderFare') return;
  const btn = document.getElementById('requestBtn');
  if (btn) btn.disabled = !destPos || !validRiderFareInput();
});

document.getElementById('requestBtn').addEventListener('click', async () => {
  const btn = document.getElementById('requestBtn');
  const hint = document.getElementById('rideHint');
  const token = localStorage.getItem(TOKEN_KEY);

  if (!token) {
    hint.textContent = 'لازم تسجل دخولك الأول';
    return;
  }
  if (!destPos) return;
  const riderFare = validRiderFareInput();
  if (!riderFare) { hint.textContent = 'اكتب سعرك للمشوار الأول، والكابتن يقبل أو يعرض سعر تاني'; document.getElementById('riderFare')?.focus(); return; }

  const start = myPos || [map.getCenter().lat, map.getCenter().lng];

  if (btn.dataset.busy === 'true') return;
  btn.dataset.busy = 'true';
  btn.disabled = true;
  btn.textContent = 'جاري الطلب...';
  window.primeSikkaSuccessCheck?.();

  try {
    const res = await fetch('/api/rides', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({
        pickup: { lat: start[0], lng: start[1] },
        dest: { lat: destPos[0], lng: destPos[1] },
        pickup_label: pickupLabel,
        dest_label: destLabel,
        route_distance_km: routeEstimate?.distance_km,
        route_duration_min: routeEstimate?.duration_min,
        payment_method: document.getElementById('paymentMethod').value,
        ride_type: rideType,
        rider_fare: riderFare,
         ...(window.collectSikkaFeatures ? window.collectSikkaFeatures() : {}),
        ...(window.collectSikkaGrowthRideOptions ? window.collectSikkaGrowthRideOptions() : {}),
        ...(collectCouponCode() ? { coupon_code: collectCouponCode() } : {}),
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    clearCoupon(false);
    hint.textContent = `تم تسجيل طلبك بسعرك ✅ ${data.ride.price} جنيه${data.ride.subscription_discount_cents ? ` — خصم اشتراك ${data.ride.subscription_discount_cents / 100} جنيه` : ''}${data.ride.company_id ? ' — الدفع من محفظة الشركة' : ''}${data.ride.scheduled_for ? ' — رحلة مجدولة' : ''} — كود PIN للسواق: ${data.ride.ride_pin || 'هيظهر في رحلاتي'} — الدفع: ${data.ride.payment_method === 'wallet' ? 'محفظة داخلية' : 'كاش'}`;
    window.showSikkaSuccessCheck?.({ title: 'تم تأكيد طلبك', subtitle: 'بنبعت طلبك للكباتن دلوقتي' });
    showToast('تم إرسال طلب المشوار للسواقين');
  } catch (err) {
    hint.textContent = err.message;
  } finally {
    delete btn.dataset.busy;
    btn.textContent = 'اطلب سكة';
    btn.disabled = !destPos || !validRiderFareInput();
  }
});
// ---------- كوبون الخصم عند طلب الرحلة (معزول عن السعر/النقاط) ----------
// المعاينة: POST /api/coupons/preview { code, fare }
// الرد المتوقع: { valid, code, discount_egp|discount, final_fare_egp|final_fare, message? }
// (ندعم كمان discount_cents/final_price كبدائل). الخصم بيتحسب على السعر
// قبل نقاط الولاء، ومش بنلمس rider_fare ولا loyalty_points_to_redeem.
let appliedCoupon = null; // { code, fare, discount, finalFare }

function couponFare() {
  const riderFare = Number(document.getElementById('riderFare')?.value);
  return Number.isInteger(riderFare) && riderFare > 0 ? riderFare : null;
}

function couponMsg(text, kind) {
  const msg = document.getElementById('couponMsg');
  if (!msg) return;
  msg.textContent = text || '';
  msg.className = 'coupon-msg' + (kind ? ' ' + kind : '');
}

function clearCoupon(announce = true) {
  appliedCoupon = null;
  const input = document.getElementById('couponCode');
  if (input) { input.value = ''; input.classList.remove('applied'); }
  const clearBtn = document.getElementById('couponClearBtn');
  if (clearBtn) clearBtn.hidden = true;
  if (announce) couponMsg('');
}

// لو السعر اتغير بعد التطبيق، المعاينة بقت قديمة: نلغي التطبيق ونطلب إعادة
function onCouponFareChanged() {
  if (!appliedCoupon) return;
  const fare = couponFare();
  if (fare !== null && Math.abs(fare - appliedCoupon.fare) < 0.005) return;
  const code = appliedCoupon.code;
  clearCoupon(false);
  const input = document.getElementById('couponCode');
  if (input) input.value = code;
  couponMsg('السعر اتغير، دوس «تطبيق» تاني عشان نحسب خصم الكوبون على السعر الجديد.', 'err');
}

// الكود اللي هيتبعت مع إنشاء الرحلة: المطبّق والمعاين على السعر الحالي بس
function collectCouponCode() {
  if (!appliedCoupon) return null;
  const fare = couponFare();
  if (fare === null || Math.abs(fare - appliedCoupon.fare) >= 0.005) return null;
  return appliedCoupon.code;
}

async function applyCoupon() {
  const input = document.getElementById('couponCode');
  const btn = document.getElementById('couponApplyBtn');
  const code = (input?.value || '').trim().toUpperCase();
  if (!code) { couponMsg('اكتب كود الكوبون الأول.', 'err'); input?.focus(); return; }
  const fare = couponFare();
  if (fare === null) { couponMsg('اكتب سعرك الأول عشان نحسب خصم الكوبون عليه.', 'err'); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'جاري...'; }
  try {
    const data = await authFetch('/api/coupons/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, fare }),
    });
    if (data.valid === false) throw new Error(data.message || data.error || 'الكوبون ده مش صالح للرحلة دي.');
    const discount = Number(data.discount_egp ?? data.discount
      ?? (data.discount_cents != null ? data.discount_cents / 100 : NaN));
    const finalFare = Number(data.final_fare_egp ?? data.final_fare ?? data.final_price
      ?? (Number.isFinite(discount) ? fare - discount : NaN));
    if (!Number.isFinite(discount) || discount <= 0 || !Number.isFinite(finalFare)) {
      throw new Error(data.message || 'الكوبون ده مش بيدي خصم على السعر ده.');
    }
    appliedCoupon = { code: String(data.code || code).toUpperCase(), fare, discount, finalFare };
    if (input) { input.value = appliedCoupon.code; input.classList.add('applied'); }
    const clearBtn = document.getElementById('couponClearBtn');
    if (clearBtn) clearBtn.hidden = false;
    couponMsg(`تم تطبيق الكوبون ✅ خصم ${discount.toFixed(2)} جنيه — هتدفع ${finalFare.toFixed(2)} جنيه بدل ${fare.toFixed(2)} جنيه (قبل نقاط الولاء).`, 'ok');
  } catch (err) {
    appliedCoupon = null;
    input?.classList.remove('applied');
    couponMsg(err.message || 'معرفناش نطبق الكوبون، جرّب تاني.', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'تطبيق'; }
  }
}

document.getElementById('couponApplyBtn')?.addEventListener('click', applyCoupon);
document.getElementById('couponClearBtn')?.addEventListener('click', () => clearCoupon());
document.getElementById('couponCode')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); applyCoupon(); }
});
// تعديل الكود أو سعر العميل المكتوب بعد التطبيق يلغي المعاينة القديمة
document.getElementById('couponCode')?.addEventListener('input', (e) => {
  if (appliedCoupon && e.target.value.trim().toUpperCase() !== appliedCoupon.code) {
    appliedCoupon = null;
    e.target.classList.remove('applied');
    const clearBtn = document.getElementById('couponClearBtn');
    if (clearBtn) clearBtn.hidden = true;
    couponMsg('دوس «تطبيق» عشان نحسب خصم الكود الجديد.');
  }
});
document.addEventListener('input', (e) => {
  if (e.target?.id === 'riderFare') onCouponFareChanged();
});
