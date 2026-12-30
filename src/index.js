require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query, one, many, tx, initDb, healthCheck } = require('./db');
const { createOtpService, OtpError } = require('./otp');
const { verificationState } = require('./verification');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET مش موجود في ملف .env');
const COMMISSION_PERCENT = Math.min(50, Math.max(0, Number(process.env.PLATFORM_COMMISSION_PERCENT ?? 15) || 0));
const ALLOW_TEST_WALLET_TOPUP = process.env.ALLOW_TEST_WALLET_TOPUP === 'true';
const NOMINATIM_BASE_URL = (process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
const OSRM_BASE_URL = (process.env.OSRM_BASE_URL || 'https://router.project-osrm.org').replace(/\/$/, '');

const app = express();
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json());

app.get('/health', async (req, res) => {
  try {
    await healthCheck();
    res.json({ ok: true, database: 'ok' });
  } catch {
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

// الواجهة (مجلد public)
app.use(express.static(path.join(__dirname, '..', 'public')));

const PHONE_RE = /^01[0125][0-9]{8}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '30d' });
}

function publicUser(u) {
  return {
    id: u.id, full_name: u.full_name, phone: u.phone, email: u.email, role: u.role,
    verified: verificationState(u).verified,
    phone_verified: verificationState(u).phone_verified,
    email_verified: verificationState(u).email_verified,
    vehicle_model: u.vehicle_model || null,
    vehicle_color: u.vehicle_color || null,
    plate_number: u.plate_number || null,
    is_active: u.is_active !== false,
    wallet_balance_cents: Number(u.wallet_balance_cents || 0),
    wallet_balance: Number(u.wallet_balance_cents || 0) / 100,
  };
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// ---------- إشعارات SSE ----------
const sseClients = new Set();
function sendSse(client, event, data) {
  try { client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { sseClients.delete(client); }
}
function emitToUser(userId, event, data) {
  for (const client of sseClients) if (client.userId === userId) sendSse(client, event, data);
}
function emitToDrivers(event, data) {
  for (const client of sseClients) if (client.role === 'driver') sendSse(client, event, data);
}
function emitRide(ride, type, message, extra = {}) {
  const data = { type, message, ride_id: ride.id, status: ride.status, ...extra };
  emitToUser(ride.rider_id, 'ride', data);
  if (ride.driver_id) emitToUser(ride.driver_id, 'ride', data);
}

const ACTIVE_RIDE_STATUSES = ['accepted', 'arrived', 'started'];

async function rideWithParties(ride, client) {
  if (!ride) return ride;
  const out = { ...ride, final_price: ride.final_price ?? ride.price };
  if (ride.driver_id) {
    out.driver = await one(
      'SELECT id, full_name, phone, vehicle_model, vehicle_color, plate_number FROM users WHERE id = $1',
      [ride.driver_id], client,
    );
  } else out.driver = null;
  return out;
}

async function ridesWithParties(rides) {
  return Promise.all(rides.map((ride) => rideWithParties(ride)));
}

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function getRide(id, client) {
  const rideId = validId(id);
  if (!rideId) return null;
  return one('SELECT * FROM rides WHERE id = $1', [rideId], client);
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'لازم تسجل دخولك الأول' });
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
    if (payload.type === 'sse') throw new Error('wrong token type');
  } catch {
    return res.status(401).json({ error: 'التوكن غير صالح أو منتهي' });
  }
  try {
    const user = await one('SELECT * FROM users WHERE id = $1', [payload.id]);
    if (!user) return res.status(401).json({ error: 'المستخدم مش موجود' });
    if (user.is_active === false) return res.status(403).json({ error: 'الحساب متوقف، تواصل مع الإدارة' });
    if (!verificationState(user).verified) {
      return res.status(403).json({ error: 'لازم تأكد الموبايل والإيميل الأول', needs_verification: true, phone: user.phone, email: user.email, verification: verificationState(user) });
    }
    req.user = { id: user.id, role: user.role };
    req.dbUser = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'الصفحة دي للإدارة بس' });
  next();
}

// تذكرة SSE قصيرة العمر حتى لا نضع JWT الأساسي في URL.
app.post('/api/events/ticket', requireAuth, (req, res) => {
  const ticket = jwt.sign({ id: req.user.id, role: req.user.role, type: 'sse' }, JWT_SECRET, { expiresIn: '60s' });
  res.json({ ticket, expires_in: 60 });
});

