// ---------- لوحة الإدارة ----------
let adminDebounce = null;

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="admin"]')) setTimeout(loadAdmin, 50);
});
for (const id of ['adminUserSearch', 'adminRoleFilter', 'adminRideSearch', 'adminRideStatus', 'adminSupportStatus']) {
  document.getElementById(id)?.addEventListener('input', () => {
    clearTimeout(adminDebounce);
    adminDebounce = setTimeout(loadAdmin, 350);
  });
}

async function adminFetch(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: 'Bearer ' + localStorage.getItem('sikka_token'),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'حصلت مشكلة في لوحة الإدارة');
    err.status = res.status;
    throw err;
  }
  return data;
}

function adminSend(method, path, body) {
  return adminFetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

function statCard(label, value) {
  const card = document.createElement('div');
  card.className = 'card stat-card admin-stat-card';
  const numeric = Number(String(value).replace(/[^0-9.]/g, ''));
  const pendingLabel = /معلق|معلقة|قيد المراجعة|مفتوحة|متوقفة/.test(label);
  let icon = '◉'; let tone = 'navy';
  if (/عمولة|قيمة|جنيه/.test(label)) { icon = 'ج'; tone = 'money'; }
  else if (/رحلات/.test(label)) { icon = '➤'; tone = 'route'; }
  else if (/سواق|توثيق|سائق/.test(label)) { icon = '⬢'; tone = 'driver'; }
  else if (/شكاوى|أمان|مفقودات|سحب/.test(label)) { icon = '!'; tone = 'alert'; }
  else if (/مستخدم|ركاب/.test(label)) { icon = '●'; tone = 'users'; }
  card.dataset.tone = tone;
  if (pendingLabel && numeric > 0) card.classList.add('has-pending');
  const iconEl = document.createElement('span');
  iconEl.className = 'admin-stat-icon'; iconEl.textContent = icon; iconEl.setAttribute('aria-hidden', 'true');
  const strong = document.createElement('strong'); strong.textContent = value;
  const span = document.createElement('span'); span.className = 'admin-stat-label'; span.textContent = label;
  card.append(iconEl, strong, span);
  return card;
}

async function loadAdmin() {
  if (window.currentUser?.role !== 'admin') return;
  const statsBox = document.getElementById('adminStats');
  const usersBox = document.getElementById('adminUsers');
  const ridesBox = document.getElementById('adminRides');
  statsBox.innerHTML = '<p class="muted">جاري التحميل...</p>';
  try {
    const userParams = new URLSearchParams({
      q: document.getElementById('adminUserSearch').value.trim(),
      role: document.getElementById('adminRoleFilter').value,
    });
    const rideParams = new URLSearchParams({
      q: document.getElementById('adminRideSearch').value.trim(),
      status: document.getElementById('adminRideStatus').value,
    });
    const supportParams = new URLSearchParams({
      status: document.getElementById('adminSupportStatus')?.value || '',
    });
    const [stats, usersData, ridesData, supportData] = await Promise.all([
      adminFetch('/api/admin/stats'),
      adminFetch('/api/admin/users?' + userParams),
      adminFetch('/api/admin/rides?' + rideParams),
      adminFetch('/api/admin/support?' + supportParams).catch(() => ({ messages: [] })),
    ]);

    const statsUsers = stats.users || {};
    const statsMoney = stats.money || {};
    statsBox.innerHTML = '';
    const statsHead = document.createElement('div');
    statsHead.className = 'admin-stats-head';
    const statsTitle = document.createElement('h2'); statsTitle.textContent = 'إجمالي المنصة';
    const statsSub = document.createElement('p'); statsSub.textContent = 'المستخدمون والرحلات والعمولة وكل الطلبات المعلقة في مكان واحد.';
    statsHead.append(statsTitle, statsSub);
    statsBox.appendChild(statsHead);
    statsBox.append(
      statCard('كل المستخدمين', statsUsers.total || 0),
      statCard('ركاب', statsUsers.riders || 0),
      statCard('سواقون', statsUsers.drivers || 0),
      statCard('وضع سائق مفعّل', statsUsers.driver_enabled || 0),
      statCard('حسابات متوقفة', statsUsers.disabled || 0),
      statCard('رحلات مكتملة', statsMoney.completed_rides || 0),
      statCard('إجمالي قيمة الرحلات', `${statsMoney.gross_egp || 0} جنيه`),
      statCard('عمولة محفظة محصلة', `${((statsMoney.collected_commission_cents || 0) / 100).toFixed(2)} جنيه`),
      statCard('عمولة كاش مستحقة', `${((statsMoney.cash_commission_due_cents || 0) / 100).toFixed(2)} جنيه`),
      statCard('سحب معلق', stats.extras?.pending_withdrawals || 0),
      statCard('توثيق معلق', stats.extras?.pending_verifications || 0),
      statCard('تنبيهات أمان مفتوحة', stats.extras?.open_safety_alerts || 0),
      statCard('سواقون موثقون', stats.extras?.verified_drivers || 0),
    );
    const byStatus = document.createElement('div');
    byStatus.className = 'admin-status-line';
    const byStatusTitle = document.createElement('strong'); byStatusTitle.textContent = 'الرحلات حسب الحالة';
    byStatus.appendChild(byStatusTitle);
    const statusRows = Array.isArray(stats.rides_by_status) ? stats.rides_by_status : [];
    if (!statusRows.length) {
      const chip = document.createElement('span'); chip.textContent = 'لا توجد رحلات'; byStatus.appendChild(chip);
    }
    statusRows.forEach((r) => {
      const chip = document.createElement('span');
      chip.textContent = `${ADMIN_RIDE_STATUS[r.status] || r.status}: ${r.count}`;
      byStatus.appendChild(chip);
    });
    statsBox.appendChild(byStatus);

    usersBox.innerHTML = '';
    if (!Array.isArray(usersData.users) || !usersData.users.length) usersBox.innerHTML = '<p class="muted">مفيش مستخدمين مطابقين</p>';
    (usersData.users || []).forEach((user) => {
      const row = document.createElement('div'); row.className = 'admin-row';
      const text = document.createElement('div');
      text.textContent = `${user.full_name} — ${user.role} — ${user.phone} — محفظة ${Number(user.wallet_balance || 0).toFixed(2)} جنيه${user.is_active ? '' : ' — متوقف'}`;
      const btn = document.createElement('button');
      btn.className = 'btn-outline small';
      btn.textContent = user.is_active ? 'تعطيل' : 'تفعيل';
      btn.disabled = user.id === window.currentUser.id && user.is_active;
      btn.addEventListener('click', async () => {
        if (!confirm(`${user.is_active ? 'تعطيل' : 'تفعيل'} حساب ${user.full_name}؟`)) return;
        btn.disabled = true;
        try {
          const res = await fetch(`/api/admin/users/${user.id}/active`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') },
            body: JSON.stringify({ active: !user.is_active }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
          loadAdmin();
        } catch (err) { alert(err.message); btn.disabled = false; }
      });
      row.append(text, btn); usersBox.appendChild(row);
    });

    const supportBox = document.getElementById('adminSupport');
    if (supportBox) {
      supportBox.innerHTML = '';
      if (!Array.isArray(supportData.messages) || !supportData.messages.length) supportBox.innerHTML = '<p class="muted">مفيش شكاوى مطابقة</p>';
      const SUPPORT_STATUS = { open: 'مفتوحة', in_progress: 'قيد المراجعة', resolved: 'اتحلت' };
      (supportData.messages || []).forEach((item) => {
        const row = document.createElement('div'); row.className = 'admin-row admin-support-row';
        const text = document.createElement('div');
        const senderRole = item.user_role === 'driver' ? 'سائق' : item.user_role === 'admin' ? 'أدمن' : 'عميل';
        text.textContent = `#${item.id} ${item.full_name} (${senderRole} — ${item.phone}) — ${item.category} — ${SUPPORT_STATUS[item.status] || item.status}: ${item.message}${item.admin_reply ? ' | الرد: ' + item.admin_reply : ''}`;
        const actions = document.createElement('div'); actions.className = 'admin-support-actions';
        const replyInput = document.createElement('input');
        replyInput.type = 'text'; replyInput.placeholder = 'رد الأدمن على الشكوى'; replyInput.maxLength = 2000;
        const statusSelect = document.createElement('select');
        for (const [value, label] of Object.entries(SUPPORT_STATUS)) {
          const option = document.createElement('option');
          option.value = value; option.textContent = label; option.selected = item.status === value;
          statusSelect.appendChild(option);
        }
        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn-outline small'; saveBtn.textContent = 'حفظ';
        saveBtn.addEventListener('click', async () => {
          saveBtn.disabled = true;
          try {
            const res = await fetch(`/api/admin/support/${item.id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') },
              body: JSON.stringify({ status: statusSelect.value, admin_reply: replyInput.value.trim() }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
            loadAdmin();
          } catch (err) { alert(err.message); saveBtn.disabled = false; }
        });
        actions.append(replyInput, statusSelect, saveBtn);
        row.append(text, actions); supportBox.appendChild(row);
      });
    }

    loadAdminFeatures();
    loadAdminExtras();
    ridesBox.innerHTML = '';
    if (!Array.isArray(ridesData.rides) || !ridesData.rides.length) ridesBox.innerHTML = '<p class="muted">مفيش رحلات مطابقة</p>';
    (ridesData.rides || []).forEach((ride) => {
      const row = document.createElement('div'); row.className = 'admin-row';
      const text = document.createElement('div');
      text.textContent = `#${ride.id} ${ride.rider_name} ← ${ride.driver_name || 'لسه مفيش سواق'} — ${ride.status} — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'} — ${window.sikkaRidePlaceLabel(ride, 'pickup')} إلى ${window.sikkaRidePlaceLabel(ride, 'dest')}`;
      row.appendChild(text); ridesBox.appendChild(row);
    });
  } catch (err) {
    statsBox.innerHTML = '';
    const p = document.createElement('p'); p.className = 'error'; p.textContent = err instanceof TypeError ? 'بيانات لوحة الإدارة مش كاملة دلوقتي، حاول تاني بعد لحظة.' : err.message;
    statsBox.appendChild(p);
  }
}

function adminPatch(path, body) {
  return adminSend('PATCH', path, body);
}

function adminActionRow(text, actions) {
  const row = document.createElement('div'); row.className = 'admin-row';
  const label = document.createElement('div'); label.textContent = text;
  const box = document.createElement('div'); box.className = 'admin-support-actions';
  for (const [labelText, handler] of actions) {
    const btn = document.createElement('button');
    btn.className = 'btn-outline small'; btn.textContent = labelText;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { await handler(); loadAdmin(); }
      catch (err) { alert(err.message); btn.disabled = false; }
    });
    box.appendChild(btn);
  }
  row.append(label, box);
  return row;
}

async function loadAdminFeatures() {
  if (window.currentUser?.role !== 'admin') return;
  const [withdrawals, verifications, alerts] = await Promise.all([
    adminFetch('/api/admin/withdrawals').catch(() => ({ withdrawals: [] })),
    adminFetch('/api/admin/driver-verifications').catch(() => ({ verifications: [] })),
    adminFetch('/api/admin/safety-alerts').catch(() => ({ alerts: [] })),
  ]);
  const wBox = document.getElementById('adminWithdrawals');
  if (wBox) {
    wBox.innerHTML = '';
    const rows = withdrawals.withdrawals || withdrawals.requests || [];
    if (!rows.length) wBox.innerHTML = '<p class="muted">مفيش طلبات سحب</p>';
    rows.forEach((item) => {
      const actions = item.status === 'pending' ? [
        ['تم التحويل', () => adminPatch(`/api/admin/withdrawals/${item.id}`, { status: 'paid' })],
        ['رفض ورد الرصيد', () => adminPatch(`/api/admin/withdrawals/${item.id}`, { status: 'rejected' })],
      ] : [];
      wBox.appendChild(adminActionRow(
        `#${item.id} ${item.full_name || item.user_id} — ${(item.amount_cents / 100).toFixed(2)} جنيه إلى ${item.wallet_provider} ${item.wallet_phone} — ${item.status}`,
        actions,
      ));
    });
  }
  const vBox = document.getElementById('adminVerifications');
  if (vBox) {
    vBox.innerHTML = '';
    const rows = verifications.verifications || [];
    if (!rows.length) vBox.innerHTML = '<p class="muted">مفيش طلبات توثيق</p>';
    rows.forEach((item) => {
      const actions = item.status === 'pending' ? [
        ['توثيق', () => adminPatch(`/api/admin/driver-verifications/${item.id}`, { status: 'verified' })],
        ['رفض', () => adminPatch(`/api/admin/driver-verifications/${item.id}`, { status: 'rejected' })],
      ] : [];
      vBox.appendChild(adminActionRow(
        `#${item.id} ${item.full_name || item.user_id} — بطاقة •••${item.national_id_last4} رخصة •••${item.license_last4} لوحة ${item.vehicle_plate} — ${item.status}`,
        actions,
      ));
    });
  }
  const aBox = document.getElementById('adminSafetyAlerts');
  if (aBox) {
    aBox.innerHTML = '';
    const rows = alerts.alerts || [];
    if (!rows.length) aBox.innerHTML = '<p class="muted">مفيش تنبيهات أمان</p>';
    rows.forEach((item) => {
      const actions = item.status !== 'resolved' ? [
        ['تم الاستلام', () => adminPatch(`/api/admin/safety-alerts/${item.id}`, { status: 'acknowledged' })],
        ['اتحل', () => adminPatch(`/api/admin/safety-alerts/${item.id}`, { status: 'resolved' })],
      ] : [];
      aBox.appendChild(adminActionRow(
        `#${item.id} رحلة ${item.ride_id} — ${item.full_name || item.user_id} — ${item.status}: ${item.message || 'تنبيه أمان'}`,
        actions,
      ));
    });
  }
}

// ---------- مؤشرات اللوحة + الكوبونات + عرض السواقين الجدد ----------
// افتراضات الـAPI (الـbackend يوفرها، والواجهة بتتدهور بنضافة لو لسه مش موجودة):
//   GET    /api/admin/dashboard
//     { earnings: { today_egp, week_egp, commission_today_egp?, commission_week_egp? },
//       rides: { today, week, by_status: { requested: n, ... } | [{status, count}] },
//       drivers: { verified, pending_verification },
//       pending: { withdrawals, support, safety_alerts, lost_items } }
//     (ندعم كمان حقول مسطحة بديلة زي earnings_today_egp وpending_withdrawals)
//   GET/POST          /api/admin/coupons        { coupons: [{id, code, type:'percent'|'fixed',
//                       value, min_fare_egp?, max_discount_egp?, usage_limit?, used_count?,
//                       expires_at?, is_active}] }
//   PATCH/DELETE      /api/admin/coupons/:id    (PATCH بنفس حقول الكوبون أو {is_active})
//   GET/PUT           /api/admin/driver-promo   { promo: {title, description, bonus_egp?,
//                       commission_discount_percent?, rides_limit?, ends_at?, is_active} }
//                       (أو نفس الحقول مسطحة من غير promo)
let adminExtrasLoadedAt = 0;
let editingCouponId = null;

function loadAdminExtras(force = false) {
  if (window.currentUser?.role !== 'admin') return;
  if (!force && Date.now() - adminExtrasLoadedAt < 30000) return;
  adminExtrasLoadedAt = Date.now();
  loadAdminDashboard();
  loadAdminCoupons();
  loadAdminDriverPromo();
}

// أول قيمة موجودة من مسارات بديلة داخل الرد
function adminPick(obj, paths) {
  for (const path of paths) {
    let value = obj;
    for (const key of path.split('.')) value = value?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}
function adminMoney(value) {
  const num = Number(value);
  return Number.isFinite(num) ? `${num.toFixed(2)} جنيه` : '—';
}
function adminCount(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : '—';
}
function scrollToAdminCard(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const ADMIN_RIDE_STATUS = {
  requested: 'مطلوبة', accepted: 'مقبولة', arrived: 'السواق وصل',
  started: 'جارية', completed: 'مكتملة', cancelled: 'ملغية',
};

function renderAdminDashboard(data, unavailable) {
  const box = document.getElementById('adminDashboard');
  if (!box) return;
  box.innerHTML = '';
  const head = document.createElement('div'); head.className = 'admin-dash-head';
  const titleWrap = document.createElement('div'); titleWrap.className = 'admin-dash-title';
  const title = document.createElement('h2'); title.textContent = 'مؤشرات اليوم والأسبوع';
  const subtitle = document.createElement('p'); subtitle.textContent = 'العمولة والرحلات والطلبات اللي محتاجة متابعة.';
  titleWrap.append(title, subtitle);
  const refresh = document.createElement('button');
  refresh.className = 'btn-outline small'; refresh.type = 'button'; refresh.textContent = 'تحديث';
  refresh.addEventListener('click', () => loadAdminExtras(true));
  head.append(titleWrap, refresh);
  box.appendChild(head);

  const pending = {
    withdrawals: adminPick(data, ['queues.pending_withdrawals', 'pending.withdrawals', 'pending_withdrawals']),
    support: adminPick(data, ['queues.unresolved_support', 'queues.open_support', 'pending.support', 'pending_support']),
    safety: adminPick(data, ['queues.unresolved_safety_alerts', 'queues.open_safety_alerts', 'pending.safety_alerts']),
    lost: adminPick(data, ['queues.unresolved_lost_items', 'queues.open_lost_items', 'pending.lost_items']),
    verifications: adminPick(data, ['users.pending_driver_reviews', 'drivers.pending_verification', 'pending_verifications']),
  };

  if (!unavailable) {
    const grid = document.createElement('div'); grid.className = 'admin-dash-grid';
    grid.append(
      statCard('عمولة اليوم الصافية بعد الكوبونات', adminMoney(adminPick(data, ['money.today.net_commission_after_coupon_cents']) / 100)),
      statCard('عمولة الأسبوع الصافية بعد الكوبونات', adminMoney(adminPick(data, ['money.week.net_commission_after_coupon_cents']) / 100)),
      statCard('عمولة اليوم', adminMoney(adminPick(data, ['money.today.commission']))),
      statCard('عمولة الأسبوع', adminMoney(adminPick(data, ['money.week.commission']))),
      statCard('رحلات اتعملت اليوم', adminCount(adminPick(data, ['rides.today.total', 'rides_today']))),
      statCard('رحلات مكتملة الأسبوع', adminCount(adminPick(data, ['money.week.completed_rides']))),
      statCard('سواقون موثقون', adminCount(adminPick(data, ['users.verified_drivers', 'drivers.verified']))),
      statCard('توثيق قيد المراجعة', adminCount(pending.verifications)),
      statCard('سحب معلق', adminCount(pending.withdrawals)),
      statCard('شكاوى معلقة', adminCount(pending.support)),
      statCard('تنبيهات أمان معلقة', adminCount(pending.safety)),
      statCard('مفقودات معلقة', adminCount(pending.lost)),
    );
    box.appendChild(grid);

    const byStatus = adminPick(data, ['rides.today.by_status', 'rides.by_status']);
    if (byStatus) {
      const entries = Array.isArray(byStatus)
        ? byStatus.map((r) => [r.status, r.count])
        : Object.entries(byStatus);
      const line = document.createElement('div');
      line.className = 'admin-status-line admin-dash-status';
      const lineTitle = document.createElement('strong'); lineTitle.textContent = 'الرحلات حسب الحالة';
      line.appendChild(lineTitle);
      if (!entries.length) {
        const chip = document.createElement('span'); chip.textContent = 'لا توجد رحلات'; line.appendChild(chip);
      }
      entries.forEach(([status, count]) => {
        const chip = document.createElement('span');
        chip.textContent = `${ADMIN_RIDE_STATUS[status] || status}: ${count}`;
        line.appendChild(chip);
      });
      box.appendChild(line);
    }
  } else {
    const note = document.createElement('p');
    note.className = 'muted admin-dash-note';
    note.textContent = 'مؤشرات الأرباح والرحلات لسه مش متاحة من السيرفر (GET /api/admin/dashboard). باقي أقسام اللوحة شغالة عادي من الروابط اللي تحت.';
    box.appendChild(note);
  }

  // تنقل سريع للأقسام الحالية، مع إبراز اللي فيه معلّقات
  const nav = document.createElement('div'); nav.className = 'admin-dash-nav';
  const links = [
    ['المستخدمون', 'adminUsersCard', null],
    ['الشكاوى والدعم', 'adminSupportCard', pending.support],
    ['طلبات السحب', 'adminWithdrawalsCard', pending.withdrawals],
    ['توثيق السواقين', 'adminVerificationsCard', pending.verifications],
    ['تنبيهات الأمان', 'adminSafetyCard', pending.safety],
    ['الكوبونات', 'adminCouponsCard', null],
    ['عرض السواقين الجدد', 'adminDriverPromoCard', null],
    ['أحدث الرحلات', 'adminRidesCard', null],
  ];
  for (const [label, cardId, count] of links) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const num = Number(count);
    btn.textContent = Number.isFinite(num) && num > 0 ? `${label} (${num})` : label;
    if (Number.isFinite(num) && num > 0) btn.classList.add('has-pending');
    btn.addEventListener('click', () => scrollToAdminCard(cardId));
    nav.appendChild(btn);
  }
  box.appendChild(nav);
}

async function loadAdminDashboard() {
  if (!document.getElementById('adminDashboard')) return;
  try {
    const data = await adminFetch('/api/admin/dashboard');
    renderAdminDashboard(data?.dashboard || data || {}, false);
  } catch {
    renderAdminDashboard({}, true); // fallback نظيف: تنقل بس، من غير كسر اللوحة
  }
}

// ---------- الكوبونات ----------
function couponSummary(coupon) {
  const type = coupon.discount_type === 'fixed' ? 'مبلغ ثابت' : 'نسبة';
  const value = coupon.discount_type === 'fixed'
    ? `${coupon.discount_amount} جنيه` : `${coupon.discount_percent}%`;
  const parts = [`${coupon.code} — ${type} ${value}`];
  if (coupon.min_fare) parts.push(`حد أدنى ${coupon.min_fare} جنيه`);
  if (coupon.max_discount) parts.push(`أقصى خصم ${coupon.max_discount} جنيه`);
  if (coupon.usage_limit_total) parts.push(`استخدم ${coupon.usage_count || 0}/${coupon.usage_limit_total}`);
  else if (coupon.usage_count) parts.push(`استخدم ${coupon.usage_count} مرة`);
  if (coupon.usage_limit_per_user) parts.push(`لكل مستخدم ${coupon.usage_limit_per_user}`);
  if (coupon.ends_at) parts.push(`ينتهي ${String(coupon.ends_at).slice(0, 10)}`);
  parts.push(coupon.is_active ? 'مفعّل' : 'متوقف');
  return parts.join(' • ');
}

function fillCouponForm(coupon) {
  const form = document.getElementById('adminCouponForm');
  if (!form) return;
  editingCouponId = coupon ? coupon.id : null;
  const f = form.elements;
  f.code.value = coupon?.code || '';
  f.type.value = coupon?.discount_type === 'fixed' ? 'fixed' : 'percent';
  f.value.value = coupon
    ? (coupon.discount_type === 'fixed' ? coupon.discount_amount : coupon.discount_percent) : '';
  f.min_fare_egp.value = coupon?.min_fare ?? '';
  f.max_discount_egp.value = coupon?.max_discount ?? '';
  f.usage_limit.value = coupon?.usage_limit_total ?? '';
  if (f.usage_limit_per_user) f.usage_limit_per_user.value = coupon?.usage_limit_per_user ?? '';
  f.expires_at.value = coupon?.ends_at ? String(coupon.ends_at).slice(0, 10) : '';
  f.is_active.checked = coupon ? Boolean(coupon.is_active) : true;
  document.getElementById('adminCouponSubmit').textContent = coupon ? 'حفظ تعديل الكوبون' : 'إضافة كوبون';
  document.getElementById('adminCouponCancelEdit').hidden = !coupon;
  document.getElementById('adminCouponError').textContent = '';
}

async function loadAdminCoupons() {
  const box = document.getElementById('adminCoupons');
  if (!box) return;
  try {
    const data = await adminFetch('/api/admin/coupons');
    const coupons = data.coupons || data.items || [];
    box.innerHTML = '';
    if (!coupons.length) box.innerHTML = '<p class="muted">مفيش كوبونات لسه، ضيف أول كوبون من النموذج اللي فوق.</p>';
    coupons.forEach((coupon) => {
      const row = document.createElement('div'); row.className = 'admin-row admin-coupon-row';
      const text = document.createElement('div'); text.textContent = couponSummary(coupon);
      const actions = document.createElement('div'); actions.className = 'admin-support-actions';
      const mkBtn = (label, handler) => {
        const btn = document.createElement('button');
        btn.className = 'btn-outline small'; btn.type = 'button'; btn.textContent = label;
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try { await handler(); } catch (err) { alert(err.message); }
          btn.disabled = false;
        });
        return btn;
      };
      actions.append(
        mkBtn('تعديل', () => { fillCouponForm(coupon); scrollToAdminCard('adminCouponsCard'); }),
        mkBtn(coupon.is_active ? 'إيقاف' : 'تفعيل', async () => {
          await adminPatch(`/api/admin/coupons/${coupon.id}`, { is_active: !coupon.is_active });
          loadAdminCoupons();
        }),
        mkBtn('حذف', async () => {
          if (!confirm(`حذف كوبون ${coupon.code} نهائيًا؟`)) return;
          await adminSend('DELETE', `/api/admin/coupons/${coupon.id}`);
          if (editingCouponId === coupon.id) fillCouponForm(null);
          loadAdminCoupons();
        }),
      );
      row.append(text, actions);
      box.appendChild(row);
    });
  } catch {
    box.innerHTML = '<p class="muted">إدارة الكوبونات لسه مش متاحة من السيرفر (/api/admin/coupons).</p>';
  }
}

document.getElementById('adminCouponCancelEdit')?.addEventListener('click', () => fillCouponForm(null));
document.getElementById('adminCouponForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('adminCouponError');
  errorEl.textContent = '';
  const numOrUndef = (v) => (v === '' ? undefined : Number(v));
  const f = form.elements;
  const body = {
    code: f.code.value.trim().toUpperCase(),
    discount_type: f.type.value,
    ...(f.type.value === 'fixed'
      ? { discount_amount_egp: Number(f.value.value), discount_percent: null }
      : { discount_percent: Number(f.value.value), discount_amount_egp: null }),
    min_fare_egp: numOrUndef(f.min_fare_egp.value) ?? 0,
    max_discount_egp: numOrUndef(f.max_discount_egp.value) ?? null,
    usage_limit_total: numOrUndef(f.usage_limit.value) ?? null,
    usage_limit_per_user: f.usage_limit_per_user
      ? (numOrUndef(f.usage_limit_per_user.value) ?? null) : null,
    ends_at: f.expires_at.value || null,
    is_active: f.is_active.checked,
  };
  const submit = document.getElementById('adminCouponSubmit');
  submit.disabled = true;
  try {
    if (editingCouponId) await adminPatch(`/api/admin/coupons/${editingCouponId}`, body);
    else await adminSend('POST', '/api/admin/coupons', body);
    fillCouponForm(null);
    loadAdminCoupons();
  } catch (err) {
    errorEl.textContent = err.status === 404
      ? 'إدارة الكوبونات لسه مش متاحة من السيرفر (/api/admin/coupons).'
      : err.message;
  } finally {
    submit.disabled = false;
  }
});

// ---------- عرض السواقين الجدد ----------
async function loadAdminDriverPromo() {
  const form = document.getElementById('adminDriverPromoForm');
  if (!form) return;
  try {
    const data = await adminFetch('/api/admin/driver-offer');
    const promo = data.driver_offer || data.promo || data || {};
    const f = form.elements;
    if (f.rides_limit) f.rides_limit.value = promo.new_driver_commission_free_rides ?? promo.rides_limit ?? '';
    f.is_active.checked = Boolean(promo.new_driver_offer_enabled ?? promo.is_active);
    const info = document.getElementById('adminDriverPromoInfo');
    if (info && promo.consumed_rides !== undefined) {
      info.textContent = `اتستهلك ${promo.consumed_rides} رحلة بلا عمولة، واتنازل عن ${promo.waived_commission || 0} جنيه عمولة.`;
    }
  } catch {
    const info = document.getElementById('adminDriverPromoInfo');
    if (info) info.textContent = 'عرض السواقين الجدد لسه مش متاح من السيرفر (/api/admin/driver-offer)، تقدر تجهز بياناته وتحفظ لما يتوفر.';
  }
}

document.getElementById('adminDriverPromoForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('adminDriverPromoError');
  const infoEl = document.getElementById('adminDriverPromoInfo');
  errorEl.textContent = ''; infoEl.textContent = '';
  const numOrUndef = (v) => (v === '' ? undefined : Number(v));
  const f = form.elements;
  const body = {
    new_driver_commission_free_rides: numOrUndef(f.rides_limit.value) ?? 0,
    new_driver_offer_enabled: f.is_active.checked,
  };
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    await adminSend('PATCH', '/api/admin/driver-offer', body);
    infoEl.textContent = 'اتحفظ عرض السواقين الجدد ✅';
  } catch (err) {
    errorEl.textContent = err.status === 404
      ? 'عرض السواقين الجدد لسه مش متاح من السيرفر (/api/admin/driver-offer).'
      : err.message;
  } finally {
    submit.disabled = false;
  }
});

// ---------- الرحلات المكتملة آخر 7 أيام + طباعة حرارية ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="adminCompletedRides"]')) {
    setTimeout(loadAdminCompletedRides, 50);
  }
});

function adminEscapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function adminRideDate(value) {
  return value ? new Date(value).toLocaleString('ar-EG') : '—';
}

function adminCompletedRideDetails(ride) {
  const car = [ride.vehicle_model, ride.vehicle_color, ride.plate_number]
    .filter(Boolean).join(' • ') || '—';
  const stars = (rating, comment) => rating
    ? '★'.repeat(rating) + '☆'.repeat(5 - rating) + (comment ? ' — ' + comment : '')
    : 'لسه ما اتقيّمش';
  return [
    ['رقم الرحلة', '#' + ride.id],
    ['تاريخ الطلب', adminRideDate(ride.created_at)],
    ['تاريخ الإكمال', adminRideDate(ride.completed_at || ride.created_at)],
    ['العميل', `${ride.rider_name || '—'}${ride.rider_phone ? ' — ' + ride.rider_phone : ''}`],
    ['الكابتن', `${ride.driver_name || '—'}${ride.driver_phone ? ' — ' + ride.driver_phone : ''}`],
    ['العربية', car],
    ['من', window.sikkaRidePlaceLabel(ride, 'pickup')],
    ['إلى', window.sikkaRidePlaceLabel(ride, 'dest')],
    ['المسافة', `${Number(ride.route_distance_km ?? ride.distance_km ?? 0).toFixed(1)} كم`],
    ['المدة التقريبية', ride.route_duration_min ? `${Math.round(ride.route_duration_min)} دقيقة` : '—'],
    ['السعر', `${ride.final_price ?? ride.price ?? '—'} جنيه`],
    ['الدفع', ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'],
    ['العمولة', `${(Number(ride.commission_cents || 0) / 100).toFixed(2)} جنيه`],
    ['صافي الكابتن', `${(Number(ride.driver_earning_cents || 0) / 100).toFixed(2)} جنيه`],
    ['تقييم العميل للكابتن', stars(ride.rating, ride.rating_comment)],
    ['تقييم الكابتن للعميل', stars(ride.rider_rating, ride.rider_rating_comment)],
  ];
}

// إيصال حراري أبيض وأسود بعرض 80مم، من غير ألوان ولا ظلال.
function adminThermalReceiptHtml(ride) {
  const rows = adminCompletedRideDetails(ride).map(([label, value]) =>
    `<div class="row"><span>${adminEscapeHtml(label)}</span><strong>${adminEscapeHtml(value)}</strong></div>`
  ).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>تفاصيل رحلة #${adminEscapeHtml(ride.id)}</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { width: 80mm; margin: 0; padding: 4mm 3mm; background: #fff; color: #000;
    font-family: Arial, sans-serif; font-size: 13px; line-height: 1.55;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { margin: 0; text-align: center; font-size: 20px; }
  .sub { text-align: center; margin: 2px 0 8px; font-size: 12px; }
  .line { border-top: 2px dashed #000; margin: 8px 0; }
  .row { display: flex; justify-content: space-between; gap: 8px;
    padding: 4px 0; border-bottom: 1px dotted #000; overflow-wrap: anywhere; }
  .row span { flex: 0 0 38%; }
  .row strong { flex: 1; text-align: left; font-weight: 700; }
  .thanks { text-align: center; margin-top: 10px; font-weight: 700; }
  @media print { body { width: 80mm; } }
</style></head><body>
  <h1>Sikka Safe Speed</h1>
  <p class="sub">تفاصيل رحلة مكتملة #${adminEscapeHtml(ride.id)}</p>
  <div class="line"></div>
  ${rows}
  <div class="line"></div>
  <p class="thanks">شكرًا لاستخدامك سكة</p>
  <script>window.addEventListener('load',function(){setTimeout(function(){window.print();},150);});<\/script>
</body></html>`;
}
window.adminThermalReceiptHtml = adminThermalReceiptHtml;

function printAdminRideThermal(ride) {
  const printWindow = window.open('', '_blank', 'width=420,height=720');
  if (!printWindow) {
    alert('اسمح بالنوافذ المنبثقة عشان تقدر تطبع تفاصيل الرحلة.');
    return;
  }
  printWindow.document.open();
  printWindow.document.write(adminThermalReceiptHtml(ride));
  printWindow.document.close();
  printWindow.focus();
}

function buildAdminCompletedRideCard(ride) {
  const card = document.createElement('article');
  card.className = 'card admin-completed-ride-card';
  const title = document.createElement('h3');
  title.textContent = `رحلة #${ride.id} — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;
  const meta = document.createElement('p');
  meta.className = 'muted';
  meta.textContent = `${ride.rider_name || 'عميل'} ← ${ride.driver_name || 'كابتن'} • ` +
    `${window.sikkaRidePlaceLabel(ride, 'pickup')} إلى ${window.sikkaRidePlaceLabel(ride, 'dest')} • ` +
    adminRideDate(ride.completed_at || ride.created_at);
  const actions = document.createElement('div');
  actions.className = 'admin-completed-ride-actions admin-account-actions';
  const detailsBtn = document.createElement('button');
  detailsBtn.type = 'button';
  detailsBtn.className = 'btn-outline small';
  detailsBtn.textContent = 'إظهار تفاصيل الرحلة';
  detailsBtn.setAttribute('aria-expanded', 'false');
  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.className = 'btn-primary small';
  printBtn.textContent = 'طباعة تفاصيل الرحلة';
  printBtn.addEventListener('click', () => printAdminRideThermal(ride));
  const panel = document.createElement('div');
  panel.className = 'ride-details-panel admin-ride-details-panel';
  panel.hidden = true;
  adminCompletedRideDetails(ride).forEach(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'ride-details-row';
    const name = document.createElement('span'); name.textContent = label;
    const val = document.createElement('strong'); val.textContent = value;
    row.append(name, val);
    panel.appendChild(row);
  });
  detailsBtn.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    detailsBtn.textContent = panel.hidden ? 'إظهار تفاصيل الرحلة' : 'إخفاء تفاصيل الرحلة';
    detailsBtn.setAttribute('aria-expanded', String(!panel.hidden));
  });
  actions.append(detailsBtn, printBtn);
  card.append(title, meta, actions, panel);
  return card;
}

