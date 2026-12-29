require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET مش موجود في ملف .env');

const app = express();
app.use(cors());
app.use(express.json());

// الواجهة (مجلد public)
app.use(express.static(path.join(__dirname, '..', 'public')));

const PHONE_RE = /^01[0125][0-9]{8}$/;

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '30d' });
}

function publicUser(u) {
  return { id: u.id, full_name: u.full_name, phone: u.phone, email: u.email, role: u.role };
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'لازم تسجل دخولك الأول' });

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'التوكن غير صالح أو منتهي' });
  }
}

// ---------- كود التحقق ----------
function createOtp(phone) {
  const code = String(crypto.randomInt(100000, 1000000));
  db.prepare('DELETE FROM otps WHERE phone = ?').run(phone);
  db.prepare('INSERT INTO otps (phone, code, expires_at) VALUES (?, ?, ?)')
    .run(phone, code, Date.now() + 5 * 60 * 1000);
  console.log(`📲 كود التحقق للرقم ${phone}: ${code}`);
}

// ---------- الحسابات ----------

app.post('/api/auth/register', async (req, res) => {
  const { full_name, phone, email, password, role = 'rider' } = req.body;

  if (!full_name || !phone || !password) {
    return res.status(400).json({ error: 'الاسم والموبايل وكلمة السر مطلوبين' });
  }
  if (!PHONE_RE.test(phone)) {
    return res.status(400).json({ error: 'رقم الموبايل مش صحيح' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'كلمة السر لازم تكون 8 حروف على الأقل' });
  }
  if (!['rider', 'driver'].includes(role)) {
    return res.status(400).json({ error: 'نوع الحساب مش صحيح' });
  }

  const existing = db
    .prepare('SELECT * FROM users WHERE phone = ? OR (? IS NOT NULL AND email = ?)')
    .get(phone, email || null, email || null);

  if (existing) {
    if (existing.phone === phone && existing.verified === 0) {
      createOtp(phone);
      return res.json({ needs_verification: true, phone });
    }
    return res.status(409).json({ error: 'الموبايل أو الإيميل مسجل قبل كده' });
  }

  const hash = await bcrypt.hash(password, 10);
  db.prepare(
    'INSERT INTO users (full_name, phone, email, password_hash, role, verified) VALUES (?, ?, ?, ?, ?, 0)'
  ).run(full_name.trim(), phone, email || null, hash, role);

  createOtp(phone);
  res.status(201).json({ needs_verification: true, phone });
});

app.post('/api/auth/verify', (req, res) => {
  const { phone, code } = req.body;
  const otp = db
    .prepare('SELECT * FROM otps WHERE phone = ? ORDER BY id DESC LIMIT 1')
    .get(phone || '');

  if (!otp || otp.code !== String(code || '')) {
    return res.status(400).json({ error: 'الكود غلط' });
  }
  if (Date.now() > otp.expires_at) {
    return res.status(400).json({ error: 'الكود انتهت صلاحيته، اطلب كود جديد' });
  }

  db.prepare('UPDATE users SET verified = 1 WHERE phone = ?').run(phone);
  db.prepare('DELETE FROM otps WHERE phone = ?').run(phone);

  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  res.json({ token: signToken(user), user: publicUser(user) });
});

app.post('/api/auth/resend', (req, res) => {
  const { phone } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone || '');

  if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
  if (user.verified) return res.status(400).json({ error: 'الحساب متفعل قبل كده' });

  createOtp(phone);
  res.json({ ok: true });
});

app.post('/api/auth/login', async (req, res) => {
  const { phone, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone || '');

  const ok = user && (await bcrypt.compare(password || '', user.password_hash));
  if (!ok) {
    return res.status(401).json({ error: 'الموبايل أو كلمة السر غلط' });
  }

  if (!user.verified) {
    createOtp(user.phone);
    return res.status(403).json({
      error: 'لازم تأكد رقم موبايلك الأول',
      needs_verification: true,
      phone: user.phone,
    });
  }

  res.json({ token: signToken(user), user: publicUser(user) });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });

  res.json({ user: publicUser(user) });
});

// ---------- الرحلات ----------