app.get('/api/events', async (req, res, next) => {
  let payload;
  try {
    payload = jwt.verify(String(req.query.ticket || ''), JWT_SECRET);
    if (payload.type !== 'sse') throw new Error('wrong token type');
  } catch { return res.status(401).json({ error: 'تذكرة الإشعارات غير صالحة أو منتهية' }); }
  let user;
  try {
    user = await one('SELECT id, role, is_active, verified, phone_verified, email_verified FROM users WHERE id = $1', [payload.id]);
  } catch (err) { return next(err); }
  if (!user || user.is_active === false || !verificationState(user).verified) return res.status(403).json({ error: 'الحساب غير متاح' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const client = { res, userId: user.id, role: user.role };
  sseClients.add(client);
  sendSse(client, 'connected', { type: 'connected', message: 'الإشعارات الفورية شغالة' });
  const heartbeat = setInterval(() => { try { res.write(': heartbeat\n\n'); } catch {} }, 25000);
  req.on('close', () => { clearInterval(heartbeat); sseClients.delete(client); });
});

// ---------- كودا التحقق: واتساب + إيميل ----------
// واتساب عبر OTP.com بوجود OTP_COM_API_KEY. الإيميل عبر Brevo باسم
// Sikka Safe Speed بوجود BREVO_API_KEY، ويُحفظ الكود hashed فقط.
// من غير مفاتيح الإرسال يبقى وضع التجربة المحلي في سجل السيرفر فقط.
const otpService = createOtpService({ query, one });

function verificationPayload(user, extra = {}) {
  const verification = verificationState(user);
  return {
    needs_verification: !verification.verified,
    phone: user.phone,
    email: user.email,
    verification,
    channels: (otpService.enabled || otpService.brevoEnabled) ? ['whatsapp', 'email'] : ['local'],
    ...extra,
  };
}

async function sendPendingCodes(user, clientIp) {
  const state = verificationState(user);
  const errors = [];
  if (!state.phone_verified) {
    try {
      await otpService.send(user.phone, { clientIp, channel: 'whatsapp' });
    } catch (err) { errors.push(err); }
  }
  if (!state.email_verified) {
    if (!user.email) {
      errors.push(new OtpError('لازم تسجل الإيميل الأول عشان نبعت كود تأكيده', 400));
    } else {
      try {
        await otpService.send(user.phone, { clientIp, channel: 'email', recipient: user.email });
      } catch (err) { errors.push(err); }
    }
  }
  if (errors.length) throw errors[0];
}

function sendOtpError(res, err, user) {
  if (err instanceof OtpError) {
    return res.status(err.status).json({
      error: err.message,
      ...(user ? verificationPayload(user) : {}),
    });
  }
  throw err;
}

// ---------- الحسابات ----------

app.post('/api/auth/register', async (req, res) => {
  const { full_name, phone, password, role = 'rider' } = req.body || {};
  const email = normalizeEmail(req.body?.email);

  if (!full_name || !phone || !email || !password) {
    return res.status(400).json({ error: 'الاسم والموبايل والإيميل وكلمة السر مطلوبين' });
  }
  if (!PHONE_RE.test(phone)) {
    return res.status(400).json({ error: 'رقم الموبايل مش صحيح' });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'الإيميل مش صحيح' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'كلمة السر لازم تكون 8 حروف على الأقل' });
  }
  if (!['rider', 'driver'].includes(role)) {
    return res.status(400).json({ error: 'نوع الحساب مش صحيح' });
  }

  const byPhone = await one('SELECT * FROM users WHERE phone = $1', [phone]);
  const byEmail = await one('SELECT * FROM users WHERE lower(email) = $1', [email]);

  if (byEmail && (!byPhone || byEmail.id !== byPhone.id)) {
    return res.status(409).json({ error: 'الموبايل أو الإيميل مسجل قبل كده' });
  }

  if (byPhone) {
    if (verificationState(byPhone).verified) {
      return res.status(409).json({ error: 'الموبايل أو الإيميل مسجل قبل كده' });
    }
    // إعادة محاولة لحساب لم يكتمل تأكيده: حدّث الإيميل إن تغيّر وأعد
    // تأكيده، ثم أرسل أكواد القنوات غير المؤكدة فقط.
    const sameEmail = normalizeEmail(byPhone.email) === email;
    const user = await one(
      `UPDATE users
          SET email = $1,
              email_verified = CASE WHEN $2 THEN email_verified ELSE FALSE END,
              verified = FALSE
        WHERE id = $3 RETURNING *`,
      [email, sameEmail, byPhone.id],
    );
    try {
      await sendPendingCodes(user, req.ip);
    } catch (err) {
      return sendOtpError(res, err, user);
    }
    return res.json(verificationPayload(user));
  }

  const hash = await bcrypt.hash(password, 10);
  let user;
  try {
    user = await one(
      `INSERT INTO users
         (full_name, phone, email, password_hash, role, verified, phone_verified, email_verified)
       VALUES ($1, $2, $3, $4, $5, FALSE, FALSE, FALSE)
       RETURNING *`,
      [String(full_name).trim(), phone, email, hash, role],
    );
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'الموبايل أو الإيميل مسجل قبل كده' });
    throw err;
  }

  try {
    await sendPendingCodes(user, req.ip);
  } catch (err) {
    // الحساب اتسجل غير مفعّل، لكن لا نرجع نجاحًا ما دام كود لم يُرسل؛
    // الواجهة تفتح شاشة التأكيد ويمكن إعادة إرسال كل كود وحده.
    return sendOtpError(res, err, user);
  }
  return res.status(201).json(verificationPayload(user));
});

app.post('/api/auth/verify', async (req, res) => {
  const { phone, code } = req.body || {};
  const channel = req.body?.channel === 'email' ? 'email' : 'whatsapp';
  const existing = await one('SELECT * FROM users WHERE phone = $1', [phone || '']);
  if (!existing) return res.status(404).json({ error: 'الحساب مش موجود' });
  if (existing.is_active === false) return res.status(403).json({ error: 'الحساب متوقف، تواصل مع الإدارة' });

  const before = verificationState(existing);
  if (before.verified) {
    return res.json({ token: signToken(existing), user: publicUser(existing), verification: before });
  }
  const already = channel === 'email' ? before.email_verified : before.phone_verified;
  if (!already) {
    const check = await otpService.verify(phone, code, { channel });
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error, ...verificationPayload(existing) });
    }
  }

  const column = channel === 'email' ? 'email_verified' : 'phone_verified';
  const user = await tx(async (client) => {
    const locked = await one('SELECT * FROM users WHERE phone = $1 FOR UPDATE', [phone], client);
    if (!locked) return null;
    const updated = await one(
      `UPDATE users SET ${column} = TRUE WHERE id = $1 RETURNING *`,
      [locked.id], client,
    );
    const state = verificationState(updated);
    const finalUser = state.phone_verified && state.email_verified
      ? await one('UPDATE users SET verified = TRUE WHERE id = $1 RETURNING *', [locked.id], client)
      : updated;
    await query('DELETE FROM otps WHERE phone = $1 AND channel = $2', [phone, channel], client);
    return finalUser;
  });
  if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });

  const state = verificationState(user);
  if (!state.verified) {
    return res.json({
      ok: true,
      channel,
      message: channel === 'email' ? 'تم تأكيد الإيميل، فاضل تأكيد واتساب' : 'تم تأكيد واتساب، فاضل تأكيد الإيميل',
      ...verificationPayload(user),
    });
  }
  return res.json({ token: signToken(user), user: publicUser(user), verification: state });
});