async function loadAdminCompletedRides() {
  if (window.currentUser?.role !== 'admin') return;
  const list = document.getElementById('adminCompletedRidesList');
  if (!list) return;
  list.innerHTML = '<p class="muted center">جاري تحميل الرحلات المكتملة...</p>';
  try {
    const data = await adminFetch('/api/admin/rides/completed?days=7');
    const rides = Array.isArray(data.rides) ? data.rides : [];
    list.replaceChildren();
    if (!rides.length) {
      list.innerHTML = '<p class="muted center">مفيش رحلات مكتملة خلال آخر 7 أيام.</p>';
      return;
    }
    rides.forEach((ride) => list.appendChild(buildAdminCompletedRideCard(ride)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}
window.loadAdminCompletedRides = loadAdminCompletedRides;

// ---------- عمليات تحويل العمولة + حسابات الركاب والسائقين ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="adminCommissionTransfers"]')) {
    setTimeout(loadAdminCommissionTransfers, 50);
  }
  if (e.target.closest('[data-go="adminAccounts"]')) {
    setTimeout(() => loadAdminAccounts(adminAccountsKind), 50);
  }
  const tab = e.target.closest('[data-admin-accounts-kind]');
  if (tab) loadAdminAccounts(tab.dataset.adminAccountsKind);
});
let adminAccountsKind = 'riders';
let adminAccountsTimer = null;
document.getElementById('adminAccountsSearch')?.addEventListener('input', () => {
  clearTimeout(adminAccountsTimer);
  adminAccountsTimer = setTimeout(() => loadAdminAccounts(adminAccountsKind), 350);
});