function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// طلب مشوار (للركاب)
app.post('/api/rides', requireAuth, (req, res) => {
  if (req.user.role !== 'rider') {
    return res.status(403).json({ error: 'الطلب ده للركاب بس' });
  }

  const { pickup, dest } = req.body;
  const valid =
    pickup && dest &&
    [pickup.lat, pickup.lng, dest.lat, dest.lng].every((n) => typeof n === 'number' && isFinite(n));
  if (!valid) {
    return res.status(400).json({ error: 'إحداثيات الرحلة مش صحيحة' });
  }

  const km = distanceKm(pickup.lat, pickup.lng, dest.lat, dest.lng);
  const price = Math.max(15, Math.round(km * 8 + 10));

  const info = db
    .prepare(`INSERT INTO rides (rider_id, pickup_lat, pickup_lng, dest_lat, dest_lng, distance_km, price)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(req.user.id, pickup.lat, pickup.lng, dest.lat, dest.lng, km, price);

  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ride });
});

// رحلات الراكب
app.get('/api/rides/mine', requireAuth, (req, res) => {
  const rides = db
    .prepare('SELECT * FROM rides WHERE rider_id = ? ORDER BY id DESC')
    .all(req.user.id);
  res.json({ rides });
});

// الرحلات المتاحة للسواق
app.get('/api/rides/available', requireAuth, (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'الصفحة دي للسواقين بس' });
  }

  const rides = db
    .prepare(`SELECT id, distance_km, price, pickup_lat, pickup_lng, dest_lat, dest_lng, created_at
              FROM rides WHERE status = 'requested' ORDER BY id DESC`)
    .all();
  res.json({ rides });
});

// السواق يقبل رحلة
app.post('/api/rides/:id/accept', requireAuth, (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'قبول الرحلات للسواقين بس' });
  }

  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.status !== 'requested') {
    return res.status(409).json({ error: 'الرحلة دي اتقبلت قبل كده' });
  }

  db.prepare("UPDATE rides SET status = 'accepted', driver_id = ? WHERE id = ?")
    .run(req.user.id, ride.id);

  const updated = db.prepare('SELECT * FROM rides WHERE id = ?').get(ride.id);
  res.json({ ride: updated });
});

// رحلات السواق اللي قبلها
app.get('/api/rides/driver/mine', requireAuth, (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'الصفحة دي للسواقين بس' });
  }

  const rides = db
    .prepare('SELECT * FROM rides WHERE driver_id = ? ORDER BY id DESC')
    .all(req.user.id);
  res.json({ rides });
});

// السواق يخلص رحلة
app.post('/api/rides/:id/complete', requireAuth, (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'إنهاء الرحلات للسواقين بس' });
  }

  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.driver_id !== req.user.id) {
    return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  }
  if (ride.status !== 'accepted') {
    return res.status(409).json({ error: 'الرحلة دي مش في حالة تقدر تتخلص' });
  }

  db.prepare("UPDATE rides SET status = 'completed' WHERE id = ?").run(ride.id);

  const updated = db.prepare('SELECT * FROM rides WHERE id = ?').get(ride.id);
  res.json({ ride: updated });
});

// إلغاء رحلة (الراكب قبل الخروج، والسواق وهو معاه)
app.post('/api/rides/:id/cancel', requireAuth, (req, res) => {
  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const isRider = req.user.role === 'rider' && ride.rider_id === req.user.id;
  const isDriver = req.user.role === 'driver' && ride.driver_id === req.user.id;
  if (!isRider && !isDriver) {
    return res.status(403).json({ error: 'مش مسموح تلغي الرحلة دي' });
  }

  const allowed = isRider ? ['requested', 'accepted'] : ['accepted'];
  if (!allowed.includes(ride.status)) {
    return res.status(409).json({ error: 'الرحلة دي مش ممكن تتلغي دلوقتي' });
  }

  db.prepare("UPDATE rides SET status = 'cancelled' WHERE id = ?").run(ride.id);

  const updated = db.prepare('SELECT * FROM rides WHERE id = ?').get(ride.id);
  res.json({ ride: updated });
});

// تقييم رحلة مكتملة (الراكب بس، مرة واحدة)
app.post('/api/rides/:id/rate', requireAuth, (req, res) => {
  if (req.user.role !== 'rider') {
    return res.status(403).json({ error: 'التقييم للركاب بس' });
  }

  const { rating } = req.body;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'التقييم لازم يكون من 1 لـ 5' });
  }

  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.rider_id !== req.user.id) {
    return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  }
  if (ride.status !== 'completed') {
    return res.status(409).json({ error: 'تقدر تقيّم الرحلة بعد ما تخلص بس' });
  }
  if (ride.rating) {
    return res.status(409).json({ error: 'الرحلة دي اتقيمت قبل كده' });
  }

  db.prepare('UPDATE rides SET rating = ? WHERE id = ?').run(rating, ride.id);
  res.json({ ok: true, rating });
});

// السواق يبعت مكانه للرحلة الجارية
app.post('/api/rides/:id/location', requireAuth, (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'إرسال الموقع للسواقين بس' });
  }

  const { lat, lng } = req.body;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !isFinite(lat) || !isFinite(lng)) {
    return res.status(400).json({ error: 'إحداثيات مش صحيحة' });
  }

  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.driver_id !== req.user.id) {
    return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  }
  if (ride.status !== 'accepted') {
    return res.status(409).json({ error: 'الموقع بيتبعت للرحلات الجارية بس' });
  }

  db.prepare("UPDATE rides SET driver_lat = ?, driver_lng = ?, location_at = datetime('now') WHERE id = ?")
    .run(lat, lng, ride.id);

  res.json({ ok: true });
});

// الراكب أو السواق يشوف مكان السواق والنقط
app.get('/api/rides/:id/location', requireAuth, (req, res) => {
  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const allowed = ride.rider_id === req.user.id || ride.driver_id === req.user.id;
  if (!allowed) {
    return res.status(403).json({ error: 'مش مسموح تشوف الرحلة دي' });
  }

  res.json({
    status: ride.status,
    driver: ride.driver_lat != null ? { lat: ride.driver_lat, lng: ride.driver_lng } : null,
    location_at: ride.location_at,
    pickup: { lat: ride.pickup_lat, lng: ride.pickup_lng },
    dest: { lat: ride.dest_lat, lng: ride.dest_lng },
  });
});

// ---------- معالج الأخطاء ----------
app.use((req, res) => {
  res.status(404).json({ error: 'الروت ده مش موجود: ' + req.method + ' ' + req.originalUrl });
});

app.use((err, req, res, next) => {
  console.error('❌ خطأ في السيرفر:', err);
  res.status(500).json({ error: 'حصل خطأ في السيرفر: ' + err.message });
});

// ---------- تشغيل السيرفر ----------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`سكة شغالة على http://localhost:${PORT}`));