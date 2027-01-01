// ---------- إظهار الأزرار حسب نوع الحساب ----------
const originalShowHome = window.showHome;
window.showHome = function (user) {
  originalShowHome(user);
  const isDriver = user.role === 'driver';
  document.getElementById('riderActions').style.display = user.role === 'rider' ? '' : 'none';
  document.getElementById('driverActions').style.display = isDriver ? '' : 'none';
  if (isDriver) {
    const form = document.getElementById('vehicleForm');
    form.vehicle_model.value = user.vehicle_model || '';
    form.vehicle_color.value = user.vehicle_color || '';
    form.plate_number.value = user.plate_number || '';
  }
};
document.getElementById('vehicleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target; const msg = document.getElementById('vehicleMsg'); msg.textContent = '';
  try {
    const res = await fetch('/api/auth/profile', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') },
      body: JSON.stringify({ vehicle_model: form.vehicle_model.value, vehicle_color: form.vehicle_color.value, plate_number: form.plate_number.value }) });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
    msg.textContent = 'تم الحفظ ✅';
  } catch (err) { msg.textContent = err.message; }
});

// ---------- مشاركة موقع السواق ----------
let watchId = null;
let sharingRideId = null;
let lastSentAt = 0;

function startSharing(rideId) {
  if (!navigator.geolocation) {
    alert('المتصفح مش بيدعم تحديد الموقع');
    return;
  }
  stopSharing();
  sharingRideId = rideId;

  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      // نبعت كل 5 ثواني بس عشان ما نضغطش السيرفر
      const now = Date.now();
      if (now - lastSentAt < 5000) return;
      lastSentAt = now;
      sendLocation(rideId, pos.coords.latitude, pos.coords.longitude);
    },
    () => alert('مقدرناش نحدد موقعك، اتأكد إنك سامح للموقع'),
    { enableHighAccuracy: true, maximumAge: 2000 }
  );

  loadDriverRides();
}

function stopSharing() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  sharingRideId = null;
}