app.post('/api/auth/resend', async (req, res) => {
  const { phone } = req.body || {};
  const channel = req.body?.channel === 'email' ? 'email' : 'whatsapp';
  const user = await one('SELECT * FROM users WHERE phone = $1', [phone || '']);
  if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
  const state = verificationState(user);
  if (state.verified) return res.status(400).json({ error: 'الحساب متفعل قبل كده' });
  if (channel === 'email' && state.email_verified) {
    return res.status(400).json({ error: 'الإيميل متأكد قبل كده', ...verificationPayload(user) });
  }
  if (channel === 'whatsapp' && state.phone_verified) {
    return res.status(400).json({ error: 'الموبايل متأكد قبل كده', ...verificationPayload(user) });
  }
  if (channel === 'email' && !user.email) {
    return res.status(400).json({ error: 'لازم تسجل الإيميل الأول عشان نبعت كود تأكيده', ...verificationPayload(user) });
  }
  try {
    await otpService.resend(phone, { clientIp: req.ip, channel, recipient: user.email });
  } catch (err) {
    return sendOtpError(res, err, user);
  }
  return res.json({
    ok: true,
    channel: (otpService.enabled || (channel === 'email' && otpService.brevoEnabled)) ? channel : 'local',
    delivery_channel: channel,
    ...verificationPayload(user),
  });
});

app.post('/api/auth/login', async (req, res) => {
  const { phone, password } = req.body || {};
  const user = await one('SELECT * FROM users WHERE phone = $1', [phone || '']);
  const ok = user && (await bcrypt.compare(password || '', user.password_hash));
  if (!ok) return res.status(401).json({ error: 'الموبايل أو كلمة السر غلط' });
  if (user.is_active === false) return res.status(403).json({ error: 'الحساب متوقف، تواصل مع الإدارة' });
  if (!verificationState(user).verified) {
    let sendError = null;
    try {
      await sendPendingCodes(user, req.ip);
    } catch (err) {
      if (!(err instanceof OtpError)) throw err;
      sendError = err.message;
    }
    return res.status(403).json({
      error: sendError || 'لازم تأكد الموبايل على واتساب والإيميل الأول',
      ...verificationPayload(user),
    });
  }
  return res.json({ token: signToken(user), user: publicUser(user) });
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  const user = await one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });
  return res.json({ user: publicUser(user) });
});

// تحديث بيانات عربية السواق
app.patch('/api/auth/profile', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') return res.status(403).json({ error: 'بيانات العربية للسواقين بس' });
  const fields = ['vehicle_model', 'vehicle_color', 'plate_number'];
  const values = {};
  for (const field of fields) {
    if (req.body?.[field] === undefined) continue;
    if (typeof req.body[field] !== 'string') return res.status(400).json({ error: 'بيانات العربية مش صحيحة' });
    const value = req.body[field].trim();
    if (value.length > 60) return res.status(400).json({ error: 'بيانات العربية طويلة زيادة' });
    values[field] = value || null;
  }
  if (!Object.keys(values).length) return res.status(400).json({ error: 'مفيش بيانات للتحديث' });
  const keys = Object.keys(values);
  const sets = keys.map((field, index) => `${field} = $${index + 1}`).join(', ');
  const user = await one(
    `UPDATE users SET ${sets} WHERE id = $${keys.length + 1} RETURNING *`,
    [...Object.values(values), req.user.id],
  );
  return res.json({ user: publicUser(user) });
});


// ---------- البحث عن الأماكن والطريق ----------
const geoCache = new Map();
function validCoords(point) {
  return point && Number.isFinite(point.lat) && Number.isFinite(point.lng) &&
    point.lat >= -90 && point.lat <= 90 && point.lng >= -180 && point.lng <= 180;
}
function fareForKm(km) { return Math.max(15, Math.round(km * 8 + 10)); }
async function fetchJson(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SikkaSafeSpeed/1.0 (ride-hailing prototype)', Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`upstream ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

app.get('/api/geo/search', requireAuth, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 3 || q.length > 120) return res.status(400).json({ error: 'اكتب 3 حروف على الأقل للبحث' });
  const cacheKey = q.toLocaleLowerCase('ar-EG');
  const cached = geoCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return res.json({ places: cached.places, cached: true });
  const params = new URLSearchParams({ q, format: 'jsonv2', limit: '6', countrycodes: 'eg', 'accept-language': 'ar' });
  const lat = Number(req.query.lat); const lng = Number(req.query.lng);
  if (validCoords({ lat, lng })) params.set('viewbox', `${lng - 0.5},${lat + 0.5},${lng + 0.5},${lat - 0.5}`);
  try {
    const rows = await fetchJson(`${NOMINATIM_BASE_URL}/search?${params}`);
    const places = (Array.isArray(rows) ? rows : []).map((row) => ({
      label: String(row.display_name || row.name || '').slice(0, 220),
      lat: Number(row.lat), lng: Number(row.lon), type: row.type || null,
    })).filter((place) => place.label && validCoords(place));
    geoCache.set(cacheKey, { at: Date.now(), places });
    res.json({ places });
  } catch {
    res.status(502).json({ error: 'خدمة البحث عن الأماكن مش متاحة دلوقتي، حدد الوجهة من الخريطة' });
  }
});