function adminTransferDetails(pay) {
  const status = { pending: 'قيد مراجعة الإدارة', approved: 'معتمدة ومكتملة', rejected: 'مرفوضة' };
  return [
    ['رقم العملية', '#' + pay.id],
    ['الحالة', status[pay.status] || pay.status],
    ['السائق', `${pay.driver_name || '—'}${pay.driver_phone ? ' — ' + pay.driver_phone : ''}`],
    ['إيميل السائق', pay.driver_email || '—'],
    ['العربية', [pay.vehicle_model, pay.vehicle_color, pay.plate_number].filter(Boolean).join(' • ') || '—'],
    ['المبلغ', `${Number(pay.amount || 0).toFixed(2)} جنيه`],
    ['محفظة المنصة', `${pay.destination_label || pay.destination} — ${pay.destination_phone}`],
    ['أسلوب التحويل', pay.method],
    ['الرقم اللي حوّل منه', pay.sender_phone],
    ['الرقم المرجعي', pay.transaction_ref],
    ['تاريخ الإرسال', adminRideDate(pay.created_at)],
    ['تاريخ المراجعة', pay.reviewed_at ? adminRideDate(pay.reviewed_at) : 'لسه ما اتراجعتش'],
    ['ملحوظة الإدارة', pay.admin_note || '—'],
  ];
}