async function sendLocation(rideId, lat, lng) {
  const token = localStorage.getItem('sikka_token');
  try {
    await fetch(`/api/rides/${rideId}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ lat, lng }),
    });
  } catch {
    // لو فشل الإرسال مرة، هنحاول تاني في التحديث الجاي
  }
}

// ---------- الرحلات المتاحة ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="drivers"]')) setTimeout(loadAvailableRides, 50);
});

async function loadAvailableRides() {
  const list = document.getElementById('driversList');
  const token = localStorage.getItem('sikka_token');
  list.innerHTML = '<p class="muted center">جاري التحميل...</p>';

  try {
    const res = await fetch('/api/rides/available', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في تحميل الرحلات');

    list.innerHTML = '';
    const av=document.getElementById('driverAvailStat'); if(av) av.textContent=data.rides.length;
    loadDriverEarnings(token);
    if (data.rides.length === 0) {
      list.innerHTML = '<p class="muted center">مفيش رحلات متاحة دلوقتي</p>';
      return;
    }
    data.rides.forEach((ride) => list.appendChild(buildAvailableCard(ride)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}

function buildAvailableCard(ride) {
  const card = document.createElement('div');
  card.className = 'card driver-ride-card';
  card.dataset.rideId = ride.id;
  card.dataset.rideStatus = ride.status || 'requested';
  card.dataset.rideRole = 'driver-available';
  if (ride.driver_earning != null) card.dataset.driverEarning = ride.driver_earning;
  if (ride.commission_percent != null) card.dataset.commissionPercent = ride.commission_percent;
  card.style.marginBottom = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.color = 'var(--red-dark)';
  title.textContent = `مشوار ${(ride.route_distance_km ?? ride.distance_km).toFixed(1)} كم — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.margin = '6px 0 10px';
  const date = new Date(ride.created_at);
  meta.textContent = `${ride.pickup_label || 'الانطلاق'} ← ${ride.dest_label || 'الوجهة'}${ride.route_duration_min ? ` — ${Math.round(ride.route_duration_min)} دقيقة` : ''} — ${date.toLocaleString('ar-EG')}`;
  const earn = document.createElement('div');
  earn.className = 'muted'; earn.style.margin = '6px 0 10px';
  earn.textContent = [
    ride.suggested_price && ride.suggested_price !== ride.price ? `المقترح ${ride.suggested_price} وسعر العميل ${ride.price}` : null,
    ride.driver_earning != null ? `صافيك ${ride.driver_earning} جنيه بعد عمولة ${ride.commission_percent}%` : null,
    ride.pickup_distance_km != null ? `الالتقاط على بعد ${ride.pickup_distance_km} كم` : null,
    ride.is_scheduled ? `مجدولة ${new Date(ride.scheduled_for).toLocaleString('ar-EG')}` : null,
    ride.directed_to_me ? 'موجهة ليك الأول' : null,
    ride.stops?.length ? `محطات: ${ride.stops.map((st) => st.label).join(' ← ')}` : null,
    ride.preference_labels?.length ? ride.preference_labels.join('، ') : null,
    ride.rider_rating ? `تقييم الراكب ★ ${Number(ride.rider_rating).toFixed(2)} (${ride.rider_ratings_count})` : null,
  ].filter(Boolean).join(' • ');

  const btn = document.createElement('button');
  btn.className = 'btn-primary driver-accept-btn';
  btn.textContent = ride.price && ride.suggested_price && ride.price !== ride.suggested_price
    ? `اقبل بسعر العميل ${ride.price} جنيه` : 'اقبل الرحلة';
  btn.addEventListener('click', () => acceptRide(ride.id, btn));

  card.appendChild(title);
  card.appendChild(meta);
  card.appendChild(earn);
  card.appendChild(btn);
  const offerRow = document.createElement('div'); offerRow.className = 'offer-row';
  const input = document.createElement('input'); input.type = 'number'; input.min = '5'; input.step = '1';
  input.value = ride.my_offer_price || ride.price; input.setAttribute('aria-label', 'عرض السعر بالجنيه');
  const offerBtn = document.createElement('button'); offerBtn.className = 'btn-outline small';
  offerBtn.textContent = ride.my_offer_price ? 'تحديث عرض السعر' : 'ابعت عرض سعر';
  offerBtn.addEventListener('click', () => sendOffer(ride.id, input, offerBtn));
  offerRow.append(input, offerBtn); card.appendChild(offerRow);
  return card;
}

async function acceptRide(id, btn) {
  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري القبول...';

  try {
    const res = await fetch(`/api/rides/${id}/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    alert('تم قبول الرحلة ✅');
    loadAvailableRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'اقبل الرحلة';
  }
}

async function sendOffer(id, input, btn) {
  btn.disabled = true;
  try {
    const res = await fetch(`/api/rides/${id}/offers`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') }, body: JSON.stringify({ price: Number(input.value) }) });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
    btn.textContent = 'تم إرسال العرض ✅'; setTimeout(loadAvailableRides, 600);
  } catch (err) { alert(err.message); btn.disabled = false; }
}

// ---------- رحلات السواق اللي قبلها ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="driverRides"]')) setTimeout(loadDriverRides, 50);
});

async function loadDriverRides() {
  const list = document.getElementById('driverRidesList');
  const token = localStorage.getItem('sikka_token');
  list.innerHTML = '<p class="muted center">جاري التحميل...</p>';

  try {
    const res = await fetch('/api/rides/driver/mine', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في تحميل الرحلات');

    list.innerHTML = '';
    const av=document.getElementById('driverAvailStat'); if(av) av.textContent=data.rides.length;
    loadDriverEarnings(token);
    if (data.rides.length === 0) {
      list.innerHTML = '<p class="muted center">مفيش رحلات قبلتها لحد دلوقتي</p>';
      return;
    }
    data.rides.forEach((ride) => list.appendChild(buildDriverRideCard(ride)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}

function buildDriverRideCard(ride) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.rideId = ride.id;
  card.dataset.rideStatus = ride.status;
  card.dataset.rideRole = 'driver';
  card.style.marginBottom = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.color = 'var(--red-dark)';
  title.textContent = `مشوار ${(ride.route_distance_km ?? ride.distance_km).toFixed(1)} كم — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.margin = '6px 0 10px';
  const STATUS = { accepted: 'في الطريق للراكب', arrived: 'وصلت لنقطة الانطلاق', started: 'الرحلة شغالة', completed: 'خلصت', cancelled: 'اتلغت' };
  meta.textContent = `${STATUS[ride.status] || ride.status} — ${ride.pickup_label || 'الانطلاق'} ← ${ride.dest_label || 'الوجهة'}`;

  card.appendChild(title);
  card.appendChild(meta);

  if (['accepted','arrived','started'].includes(ride.status)) {
    // مشاركة الموقع اللحظية تلقائية من features.js مع إيقاف/استئناف،
    // فلا نضيف watchPosition ثانيًا هنا حتى لا يتضاعف الإرسال.
    if (ride.status === 'accepted') {
      const arrivedBtn = document.createElement('button'); arrivedBtn.className = 'btn-primary'; arrivedBtn.style.marginTop = '10px'; arrivedBtn.textContent = 'وصلت';
      arrivedBtn.addEventListener('click', () => rideAction(ride.id, 'arrived', arrivedBtn)); card.appendChild(arrivedBtn);
    }
    if (ride.status === 'arrived') {
      const pinInput = document.createElement('input');
      pinInput.type = 'text'; pinInput.inputMode = 'numeric'; pinInput.maxLength = 4;
      pinInput.placeholder = 'كود PIN من العميل'; pinInput.style.marginTop = '10px';
      pinInput.setAttribute('aria-label', 'كود PIN من العميل');
      const startBtn = document.createElement('button'); startBtn.className = 'btn-primary'; startBtn.style.marginTop = '10px'; startBtn.textContent = 'بدء الرحلة بالكود';
      startBtn.addEventListener('click', () => rideAction(ride.id, 'start', startBtn, { pin: pinInput.value.trim() }));
      card.append(pinInput, startBtn);
    }
    const doneBtn = document.createElement('button');
    doneBtn.className = 'btn-primary';
    doneBtn.style.marginTop = '10px';
    doneBtn.textContent = 'خلصت الرحلة';
    doneBtn.addEventListener('click', () => completeRide(ride.id, doneBtn));
    if (ride.status === 'started') card.appendChild(doneBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-outline full';
    cancelBtn.style.marginTop = '10px';
    cancelBtn.textContent = 'إلغاء الرحلة';
    cancelBtn.addEventListener('click', () => cancelDriverRide(ride.id, cancelBtn));
    if (ride.status !== 'started') card.appendChild(cancelBtn);
  }

  return card;
}

async function rideAction(id, action, btn, body) {
  btn.disabled = true;
  try {
    const res = await fetch(`/api/rides/${id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
    loadDriverRides();
  } catch (err) { alert(err.message); btn.disabled = false; }
}
async function completeRide(id, btn) {
  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري الإنهاء...';

  try {
    const res = await fetch(`/api/rides/${id}/complete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    if (sharingRideId === id) stopSharing();
    loadDriverRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'خلصت الرحلة';
  }
}

async function cancelDriverRide(id, btn) {
  if (!confirm('متأكد إنك عايز تلغي الرحلة؟')) return;

  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري الإلغاء...';

  try {
    const res = await fetch(`/api/rides/${id}/cancel`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    if (sharingRideId === id) stopSharing();
    loadDriverRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'إلغاء الرحلة';
  }
}
// كارت أرباح الكابتن من مشاويره المكتملة
async function loadDriverEarnings(token){
  try{
    const res=await fetch('/api/rides/driver/mine',{headers:{Authorization:'Bearer '+token}});
    const data=await res.json(); if(!res.ok||!Array.isArray(data.rides)) return;
    const done=data.rides.filter(r=>r.status==='completed');
    const earn=r=>Number(r.driver_earning ?? r.final_price ?? r.price ?? 0);
    const total=done.reduce((s,r)=>s+earn(r),0);
    const today=new Date().toDateString();
    const todayTotal=done.filter(r=>new Date(r.created_at).toDateString()===today).reduce((s,r)=>s+earn(r),0);
    const set=(id,v)=>{const e=document.getElementById(id); if(e)e.textContent=v;};
    set('driverEarningsTotal', total.toLocaleString('ar-EG')+' جنيه');
    set('driverDoneStat', done.length);
    set('driverTodayStat', todayTotal.toLocaleString('ar-EG')+' جنيه');
  }catch{}
}