app.post('/api/geo/route', requireAuth, async (req, res) => {
  const { pickup, dest } = req.body || {};
  if (!validCoords(pickup) || !validCoords(dest)) return res.status(400).json({ error: 'إحداثيات الطريق مش صحيحة' });
  const straightKm = distanceKm(pickup.lat, pickup.lng, dest.lat, dest.lng);
  try {
    const coords = `${pickup.lng},${pickup.lat};${dest.lng},${dest.lat}`;
    const data = await fetchJson(`${OSRM_BASE_URL}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`);
    const route = data.routes && data.routes[0];
    if (!route || !Number.isFinite(route.distance) || !Number.isFinite(route.duration)) throw new Error('no route');
    const km = route.distance / 1000;
    const durationMin = route.duration / 60;
    const geometry = (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]).filter(([lat, lng]) => validCoords({ lat, lng }));
    return res.json({ source: 'osrm', distance_km: km, duration_min: durationMin, price: fareForKm(km), geometry });
  } catch {
    const durationMin = Math.max(3, (straightKm / 30) * 60);
    return res.json({
      source: 'fallback', distance_km: straightKm, duration_min: durationMin,
      price: fareForKm(straightKm), geometry: [[pickup.lat, pickup.lng], [dest.lat, dest.lng]],
    });
  }
});

// ---------- المحفظة الداخلية التجريبية ----------
app.get('/api/wallet', requireAuth, async (req, res) => {
  const [user, transactions] = await Promise.all([
    one('SELECT wallet_balance_cents FROM users WHERE id = $1', [req.user.id]),
    many(
      `SELECT id, ride_id, type, amount_cents, balance_after_cents, description, created_at
       FROM wallet_transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 50`,
      [req.user.id],
    ),
  ]);
  const balanceCents = Number(user?.wallet_balance_cents || 0);
  return res.json({
    balance_cents: balanceCents,
    balance: balanceCents / 100,
    commission_percent: COMMISSION_PERCENT,
    test_topup_enabled: ALLOW_TEST_WALLET_TOPUP,
    transactions,
  });
});

// شحن تجريبي فقط، مغلق افتراضيًا. ليس بوابة دفع حقيقية.
app.post('/api/wallet/test-topup', requireAuth, async (req, res) => {
  if (!ALLOW_TEST_WALLET_TOPUP) return res.status(403).json({ error: 'الشحن التجريبي مقفول' });
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000) {
    return res.status(400).json({ error: 'مبلغ الشحن التجريبي مش صحيح' });
  }
  const amountCents = Math.round(amount * 100);
  const balanceCents = await tx(async (client) => {
    const user = await one(
      `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
       WHERE id = $2 RETURNING wallet_balance_cents`,
      [amountCents, req.user.id], client,
    );
    await query(
      `INSERT INTO wallet_transactions
         (user_id, ride_id, type, amount_cents, balance_after_cents, description)
       VALUES ($1, NULL, 'test_topup', $2, $3, 'شحن تجريبي للاختبار فقط')`,
      [req.user.id, amountCents, user.wallet_balance_cents], client,
    );
    return Number(user.wallet_balance_cents);
  });
  return res.json({ ok: true, balance_cents: balanceCents, balance: balanceCents / 100 });
});