function adminTransferReceiptHtml(pay, pdf) {
  const rows = adminTransferDetails(pay).map(([label, value]) =>
    `<div class="row"><span>${adminEscapeHtml(label)}</span><strong>${adminEscapeHtml(value)}</strong></div>`
  ).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>عملية تحويل عمولة #${adminEscapeHtml(pay.id)}${pdf ? ' PDF' : ''}</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { width: 80mm; margin: 0; padding: 4mm 3mm; background: #fff; color: #000;
    font-family: Arial, sans-serif; font-size: 13px; line-height: 1.55; }
  h1 { margin: 0; text-align: center; font-size: 20px; }
  .sub { text-align: center; margin: 2px 0 8px; font-size: 12px; }
  .line { border-top: 2px dashed #000; margin: 8px 0; }
  .row { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0;
    border-bottom: 1px dotted #000; overflow-wrap: anywhere; }
  .row span { flex: 0 0 38%; } .row strong { flex: 1; text-align: left; }
  .thanks { text-align: center; margin-top: 10px; font-weight: 700; }
  @media print { body { width: 80mm; } }
</style></head><body>
  <h1>Sikka Safe Speed</h1>
  <p class="sub">عملية تحويل عمولة المنصة 10% #${adminEscapeHtml(pay.id)}</p>
  <div class="line"></div>${rows}<div class="line"></div>
  <p class="thanks">شكرًا لاستخدامك سكة</p>
  <script>window.addEventListener('load',function(){setTimeout(function(){window.print();},150);});<\/script>
</body></html>`;
}
window.adminTransferReceiptHtml = adminTransferReceiptHtml;

function printAdminTransfer(pay, pdf) {
  const win = window.open('', '_blank', 'width=420,height=720');
  if (!win) { alert('اسمح بالنوافذ المنبثقة عشان تقدر تطبع عملية التحويل.'); return; }
  win.document.open();
  win.document.write(adminTransferReceiptHtml(pay, pdf));
  win.document.close();
  win.focus();
  if (pdf && typeof window.showToast === 'function') {
    window.showToast('اختار «حفظ كـ PDF» من نافذة الطباعة');
  }
}

function buildAdminTransferCard(pay) {
  const card = document.createElement('article');
  card.className = 'card admin-completed-ride-card';
  const status = { pending: 'قيد مراجعة الإدارة', approved: 'معتمدة ومكتملة', rejected: 'مرفوضة' };
  const title = document.createElement('h3');
  title.textContent = `تحويل #${pay.id} — ${Number(pay.amount || 0).toFixed(2)} جنيه — ${status[pay.status] || pay.status}`;
  const meta = document.createElement('p');
  meta.className = 'muted';
  meta.textContent = `${pay.driver_name || 'سائق'} • ${pay.destination_label} ${pay.destination_phone} • ` +
    `من ${pay.sender_phone} • مرجع ${pay.transaction_ref} • ${adminRideDate(pay.created_at)}`;
  const actions = document.createElement('div');
  actions.className = 'admin-completed-ride-actions';
  const detailsBtn = document.createElement('button');
  detailsBtn.type = 'button'; detailsBtn.className = 'btn-outline small';
  detailsBtn.textContent = 'إظهار البيانات';
  const printBtn = document.createElement('button');
  printBtn.type = 'button'; printBtn.className = 'btn-primary small';
  printBtn.textContent = 'طباعة حرارية';
  printBtn.addEventListener('click', () => printAdminTransfer(pay, false));
  const pdfBtn = document.createElement('button');
  pdfBtn.type = 'button'; pdfBtn.className = 'btn-outline small';
  pdfBtn.textContent = 'طباعة حرارية PDF';
  pdfBtn.addEventListener('click', () => printAdminTransfer(pay, true));
  actions.append(detailsBtn, printBtn, pdfBtn);
  const panel = document.createElement('div');
  panel.className = 'ride-details-panel admin-ride-details-panel';
  panel.hidden = true;
  adminTransferDetails(pay).forEach(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'ride-details-row';
    const name = document.createElement('span'); name.textContent = label;
    const val = document.createElement('strong'); val.textContent = value;
    row.append(name, val); panel.appendChild(row);
  });
  const proofBox = document.createElement('div');
  panel.appendChild(proofBox);
  let proofLoaded = false;
  detailsBtn.addEventListener('click', async () => {
    panel.hidden = !panel.hidden;
    detailsBtn.textContent = panel.hidden ? 'إظهار البيانات' : 'إخفاء البيانات';
    if (!panel.hidden && !proofLoaded && pay.has_proof) {
      proofLoaded = true;
      proofBox.innerHTML = '<p class="muted">جاري تحميل صورة التحويل...</p>';
      try {
        const data = await adminFetch(`/api/admin/commission-payments/${pay.id}/proof`);
        proofBox.innerHTML = '';
        if (data.proof_data_url) {
          const img = document.createElement('img');
          img.src = data.proof_data_url;
          img.alt = 'صورة التحويل';
          img.className = 'commission-proof-img';
          proofBox.appendChild(img);
        }
      } catch (err) {
        proofBox.textContent = err.message;
      }
    }
  });
  card.append(title, meta, actions, panel);
  if (pay.status === 'pending') {
    const review = document.createElement('div');
    review.className = 'admin-transfer-review';
    const note = document.createElement('input');
    note.type = 'text'; note.maxLength = 500;
    note.placeholder = 'ملحوظة الإدارة (اختياري)';
    const approve = document.createElement('button');
    approve.type = 'button'; approve.className = 'btn-primary small';
    approve.textContent = 'اعتماد التحويل';
    const reject = document.createElement('button');
    reject.type = 'button'; reject.className = 'btn-outline small';
    reject.textContent = 'رفض التحويل';
    const reviewTransfer = async (nextStatus, btn) => {
      if (!confirm(nextStatus === 'approved'
        ? 'اعتماد التحويل وخصمه من المستحق على السائق؟' : 'رفض التحويل؟')) return;
      approve.disabled = true; reject.disabled = true;
      try {
        await adminSend('PATCH', `/api/admin/commission-payments/${pay.id}`, {
          status: nextStatus, admin_note: note.value.trim() || null,
        });
        await loadAdminCommissionTransfers();
      } catch (err) {
        alert(err.message);
        approve.disabled = false; reject.disabled = false;
      }
    };
    approve.addEventListener('click', () => reviewTransfer('approved', approve));
    reject.addEventListener('click', () => reviewTransfer('rejected', reject));
    review.append(note, approve, reject);
    card.appendChild(review);
  }
  return card;
}

