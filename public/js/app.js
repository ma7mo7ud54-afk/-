const API = '/api/auth';
const TOKEN_KEY = 'sikka_token';
let pendingPhone = null;

// ---------- التنقل بين الشاشات ----------
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  window.scrollTo(0, 0);
  if (id === 'ride') setTimeout(initRideMap, 50);
}

document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-go]');
  if (target) {
    e.preventDefault();
    showScreen(target.dataset.go);
  }
});

// ---------- طلب للسيرفر ----------
async function post(path, body) {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.error || 'حصلت مشكلة، حاول تاني');
    err.data = data;
    throw err;
  }
  return data;
}

// ---------- إنشاء حساب ----------
document.getElementById('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('registerError');
  errorEl.textContent = '';

  const body = {
    full_name: form.full_name.value.trim(),
    phone: form.phone.value.trim(),
    email: form.email.value.trim() || undefined,
    password: form.password.value,
    role: form.role.value,
  };

  try {
    const data = await post('/register', body);
    if (data.needs_verification) showVerify(data.phone);
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

// ---------- تسجيل الدخول ----------
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('loginError');
  errorEl.textContent = '';

  try {
    const data = await post('/login', {
      phone: form.phone.value.trim(),
      password: form.password.value,
    });
    saveSession(data);
  } catch (err) {
    if (err.data && err.data.needs_verification) {
      showVerify(err.data.phone);
    } else {
      errorEl.textContent = err.message;
    }
  }
});

// ---------- شاشة كود التحقق ----------
function showVerify(phone) {
  pendingPhone = phone;
  document.getElementById('verifyPhone').textContent = phone;
  document.getElementById('verifyError').textContent = '';
  document.getElementById('verifyInfo').textContent = '';
  document.getElementById('verifyForm').code.value = '';
  showScreen('verify');
}

document.getElementById('verifyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('verifyError');
  errorEl.textContent = '';

  try {
    const data = await post('/verify', {
      phone: pendingPhone,
      code: e.target.code.value.trim(),
    });
    saveSession(data);
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

document.getElementById('resendBtn').addEventListener('click', async () => {
  const infoEl = document.getElementById('verifyInfo');
  const errorEl = document.getElementById('verifyError');
  errorEl.textContent = '';

  try {
    await post('/resend', { phone: pendingPhone });
    infoEl.textContent = 'تم إرسال كود جديد (شوفه في التيرمنال)';
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

// ---------- الجلسة ----------
function saveSession({ token, user }) {
  localStorage.setItem(TOKEN_KEY, token);
  showHome(user);
}

function showHome(user) {
  document.getElementById('welcomeName').textContent = `أهلاً يا ${user.full_name} 👋`;
  document.getElementById('roleText').textContent =
    user.role === 'driver' ? 'حسابك: سواق' : 'حسابك: راكب';
  showScreen('home');
}

document.getElementById('logoutBtn').addEventListener('click', () => {
  localStorage.removeItem(TOKEN_KEY);
  showScreen('welcome');
});

// ---------- لو فيه جلسة محفوظة، نتحقق منها ----------
(async function restoreSession() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return;

  try {
    const res = await fetch(API + '/me', {
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!res.ok) throw new Error();
    const data = await res.json();
    showHome(data.user);
  } catch {
    localStorage.removeItem(TOKEN_KEY);
  }
})();

// ---------- شاشة طلب المشوار ----------
let map = null;
let myPos = null;
let destPos = null;
let destMarker = null;

function initRideMap() {
  if (map) {
    map.invalidateSize();
    return;
  }

  map = L.map('map').setView([27.18, 31.18], 13);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap',
  }).addTo(map);

  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        myPos = [pos.coords.latitude, pos.coords.longitude];
        map.setView(myPos, 15);
        L.marker(myPos).addTo(map).bindPopup('أنت هنا').openPopup();
        updateRideInfo();
      },
      () => {
        document.getElementById('rideHint').textContent =
          'مقدرناش نحدد موقعك، نقطة الانطلاق هتكون وسط الخريطة';
        updateRideInfo();
      }
    );
  }

  map.on('click', (e) => {
    destPos = [e.latlng.lat, e.latlng.lng];
    if (destMarker) {
      destMarker.setLatLng(destPos);
    } else {
      destMarker = L.marker(destPos).addTo(map);
    }
    document.getElementById('rideHint').textContent = 'تمام، الوجهة اتحددت';
    updateRideInfo();
  });
}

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

function updateRideInfo() {
  const info = document.getElementById('rideInfo');
  const btn = document.getElementById('requestBtn');

  const start = myPos || [map.getCenter().lat, map.getCenter().lng];
  if (!destPos) {
    info.textContent = '';
    btn.disabled = true;
    return;
  }

  const km = distanceKm(start, destPos);
  const price = Math.max(15, Math.round(km * 8 + 10));

  info.textContent = `المسافة: ${km.toFixed(1)} كم — السعر التقديري: ${price} جنيه`;
  btn.disabled = false;
}

document.getElementById('requestBtn').addEventListener('click', async () => {
  const btn = document.getElementById('requestBtn');
  const hint = document.getElementById('rideHint');
  const token = localStorage.getItem(TOKEN_KEY);

  if (!token) {
    hint.textContent = 'لازم تسجل دخولك الأول';
    return;
  }
  if (!destPos) return;

  const start = myPos || [map.getCenter().lat, map.getCenter().lng];

  btn.disabled = true;
  btn.textContent = 'جاري الطلب...';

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
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    hint.textContent = `تم تسجيل طلبك ✅ السعر: ${data.ride.price} جنيه`;
  } catch (err) {
    hint.textContent = err.message;
  } finally {
    btn.textContent = 'اطلب سكة';
    btn.disabled = false;
  }
});