// ---------- لوحة الإدارة ----------
app.get('/api/admin/stats', requireAuth, requireAdmin, async (req, res) => {
  const [users, ridesByStatus, money] = await Promise.all([
    one(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE role = 'rider')::int AS riders,
      COUNT(*) FILTER (WHERE role = 'driver')::int AS drivers,
      COUNT(*) FILTER (WHERE role = 'admin')::int AS admins,
      COUNT(*) FILTER (WHERE is_active = FALSE)::int AS disabled,
      COALESCE(SUM(wallet_balance_cents), 0)::bigint AS wallet_balance_cents
      FROM users`),
    many('SELECT status, COUNT(*)::int AS count FROM rides GROUP BY status ORDER BY status'),
    one(`SELECT COUNT(*)::int AS completed_rides,
      COALESCE(SUM(COALESCE(final_price, price)), 0)::bigint AS gross_egp,
      COALESCE(SUM(commission_cents) FILTER (WHERE payment_method = 'wallet'), 0)::bigint AS collected_commission_cents,
      COALESCE(SUM(commission_cents) FILTER (WHERE payment_method = 'cash'), 0)::bigint AS cash_commission_due_cents,
      COALESCE(SUM(driver_earning_cents), 0)::bigint AS driver_earnings_cents
      FROM rides WHERE status = 'completed'`),
  ]);
  for (const row of [users, money]) {
    for (const key of Object.keys(row)) row[key] = Number(row[key] || 0);
  }
  return res.json({ users, rides_by_status: ridesByStatus, money, commission_percent: COMMISSION_PERCENT });
});

app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const role = ['rider', 'driver', 'admin'].includes(req.query.role) ? req.query.role : null;
  const active = req.query.active === '0' ? false : req.query.active === '1' ? true : null;
  const rows = await many(
    `SELECT id, full_name, phone, email, role, verified, phone_verified, email_verified, is_active,
            vehicle_model, vehicle_color, plate_number, wallet_balance_cents, created_at
     FROM users
     WHERE ($1 = '' OR full_name ILIKE '%' || $1 || '%' OR phone ILIKE '%' || $1 || '%'
            OR COALESCE(email, '') ILIKE '%' || $1 || '%')
       AND ($2::text IS NULL OR role = $2)
       AND ($3::boolean IS NULL OR is_active = $3)
     ORDER BY id DESC LIMIT 100`,
    [q, role, active],
  );
  return res.json({
    users: rows.map((u) => ({ ...u, wallet_balance: Number(u.wallet_balance_cents) / 100 })),
  });
});

app.get('/api/admin/rides', requireAuth, requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const status = ['requested', 'accepted', 'arrived', 'started', 'completed', 'cancelled'].includes(req.query.status)
    ? req.query.status : null;
  const rows = await many(
    `SELECT r.*, rider.full_name AS rider_name, rider.phone AS rider_phone,
            driver.full_name AS driver_name, driver.phone AS driver_phone
     FROM rides r
     JOIN users rider ON rider.id = r.rider_id
     LEFT JOIN users driver ON driver.id = r.driver_id
     WHERE ($1::text IS NULL OR r.status = $1)
       AND ($2 = '' OR rider.full_name ILIKE '%' || $2 || '%' OR rider.phone ILIKE '%' || $2 || '%'
            OR COALESCE(driver.full_name, '') ILIKE '%' || $2 || '%'
            OR COALESCE(driver.phone, '') ILIKE '%' || $2 || '%'
            OR COALESCE(r.pickup_label, '') ILIKE '%' || $2 || '%'
            OR COALESCE(r.dest_label, '') ILIKE '%' || $2 || '%')
     ORDER BY r.id DESC LIMIT 100`,
    [status, q],
  );
  return res.json({ rides: rows });
});

app.patch('/api/admin/users/:id/active', requireAuth, requireAdmin, async (req, res) => {
  const userId = validId(req.params.id);
  if (!userId || typeof req.body?.active !== 'boolean') {
    return res.status(400).json({ error: 'بيانات التفعيل مش صحيحة' });
  }
  if (userId === req.user.id && !req.body.active) {
    return res.status(400).json({ error: 'مش ممكن تعطل حسابك الحالي' });
  }
  const result = await tx(async (client) => {
    // Serialize admin activation changes so two requests cannot disable the
    // final two active admins concurrently.
    await query("SELECT pg_advisory_xact_lock(hashtext('sikka-admin-activation'))", [], client);
    const user = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId], client);
    if (!user) return { status: 404, error: 'المستخدم مش موجود' };
    if (!req.body.active && user.role === 'admin' && user.is_active) {
      const row = await one(
        "SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND is_active = TRUE",
        [], client,
      );
      if (row.count <= 1) return { status: 409, error: 'مش ممكن تعطل آخر حساب إدارة شغال' };
    }
    const updated = await one(
      'UPDATE users SET is_active = $1 WHERE id = $2 RETURNING *',
      [req.body.active, userId], client,
    );
    return { user: updated };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  if (!req.body.active) {
    for (const client of [...sseClients]) {
      if (client.userId === userId) {
        try { client.res.end(); } catch { /* already closed */ }
        sseClients.delete(client);
      }
    }
  }
  return res.json({ user: publicUser(result.user) });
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
app.post('/api/rides', requireAuth, async (req, res) => {
  if (req.user.role !== 'rider') {
    return res.status(403).json({ error: 'الطلب ده للركاب بس' });
  }

  const { pickup, dest } = req.body || {};
  if (!validCoords(pickup) || !validCoords(dest)) {
    return res.status(400).json({ error: 'إحداثيات الرحلة مش صحيحة' });
  }
  const paymentMethod = req.body.payment_method || 'cash';
  if (!['cash', 'wallet'].includes(paymentMethod)) return res.status(400).json({ error: 'طريقة الدفع مش صحيحة' });
  const cleanLabel = (value, fallback) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string') return null;
    return value.trim().slice(0, 220) || fallback;
  };
  const pickupLabel = cleanLabel(req.body.pickup_label, 'نقطة الانطلاق');
  const destLabel = cleanLabel(req.body.dest_label, 'الوجهة');
  if (!pickupLabel || !destLabel) return res.status(400).json({ error: 'أسماء الأماكن مش صحيحة' });

  const straightKm = distanceKm(pickup.lat, pickup.lng, dest.lat, dest.lng);
  let routeKm = Number(req.body.route_distance_km);
  let routeDuration = Number(req.body.route_duration_min);
  if (!Number.isFinite(routeKm) || routeKm <= 0 || routeKm > 500 || routeKm > straightKm * 3 + 10) routeKm = straightKm;
  if (!Number.isFinite(routeDuration) || routeDuration <= 0 || routeDuration > 24 * 60) {
    routeDuration = Math.max(3, (routeKm / 30) * 60);
  }
  const price = fareForKm(routeKm);
  if (paymentMethod === 'wallet' && Number(req.dbUser.wallet_balance_cents || 0) < price * 100) {
    return res.status(402).json({ error: 'رصيد المحفظة مش كفاية للسعر التقديري، اختار كاش أو اشحن المحفظة' });
  }

  const inserted = await one(
    `INSERT INTO rides
       (rider_id, pickup_lat, pickup_lng, dest_lat, dest_lng, distance_km, price,
        pickup_label, dest_label, route_distance_km, route_duration_min, payment_method)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [req.user.id, pickup.lat, pickup.lng, dest.lat, dest.lng, routeKm, price,
      pickupLabel, destLabel, routeKm, routeDuration, paymentMethod],
  );

  const ride = await rideWithParties(inserted);
  emitToDrivers('ride', {
    type: 'ride_requested', message: `طلب مشوار جديد: ${price} جنيه`, ride_id: ride.id,
    status: ride.status, price, pickup_label: pickupLabel, dest_label: destLabel,
  });
  return res.status(201).json({ ride });
});

// رحلات الراكب
app.get('/api/rides/mine', requireAuth, async (req, res) => {
  const rideRows = await many(
    'SELECT * FROM rides WHERE rider_id = $1 ORDER BY id DESC',
    [req.user.id],
  );
  const requestedIds = rideRows.filter((ride) => ride.status === 'requested').map((ride) => ride.id);
  const offerRows = requestedIds.length ? await many(
    `SELECT o.ride_id, o.id, o.price, o.status, o.created_at, o.updated_at,
            u.id AS driver_id, u.full_name AS driver_name,
            u.vehicle_model, u.vehicle_color, u.plate_number
     FROM ride_offers o JOIN users u ON u.id = o.driver_id
     WHERE o.ride_id = ANY($1::int[]) AND o.status = 'pending'
     ORDER BY o.ride_id, o.price ASC, o.id ASC`,
    [requestedIds],
  ) : [];
  const offersByRide = new Map();
  for (const offer of offerRows) {
    if (!offersByRide.has(offer.ride_id)) offersByRide.set(offer.ride_id, []);
    offersByRide.get(offer.ride_id).push(offer);
  }
  const rides = await Promise.all(rideRows.map(async (ride) => {
    const out = await rideWithParties(ride);
    out.offers = offersByRide.get(ride.id) || [];
    return out;
  }));
  return res.json({ rides });
});

// الرحلات المتاحة للسواق
app.get('/api/rides/available', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'الصفحة دي للسواقين بس' });
  }
  const rides = await many(
    `SELECT r.id, r.distance_km, r.route_distance_km, r.route_duration_min, r.price,
            r.final_price, r.payment_method, r.pickup_label, r.dest_label,
            r.pickup_lat, r.pickup_lng, r.dest_lat, r.dest_lng, r.created_at,
            o.id AS my_offer_id, o.price AS my_offer_price
     FROM rides r
     LEFT JOIN ride_offers o
       ON o.ride_id = r.id AND o.driver_id = $1 AND o.status = 'pending'
     WHERE r.status = 'requested'
     ORDER BY r.id DESC`,
    [req.user.id],
  );
  return res.json({ rides });
});

