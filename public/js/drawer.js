// ---------- القائمة الجانبية وشاشاتها الحقيقية ----------
(function () {
  const drawer = document.getElementById('sideDrawer');
  const backdrop = document.getElementById('drawerBackdrop');
  const menuBtn = document.getElementById('riderMenuBtn');
  if (!drawer || !backdrop) return;

  const STATUS_TEXT_LOCAL = {
    requested: 'تم الطلب', accepted: 'السواق جاي', arrived: 'السواق وصل',
    started: 'الرحلة بدأت', completed: 'خلصت', cancelled: 'اتلغت',
  };
  const SUPPORT_STATUS = { open: 'مفتوحة', in_progress: 'قيد المراجعة', resolved: 'اتحلت' };
  const SUPPORT_CATEGORY = {
    general: 'عام', ride: 'مشكلة في رحلة', payment: 'الدفع والمحفظة',
    account: 'الحساب', safety: 'أمان',
  };
  let profile = null;
  let savedCoords = null;
  let activeShareRideId = null;

  /* أي كارت ملء بيانات: بعد ما البيانات تتملّي وتتحفظ الكارت يختفي،
     ويظهر زر «تغيير البيانات» (أو إضافة/جديد حسب الكارت) يفتحه تاني
     بس لما المستخدم يدوسه بنفسه. */
  function setDataCardFilled(form, filled, buttonText) {
    if (!form) return;
    let btn = document.getElementById(form.id + 'ChangeBtn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = form.id + 'ChangeBtn';
      btn.type = 'button';
      btn.className = 'btn-outline full';
      btn.style.marginTop = '14px';
      btn.addEventListener('click', () => {
        form.dataset.dataCardEditing = '1';
        form.hidden = false;
        btn.hidden = true;
        form.querySelector('input, select, textarea')?.focus();
      });
      form.before(btn);
    }
    btn.textContent = buttonText || 'تغيير البيانات';
    if (filled && form.dataset.dataCardEditing === '1' && !form.dataset.dataCardForceHide) {
      form.hidden = false;
      btn.hidden = true;
      return;
    }
    delete form.dataset.dataCardForceHide;
    if (filled) delete form.dataset.dataCardEditing;
    form.hidden = Boolean(filled);
    btn.hidden = !filled;
  }
  function hideFilledDataCard(form, buttonText) {
    if (!form) return;
    form.dataset.dataCardForceHide = '1';
    setDataCardFilled(form, true, buttonText);
  }

  function escDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ar-EG');
  }
  function initials(name) {
    const parts = String(name || 'S').trim().split(/\s+/).filter(Boolean);
    return (parts[0]?.[0] || 'S') + (parts[1]?.[0] || '');
  }
  function stars(rating) {
    if (rating == null) return '☆☆☆☆☆';
    const full = Math.round(rating);
    return '★'.repeat(full) + '☆'.repeat(5 - full);
  }

  window.updateNotifBadge = function updateNotifBadge(count) {
    const value = Math.max(0, Number(count || 0));
    for (const id of ['drawerNotifBadge', 'menuNotifBadge', 'topNotifBadge']) {
      const badge = document.getElementById(id);
      if (!badge) continue;
      badge.hidden = value <= 0;
      badge.textContent = value > 99 ? '99+' : String(value);
    }
    const topButton = document.getElementById('homeNotificationsBtn');
    if (topButton) {
      topButton.setAttribute('aria-label', value > 0
        ? `الإشعارات، ${value} غير مقروءة`
        : 'الإشعارات');
    }
  };

  window.refreshDrawerProfile = async function refreshDrawerProfile() {
    const user = window.currentUser;
    if (!user || !localStorage.getItem('sikka_token')) {
      document.getElementById('drawerName').textContent = 'Sikka Safe Speed';
      document.getElementById('drawerAvatar').textContent = 'S';
      document.getElementById('drawerRating').innerHTML = '★★★★★ <b>—</b>';
      document.getElementById('drawerTrips').textContent = 'سجّل دخولك لعرض ملفك';
      window.updateNotifBadge(0);
      return;
    }
    document.getElementById('drawerName').textContent = user.full_name || 'عميل Sikka';
    document.getElementById('drawerAvatar').textContent = initials(user.full_name);
    try {
      profile = await authFetch('/api/account/profile');
      window.currentUser = profile.user;
      const ratingEl = document.getElementById('drawerRating');
      ratingEl.innerHTML = '';
      const starSpan = document.createElement('span');
      starSpan.textContent = stars(profile.rating) + ' ';
      const value = document.createElement('b');
      const isDriverMode = profile.user.role === 'driver';
      value.textContent = [
        isDriverMode
          ? (profile.rating == null ? 'سواق: لا تقييمات' : `سواق ${Number(profile.rating).toFixed(2)} (${profile.ratings_count})`)
          : (profile.rider_rating == null ? 'عميل: لا تقييمات' : `عميل ${Number(profile.rider_rating).toFixed(2)} (${profile.rider_ratings_count})`),
        !isDriverMode && profile.loyalty_points ? `${profile.loyalty_points} نقطة` : null,
      ].filter(Boolean).join(' • ');
      ratingEl.append(starSpan, value);
      if (isDriverMode) {
        const verificationStatus = String(
          profile.driver_verification_status || profile.user.driver_verification_status || 'unverified',
        ).toLowerCase();
        const verified = verificationStatus === 'verified' || profile.driver_verified === true;
        const statusText = verified
          ? 'موثّق'
          : verificationStatus === 'pending' || verificationStatus === 'under_review'
            ? 'قيد المراجعة'
            : verificationStatus === 'rejected'
              ? 'مرفوض'
              : 'غير موثّق';
        const verification = document.createElement('span');
        verification.className = 'drawer-verification-status ' + (verified ? 'is-verified' : 'is-unverified');
        verification.title = verified ? 'حالة التوثيق: موثّق' : 'حالة التوثيق: غير موثّق';
        verification.setAttribute('aria-label', verification.title);
        const lamp = document.createElement('span');
        lamp.className = 'verification-lamp';
        lamp.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = statusText;
        verification.append(lamp, label);
        ratingEl.append(document.createTextNode(' • '), verification);
      }
      const trips = profile.user.role === 'driver' ? (profile.driver_trips || 0) : (profile.rider_trips || 0);
      document.getElementById('drawerTrips').textContent =
        `${trips} رحلة مكتملة • ${profile.user.role === 'driver' ? 'حساب سائق' : 'حساب راكب'}`;
      window.updateNotifBadge(profile.unread_notifications);
    } catch {
      // يبقى الاسم والأحرف الأولى من الجلسة الحالية
    }
  };

  function openDrawer() {
    backdrop.hidden = false;
    requestAnimationFrame(() => backdrop.classList.add('show'));
    drawer.classList.add('open');
    document.body.classList.add('sikka-drawer-open');
    drawer.setAttribute('aria-hidden', 'false');
    menuBtn?.setAttribute('aria-expanded', 'true');
    window.dispatchEvent(new CustomEvent('sikka:drawer-toggle', { detail: { open: true } }));
    window.refreshDrawerProfile();
  }
  window.closeDrawer = function closeDrawer() {
    drawer.classList.remove('open');
    document.body.classList.remove('sikka-drawer-open');
    drawer.setAttribute('aria-hidden', 'true');
    backdrop.classList.remove('show');
    menuBtn?.setAttribute('aria-expanded', 'false');
    window.dispatchEvent(new CustomEvent('sikka:drawer-toggle', { detail: { open: false } }));
    setTimeout(() => {
      if (!drawer.classList.contains('open')) backdrop.hidden = true;
      window.dispatchEvent(new CustomEvent('sikka:drawer-toggle', { detail: { open: false } }));
    }, 340);
  };

  menuBtn?.addEventListener('click', openDrawer);
  document.querySelectorAll('[data-open-drawer]').forEach((btn) => btn.addEventListener('click', openDrawer));
  document.getElementById('drawerClose')?.addEventListener('click', window.closeDrawer);
  backdrop.addEventListener('click', window.closeDrawer);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drawer.classList.contains('open')) window.closeDrawer();
  });

  function goRide(type) {
    window.closeDrawer();
    if (window.currentUser?.role === 'driver') {
      showToast('طلب المشاوير لحسابات الركاب بس، وحساب السائق ثابت');
      showScreen('drivers');
      return;
    }
    showScreen('ride');
    window.SikkaRide?.selectRideType(type);
  }

  // ---------- سجل الطلبات ----------
  async function loadHistory() {
    const list = document.getElementById('historyList');
    list.innerHTML = '<p class="muted center">جاري التحميل...</p>';
    try {
      const data = await authFetch('/api/account/history');
      list.innerHTML = '';
      if (!data.rides.length) {
        list.innerHTML = '<div class="card history-empty"><strong>لسه مفيش طلبات في سجلك</strong><p class="muted">أول مشوار تطلبه أو تقبله ككابتن هيظهر هنا بحالته وتاريخه وسعره.</p></div>';
        return;
      }
      data.rides.forEach((ride) => {
        const card = document.createElement('div');
        card.className = 'card list-card';
        const top = document.createElement('div'); top.className = 'ride-top';
        const title = document.createElement('div'); title.className = 'ride-title';
        title.textContent = `${ride.perspective === 'driver' ? 'كـسائق' : 'كـراكب'} — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;
        const badge = document.createElement('span');
        badge.className = `status-badge status-${ride.status}`;
        badge.textContent = STATUS_TEXT_LOCAL[ride.status] || ride.status;
        top.append(title, badge);
        const meta = document.createElement('div'); meta.className = 'muted';
        const km = Number(ride.route_distance_km ?? ride.distance_km);
        meta.textContent = `${window.sikkaRidePlaceLabel(ride, 'pickup')} ← ${window.sikkaRidePlaceLabel(ride, 'dest')}`
          + `${Number.isFinite(km) ? ` — ${km.toFixed(1)} كم` : ''} — ${escDate(ride.created_at)}`
          + `${ride.driver_name ? ` — السواق: ${ride.driver_name}` : ''}`
          + `${ride.rating ? ` — التقييم: ${'★'.repeat(ride.rating)}` : ''}`;
        card.append(top, meta);
        if (ride.perspective === 'rider' && ['requested', 'accepted', 'arrived', 'started'].includes(ride.status)) {
          const btn = document.createElement('button');
          btn.className = 'btn-outline small'; btn.style.marginTop = '10px';
          btn.textContent = 'فتح رحلاتي والعروض';
          btn.addEventListener('click', () => { showScreen('rides'); if (typeof loadRides === 'function') loadRides(); });
          card.appendChild(btn);
        }
        list.appendChild(card);
      });
    } catch (err) {
      list.innerHTML = '';
      const p = document.createElement('p'); p.className = 'error center'; p.textContent = err.message;
      list.appendChild(p);
    }
  }

  // ---------- الأماكن المحفوظة ----------
  async function loadSavedPlaces() {
    const list = document.getElementById('savedPlacesList');
    list.innerHTML = '<p class="muted center">جاري التحميل...</p>';
    try {
      const data = await authFetch('/api/account/saved-places');
      list.innerHTML = '';
      setDataCardFilled(document.getElementById('savedPlaceForm'),
        data.places.length > 0, 'إضافة مكان تاني');
      if (!data.places.length) {
        list.innerHTML = '<p class="muted center">مفيش أماكن محفوظة لحد دلوقتي</p>';
        return;
      }
      data.places.forEach((place) => {
        const card = document.createElement('div'); card.className = 'card list-card';
        const title = document.createElement('div'); title.className = 'ride-title';
        title.textContent = place.name;
        const meta = document.createElement('div'); meta.className = 'muted';
        meta.textContent = place.label;
        const row = document.createElement('div'); row.className = 'chip-row'; row.style.marginTop = '10px';
        const destBtn = document.createElement('button');
        destBtn.className = 'btn-primary small'; destBtn.textContent = 'استخدمه وجهة';
        destBtn.addEventListener('click', () => window.SikkaRide?.usePlace(place, 'dest'));
        const pickupBtn = document.createElement('button');
        pickupBtn.className = 'btn-outline small'; pickupBtn.textContent = 'نقطة التقاط';
        pickupBtn.addEventListener('click', () => window.SikkaRide?.usePlace(place, 'pickup'));
        const delBtn = document.createElement('button');
        delBtn.className = 'btn-outline small'; delBtn.textContent = 'حذف';
        delBtn.addEventListener('click', async () => {
          if (!confirm(`حذف مكان «${place.name}»؟`)) return;
          try {
            await authFetch(`/api/account/saved-places/${place.id}`, { method: 'DELETE' });
            showToast('تم حذف المكان');
            loadSavedPlaces();
          } catch (err) { showToast(err.message); }
        });
        row.append(destBtn, pickupBtn, delBtn);
        card.append(title, meta, row);
        list.appendChild(card);
      });
    } catch (err) {
      list.innerHTML = '';
      const p = document.createElement('p'); p.className = 'error center'; p.textContent = err.message;
      list.appendChild(p);
    }
  }

  document.querySelectorAll('[data-saved-source]').forEach((button) => {
    button.addEventListener('click', async () => {
      const points = window.SikkaRide?.points() || {};
      const source = button.dataset.savedSource;
      const pos = source === 'dest' ? points.dest : source === 'current' ? points.current : points.pickup;
      const rawLabel = source === 'dest' ? points.destLabel : source === 'pickup' ? points.pickupLabel : null;
      const info = document.getElementById('savedPlaceCoords');
      if (!pos) {
        savedCoords = null;
        info.textContent = 'المكان ده مش محدد على الخريطة لسه. ارجع للخريطة وحدده الأول.';
        return;
      }
      savedCoords = { lat: pos[0], lng: pos[1] };
      info.textContent = 'جاري تحديد اسم المكان...';
      // العنوان الحقيقي (شارع/حي/مدينة) مش وصف عام، حتى لمكانك الحالي.
      const label = window.sikkaResolvePlaceAddress
        ? await window.sikkaResolvePlaceAddress(pos, rawLabel)
        : rawLabel;
      const form = document.getElementById('savedPlaceForm');
      if (label) form.label.value = label;
      info.textContent = `الإحداثيات جاهزة من ${label} ✓`;
    });
  });

  document.getElementById('savedPlaceForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = document.getElementById('savedPlaceError');
    errorEl.textContent = '';
    if (!savedCoords) {
      errorEl.textContent = 'اختار مصدر الإحداثيات من الخريطة الأول';
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    await runOnce(form, btn, 'جاري الحفظ...', async () => {
      try {
        await authFetch('/api/account/saved-places', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: form.name.value.trim(), label: form.label.value.trim(),
            lat: savedCoords.lat, lng: savedCoords.lng,
          }),
        });
        form.reset(); savedCoords = null;
        document.getElementById('savedPlaceCoords').textContent = 'اختار مصدر الإحداثيات من الخريطة:';
        hideFilledDataCard(form, 'إضافة مكان تاني');
        showToast('تم حفظ المكان');
        loadSavedPlaces();
      } catch (err) { errorEl.textContent = err.message; }
    });
  });

  // ---------- الإشعارات ----------
  async function loadNotifications() {
    const list = document.getElementById('notificationsList');
    list.innerHTML = '<p class="muted center">جاري التحميل...</p>';
    try {
      const data = await authFetch('/api/account/notifications');
      window.updateNotifBadge(data.unread_count);
      list.innerHTML = '';
      if (!data.notifications.length) {
        list.innerHTML = '<p class="muted center">مفيش إشعارات لحد دلوقتي</p>';
        return;
      }
      data.notifications.forEach((item) => {
        const card = document.createElement('div');
        card.className = 'card list-card notif-item' + (item.read_at ? '' : ' unread');
        const top = document.createElement('div'); top.className = 'ride-top';
        const warningTypes = window.SIKKA_WARNING_TYPES
          || ['commission_overdue_warning', 'commission_account_closed', 'commission_permanent_ban',
          'driver_near_pickup_warning', 'ride_cancel_warning', 'cancellation_permanent_ban'];
        if (warningTypes.includes(item.type)) {
          card.classList.add('notif-warning');
          const icon = document.createElement('img');
          icon.src = window.SIKKA_WARNING_ICON || '/assets/sikka-warning-v79.png';
          icon.alt = 'إنذار';
          icon.className = 'notif-warning-icon';
          top.appendChild(icon);
        }
        const title = document.createElement('div'); title.className = 'ride-title';
        title.textContent = item.message;
        top.appendChild(title);
        if (!item.read_at) {
          const dot = document.createElement('span'); dot.className = 'unread-dot';
          top.appendChild(dot);
        }
        const meta = document.createElement('div'); meta.className = 'muted';
        meta.textContent = escDate(item.created_at);
        card.append(top, meta);
        card.addEventListener('click', async () => {
          try {
            const result = await authFetch(`/api/account/notifications/${item.id}/read`, { method: 'POST' });
            window.updateNotifBadge(result.unread_count);
          } catch {}
          if (item.ride_id) {
            showScreen(window.currentUser?.role === 'driver' ? 'driverRides' : 'rides');
            if (window.currentUser?.role === 'driver') { if (typeof loadDriverRides === 'function') loadDriverRides(); }
            else if (typeof loadRides === 'function') loadRides();
          } else loadNotifications();
        });
        list.appendChild(card);
      });
    } catch (err) {
      list.innerHTML = '';
      const p = document.createElement('p'); p.className = 'error center'; p.textContent = err.message;
      list.appendChild(p);
    }
  }
  document.getElementById('readAllNotifBtn')?.addEventListener('click', async () => {
    try {
      await authFetch('/api/account/notifications/read-all', { method: 'POST' });
      window.updateNotifBadge(0);
      loadNotifications();
    } catch (err) { showToast(err.message); }
  });

  // ---------- الأمان ----------
  async function loadSafety() {
    const user = window.currentUser;
    const form = document.getElementById('emergencyForm');
    if (form && user) {
      form.name.value = user.emergency_contact_name || '';
      form.phone.value = user.emergency_contact_phone || '';
      updateEmergencyCall(user.emergency_contact_phone);
      setDataCardFilled(form,
        Boolean(user.emergency_contact_name && user.emergency_contact_phone),
        'تغيير البيانات');
    }
    try {
      const data = await authFetch('/api/account/history');
      const active = data.rides.find((ride) =>
        ['requested', 'accepted', 'arrived', 'started'].includes(ride.status));
      activeShareRideId = active?.id || null;
      document.getElementById('safetyShareInfo').textContent = active
        ? `رحلتك الحالية: ${window.sikkaRidePlaceLabel(active, 'pickup')} ← ${window.sikkaRidePlaceLabel(active, 'dest')} (${STATUS_TEXT_LOCAL[active.status] || active.status}). الرابط مؤقت 12 ساعة وبيوري الحالة والسواق والعربية وآخر موقع مبعوت، من غير رقم موبايلك.`
        : 'مفيش رحلة جارية دلوقتي. أول ما تطلب مشوار تقدر تشارك رابطه المؤقت من هنا.';
      document.getElementById('shareRideBtn').disabled = !active;
      document.getElementById('revokeShareBtn').disabled = !active;
    } catch (err) {
      document.getElementById('safetyShareMsg').textContent = err.message;
    }
  }
  function updateEmergencyCall(phone) {
    const btn = document.getElementById('emergencyCallBtn');
    if (!btn) return;
    if (phone) {
      btn.hidden = false;
      btn.href = 'tel:+20' + String(phone).replace(/^0/, '');
      btn.textContent = 'اتصال بجهة الطوارئ';
    } else btn.hidden = true;
  }
  document.getElementById('emergencyForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = document.getElementById('emergencyError');
    errorEl.textContent = '';
    try {
      const data = await authFetch('/api/account/emergency-contact', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: form.name.value.trim(), phone: form.phone.value.trim() }),
      });
      window.currentUser = data.user;
      updateEmergencyCall(data.user.emergency_contact_phone);
      if (data.user.emergency_contact_name && data.user.emergency_contact_phone) {
        hideFilledDataCard(form, 'تغيير البيانات');
      } else {
        setDataCardFilled(form, false, 'تغيير البيانات');
      }
      showToast('تم حفظ جهة الطوارئ');
    } catch (err) { errorEl.textContent = err.message; }
  });
  document.getElementById('shareRideBtn')?.addEventListener('click', async (e) => {
    if (!activeShareRideId) return;
    const msg = document.getElementById('safetyShareMsg');
    await runOnce(e.currentTarget, e.currentTarget, 'جاري إنشاء الرابط...', async () => {
      try {
        const data = await authFetch(`/api/account/rides/${activeShareRideId}/share`, { method: 'POST' });
        const url = location.origin + data.path;
        if (navigator.share) {
          await navigator.share({ title: 'متابعة رحلتي على Sikka', text: 'تابع رحلتي على Sikka Safe Speed', url });
          msg.textContent = 'تم فتح مشاركة رابط الرحلة.';
        } else {
          await navigator.clipboard.writeText(url);
          msg.textContent = 'تم نسخ رابط مشاركة الرحلة، ابعته لحد تثق فيه.';
        }
      } catch (err) {
        if (err.name !== 'AbortError') msg.textContent = err.message;
      }
    });
  });
  document.getElementById('revokeShareBtn')?.addEventListener('click', async () => {
    if (!activeShareRideId) return;
    try {
      await authFetch(`/api/account/rides/${activeShareRideId}/share`, { method: 'DELETE' });
      document.getElementById('safetyShareMsg').textContent = 'تم إلغاء روابط مشاركة الرحلة.';
    } catch (err) { showToast(err.message); }
  });

  // ---------- الإعدادات ----------
  async function loadSettings() {
    if (!profile) await window.refreshDrawerProfile();
    const user = window.currentUser;
    const form = document.getElementById('settingsForm');
    if (!form || !user) return;
    form.full_name.value = user.full_name || '';
    document.getElementById('settingsPhone').textContent = profile?.masked_phone || '—';
    document.getElementById('settingsEmail').textContent = profile?.masked_email || '—';
    const vehicleBox = document.getElementById('settingsVehicle');
    vehicleBox.hidden = user.role !== 'driver';
    form.vehicle_model.value = user.vehicle_model || '';
    form.vehicle_color.value = user.vehicle_color || '';
    form.plate_number.value = user.plate_number || '';
    setDataCardFilled(form, Boolean(user.full_name &&
      (user.role !== 'driver' ||
        (user.vehicle_model && user.vehicle_color && user.plate_number))),
      'تغيير البيانات');
  }
  window.loadSikkaSettings = loadSettings;
  document.getElementById('settingsForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = document.getElementById('settingsError');
    const infoEl = document.getElementById('settingsInfo');
    errorEl.textContent = ''; infoEl.textContent = '';
    const body = { full_name: form.full_name.value.trim() };
    if (!document.getElementById('settingsVehicle').hidden) {
      body.vehicle_model = form.vehicle_model.value.trim();
      body.vehicle_color = form.vehicle_color.value.trim();
      body.plate_number = form.plate_number.value.trim();
    }
    try {
      const data = await authFetch('/api/account/settings', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      window.currentUser = data.user;
      infoEl.textContent = 'تم حفظ الإعدادات ✓';
      hideFilledDataCard(form, 'تغيير البيانات');
      window.refreshDrawerProfile();
    } catch (err) { errorEl.textContent = err.message; }
  });
  document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = document.getElementById('changePasswordError');
    const infoEl = document.getElementById('changePasswordInfo');
    errorEl.textContent = ''; infoEl.textContent = '';
    if (form.new_password.value !== form.confirm_password.value) {
      errorEl.textContent = 'تأكيد كلمة المرور مش زي الجديدة';
      return;
    }
    try {
      const data = await authFetch('/api/account/change-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          current_password: form.current_password.value,
          new_password: form.new_password.value,
          confirm_password: form.confirm_password.value,
        }),
      });
      form.reset();
      infoEl.textContent = data.message + ' ✓';
      hideFilledDataCard(form, 'تغيير كلمة المرور');
    } catch (err) { errorEl.textContent = err.message; }
  });
  document.getElementById('settingsLogoutBtn')?.addEventListener('click', () => logout());

  // ---------- الدعم ----------
  async function loadSupport() {
    const list = document.getElementById('supportList');
    list.innerHTML = '<p class="muted center">جاري التحميل...</p>';
    try {
      const data = await authFetch('/api/account/support');
      list.innerHTML = '';
      setDataCardFilled(document.getElementById('supportForm'),
        data.messages.length > 0, 'شكوى جديدة');
      if (!data.messages.length) {
        list.innerHTML = '<p class="muted center">مفيش شكاوى لحد دلوقتي</p>';
        return;
      }
      data.messages.forEach((item) => {
        const card = document.createElement('div'); card.className = 'card list-card';
        const top = document.createElement('div'); top.className = 'ride-top';
        const title = document.createElement('div'); title.className = 'ride-title';
        title.textContent = SUPPORT_CATEGORY[item.category] || 'دعم';
        const badge = document.createElement('span');
        badge.className = `status-badge support-status-${item.status}`;
        badge.textContent = SUPPORT_STATUS[item.status] || item.status;
        top.append(title, badge);
        const body = document.createElement('div'); body.className = 'muted';
        body.textContent = item.message;
        const meta = document.createElement('div'); meta.className = 'muted';
        meta.textContent = escDate(item.created_at);
        card.append(top, body, meta);
        if (item.admin_reply) {
          const reply = document.createElement('div'); reply.className = 'muted';
          reply.textContent = `رد الأدمن: ${item.admin_reply}`;
          card.appendChild(reply);
        }
        list.appendChild(card);
      });
    } catch (err) {
      list.innerHTML = '';
      const p = document.createElement('p'); p.className = 'error center'; p.textContent = err.message;
      list.appendChild(p);
    }
  }
  document.getElementById('supportForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const errorEl = document.getElementById('supportError');
    const infoEl = document.getElementById('supportInfo');
    errorEl.textContent = ''; infoEl.textContent = '';
    const btn = form.querySelector('button[type="submit"]');
    await runOnce(form, btn, 'جاري الإرسال...', async () => {
      try {
        const data = await authFetch('/api/account/support', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category: form.category.value, message: form.message.value.trim() }),
        });
        form.message.value = '';
        infoEl.textContent = data.info;
        hideFilledDataCard(form, 'شكوى جديدة');
        loadSupport();
      } catch (err) { errorEl.textContent = err.message; }
    });
  });

  // ---------- تنقل القائمة ----------
  const loaders = {
    history: loadHistory, saved: loadSavedPlaces, notifications: loadNotifications,
    safety: loadSafety, settings: loadSettings, support: loadSupport,
  };
  const screens = {
    history: 'history', saved: 'savedPlaces', notifications: 'notifications',
    safety: 'safety', settings: 'settings', support: 'support',
  };
  function openDrawerAction(action, button) {
      document.querySelectorAll('[data-drawer-action]').forEach((item) =>
        item.classList.toggle('active', item === button));
      if (action === 'city' || action === 'intercity') { goRide(action); return; }
      window.closeDrawer();
      if (!window.currentUser) { showScreen('login'); return; }
      if (action === 'wallet') { if (typeof window.openSikkaWallet === 'function') window.openSikkaWallet(); else showHome(window.currentUser); return; }
      if (action === 'settings') {
        if (typeof window.openSikkaAccount === 'function') window.openSikkaAccount();
        else { showScreen('settings'); loadSettings(); }
        return;
      }
      if (action === 'history') {
        const back = document.getElementById('historyBackBtn');
        if (back) back.dataset.go = window.currentUser.role === 'driver' ? 'driverRides' : 'rides';
      }
      showScreen(screens[action]);
      loaders[action]?.();
  }
  window.openSikkaDrawerAction = openDrawerAction;
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-drawer-action]');
    if (button) openDrawerAction(button.dataset.drawerAction, button);
  });
  document.getElementById('drawerProfile')?.addEventListener('click', () => {
    window.closeDrawer();
    if (!window.currentUser) { showScreen('login'); return; }
    showScreen('settings');
    loadSettings();
  });

  // ---------- مشاركة المنصة (روابط مشاركة حقيقية، لا حسابات مخترعة) ----------
  document.querySelectorAll('[data-share-platform]').forEach((button) => {
    button.addEventListener('click', async () => {
      const url = location.origin + '/';
      const text = 'Sikka Safe Speed — اطلب مشوارك في ثواني';
      const platform = button.dataset.sharePlatform;
      try {
        if (platform === 'whatsapp') {
          window.open('https://wa.me/?text=' + encodeURIComponent(text + ' ' + url), '_blank', 'noopener');
        } else if (platform === 'facebook') {
          window.open('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url), '_blank', 'noopener');
        } else if (platform === 'telegram') {
          window.open('https://t.me/share/url?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(text), '_blank', 'noopener');
        } else if (navigator.share) {
          await navigator.share({ title: 'Sikka Safe Speed', text, url });
        } else {
          await navigator.clipboard.writeText(url);
          showToast('تم نسخ رابط المنصة');
        }
      } catch (err) {
        if (err.name !== 'AbortError') showToast('مقدرناش نشارك الرابط دلوقتي');
      }
    });
  });

  // ---------- صفحة رابط مشاركة الرحلة ----------
  const shareToken = new URLSearchParams(location.search).get('share');
  if (shareToken) {
    showScreen('sharedRide');
    fetch('/api/share/' + encodeURIComponent(shareToken))
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'رابط المشاركة مش صالح');
        const ride = data.ride;
        const card = document.getElementById('sharedRideCard');
        card.innerHTML = '';
        const title = document.createElement('h2');
        title.textContent = `رحلة ${ride.rider_name || ''} — ${STATUS_TEXT_LOCAL[ride.status] || ride.status}`;
        const lines = [
          `من: ${window.sikkaRidePlaceLabel(ride, 'pickup')}`,
          `إلى: ${window.sikkaRidePlaceLabel(ride, 'dest')}`,
          ride.driver_name ? `السواق: ${ride.driver_name}` : 'لسه مفيش سواق قبل الرحلة',
          [ride.vehicle_model, ride.vehicle_color, ride.plate_number].filter(Boolean).join(' • '),
          ride.driver_lat != null
            ? `آخر موقع مبعوت للسواق: ${Number(ride.driver_lat).toFixed(5)}, ${Number(ride.driver_lng).toFixed(5)}${ride.location_at ? ' — ' + escDate(ride.location_at) : ''}`
            : 'السواق لسه ما بعتش موقعه',
          `الرابط صالح لحد: ${escDate(data.expires_at)}`,
        ].filter(Boolean);
        card.appendChild(title);
        lines.forEach((line) => {
          const p = document.createElement('p'); p.className = 'muted'; p.style.marginTop = '8px';
          p.textContent = line; card.appendChild(p);
        });
        if (ride.driver_lat != null) {
          const a = document.createElement('a');
          a.className = 'btn-primary full center-link'; a.style.marginTop = '14px';
          a.target = '_blank'; a.rel = 'noopener';
          a.href = `https://www.google.com/maps?q=${ride.driver_lat},${ride.driver_lng}`;
          a.textContent = 'فتح آخر موقع على الخريطة';
          card.appendChild(a);
        }
      })
      .catch((err) => {
        document.getElementById('sharedRideCard').innerHTML = '';
        const p = document.createElement('p'); p.className = 'error center'; p.textContent = err.message;
        document.getElementById('sharedRideCard').appendChild(p);
      });
  }
})();