async function loadAdminCommissionTransfers() {
  if (window.currentUser?.role !== 'admin') return;
  const list = document.getElementById('adminCommissionTransfersList');
  if (!list) return;
  list.innerHTML = '<p class="muted center">جاري تحميل عمليات التحويل...</p>';
  try {
    const data = await adminFetch('/api/admin/commission-payments');
    const payments = Array.isArray(data.payments) ? data.payments : [];
    list.replaceChildren();
    if (!payments.length) {
      list.innerHTML = '<p class="muted center">لسه مفيش عمليات تحويل عمولة.</p>';
      return;
    }
    payments.forEach((pay) => list.appendChild(buildAdminTransferCard(pay)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center admin-accounts-state'; p.textContent = err.message;
    if (count) count.textContent = '';
    list.appendChild(p);
  }
}
window.loadAdminCommissionTransfers = loadAdminCommissionTransfers;

function adminAccountDetails(account, kind) {
  const isDriver = kind === 'drivers';
  const enforcement = account.commission_enforcement || {};
  const enforcementText = {
    active: 'شغال', warning: `إنذارات عمولة: ${enforcement.warning_count || 0} من 3`,
    closed: 'مغلق لعدم تحويل العمولة', permanent: 'مغلق نهائيًا ومحظور',
  }[enforcement.status] || enforcement.status || 'شغال';
  return [
    ['نوع الحساب', isDriver ? 'سائق' : 'راكب'],
    ['رقم الحساب', account.id],
    ['الاسم', account.full_name],
    ['الموبايل', account.phone],
    ['الإيميل', account.email || '—'],
    ['حالة الحساب', account.is_active ? 'شغال' : 'متوقف'],
    ['تأكيد الموبايل', account.phone_verified ? 'مؤكد' : 'غير مؤكد'],
    ['تأكيد الإيميل', account.email_verified ? 'مؤكد' : 'غير مؤكد'],
    ['تاريخ التسجيل', adminRideDate(account.created_at)],
    ...(isDriver ? [
      ['الرقم القومي', account.national_id || 'لسه ما اتملاش'],
      ['موديل العربية', account.vehicle_model || '—'],
      ['لون العربية', account.vehicle_color || '—'],
      ['رقم اللوحة', account.plate_number || '—'],
      ['تأكيد العربية', account.vehicle_confirmed_at ? adminRideDate(account.vehicle_confirmed_at) : 'لسه'],
      ['صورة رخصة القيادة', account.has_driving_license_photo ? 'محفوظة' : 'لسه ما اتصوّرتش'],
      ['إنذارات الإلغاء', `${account.cancellation_warning_count || 0} من 6${account.cancellation_permanent_banned_at ? ' — محظور نهائيًا' : ''}`],
      ['مشاوير مكتملة', account.completed_driver_rides || 0],
      ['مستحق عمولة المنصة', `${Number(account.commission_due || 0).toFixed(2)} جنيه`],
      ['حالة عمولة المنصة', enforcementText],
      ['مرات إغلاق الحساب', enforcement.closure_count || 0],
      ['غرامة إعادة التشغيل', `${Number(enforcement.fine || 0).toFixed(2)} جنيه`],
      ['تأكيد الإدارة', account.driver_admin_confirmed_at
        ? `مؤكد يدويًا ${adminRideDate(account.driver_admin_confirmed_at)}`
        : 'لسه ما اتأكدش يدويًا'],
      ['مهلة تأكيد الإدارة', account.driver_confirmation_deadline
        ? `خلال 24 ساعة — آخر موعد ${adminRideDate(account.driver_confirmation_deadline)}${account.driver_confirmation_overdue ? ' (المهلة عدّت)' : ''}`
        : 'خلال 24 ساعة'],
      ['ملحوظة التأكيد', account.driver_admin_confirmation_note || '—'],
    ] : [
      ['رحلات الراكب', account.rider_rides || 0],
    ]),
  ];
}
window.adminAccountDetails = adminAccountDetails;

function adminAccountReceiptHtml(account, kind, pdf) {
  const rows = adminAccountDetails(account, kind).map(([label, value]) =>
    `<div class="row"><span>${adminEscapeHtml(label)}</span><strong>${adminEscapeHtml(value ?? '—')}</strong></div>`).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>بيانات حساب ${kind === 'drivers' ? 'سائق' : 'راكب'} #${adminEscapeHtml(account.id)}${pdf ? ' PDF' : ''}</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { width: 80mm; margin: 0; padding: 4mm 3mm; background: #fff; color: #000;
    font-family: Arial, sans-serif; font-size: 13px; line-height: 1.55; }
  h1 { margin: 0; text-align: center; font-size: 20px; }
  .sub { text-align: center; margin: 2px 0 8px; font-size: 12px; }
  .line { border-top: 2px dashed #000; margin: 8px 0; }
  .row { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0;
    border-bottom: 1px dotted #000; overflow-wrap: anywhere; }
  .row span { flex: 0 0 38%; } .row strong { flex: 1; text-align: left; }
  .thanks { text-align: center; margin-top: 10px; font-weight: 700; }
  @media print { body { width: 80mm; } }
</style></head><body>
  <h1>Sikka Safe Speed</h1>
  <p class="sub">بيانات حساب ${kind === 'drivers' ? 'سائق' : 'راكب'} #${adminEscapeHtml(account.id)}</p>
  <div class="line"></div>${rows}<div class="line"></div>
  <p class="thanks">شكرًا لاستخدامك سكة</p>
  <script>window.addEventListener('load',function(){setTimeout(function(){window.print();},150);});<\/script>
</body></html>`;
}
window.adminAccountReceiptHtml = adminAccountReceiptHtml;

function printAdminAccount(account, kind, pdf) {
  const win = window.open('', '_blank', 'width=420,height=720');
  if (!win) { alert('اسمح بالنوافذ المنبثقة عشان تقدر تطبع بيانات الحساب.'); return; }
  win.document.open();
  win.document.write(adminAccountReceiptHtml(account, kind, pdf));
  win.document.close();
  win.focus();
  if (pdf && typeof window.showToast === 'function') {
    window.showToast('اختار «حفظ كـ PDF» من نافذة الطباعة');
  }
}
window.printAdminAccount = printAdminAccount;

async function loadAdminAccounts(kind) {
  if (window.currentUser?.role !== 'admin') return;
  adminAccountsKind = kind === 'drivers' ? 'drivers' : 'riders';
  document.querySelectorAll('[data-admin-accounts-kind]').forEach((btn) => {
    const active = btn.dataset.adminAccountsKind === adminAccountsKind;
    btn.className = (active ? 'btn-primary' : 'btn-outline') +
      ' small admin-account-tab' + (active ? ' is-active' : '');
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  const hint = document.getElementById('adminAccountsHint');
  if (hint) hint.textContent = adminAccountsKind === 'drivers'
    ? 'حسابات السائقين: أكّد حساب السائق من الإدارة خلال 24 ساعة من تسجيله، بعد التواصل معاه على واتساب الأول.'
    : 'حسابات الركاب المسجلين في المنصة.';
  const count = document.getElementById('adminAccountsCount');
  const list = document.getElementById('adminAccountsList');
  if (!list) return;
  if (count) count.textContent = '';
  list.innerHTML = '<p class="muted center admin-accounts-state">جاري تحميل الحسابات...</p>';
  try {
    const q = document.getElementById('adminAccountsSearch')?.value.trim() || '';
    const data = await adminFetch('/api/admin/accounts?kind=' + adminAccountsKind +
      '&q=' + encodeURIComponent(q));
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    list.replaceChildren();
    if (count) {
      count.textContent = accounts.length
        ? `${accounts.length} ${adminAccountsKind === 'drivers' ? 'حساب سائق' : 'حساب راكب'}`
        : '';
    }
    if (!accounts.length) {
      list.innerHTML = '<p class="muted center admin-accounts-state">مفيش حسابات مطابقة.</p>';
      return;
    }
    accounts.forEach((account) => {
      const isDriver = adminAccountsKind === 'drivers';
      const card = document.createElement('article');
      card.className = 'card admin-account-card' + (isDriver ? ' is-driver' : ' is-rider');

      const head = document.createElement('div');
      head.className = 'admin-account-head';
      const avatar = document.createElement('span');
      avatar.className = 'admin-account-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      if (account.avatar_data_url) {
        const photo = document.createElement('img');
        photo.className = 'admin-account-photo';
        photo.src = account.avatar_data_url;
        photo.alt = `صورة ${account.full_name || 'الحساب'}`;
        avatar.appendChild(photo);
        avatar.classList.add('has-photo');
      } else {
        avatar.textContent = String(account.full_name || '؟').trim().split(/\s+/).slice(0, 2)
          .map((part) => part[0]).join('') || '؟';
      }
      const identity = document.createElement('div');
      identity.className = 'admin-account-identity';
      const title = document.createElement('h3');
      title.textContent = account.full_name || 'من غير اسم';
      const phone = document.createElement('p');
      phone.className = 'admin-account-phone';
      phone.dir = 'ltr';
      phone.textContent = account.phone || 'من غير موبايل';
      identity.append(title, phone);

      const badges = document.createElement('div');
      badges.className = 'admin-account-badges';
      const addBadge = (text, tone) => {
        const badge = document.createElement('span');
        badge.className = `admin-account-badge is-${tone}`;
        badge.textContent = text;
        badges.appendChild(badge);
      };
      addBadge(isDriver ? 'سائق' : 'راكب', 'type');
      addBadge(account.is_active ? 'حساب شغال' : 'حساب متوقف',
        account.is_active ? 'success' : 'danger');
      if (isDriver) {
        addBadge(account.driver_admin_confirmed_at ? 'مؤكد من الإدارة'
          : account.driver_admin_rejected_at ? 'مرفوض من الإدارة' : 'قيد المراجعة — مستني تأكيد الإدارة',
          account.driver_admin_confirmed_at ? 'success'
            : account.driver_admin_rejected_at ? 'danger' : 'warning');
        if (account.cancellation_permanent_banned_at) addBadge('محظور نهائيًا', 'danger');
      }
      head.append(avatar, identity, badges);

      const details = document.createElement('dl');
      details.className = 'admin-account-details';
      const addDetail = (label, value, options = {}) => {
        if (value === '' || value == null) return;
        const item = document.createElement('div');
        item.className = 'admin-account-detail' + (options.wide ? ' is-wide' : '') +
          (options.tone ? ` is-${options.tone}` : '');
        const term = document.createElement('dt');
        term.textContent = label;
        const description = document.createElement('dd');
        description.textContent = value;
        if (options.ltr) description.dir = 'ltr';
        item.append(term, description);
        details.appendChild(item);
      };
      addDetail('رقم الموبايل', account.phone || 'من غير موبايل', { ltr: Boolean(account.phone) });
      addDetail('الإيميل', account.email || 'من غير إيميل', { wide: true, ltr: Boolean(account.email) });
      addDetail('تاريخ التسجيل', adminRideDate(account.created_at));
      addDetail('المدينة', account.city || 'لسه ما اتملتش');
      addDetail('تأكيد الموبايل', account.phone_verified ? 'مؤكد' : 'مش مؤكد',
        { tone: account.phone_verified ? 'success' : 'warning' });
      addDetail('تأكيد الإيميل', account.email_verified ? 'مؤكد' : 'مش مؤكد',
        { tone: account.email_verified ? 'success' : 'warning' });
      addDetail('جهة الطوارئ',
        [account.emergency_contact_name, account.emergency_contact_phone].filter(Boolean).join(' • ') ||
          'لسه ما اتملتش', { wide: true });
      if (isDriver) {
        addDetail('مشاوير مكتملة', String(account.completed_driver_rides || 0));
        addDetail('مستحق عمولة', `${Number(account.commission_due || 0).toFixed(2)} جنيه`,
          { tone: Number(account.commission_due || 0) > 0 ? 'warning' : 'success' });
        addDetail('الرقم القومي', account.national_id || 'لسه ما اتملاش',
          { ltr: Boolean(account.national_id) });
        addDetail('العربية واللوحة',
          [account.vehicle_model, account.vehicle_color, account.plate_number].filter(Boolean).join(' • ') ||
            'بيانات العربية لسه ما اتملتش', { wide: true });
        addDetail('تأكيد الإدارة', account.driver_admin_confirmed_at
          ? `مؤكد من الإدارة ${adminRideDate(account.driver_admin_confirmed_at)} — يقدر يستقبل طلبات`
          : account.driver_admin_rejected_at
            ? `مرفوض من الإدارة ${adminRideDate(account.driver_admin_rejected_at)} — مش بيستقبل طلبات`
            : `حسابه قيد المراجعة ومش بيستقبل طلبات — لازم يتأكد أو يترفض خلال 24 ساعة، آخر موعد ${adminRideDate(account.driver_confirmation_deadline)}${account.driver_confirmation_overdue ? ' • المهلة عدّت' : ''}`,
        { wide: true, tone: account.driver_admin_confirmed_at ? 'success'
          : account.driver_admin_rejected_at ? 'danger' : 'warning' });
        if (account.driver_admin_rejected_at && account.driver_admin_rejection_reason) {
          addDetail('أسباب الرفض', account.driver_admin_rejection_reason,
            { wide: true, tone: 'danger' });
        }
        if (account.commission_enforcement?.status !== 'active') {
          addDetail('حالة العمولة',
            `${account.commission_enforcement.status} • إنذارات عمولة ${account.commission_enforcement.warning_count || 0}/3 • إغلاقات ${account.commission_enforcement.closure_count || 0}/3`,
            { wide: true, tone: 'danger' });
        }
        addDetail('إنذارات إلغاء', `${account.cancellation_warning_count || 0}/6`);
        addDetail('صورة رخصة القيادة', account.has_driving_license_photo ? 'محفوظة' : 'لسه ما اتصوّرتش',
          { tone: account.has_driving_license_photo ? 'success' : 'warning' });
        addDetail('الصورة الشخصية', account.avatar_data_url ? 'موجودة في الكارت' : 'لسه ما اترفعتش',
          { tone: account.avatar_data_url ? 'success' : 'warning' });
        addDetail('صورة اللوحة', account.has_plate_photo ? 'محفوظة' : 'لسه ما اتصوّرتش',
          { tone: account.has_plate_photo ? 'success' : 'warning' });
        addDetail('تأكيد بيانات العربية', account.vehicle_confirmed_at
          ? `مؤكدة ${adminRideDate(account.vehicle_confirmed_at)}` : 'لسه ما اتأكدتش',
          { tone: account.vehicle_confirmed_at ? 'success' : 'warning' });
        addDetail('طريقة الكسب', (Array.isArray(account.driver_types) ? account.driver_types : [])
          .map((t) => t === 'intercity' ? 'بين المدن' : 'داخل المدينة').join(' • ') || 'لسه ما اتحددتش');
        addDetail('حالة التوثيق', account.driver_verification_status === 'verified' ? 'موثّق'
          : account.driver_verification_status === 'under_review' ? 'قيد المراجعة' : 'غير موثّق',
          { tone: account.driver_verification_status === 'verified' ? 'success' : 'warning' });
        addDetail('استقبال الطلبات', account.driver_admin_confirmed_at
          ? (account.driver_online === false ? 'مؤكد بس غير متصل' : 'مؤكد ومتصل وبيستقبل طلبات')
          : 'مقفول لحد تأكيد الإدارة',
          { tone: account.driver_admin_confirmed_at && account.driver_online !== false ? 'success' : 'warning' });
        addDetail('الموافقة على شروط السائق', account.driver_terms_accepted_at
          ? `وافق ${adminRideDate(account.driver_terms_accepted_at)}` : 'لسه ما وافقش',
          { tone: account.driver_terms_accepted_at ? 'success' : 'warning' });
        addDetail('عمولة مدفوعة ومعتمدة',
          `${(Number(account.commission_paid_cents || 0) / 100).toFixed(2)} جنيه`);
      } else {
        addDetail('رحلات', String(account.rider_rides || 0));
      }
      card.append(head, details);
      {
        const actions = document.createElement('div');
        actions.className = 'admin-completed-ride-actions';
        const printBtn = document.createElement('button');
        printBtn.type = 'button';
        printBtn.className = 'btn-primary small';
        printBtn.textContent = 'طباعة حرارية';
        printBtn.addEventListener('click', () => printAdminAccount(account, adminAccountsKind, false));
        const pdfBtn = document.createElement('button');
        pdfBtn.type = 'button';
        pdfBtn.className = 'btn-outline small';
        pdfBtn.textContent = 'طباعة حرارية PDF';
        pdfBtn.addEventListener('click', () => printAdminAccount(account, adminAccountsKind, true));
        actions.append(printBtn, pdfBtn);
        const whatsapp = document.createElement('a');
        whatsapp.className = 'btn-outline small admin-account-whatsapp';
        whatsapp.href = account.whatsapp_url;
        whatsapp.target = '_blank'; whatsapp.rel = 'noopener';
        whatsapp.textContent = 'التواصل على واتساب';
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = (account.driver_admin_confirmed_at ? 'btn-outline' : 'btn-primary') + ' small';
        confirmBtn.textContent = account.driver_admin_confirmed_at
          ? 'إلغاء التأكيد' : 'تأكيد الحساب';
        confirmBtn.addEventListener('click', async () => {
          const confirmed = !account.driver_admin_confirmed_at;
          if (!confirm(confirmed
            ? `أكدت التواصل مع ${account.full_name} على واتساب؟ هيتم تأكيد حسابه يدويًا.`
            : `إلغاء التأكيد اليدوي لحساب ${account.full_name}؟`)) return;
          confirmBtn.disabled = true;
          try {
            const data = await adminSend('PATCH', `/api/admin/accounts/drivers/${account.id}/confirm`, {
              confirmed,
              note: confirmed ? 'تم التأكيد من الإدارة' : null,
            });
            if (confirmed) {
              alert(data.email_sent
                ? 'اتأكد الحساب ووصلته رسالة على الموبايل والإيميل، ودلوقتي يقدر يستقبل طلبات'
                : 'اتأكد الحساب ووصلته رسالة على الموبايل، والإيميل ما اتبعتش');
            }
            await loadAdminAccounts('drivers');
          } catch (err) {
            alert(err.message);
            confirmBtn.disabled = false;
          }
        });
        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'btn-outline small admin-account-reject';
        rejectBtn.textContent = account.driver_admin_rejected_at
          ? 'تعديل أسباب الرفض' : 'رفض قبول السائق';
        rejectBtn.addEventListener('click', async () => {
          const reason = prompt(
            `اكتب أسباب رفض قبول ${account.full_name} في المنصة. الأسباب هتوصل للسائق في إشعار على الموبايل وعلى إيميله زي ما هتكتبها:`,
            account.driver_admin_rejection_reason || '');
          if (reason == null) return;
          if (reason.trim().length < 3) { alert('اكتب أسباب الرفض الأول'); return; }
          rejectBtn.disabled = true;
          try {
            const data = await adminSend('PATCH',
              `/api/admin/accounts/drivers/${account.id}/reject`, { reason: reason.trim() });
            alert(data.email_sent
              ? 'اترفض الحساب ووصلته رسالة على الموبايل والإيميل بالأسباب'
              : 'اترفض الحساب ووصلته رسالة على الموبايل بالأسباب، والإيميل ما اتبعتش');
            await loadAdminAccounts('drivers');
          } catch (err) {
            alert(err.message);
            rejectBtn.disabled = false;
          }
        });
        if (adminAccountsKind === 'drivers') {
          const licenseBtn = document.createElement('button');
          licenseBtn.type = 'button';
          licenseBtn.className = 'btn-outline small admin-account-license';
          licenseBtn.textContent = account.has_driving_license_photo
            ? 'عرض صورة رخصة القيادة' : 'صورة الرخصة لسه ناقصة';
          licenseBtn.disabled = !account.has_driving_license_photo;
          licenseBtn.addEventListener('click', async () => {
            licenseBtn.disabled = true;
            try {
              const data = await adminFetch(
                `/api/admin/accounts/drivers/${account.id}/driving-license-photo`);
              const win = window.open('', '_blank', 'width=720,height=900');
              if (!win) throw new Error('اسمح بالنوافذ المنبثقة عشان تشوف صورة الرخصة');
              win.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>رخصة قيادة ${adminEscapeHtml(account.full_name)}</title></head><body style="margin:0;background:#111;display:grid;place-items:center;min-height:100vh"><img alt="صورة رخصة القيادة" style="max-width:100%;max-height:100vh" src="${data.driving_license_photo_data_url}"></body></html>`);
              win.document.close();
            } catch (err) {
              alert(err.message);
            } finally {
              licenseBtn.disabled = false;
            }
          });
          actions.append(whatsapp, confirmBtn, rejectBtn, licenseBtn);
          if (account.commission_enforcement?.status === 'closed') {
            const reopenBtn = document.createElement('button');
            reopenBtn.type = 'button';
            reopenBtn.className = 'btn-primary small admin-account-reopen';
            reopenBtn.textContent = 'فتح الحساب بعد التسوية';
            reopenBtn.addEventListener('click', async () => {
              if (!confirm(`السائق ${account.full_name} تواصل مع الإدارة وسوّى الغرامة والقيمة المستحقة؟ هيتفتح حسابه المقفول.`)) return;
              reopenBtn.disabled = true;
              try {
                await adminSend('PATCH',
                  `/api/admin/accounts/drivers/${account.id}/reopen-commission-lock`,
                  { settled: true, note: 'تسوية الغرامة والقيمة المستحقة مع الإدارة وفتح الحساب' });
                await loadAdminAccounts('drivers');
              } catch (err) {
                alert(err.message);
                reopenBtn.disabled = false;
              }
            });
            actions.appendChild(reopenBtn);
          }
        }
        card.appendChild(actions);
      }
      list.appendChild(card);
    });
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center'; p.textContent = err.message;
    list.appendChild(p);
  }
}
window.loadAdminAccounts = loadAdminAccounts;