async function walletCanCover(ride, finalPrice, client) {
  if (ride.payment_method !== 'wallet') return true;
  const rider = await one(
    'SELECT wallet_balance_cents, is_active FROM users WHERE id = $1',
    [ride.rider_id], client,
  );
  return Boolean(rider && rider.is_active !== false &&
    Number(rider.wallet_balance_cents) >= finalPrice * 100);
}

// السواق يقبل رحلة
app.post('/api/rides/:id/accept', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'قبول الرحلات للسواقين بس' });
  }
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.status !== 'requested') return { status: 409, error: 'الرحلة دي اتقبلت قبل كده' };
    if (!(await walletCanCover(ride, ride.price, client))) {
      return { status: 402, error: 'رصيد محفظة الراكب مش كفاية' };
    }
    const updated = await one(
      `UPDATE rides SET status = 'accepted', driver_id = $1, final_price = price
       WHERE id = $2 AND status = 'requested' RETURNING *`,
      [req.user.id, ride.id], client,
    );
    if (!updated) return { status: 409, error: 'الرحلة دي اتقبلت قبل كده' };
    await query(
      `UPDATE ride_offers SET status = 'rejected', updated_at = NOW()
       WHERE ride_id = $1 AND status = 'pending'`,
      [ride.id], client,
    );
    return { ride: await rideWithParties(updated, client) };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  emitRide(result.ride, 'ride_accepted', 'السواق قبل الرحلة');
  return res.json({ ride: result.ride });
});

// السواق يبعت أو يحدّث عرض سعر (تفاوض inDrive)
app.post('/api/rides/:id/offers', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') return res.status(403).json({ error: 'عروض السعر للسواقين بس' });
  const price = Number(req.body?.price);
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.status !== 'requested') return { status: 409, error: 'الرحلة دي مش متاحة لعروض جديدة' };
    const min = Math.max(5, Math.floor(ride.price * 0.5));
    const max = Math.max(ride.price * 3, ride.price + 100);
    if (!Number.isInteger(price) || price < min || price > max) {
      return { status: 400, error: `السعر لازم يكون رقم صحيح بين ${min} و ${max} جنيه` };
    }
    const offer = await one(
      `INSERT INTO ride_offers (ride_id, driver_id, price, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (ride_id, driver_id) DO UPDATE
         SET price = EXCLUDED.price, status = 'pending', updated_at = NOW()
       RETURNING *`,
      [ride.id, req.user.id, price], client,
    );
    return { ride, offer };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  emitToUser(result.ride.rider_id, 'ride', {
    type: 'offer_received', message: `وصلك عرض سعر ${price} جنيه`,
    ride_id: result.ride.id, offer_id: result.offer.id, price,
  });
  return res.status(201).json({ offer: result.offer });
});

