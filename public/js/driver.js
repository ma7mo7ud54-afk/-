// ---------- إظهار الأزرار حسب نوع الحساب ----------
const originalShowHome = window.showHome;
window.showHome = function (user) {
  originalShowHome(user);
  const isDriver = user.role === 'driver';
  document.getElementById('riderActions').style.display = isDriver ? 'none' : '';
  document.getElementById('driverActions').style.display = isDriver ? '' : 'none';
};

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
  card.className = 'card';
  card.style.marginBottom = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.color = 'var(--red-dark)';
  title.textContent = `مشوار ${ride.distance_km.toFixed(1)} كم — ${ride.price} جنيه`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.margin = '6px 0 10px';
  const date = new Date(ride.created_at.replace(' ', 'T') + 'Z');
  meta.textContent = date.toLocaleString('ar-EG');

  const btn = document.createElement('button');
  btn.className = 'btn-primary';
  btn.textContent = 'اقبل الرحلة';
  btn.addEventListener('click', () => acceptRide(ride.id, btn));

  card.appendChild(title);
  card.appendChild(meta);
  card.appendChild(btn);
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
  card.style.marginBottom = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.color = 'var(--red-dark)';
  title.textContent = `مشوار ${ride.distance_km.toFixed(1)} كم — ${ride.price} جنيه`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.margin = '6px 0 10px';
  const STATUS = { accepted: 'جارية 🚕', completed: 'خلصت ✅', cancelled: 'اتلغت ❌' };
  meta.textContent = STATUS[ride.status] || ride.status;

  card.appendChild(title);
  card.appendChild(meta);

  if (ride.status === 'accepted') {
    // زرار مشاركة الموقع
    const shareBtn = document.createElement('button');
    shareBtn.className = 'btn-outline full';
    if (sharingRideId === ride.id) {
      shareBtn.textContent = 'إيقاف مشاركة الموقع 📍';
      shareBtn.addEventListener('click', () => {
        stopSharing();
        loadDriverRides();
      });
    } else {
      shareBtn.textContent = 'ابدأ مشاركة الموقع 📍';
      shareBtn.addEventListener('click', () => startSharing(ride.id));
    }
    card.appendChild(shareBtn);

    const doneBtn = document.createElement('button');
    doneBtn.className = 'btn-primary';
    doneBtn.style.marginTop = '10px';
    doneBtn.textContent = 'خلصت الرحلة';
    doneBtn.addEventListener('click', () => completeRide(ride.id, doneBtn));
    card.appendChild(doneBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-outline full';
    cancelBtn.style.marginTop = '10px';
    cancelBtn.textContent = 'إلغاء الرحلة';
    cancelBtn.addEventListener('click', () => cancelDriverRide(ride.id, cancelBtn));
    card.appendChild(cancelBtn);
  }

  return card;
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