// ---------- تتبع السائقين في حساب الإدارة ----------
let adminDriverTrackingTimer = null;
function adminTrackingDistanceText(ride) {
  if (ride.distance_to_pickup_m == null) return 'المسافة عن العميل مش معروفة لسه';
  const m = Number(ride.distance_to_pickup_m);
  return m < 1000 ? `يبعد ${m} متر عن العميل` : `يبعد ${(m / 1000).toFixed(2)} كم عن العميل`;
}
function buildAdminDriverTrackingCard(ride) {
  const card = document.createElement('article');
  card.className = 'card admin-completed-ride-card admin-driver-tracking-card';
  const title = document.createElement('h3');
  const state = ride.geofence_warning
    ? '⚠️ تحذير 10–20 متر'
    : ride.arrived_by_tracking ? '📍 وصل بالتتبع'
      : ride.status === 'arrived' ? 'وصل'
        : ride.status === 'started' ? 'المشوار بدأ' : 'في الطريق للعميل';
  title.textContent = `مشوار #${ride.id} — ${ride.driver_name || 'سائق'} ← ${ride.rider_name || 'عميل'} — ${state}`;
  const meta = document.createElement('p');
  meta.className = 'muted';
  meta.textContent = [
    adminTrackingDistanceText(ride),
    ride.tracking_age_seconds == null
      ? 'مفيش موقع تتبع لسه'
      : `آخر موقع من ${ride.tracking_age_seconds} ثانية${ride.tracking_stale ? ' (التتبع واقف/قديم)' : ''}`,
    ride.tracking_accuracy_m == null ? 'دقة GPS مش معروفة' : `دقة GPS ±${Math.round(ride.tracking_accuracy_m)} متر`,
    [ride.vehicle_model, ride.vehicle_color, ride.plate_number].filter(Boolean).join(' • '),
    `إنذارات إلغاء السائق ${ride.cancellation_warning_count || 0}/6`,
    ride.has_driving_license_photo ? 'صورة رخصة القيادة محفوظة' : 'صورة رخصة القيادة ناقصة',
  ].filter(Boolean).join(' • ');
  const route = document.createElement('p');
  route.className = 'muted';
  route.textContent = `${window.sikkaRidePlaceLabel(ride, 'pickup')} ← ${window.sikkaRidePlaceLabel(ride, 'dest')} • ${ride.final_price ?? ride.price} جنيه كاش`;
  const actions = document.createElement('div');
  actions.className = 'admin-completed-ride-actions';
  if (ride.tracking_lat != null && ride.tracking_lng != null) {
    const mapLink = document.createElement('a');
    mapLink.className = 'btn-primary small';
    mapLink.target = '_blank';
    mapLink.rel = 'noopener';
    mapLink.href = `https://www.google.com/maps?q=${encodeURIComponent(ride.tracking_lat + ',' + ride.tracking_lng)}`;
    mapLink.textContent = 'مكان السائق على الخريطة';
    actions.appendChild(mapLink);
  }
  const pickupLink = document.createElement('a');
  pickupLink.className = 'btn-outline small';
  pickupLink.target = '_blank';
  pickupLink.rel = 'noopener';
  pickupLink.href = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent((ride.tracking_lat ?? '') + ',' + (ride.tracking_lng ?? ''))}&destination=${encodeURIComponent(ride.pickup_lat + ',' + ride.pickup_lng)}`;
  pickupLink.textContent = 'الطريق من السائق للعميل';
  actions.appendChild(pickupLink);
  card.append(title, meta, route, actions);
  return card;
}
async function loadAdminDriverTracking() {
  if (window.currentUser?.role !== 'admin') return;
  const list = document.getElementById('adminDriverTrackingList');
  if (!list) return;
  try {
    const data = await adminFetch('/api/admin/driver-tracking');
    const rides = Array.isArray(data.rides) ? data.rides : [];
    list.replaceChildren();
    if (!rides.length) {
      list.innerHTML = '<p class="muted center">مفيش سائقين في مشاوير جارية دلوقتي.</p>';
    } else {
      rides.forEach((ride) => list.appendChild(buildAdminDriverTrackingCard(ride)));
    }
    const updated = document.getElementById('adminDriverTrackingUpdated');
    if (updated) updated.textContent = `آخر تحديث ${new Date().toLocaleTimeString('ar-EG')}`;
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}
window.loadAdminDriverTracking = loadAdminDriverTracking;
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="adminDriverTracking"]')) {
    setTimeout(loadAdminDriverTracking, 50);
    clearInterval(adminDriverTrackingTimer);
    adminDriverTrackingTimer = setInterval(() => {
      const screen = document.getElementById('adminDriverTracking');
      if (screen?.classList.contains('active')) loadAdminDriverTracking();
      else clearInterval(adminDriverTrackingTimer);
    }, 10000);
  }
  if (e.target.closest('#adminDriverTrackingRefresh')) loadAdminDriverTracking();
});

// ---------- طلبات الإلغاء: مراجعة الإدارة ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="adminCancelledRides"]')) {
    setTimeout(loadAdminCancelledRides, 50);
  }
});

const ADMIN_CANCEL_FLAG_LABELS = {
  cancelled_after_arrival: 'الإلغاء بعد ما الكابتن وصل',
  driver_near_pickup: 'الكابتن كان جنب نقطة الانطلاق (أقل من 300م)',
  driver_close_to_pickup: 'الكابتن كان قريب من نقطة الانطلاق (أقل من 1كم)',
  cancelled_right_after_accept: 'الإلغاء بعد القبول بدقيقتين أو أقل',
  same_pair_repeated_cancels: 'نفس العميل والكابتن لغوا قبل كده أكتر من مرة',
  same_pair_cancelled_before: 'نفس العميل والكابتن لغوا قبل كده',
  driver_many_suspicious_cancels: 'الكابتن عنده إلغاءات مشبوهة كتير',
  driver_repeated_suspicious_cancels: 'الكابتن عنده إلغاءات مشبوهة متكررة',
  chat_off_platform: 'كلام في الشات عن الاتفاق بره المنصة',
  other_party_rode_anyway: 'الطرف التاني أكد إنه ركب ودفع بره المنصة',
  tracking_missing_before_cancel: 'مفيش موقع تتبع للسائق قبل الإلغاء',
  tracking_stale_before_cancel: 'تتبع السائق وقف أو قدم قبل الإلغاء',
  tracking_poor_accuracy: 'دقة موقع السائق كانت ضعيفة قبل الإلغاء',
  automatic_commission_hold: 'قيمة مؤقتة بعد الوصول/القرب من العميل',
  driver_geofence_arrived: 'التتبع أثبت وصول السائق لنقطة العميل (20 متر أو أقل)',
  driver_geofence_warning_10_20: 'السائق دخل نطاق التحذير 10–20 متر من العميل',
};

function adminCancelledRideDetails(ride) {
  const reason = (window.SIKKA_CANCEL_REASON_LABELS || {})[ride.cancel_reason] || ride.cancel_reason || '—';
  const review = ride.cancel_request_status === 'pending'
    ? 'طلب الإلغاء مستني مراجعة الإدارة'
    : ride.cancel_request_status === 'exempt'
      ? 'الإدارة أعفت صاحب طلب الإلغاء'
      : ride.cancel_request_status === 'due'
        ? `الإدارة فرضت قيمة مستحقة على ${ride.cancel_due_user_name || 'صاحب الطلب'}`
        : {
          pending: 'مستنية مراجعة الإدارة',
          commission_charged: 'اتفرضت القيمة',
          waived: 'اتعفى',
          none: 'إلغاء عادي',
        }[ride.cancel_review_status] || ride.cancel_review_status;
  const flags = (Array.isArray(ride.cancel_suspicion_flags) ? ride.cancel_suspicion_flags : [])
    .map((f) => ADMIN_CANCEL_FLAG_LABELS[f] || f).join(' • ') || 'مفيش علامات اشتباه';
  return [
    ['رقم المشوار', '#' + ride.id],
    ['حالة المراجعة', review],
    ['درجة الاشتباه', `${Number(ride.cancel_suspicion_score || 0)}/100`],
    ['علامات الاشتباه', flags],
    ['مين لغى', `${ride.cancelled_by_name || '—'} (${ride.cancelled_by_role === 'driver' ? 'الكابتن' : 'العميل'})`],
    ['سبب الإلغاء', reason + (ride.cancel_note ? ' — ' + ride.cancel_note : '')],
    ['الإلغاء حصل إمتى', adminRideDate(ride.cancelled_at || ride.created_at)],
    ['حالة المشوار وقت الإلغاء', ride.cancel_status === 'arrived' ? 'الكابتن كان وصل' : 'الكابتن كان قبل ولسه في الطريق'],
    ['بُعد الكابتن عن العميل وقت الإلغاء', ride.cancel_driver_distance_m == null ? 'مش معروف' : `${ride.cancel_driver_distance_m} متر`],
    ['عمر آخر موقع تتبع وقت الإلغاء', ride.cancel_location_age_seconds == null ? 'مفيش تتبع' : `${ride.cancel_location_age_seconds} ثانية`],
    ['دقة آخر موقع تتبع', ride.cancel_location_accuracy_m == null ? 'مش معروفة' : `${ride.cancel_location_accuracy_m} متر`],
    ['قيمة مؤقتة تلقائية', ride.cancel_commission_auto ? 'أيوه، وتقدر تعفي صاحب الطلب لو السبب مقنع' : 'لا'],
    ['وصول السائق بالتتبع', ride.driver_geofence_arrived_at
      ? `أيوه، كان على بعد ${ride.driver_geofence_distance_m ?? '—'} متر${ride.driver_geofence_band === 'warning_10_20' ? ' (تحذير 10–20 متر)' : ''}`
      : 'لا'],
    ['صاحب طلب الإلغاء', `${ride.cancel_requested_by_name || ride.cancelled_by_name || '—'} (${ride.cancel_requested_by_role === 'driver' ? 'السائق' : 'العميل'})`],
    ['إنذارات إلغاء السائق', `${ride.cancellation_warning_count || 0} من 6`],
    ['صورة رخصة قيادة السائق', ride.has_driving_license_photo ? 'محفوظة' : 'لسه ما اتصوّرتش'],
    ['رد الطرف التاني', ride.cancel_other_response === 'rode_anyway'
      ? 'أكد إنه ركب ودفع بره المنصة'
      : ride.cancel_other_response === 'not_ridden' ? 'أكد إنه ما ركبش' : 'لسه ما ردش'],
    ['العميل', `${ride.rider_name || '—'}${ride.rider_phone ? ' — ' + ride.rider_phone : ''}`],
    ['الكابتن', `${ride.driver_name || '—'}${ride.driver_phone ? ' — ' + ride.driver_phone : ''}`],
    ['العربية', [ride.vehicle_model, ride.vehicle_color, ride.plate_number].filter(Boolean).join(' • ') || '—'],
    ['من', window.sikkaRidePlaceLabel(ride, 'pickup')],
    ['إلى', window.sikkaRidePlaceLabel(ride, 'dest')],
    ['السعر المتفق عليه', `${ride.final_price ?? ride.price ?? '—'} جنيه`],
    ['القيمة المستحقة', `${(Number(ride.cancel_due_cents || ride.cancel_commission_cents || 0) / 100).toFixed(2)} جنيه${ride.cancel_due_user_name ? ' على ' + ride.cancel_due_user_name : ''}`],
    ['ملحوظة المراجعة', ride.cancel_review_note || '—'],
  ];
}

function buildAdminCancelledRideCard(ride) {
  const card = document.createElement('article');
  card.className = 'card admin-completed-ride-card';
  const title = document.createElement('h3');
  const reviewBadge = ride.cancel_request_status === 'pending'
    ? '⚠️ طلب إلغاء مستني مراجعة'
    : ride.cancel_request_status === 'due' ? 'اتفرضت قيمة مستحقة'
      : ride.cancel_request_status === 'exempt' ? 'اتعفى صاحب الطلب' : 'إلغاء عادي';
  title.textContent = `مشوار ملغي #${ride.id} — ${ride.final_price ?? ride.price} جنيه — اشتباه ${Number(ride.cancel_suspicion_score || 0)}/100 — ${reviewBadge}`;
  const meta = document.createElement('p');
  meta.className = 'muted';
  const reason = (window.SIKKA_CANCEL_REASON_LABELS || {})[ride.cancel_reason] || ride.cancel_reason || '';
  meta.textContent = `${ride.rider_name || 'عميل'} ← ${ride.driver_name || 'كابتن'} • ${reason} • `
    + adminRideDate(ride.cancelled_at || ride.created_at);
  const actions = document.createElement('div');
  actions.className = 'admin-completed-ride-actions';
  const detailsBtn = document.createElement('button');
  detailsBtn.type = 'button';
  detailsBtn.className = 'btn-outline small';
  detailsBtn.textContent = 'إظهار البيانات';
  const panel = document.createElement('div');
  panel.className = 'ride-details-panel admin-ride-details-panel';
  panel.hidden = true;
  adminCancelledRideDetails(ride).forEach(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'ride-details-row';
    const name = document.createElement('span'); name.textContent = label;
    const val = document.createElement('strong'); val.textContent = value;
    row.append(name, val);
    panel.appendChild(row);
  });
  detailsBtn.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    detailsBtn.textContent = panel.hidden ? 'إظهار البيانات' : 'إخفاء البيانات';
  });
  actions.appendChild(detailsBtn);
  const decide = async (action, btn) => {
    const label = action === 'charge_commission'
      ? 'السبب مش مقنع وفرض قيمة مستحقة على صاحب طلب الإلغاء'
      : 'السبب مقنع وإعفاء صاحب طلب الإلغاء';
    if (!confirm(`متأكد من ${label} لمشوار #${ride.id}؟`)) return;
    btn.disabled = true;
    try {
      await adminSend('PATCH', `/api/admin/rides/${ride.id}/cancel-review`, { action });
      loadAdminCancelledRides();
    } catch (err) {
      alert(err.message);
      btn.disabled = false;
    }
  };
  if (ride.cancel_request_status !== 'due') {
    const chargeBtn = document.createElement('button');
    chargeBtn.type = 'button';
    chargeBtn.className = 'btn-primary small';
    chargeBtn.textContent = 'السبب مش مقنع — قيمة مستحقة';
    chargeBtn.addEventListener('click', () => decide('charge_commission', chargeBtn));
    actions.appendChild(chargeBtn);
  }
  if (ride.cancel_request_status !== 'exempt') {
    const waiveBtn = document.createElement('button');
    waiveBtn.type = 'button';
    waiveBtn.className = 'btn-outline small';
    waiveBtn.textContent = 'السبب مقنع — إعفاء';
    waiveBtn.addEventListener('click', () => decide('waive', waiveBtn));
    actions.appendChild(waiveBtn);
  }
  card.append(title, meta, actions, panel);
  return card;
}

async function loadAdminCancelledRides() {
  if (window.currentUser?.role !== 'admin') return;
  const list = document.getElementById('adminCancelledRidesList');
  if (!list) return;
  list.innerHTML = '<p class="muted center">جاري تحميل المشاوير الملغية...</p>';
  try {
    const data = await adminFetch('/api/admin/rides/cancelled?days=30');
    const rides = Array.isArray(data.rides) ? data.rides : [];
    list.replaceChildren();
    if (!rides.length) {
      list.innerHTML = '<p class="muted center">مفيش مشاوير ملغية بعد قبول الكابتن خلال آخر 30 يوم.</p>';
      return;
    }
    rides.forEach((ride) => list.appendChild(buildAdminCancelledRideCard(ride)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}
window.loadAdminCancelledRides = loadAdminCancelledRides;