// الراكب يشوف عروض رحلته
app.get('/api/rides/:id/offers', requireAuth, async (req, res) => {
  const ride = await getRide(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  const offers = await many(
    `SELECT o.id, o.price, o.status, o.created_at, o.updated_at,
            u.id AS driver_id, u.full_name AS driver_name,
            u.vehicle_model, u.vehicle_color, u.plate_number
     FROM ride_offers o JOIN users u ON u.id = o.driver_id
     WHERE o.ride_id = $1 AND o.status = 'pending'
     ORDER BY o.price ASC, o.id ASC`,
    [ride.id],
  );
  return res.json({ offers });
});

// الراكب يقبل عرض سعر
app.post('/api/rides/:id/offers/:offerId/accept', requireAuth, async (req, res) => {
  const rideId = validId(req.params.id);
  const offerId = validId(req.params.offerId);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (!offerId) return res.status(409).json({ error: 'العرض ده مش متاح' });

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.rider_id !== req.user.id) return { status: 403, error: 'الرحلة دي مش من رحلاتك' };
    if (ride.status !== 'requested') return { status: 409, error: 'الرحلة دي اتقبلت قبل كده' };

    const offer = await one(
      'SELECT * FROM ride_offers WHERE id = $1 AND ride_id = $2 FOR UPDATE',
      [offerId, ride.id], client,
    );
    if (!offer || offer.status !== 'pending') return { status: 409, error: 'العرض ده مش متاح' };
    const offerDriver = await one(
      'SELECT is_active FROM users WHERE id = $1',
      [offer.driver_id], client,
    );
    if (!offerDriver || offerDriver.is_active === false) {
      return { status: 409, error: 'السواق ده مش متاح حاليًا' };
    }
    if (!(await walletCanCover(ride, offer.price, client))) {
      return { status: 402, error: 'رصيد المحفظة مش كفاية لسعر العرض' };
    }

    const updated = await one(
      `UPDATE rides
       SET status = 'accepted', driver_id = $1, final_price = $2, accepted_offer_id = $3
       WHERE id = $4 AND status = 'requested'
       RETURNING *`,
      [offer.driver_id, offer.price, offer.id, ride.id], client,
    );
    if (!updated) return { status: 409, error: 'الرحلة دي اتقبلت قبل كده' };
    await query(
      "UPDATE ride_offers SET status = 'accepted', updated_at = NOW() WHERE id = $1",
      [offer.id], client,
    );
    await query(
      `UPDATE ride_offers SET status = 'rejected', updated_at = NOW()
       WHERE ride_id = $1 AND id <> $2 AND status = 'pending'`,
      [ride.id, offer.id], client,
    );
    return { ride: await rideWithParties(updated, client) };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  emitRide(result.ride, 'offer_accepted', 'تم قبول عرض السعر والرحلة اتأكدت');
  return res.json({ ride: result.ride });
});

// رحلات السواق اللي قبلها
app.get('/api/rides/driver/mine', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'الصفحة دي للسواقين بس' });
  }
  const rideRows = await many(
    'SELECT * FROM rides WHERE driver_id = $1 ORDER BY id DESC',
    [req.user.id],
  );
  return res.json({ rides: await ridesWithParties(rideRows) });
});

function driverTransition(from, to, stampCol) {
  const allowedStampColumns = new Set(['arrived_at', 'started_at']);
  if (!allowedStampColumns.has(stampCol)) throw new Error('invalid transition timestamp column');
  return async (req, res) => {
    if (req.user.role !== 'driver') return res.status(403).json({ error: 'الخطوة دي للسواقين بس' });
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
    const existing = await getRide(rideId);
    if (!existing) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
    if (existing.driver_id !== req.user.id) return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });

    const updated = await one(
      `UPDATE rides SET status = $1, ${stampCol} = NOW()
       WHERE id = $2 AND driver_id = $3 AND status = ANY($4::text[])
       RETURNING *`,
      [to, rideId, req.user.id, from],
    );
    if (!updated) return res.status(409).json({ error: 'الرحلة مش في الحالة المناسبة للخطوة دي' });
    const ride = await rideWithParties(updated);
    const messages = { arrived: 'السواق وصل لنقطة الانطلاق', started: 'الرحلة بدأت' };
    emitRide(ride, `ride_${to}`, messages[to] || 'حالة الرحلة اتحدثت');
    return res.json({ ride });
  };
}
app.post('/api/rides/:id/arrived', requireAuth, driverTransition(['accepted'], 'arrived', 'arrived_at'));
app.post('/api/rides/:id/start', requireAuth, driverTransition(['arrived', 'accepted'], 'started', 'started_at'));

// السواق يخلص رحلة ويسوّي الدفع ذريًا
app.post('/api/rides/:id/complete', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'إنهاء الرحلات للسواقين بس' });
  }
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.driver_id !== req.user.id) return { status: 403, error: 'الرحلة دي مش من رحلاتك' };
    if (ride.status === 'completed') {
      return { ride: await rideWithParties(ride, client), already: true };
    }
    if (!['started', 'arrived', 'accepted'].includes(ride.status)) {
      return { status: 409, error: 'الرحلة دي مش في حالة تقدر تتخلص' };
    }

    const finalPrice = ride.final_price ?? ride.price;
    const grossCents = finalPrice * 100;
    const commissionCents = Math.round(grossCents * COMMISSION_PERCENT / 100);
    const driverEarningCents = grossCents - commissionCents;

    if (ride.payment_method === 'wallet' && ride.payment_status !== 'paid') {
      // Lock both wallets in ID order to avoid deadlocks between settlements.
      const lockedUsers = await many(
        'SELECT * FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
        [[ride.rider_id, ride.driver_id]], client,
      );
      const rider = lockedUsers.find((user) => user.id === ride.rider_id);
      if (!rider || Number(rider.wallet_balance_cents) < grossCents) {
        return { status: 402, error: 'رصيد محفظة الراكب مش كفاية لإنهاء الرحلة' };
      }
      const riderAfter = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents - $1
         WHERE id = $2 AND wallet_balance_cents >= $1
         RETURNING wallet_balance_cents`,
        [grossCents, ride.rider_id], client,
      );
      if (!riderAfter) return { status: 402, error: 'رصيد محفظة الراكب مش كفاية لإنهاء الرحلة' };
      const driverAfter = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
         WHERE id = $2 RETURNING wallet_balance_cents`,
        [driverEarningCents, ride.driver_id], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'ride_debit', $3, $4, $5)`,
        [ride.rider_id, ride.id, -grossCents, riderAfter.wallet_balance_cents,
          `دفع رحلة رقم ${ride.id} من المحفظة`], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'ride_credit', $3, $4, $5)`,
        [ride.driver_id, ride.id, driverEarningCents, driverAfter.wallet_balance_cents,
          `أرباح رحلة رقم ${ride.id} بعد عمولة ${COMMISSION_PERCENT}%`], client,
      );
    }

    const paymentStatus = ride.payment_method === 'wallet' ? 'paid' : 'cash_due';
    const updated = await one(
      `UPDATE rides
       SET status = 'completed', completed_at = NOW(), payment_status = $1,
           commission_cents = $2, driver_earning_cents = $3,
           paid_at = CASE WHEN $4 = 'wallet' THEN NOW() ELSE paid_at END
       WHERE id = $5 AND status IN ('started', 'arrived', 'accepted')
       RETURNING *`,
      [paymentStatus, commissionCents, driverEarningCents, ride.payment_method, ride.id], client,
    );
    if (!updated) return { status: 409, error: 'حالة الرحلة اتغيرت' };
    return { ride: await rideWithParties(updated, client), already: false };
  });

  if (result.error) return res.status(result.status).json({ error: result.error });
  if (!result.already) emitRide(result.ride, 'ride_completed', 'الرحلة خلصت، شكرًا لاستخدامك سكة');
  return res.json({ ride: result.ride, already_completed: Boolean(result.already) });
});

