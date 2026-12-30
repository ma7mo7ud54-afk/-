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

async function adminFetch(path) {
  const res = await fetch(path, { headers: { Authorization: 'Bearer ' + localStorage.getItem('sikka_token') } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في لوحة الإدارة');
  return data;
}

function statCard(label, value) {
  const card = document.createElement('div');
  card.className = 'card stat-card';
  const strong = document.createElement('strong'); strong.textContent = value;
  const span = document.createElement('span'); span.className = 'muted'; span.textContent = label;
  card.append(strong, span);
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

    statsBox.innerHTML = '';
    statsBox.append(
      statCard('كل المستخدمين', stats.users.total || 0),
      statCard('ركاب', stats.users.riders || 0),
      statCard('سواقون', stats.users.drivers || 0),
      statCard('وضع سائق مفعّل', stats.users.driver_enabled || 0),
      statCard('حسابات متوقفة', stats.users.disabled || 0),
      statCard('رحلات مكتملة', stats.money.completed_rides || 0),
      statCard('إجمالي قيمة الرحلات', `${stats.money.gross_egp || 0} جنيه`),
      statCard('عمولة محفظة محصلة', `${(stats.money.collected_commission_cents / 100).toFixed(2)} جنيه`),
      statCard('عمولة كاش مستحقة', `${(stats.money.cash_commission_due_cents / 100).toFixed(2)} جنيه`),
    );
    const byStatus = document.createElement('p');
    byStatus.className = 'muted admin-status-line';
    byStatus.textContent = 'الرحلات حسب الحالة: ' + (stats.rides_by_status.map((r) => `${r.status}: ${r.count}`).join(' • ') || 'لا توجد رحلات');
    statsBox.appendChild(byStatus);

    usersBox.innerHTML = '';
    if (!usersData.users.length) usersBox.innerHTML = '<p class="muted">مفيش مستخدمين مطابقين</p>';
    usersData.users.forEach((user) => {
      const row = document.createElement('div'); row.className = 'admin-row';
      const text = document.createElement('div');
      text.textContent = `${user.full_name} — ${user.role} — ${user.phone} — محفظة ${Number(user.wallet_balance).toFixed(2)} جنيه${user.is_active ? '' : ' — متوقف'}`;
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
      if (!supportData.messages.length) supportBox.innerHTML = '<p class="muted">مفيش رسائل دعم مطابقة</p>';
      const SUPPORT_STATUS = { open: 'مفتوحة', in_progress: 'قيد المراجعة', resolved: 'اتحلت' };
      supportData.messages.forEach((item) => {
        const row = document.createElement('div'); row.className = 'admin-row admin-support-row';
        const text = document.createElement('div');
        text.textContent = `#${item.id} ${item.full_name} (${item.phone}) — ${item.category} — ${SUPPORT_STATUS[item.status] || item.status}: ${item.message}${item.admin_reply ? ' | الرد: ' + item.admin_reply : ''}`;
        const actions = document.createElement('div'); actions.className = 'admin-support-actions';
        const replyInput = document.createElement('input');
        replyInput.type = 'text'; replyInput.placeholder = 'رد الدعم للمستخدم'; replyInput.maxLength = 2000;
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

    ridesBox.innerHTML = '';
    if (!ridesData.rides.length) ridesBox.innerHTML = '<p class="muted">مفيش رحلات مطابقة</p>';
    ridesData.rides.forEach((ride) => {
      const row = document.createElement('div'); row.className = 'admin-row';
      const text = document.createElement('div');
      text.textContent = `#${ride.id} ${ride.rider_name} ← ${ride.driver_name || 'لسه مفيش سواق'} — ${ride.status} — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'} — ${ride.pickup_label || 'الانطلاق'} إلى ${ride.dest_label || 'الوجهة'}`;
      row.appendChild(text); ridesBox.appendChild(row);
    });
  } catch (err) {
    statsBox.innerHTML = '';
    const p = document.createElement('p'); p.className = 'error'; p.textContent = err.message;
    statsBox.appendChild(p);
  }
}