// إلغاء رحلة (الراكب قبل الخروج، والسواق وهو معاه)
app.post('/api/rides/:id/cancel', requireAuth, async (req, res) => {
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    const isRider = req.user.role === 'rider' && ride.rider_id === req.user.id;
    const isDriver = req.user.role === 'driver' && ride.driver_id === req.user.id;
    if (!isRider && !isDriver) return { status: 403, error: 'مش مسموح تلغي الرحلة دي' };
    const allowed = isRider ? ['requested', 'accepted', 'arrived'] : ['accepted', 'arrived'];
    if (!allowed.includes(ride.status)) {
      return { status: 409, error: 'الرحلة دي مش ممكن تتلغي دلوقتي' };
    }
    const updated = await one(
      `UPDATE rides SET status = 'cancelled'
       WHERE id = $1 AND status = ANY($2::text[]) RETURNING *`,
      [ride.id, allowed], client,
    );
    if (!updated) return { status: 409, error: 'حالة الرحلة اتغيرت، حدّث الصفحة' };
    await query(
      `UPDATE ride_offers SET status = 'rejected', updated_at = NOW()
       WHERE ride_id = $1 AND status = 'pending'`,
      [ride.id], client,
    );
    return { previousStatus: ride.status, ride: await rideWithParties(updated, client) };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  emitRide(result.ride, 'ride_cancelled', 'الرحلة اتلغت');
  if (result.previousStatus === 'requested') {
    emitToDrivers('ride', {
      type: 'ride_cancelled', message: 'طلب مشوار اتلغى',
      ride_id: result.ride.id, status: 'cancelled',
    });
  }
  return res.json({ ride: result.ride });
});

// تقييم رحلة مكتملة (الراكب بس، مرة واحدة)
app.post('/api/rides/:id/rate', requireAuth, async (req, res) => {
  if (req.user.role !== 'rider') {
    return res.status(403).json({ error: 'التقييم للركاب بس' });
  }
  const rating = req.body?.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'التقييم لازم يكون من 1 لـ 5' });
  }
  const ride = await getRide(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  if (ride.status !== 'completed') {
    return res.status(409).json({ error: 'تقدر تقيّم الرحلة بعد ما تخلص بس' });
  }
  if (ride.rating) return res.status(409).json({ error: 'الرحلة دي اتقيمت قبل كده' });

  const updated = await one(
    `UPDATE rides SET rating = $1
     WHERE id = $2 AND rider_id = $3 AND status = 'completed' AND rating IS NULL
     RETURNING id`,
    [rating, ride.id, req.user.id],
  );
  if (!updated) return res.status(409).json({ error: 'الرحلة دي اتقيمت قبل كده' });
  return res.json({ ok: true, rating });
});

// السواق يبعت مكانه للرحلة الجارية
app.post('/api/rides/:id/location', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'إرسال الموقع للسواقين بس' });
  }
  const { lat, lng } = req.body || {};
  if (!validCoords({ lat, lng })) {
    return res.status(400).json({ error: 'إحداثيات مش صحيحة' });
  }
  const ride = await getRide(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  if (!ACTIVE_RIDE_STATUSES.includes(ride.status)) {
    return res.status(409).json({ error: 'الموقع بيتبعت للرحلات الجارية بس' });
  }
  const updated = await one(
    `UPDATE rides SET driver_lat = $1, driver_lng = $2, location_at = NOW()
     WHERE id = $3 AND driver_id = $4 AND status = ANY($5::text[])
     RETURNING id`,
    [lat, lng, ride.id, req.user.id, ACTIVE_RIDE_STATUSES],
  );
  if (!updated) return res.status(409).json({ error: 'الموقع بيتبعت للرحلات الجارية بس' });
  return res.json({ ok: true });
});

// الراكب أو السواق يشوف مكان السواق والنقط
app.get('/api/rides/:id/location', requireAuth, async (req, res) => {
  const ride = await getRide(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  const allowed = ride.rider_id === req.user.id || ride.driver_id === req.user.id;
  if (!allowed) return res.status(403).json({ error: 'مش مسموح تشوف الرحلة دي' });
  return res.json({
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
  res.status(500).json({ error: 'حصل خطأ في السيرفر، حاول تاني' });
});

// ---------- تشغيل السيرفر ----------
const PORT = process.env.PORT || 3000;

async function start() {
  await initDb();
  return app.listen(PORT, () => console.log(`سكة شغالة على http://localhost:${PORT}`));
}

if (require.main === module) {
  start().catch((err) => {
    console.error('❌ فشل تشغيل سكة:', err.message);
    process.exit(1);
  });
}

module.exports = { app, start };
