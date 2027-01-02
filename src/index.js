require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const { query, one, many, tx, initDb, healthCheck } = require('./db');
const { createOtpService } = require('./otp');
const { createAuthRouter } = require('./auth');
const { createSessionService } = require('./session');
const { createAccountRouter } = require('./account');
const { createNotifier } = require('./notifications');
const { verificationState } = require('./verification');
const crypto = require('crypto');
const zlib = require('zlib');
const rules = require('./ride-rules');
const { isGenericPlaceLabel, coordinateLabel, createReverseGeocoder } = require('./geo-address');
const { createMoneyRouter } = require('./features-money');
const { createTrustRouter } = require('./features-trust');
const { createProfileRouter } = require('./features-profile');
const { createCommsRouter, ensureCommsSchema } = require('./features-comms');
const { createPushService, createPushNotificationHook } = require('./push');
const { createPlatformUpdateAnnouncer } = require('./platform-update');
const { NOTIFICATION_BADGE_PNG } = require('./notification-badge');
const { WARNING_ICON_PNG, WARNING_BADGE_PNG } = require('./warning-icon');
const { incompleteProfileError, driverAdminConfirmationStatus, driverConfirmationError } = require('./profile-completeness');
const { createPromosRouter, createPromoHelpers, ensurePromosSchema, PromoError } = require('./features-promos');
const { createGrowthRouter, createGrowthHelpers, ensureGrowthSchema } = require('./features-growth');
const { createExpansionRouter, ensureExpansionSchema } = require('./features-expansion');
const { createCommissionRouter, ensureCommissionSchema, startCommissionEnforcementScheduler, getAccountLock, accountLockAllows } = require('./commission-payments');
const {
  validateCancelInput, haversineKm, chatSuggestsOffPlatform,
  assessCancellation, ensureCancellationSchema, CANCEL_REASON_LABELS,
  pickupGeofence, recordDriverCancellationWarning,
  removeDriverCancellationWarning, MAX_CANCELLATION_WARNINGS,
} = require('./ride-cancellation');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET مش موجود في ملف .env');
const COMMISSION_PERCENT = Math.min(50, Math.max(0, Number(process.env.PLATFORM_COMMISSION_PERCENT ?? 10) || 0));
const ALLOW_TEST_WALLET_TOPUP = process.env.ALLOW_TEST_WALLET_TOPUP === 'true';
const NOMINATIM_BASE_URL = (process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
const OSRM_BASE_URL = (process.env.OSRM_BASE_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
// مسار المشي من OSRM FOSSGIS بملف foot الحقيقي (العام يتجاهل ملف المشي)
const OSRM_FOOT_BASE_URL = (process.env.OSRM_FOOT_BASE_URL || 'https://routing.openstreetmap.de/routed-foot').replace(/\/$/, '');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// ---------- أمان الإطلاق المجاني ----------
// CORS مقيد بأصول معروفة (قابلة للتوسيع بـ CORS_ORIGINS)، وفحص Origin
// للطلبات المعدِّلة كحماية CSRF إضافية فوق Bearer token (لا cookies جلسة).
const ALLOWED_ORIGINS = new Set([
  'https://sikka.storexia.site', 'https://storexia.site',
  ...(process.env.CORS_ORIGINS || '').split(',').map((v) => v.trim()).filter(Boolean),
]);
function originAllowed(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const url = new URL(origin);
    return ['localhost', '127.0.0.1'].includes(url.hostname);
  } catch { return false; }
}
app.use(cors({
  origin(origin, callback) {
    if (originAllowed(origin)) return callback(null, true);
    return callback(Object.assign(new Error('origin_not_allowed'), { status: 403 }));
  },
  credentials: false,
  maxAge: 86400,
}));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=(self), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' https://unpkg.com",
    "style-src 'self' 'unsafe-inline' https://unpkg.com",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "connect-src 'self' https: wss:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '));
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.path.startsWith('/api/')
      && req.headers.origin && !originAllowed(req.headers.origin)) {
    return res.status(403).json({ error: 'طلب من مصدر غير مسموح' });
  }
  return next();
});
// Rate limits بذاكرة عملية واحدة (توثق الحاجة لـ Redis عند تعدد النسخ).
const rateBuckets = new Map();
function rateLimit({ windowMs, max, keyPrefix }) {
  return (req, res, next) => {
    if (req.path === '/health' || req.path === '/api/events') return next();
    const now = Date.now();
    const key = `${keyPrefix}:${req.ip || 'unknown'}`;
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'طلبات كتير في وقت قصير، استنى شوية وحاول تاني' });
    }
    if (rateBuckets.size > 10000) {
      for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
    }
    return next();
  };
}
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 60, keyPrefix: 'auth' }));
app.use('/api/geo', rateLimit({ windowMs: 60 * 1000, max: 90, keyPrefix: 'geo' }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, max: 600, keyPrefix: 'api' }));
app.use(express.json({ limit: '1mb' })); // يتسع لصورة ملف/مستند مصغرة مضغوطة بحد صارم في الـrouters

app.get('/health', async (req, res) => {
  try {
    await healthCheck();
    res.json({ ok: true, database: 'ok' });
  } catch {
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

// اسم ملف جديد في v75: كاش أيقونات إشعارات أندرويد/Chrome ممكن يفضل
// ماسك النقطة البيضاء القديمة لو الاسم نفسه اتكرر، حتى مع ?v= جديد.
app.get(['/assets/sikka-notification-badge-v75.png', '/assets/sikka-notification-badge.png'], (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Length', NOTIFICATION_BADGE_PNG.length);
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.end(NOTIFICATION_BADGE_PNG);
});

// أيقونة إنذار عمولة المنصة: الملوّنة لإشعار الهاتف ورسالة الإنذار جوه
// التطبيق، وقناع الشفافية للأيقونة الصغيرة في أندرويد. اسم جديد v79
// عشان كاش أيقونات الإشعارات ما يمسكش أيقونة قديمة.
app.get('/assets/sikka-warning-v79.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Length', WARNING_ICON_PNG.length);
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.end(WARNING_ICON_PNG);
});
app.get('/assets/sikka-warning-badge-v79.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Length', WARNING_BADGE_PNG.length);
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.end(WARNING_BADGE_PNG);
});

// ضغط gzip للأصول النصية الثابتة فقط (لا API ولا SSE)، مع cache آمن:
// HTML وservice worker بلا cache طويل حتى تصل التحديثات، والأصول ساعة
// مع stale-while-revalidate، والصور أسبوع. PWA/SSE لا يتأثران.
const STATIC_GZIP_RE = /\.(?:html|css|js|json|webmanifest|svg|txt|xml)$/i;
// نسخ مضغوطة محفوظة في الذاكرة: الضغط المتزامن لكل طلب كان بيحجز
// السيرفر وبيأخر أول بايت، خصوصًا bundle التنسيقات وindex.
const gzipCache = new Map();
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/health'
      || !(req.path === '/' || STATIC_GZIP_RE.test(req.path))
      || !/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return next();
  const chunks = [];
  let total = 0;
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);
  res.write = (chunk, encoding, callback) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
    chunks.push(buf); total += buf.length;
    if (typeof callback === 'function') callback();
    else if (typeof encoding === 'function') encoding();
    return true;
  };
  res.end = (chunk, encoding, callback) => {
    if (chunk && typeof chunk !== 'function') {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
      chunks.push(buf); total += buf.length;
    }
    res.write = originalWrite; res.end = originalEnd;
    const body = Buffer.concat(chunks, total);
    if (res.statusCode === 200 && body.length > 512) {
      // مفتاح المحتوى نفسه، مش الحجم/ETag بس: ملف تحديث جديد بنفس
      // الحجم تقريبًا ما ينفعش يرجع مضغوطًا من نسخة أقدم في الذاكرة.
      const cacheKey = `${req.path}|${crypto.createHash('sha256').update(body).digest('hex')}`;
      let gz = gzipCache.get(cacheKey);
      if (!gz) {
        gz = zlib.gzipSync(body, { level: 9 });
        if (gzipCache.size > 64) gzipCache.clear();
        gzipCache.set(cacheKey, gz);
      }
      if (gz.length < body.length) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.removeHeader('Content-Length');
        return originalEnd(gz, callback);
      }
    }
    return originalEnd(body, callback);
  };
  return next();
});
// وضع صيانة يديره الأدمن من app_settings (growth): الصفحات العامة تعرض
// maintenance.html، بينما health والأدمن والأصول تبقى متاحة للإصلاح.
let maintenanceCache = { at: 0, enabled: false };
let maintenanceRefreshing = false;
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const exempt = req.path === '/health' || req.path === '/maintenance.html'
    || req.path.startsWith('/api/') || /\.(?:css|js|png|jpe?g|webp|svg|ico|webmanifest)$/i.test(req.path);
  if (exempt) return next();
  // ما نعطّلش تحميل الصفحة على استعلام قاعدة البيانات: نرد بالنسخة
  // المحفوظة ونحدّثها في الخلفية (أول طلب بعد خمول كان بيستنى Neon).
  if (Date.now() - maintenanceCache.at > 15000 && !maintenanceRefreshing) {
    maintenanceRefreshing = true;
    one("SELECT value FROM app_settings WHERE key = 'maintenance'")
      .then((row) => { maintenanceCache = { at: Date.now(), enabled: Boolean(row?.value?.enabled) }; })
      .catch(() => { maintenanceCache = { at: Date.now(), enabled: false }; })
      .finally(() => { maintenanceRefreshing = false; });
  }
  if (!maintenanceCache.enabled) return next();
  res.setHeader('Cache-Control', 'no-store');
  return res.status(503).sendFile(path.join(__dirname, '..', 'public', 'maintenance.html'));
});
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders(res, filePath) {
    const name = path.basename(filePath);
    if (name === 'index.html' || name === 'sw.js' || name === 'manifest.webmanifest') {
      // no-store مش no-cache: الموبايل/الوسيط ما يخزنش صفحة البداية ولا
      // الـservice worker أبدًا، فالتحديث الجديد يوصل أول ما يفتح.
      // هيدرز CDN صريحة كمان عشان أي وسيط قدام Railway ما يحتفظش بيهم.
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('CDN-Cache-Control', 'no-store');
      res.setHeader('Surrogate-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      if (name === 'sw.js') res.setHeader('Service-Worker-Allowed', '/');
    } else if (name === 'robots.txt' || name === 'sitemap.xml') {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (/\.(?:png|jpe?g|webp|gif|ico)$/i.test(name)) {
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    } else if (/\.(?:css|js|svg)$/i.test(name)) {
      // no-cache (إعادة تحقق) مش max-age: كاش HTTP على الموبايل كان
      // بيخدم JS/CSS قديم لمدة ساعة حتى بعد ما النسخة الجديدة نزلت.
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
}));


function publicUser(u) {
  return {
    id: u.id, full_name: u.full_name, phone: u.phone, email: u.email, role: u.role,
    verified: verificationState(u).verified,
    phone_verified: verificationState(u).phone_verified,
    email_verified: verificationState(u).email_verified,
    vehicle_model: u.vehicle_model || null,
    vehicle_color: u.vehicle_color || null,
    plate_number: u.plate_number || null,
    // الرقم القومي الكامل ما بيطلعش في بيانات الحساب العامة أبدًا:
    // صاحبه يشوف إنه محفوظ وآخر 4 بس، والكامل للإدارة في حسابات السائقين.
    has_national_id: Boolean(u.national_id),
    national_id_last4: u.national_id ? String(u.national_id).slice(-4) : null,
    has_plate_photo: Boolean(u.plate_photo_data_url),
    has_driving_license_photo: Boolean(u.driving_license_photo_data_url),
    driver_terms_accepted_at: u.driver_terms_accepted_at || null,
    driver_terms_version: u.driver_terms_version || null,
    cancellation_warning_count: Number(u.cancellation_warning_count || 0),
    cancellation_warning_limit: 6,
    cancellation_permanent_banned: Boolean(u.cancellation_permanent_banned_at),
    // قفل الحساب بعد إنذارات تأخير الدفع: الواجهة تعرض رسالة القفل
    // بزرارين بس، التواصل مع الإدارة والخروج من المنصة.
    account_locked: Boolean(u.account_lock?.locked),
    account_lock: u.account_lock || null,
    vehicle_confirmed: Boolean(u.vehicle_confirmed_at),
    vehicle_confirmed_at: u.vehicle_confirmed_at || null,
    driver_online: u.driver_online !== false,
    is_active: u.is_active !== false,
    is_driver: u.role === 'driver',
    emergency_contact_name: u.emergency_contact_name || null,
    emergency_contact_phone: u.emergency_contact_phone || null,
    wallet_balance_cents: Number(u.wallet_balance_cents || 0),
    wallet_balance: Number(u.wallet_balance_cents || 0) / 100,
    loyalty_points: Number(u.loyalty_points || 0),
    referral_code: u.referral_code || null,
    driver_verification_status: u.driver_verification_status || 'unverified',
    driver_admin_confirmation_status: driverAdminConfirmationStatus(u),
    driver_admin_confirmed_at: u.role === 'driver' ? (u.driver_admin_confirmed_at || null) : null,
    driver_admin_rejected_at: u.role === 'driver' ? (u.driver_admin_rejected_at || null) : null,
    driver_admin_rejection_reason: u.role === 'driver' ? (u.driver_admin_rejection_reason || null) : null,
    driver_verified: u.driver_verification_status === 'verified',
    avatar_data_url: u.avatar_data_url || null,
    has_avatar: Boolean(u.avatar_data_url),
    city: u.city || null,
    driver_types: Array.isArray(u.driver_types) ? u.driver_types : ['city', 'intercity'],
  };
}

// جلسة محفوظة 90 يوم قابلة للإلغاء + كوكي تحديث HttpOnly.
const sessionService = createSessionService({
  query, one, jwt, secret: JWT_SECRET, publicUser, verificationState,
});
const signToken = sessionService.signToken;
const issueAuth = sessionService.issueAuth;

// ---------- إشعارات SSE ----------
const sseClients = new Set();
function sendSse(client, event, data) {
  try { client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { sseClients.delete(client); }
}
function emitToUser(userId, event, data) {
  for (const client of sseClients) if (client.userId === userId) sendSse(client, event, data);
}
// الإشعارات تُحفظ في DB وتُبث SSE معًا، مع منع الازدواج بـ dedupe_key.
const pushService = createPushService({ query, one, many });
const notifier = createNotifier({
  one, many, emitToUser,
  onNotify: createPushNotificationHook(pushService),
});
const platformUpdateAnnouncer = createPlatformUpdateAnnouncer({
  query, one, many, notifier, pushService,
});
function emitRide(ride, type, message, extra = {}) {
  return notifier.notifyRideParties(ride, type, message, extra);
}
const growthHelpers = createGrowthHelpers({
  query, one, many, tx, notifier, commissionPercent: COMMISSION_PERCENT, secret: JWT_SECRET,
});
async function recordService(service, status, code, message) {
  try {
    // otp.js يمرر كائن حدث واحد؛ وباقي المستدعين يمررون وسائط منفصلة.
    const event = service && typeof service === 'object'
      ? {
          service: service.provider === 'cloud' ? 'whatsapp_cloud'
            : service.type === 'whatsapp_otp' ? 'whatsapp_otp' : (service.service || 'otp'),
          status: service.status === 'sent' || service.status === 'ok' ? 'ok' : 'failure',
          code: service.reason || (service.httpStatus ? `http_${service.httpStatus}` : null),
          message: service.status === 'sent' ? 'تم إرسال كود واتساب' : 'فشل إرسال كود واتساب',
        }
      : { service, status, code, message };
    await growthHelpers.recordServiceEvent(event);
  } catch { /* مراقبة الأعطال لا تفشل الطلب الأصلي */ }
}

const ACTIVE_RIDE_STATUSES = ['accepted', 'arrived', 'started'];

function ridePin(ride) {
  const digest = crypto.createHmac('sha256', JWT_SECRET)
    .update(`sikka-ride-pin:${ride.id}:${ride.rider_id}`).digest();
  return String(1000 + (digest.readUInt32BE(0) % 9000));
}


// ترجمة عكسية للإحداثيات لعنوان حقيقي (شارع/حي/مدينة) بدل الأوصاف
// العامة، عشان لو حصلت مشكلة نعرف العميل كان فين ورايح فين بالظبط.
// fetchJson معرّفة تحت في قسم الجغرافيا وبتترفع (hoisting) لوقت التشغيل.
const reverseGeocoder = createReverseGeocoder({
  baseUrl: NOMINATIM_BASE_URL,
  fetchJson: (url, timeoutMs) => fetchJson(url, timeoutMs),
});

// رحلات قديمة اتحفظت بوصف عام: نترجم إحداثياتها لعنوان حقيقي عند أول
// عرض ونحفظه في القاعدة، فتظهر صح في كل حتة بعد كده (رحلاتي، الكابتن،
// الأدمن، الطباعة) من غير ما نعيد الترجمة كل مرة.
async function enrichRideAddresses(ride, client) {
  if (!ride) return ride;
  const jobs = [];
  if (isGenericPlaceLabel(ride.pickup_label)) {
    jobs.push(reverseGeocoder.resolveLabel(ride.pickup_label,
      { lat: ride.pickup_lat, lng: ride.pickup_lng })
      .then((label) => { ride.pickup_label = label; }));
  }
  if (isGenericPlaceLabel(ride.dest_label)) {
    jobs.push(reverseGeocoder.resolveLabel(ride.dest_label,
      { lat: ride.dest_lat, lng: ride.dest_lng })
      .then((label) => { ride.dest_label = label; }));
  }
  if (Array.isArray(ride.stops)) {
    ride.stops.forEach((stop) => {
      if (stop && isGenericPlaceLabel(stop.label)) {
        jobs.push(reverseGeocoder.resolveLabel(stop.label, stop)
          .then((label) => { stop.label = label; }));
      }
    });
  }
  if (!jobs.length) return ride;
  await Promise.all(jobs);
  if (ride.id) {
    try {
      await query(
        `UPDATE rides SET pickup_label = $1, dest_label = $2, stops = $3::jsonb
         WHERE id = $4`,
        [ride.pickup_label, ride.dest_label,
          JSON.stringify(Array.isArray(ride.stops) ? ride.stops : []), ride.id],
        client,
      );
    } catch { /* العرض بالعنوان الحقيقي أهم من فشل الحفظ اللحظي */ }
  }
  return ride;
}
async function enrichRidesAddresses(rides) {
  await Promise.all((rides || []).map((ride) => enrichRideAddresses(ride)));
  return rides;
}

async function rideWithParties(ride, client, viewerId = null) {
  if (!ride) return ride;
  if (!client) await enrichRideAddresses(ride);
  const out = { ...ride, final_price: ride.final_price ?? ride.price };
  out.suggested_price = ride.suggested_price ?? ride.price;
  out.rider_fare = ride.rider_fare ?? ride.price;
  out.price_locked = ride.price_locked === true;
  out.stops = Array.isArray(ride.stops) ? ride.stops : [];
  out.preferences = Array.isArray(ride.preferences) ? ride.preferences : [];
  out.preference_labels = out.preferences.map((key) => rules.PREFERENCE_LABELS[key] || key);
  out.commission_percent = ride.commission_offer_applied ? 0 : COMMISSION_PERCENT;
  const split = rules.commissionSplit(out.final_price, COMMISSION_PERCENT);
  out.commission_cents_preview = ride.commission_offer_applied ? 0 : split.commissionCents;
  out.driver_earning_cents_preview = ride.commission_offer_applied
    ? split.grossCents : split.driverEarningCents;
  out.coupon_discount_cents = Number(ride.coupon_discount_cents || 0);
  out.subscription_discount_cents = Number(ride.subscription_discount_cents || 0);
  out.payable_cents_preview = Math.max(0, split.grossCents
    - Number(ride.loyalty_discount_cents || 0) - out.coupon_discount_cents
    - out.subscription_discount_cents);
  // PIN يظهر للراكب صاحب الرحلة فقط، أبدًا للسواق.
  if (viewerId && viewerId === ride.rider_id && ['requested','accepted','arrived'].includes(ride.status)) {
    out.ride_pin = ridePin(ride);
  }
  // رقم الموبايل ما يظهرش للطرف التاني قبل بدء المشوار عشان ما يتفقوش
  // بره المنصة ويهربوا من العمولة؛ التواصل قبل البدء من الشات والمكالمة جوه المنصة.
  const phoneVisible = ['started', 'completed'].includes(ride.status);
  if (ride.driver_id) {
    out.driver = await one(
      `SELECT id, full_name, phone, vehicle_model, vehicle_color, plate_number,
              avatar_data_url, city, driver_verification_status,
              (driver_verification_status = 'verified') AS driver_verified
       FROM users WHERE id = $1`,
      [ride.driver_id], client,
    );
    if (out.driver) {
      if (!phoneVisible && viewerId !== ride.driver_id) out.driver.phone = null;
      const agg = await one(
        `SELECT COUNT(rating)::int AS ratings_count, AVG(rating) AS rating_avg
         FROM rides WHERE driver_id = $1 AND rating IS NOT NULL`,
        [ride.driver_id], client,
      );
      out.driver.ratings_count = Number(agg?.ratings_count || 0);
      out.driver.rating = agg?.rating_avg == null ? null : Math.round(Number(agg.rating_avg) * 100) / 100;
    }
  } else out.driver = null;
  if (viewerId && (viewerId === ride.driver_id || viewerId === ride.rider_id)) {
    out.rider = await one(
      'SELECT id, full_name, phone FROM users WHERE id = $1',
      [ride.rider_id], client,
    );
    if (out.rider && !phoneVisible && viewerId !== ride.rider_id) out.rider.phone = null;
  }
  return out;
}

async function ridesWithParties(rides, viewerId = null) {
  return Promise.all(rides.map((ride) => rideWithParties(ride, undefined, viewerId)));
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

// لا طلب ولا قبول قبل اكتمال بيانات الطرفين المطلوبة (راكب وسائق).
async function otherPartyProfileError(userId, who, client) {
  const user = await one('SELECT * FROM users WHERE id = $1', [userId], client);
  if (!user) return 'الحساب مش موجود';
  return incompleteProfileError(user, {
    who,
    asDriver: who === 'driver',
    asRider: who === 'rider' || who === 'sender',
  });
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'لازم تسجل دخولك الأول' });
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
    if (payload.type === 'sse' || payload.type === 'refresh') throw new Error('wrong token type');
  } catch {
    return res.status(401).json({ error: 'التوكن غير صالح أو منتهي' });
  }
  try {
    const user = await one('SELECT * FROM users WHERE id = $1', [payload.id]);
    if (!user) return res.status(401).json({ error: 'المستخدم مش موجود' });
    if (!(await sessionService.verifyAccessSession(payload))) {
      return res.status(401).json({ error: 'الجلسة اتلغت، سجل دخولك تاني' });
    }
    // قفل تأخير الدفع يمنع المنصة كلها من السيرفر نفسه، مش الواجهة بس:
    // المسموح فقط معرفة حالة الحساب والتواصل مع الإدارة، والخروج من
    // مساره المستقل. لا مشاوير ولا كارت عمولة ولا إشعارات ولا أي قسم تاني.
    const accountLock = await getAccountLock(one, user);
    if (accountLock) {
      const pathOnly = String(req.originalUrl || req.url || '').split('?')[0];
      if (!accountLockAllows(req.method, pathOnly)) {
        return res.status(403).json({
          error: accountLock.message,
          account_locked: true,
          commission_closed: accountLock.status === 'closed',
          account_lock: accountLock,
        });
      }
      req.user = { id: user.id, role: user.role };
      req.dbUser = user;
      req.sessionId = payload.sid || null;
      req.tokenExp = payload.exp || null;
      return next();
    }
    if (user.cancellation_permanent_banned_at) {
      return res.status(403).json({
        error: 'حسابك محظور نهائيًا بعد 6 إنذارات إلغاء، واتحظرت لوحة سيارتك وبياناتك من المنصة',
      });
    }
    if (user.is_active === false) return res.status(403).json({ error: 'الحساب متوقف، تواصل مع الإدارة' });
    if (!verificationState(user).verified) {
      return res.status(403).json({ error: 'لازم تأكد الموبايل والإيميل الأول', needs_verification: true, phone: user.phone, email: user.email, verification: verificationState(user) });
    }
    req.user = { id: user.id, role: user.role };
    req.dbUser = user;
    req.sessionId = payload.sid || null;
    req.tokenExp = payload.exp || null;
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
    user = await one('SELECT id, role, is_driver, is_active, verified, phone_verified, email_verified FROM users WHERE id = $1', [payload.id]);
  } catch (err) { return next(err); }
  if (!user || !verificationState(user).verified) return res.status(403).json({ error: 'الحساب غير متاح' });
  const accountLock = await getAccountLock(one, user).catch(() => null);
  if (accountLock || user.is_active === false) {
    return res.status(403).json({
      error: accountLock?.message || 'الحساب غير متاح',
      account_locked: Boolean(accountLock), account_lock: accountLock,
    });
  }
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
// واتساب عبر OTP.com بوجود OTP_COM_API_KEY. الإيميل عبر Resend ثم Brevo
// باسم Sikka Safe Speed، ويُحفظ الكود المحلي hashed فقط. أكواد تأكيد
// التسجيل منفصلة عن أكواد استعادة كلمة المرور بـ purpose في قاعدة البيانات.
const otpService = createOtpService({ query, one, onServiceEvent: recordService });

app.use('/api/auth', createAuthRouter({ query, one, tx, otpService, signToken, issueAuth, renewAuth: sessionService.renewAuth, refreshAuth: sessionService.refreshAuth, logoutAuth: sessionService.logoutAuth, publicUser, requireAuth }));
app.use('/api', createAccountRouter({ query, one, many, tx, requireAuth, requireAdmin, publicUser, signToken, issueAuth, notifier }));
app.use('/api', createMoneyRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier, commissionPercent: COMMISSION_PERCENT }));
app.use('/api', createCommissionRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier, sendAccountEmail: otpService.sendAccountEmail }));
app.use('/api', createTrustRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier }));
app.use('/api', createProfileRouter({ query, one, many, tx, requireAuth, requireAdmin, publicUser, signToken, issueAuth, otpService, notifier }));
const promoHelpers = createPromoHelpers({ query, one, many, tx, commissionPercent: COMMISSION_PERCENT });
app.use('/api', createPromosRouter({
  query, one, many, tx, requireAuth, requireAdmin, commissionPercent: COMMISSION_PERCENT,
}));
app.use('/api', createCommsRouter({
  query, one, many, tx, requireAuth, requireAdmin, notifier, emitToUser, pushService,
}));
app.use('/api', createGrowthRouter({
  query, one, many, tx, requireAuth, requireAdmin, notifier,
  commissionPercent: COMMISSION_PERCENT, secret: JWT_SECRET,
}));
app.use('/api', createExpansionRouter({
  query, one, many, tx, requireAuth, requireAdmin, notifier,
  commissionPercent: COMMISSION_PERCENT,
}));

// ---------- البحث عن الأماكن والطريق ----------
const geoCache = new Map();
function validCoords(point) {
  return point && Number.isFinite(point.lat) && Number.isFinite(point.lng) &&
    point.lat >= -90 && point.lat <= 90 && point.lng >= -180 && point.lng <= 180;
}
// سكة شغالة داخل مصر بس: بحث الأماكن مقيد بحدود مصر
const EGYPT_BOUNDS = { south: 21.99, west: 24.70, north: 31.67, east: 36.90 };
function inEgypt(point) {
  return validCoords(point) && point.lat >= EGYPT_BOUNDS.south && point.lat <= EGYPT_BOUNDS.north &&
    point.lng >= EGYPT_BOUNDS.west && point.lng <= EGYPT_BOUNDS.east;
}
const fareForKm = rules.fareForKm;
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


// اسم المكان الحقيقي لنقطة على الخريطة (شارع/حي/مدينة) بدل الوصف العام.
app.get('/api/geo/reverse', requireAuth, async (req, res) => {
  const point = { lat: Number(req.query.lat), lng: Number(req.query.lng) };
  if (!inEgypt(point)) return res.status(400).json({ error: 'النقطة دي بره مصر' });
  const label = await reverseGeocoder.reverse(point);
  return res.json({ label: label || coordinateLabel(point), lat: point.lat, lng: point.lng });
});

app.get('/api/geo/search', requireAuth, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 3 || q.length > 120) return res.status(400).json({ error: 'اكتب 3 حروف على الأقل للبحث' });
  const cacheKey = q.toLocaleLowerCase('ar-EG');
  const cached = geoCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return res.json({ places: cached.places, cached: true });
  const params = new URLSearchParams({
    q, format: 'jsonv2', limit: '6', countrycodes: 'eg', 'accept-language': 'ar',
    // viewbox بحدود مصر + bounded=1 يعني النتائج جوه مصر بس مهما كان البحث
    viewbox: `${EGYPT_BOUNDS.west},${EGYPT_BOUNDS.north},${EGYPT_BOUNDS.east},${EGYPT_BOUNDS.south}`,
    bounded: '1',
  });
  try {
    const rows = await fetchJson(`${NOMINATIM_BASE_URL}/search?${params}`);
    const places = (Array.isArray(rows) ? rows : []).map((row) => ({
      label: String(row.display_name || row.name || '').slice(0, 220),
      lat: Number(row.lat), lng: Number(row.lon), type: row.type || null,
    })).filter((place) => place.label && inEgypt(place));
    geoCache.set(cacheKey, { at: Date.now(), places });
    res.json({ places });
  } catch {
    res.status(502).json({ error: 'خدمة البحث عن الأماكن مش متاحة دلوقتي، حدد الوجهة من الخريطة' });
  }
});

app.post('/api/geo/route', requireAuth, async (req, res) => {
  const { pickup, dest } = req.body || {};
  const walking = req.body?.profile === 'foot';
  if (!validCoords(pickup) || !validCoords(dest)) return res.status(400).json({ error: 'إحداثيات الطريق مش صحيحة' });
  const stops = walking ? [] : rules.normalizeStops(req.body?.stops, validCoords);
  if (!stops) return res.status(400).json({ error: 'المحطات مش صحيحة (حد أقصى 3)' });
  const points = [pickup, ...stops, dest];
  let straightKm = 0;
  for (let i = 1; i < points.length; i += 1) {
    straightKm += distanceKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  try {
    const coords = points.map((pt) => `${pt.lng},${pt.lat}`).join(';');
    const base = walking ? OSRM_FOOT_BASE_URL : OSRM_BASE_URL;
    const data = await fetchJson(`${base}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`);
    const route = data.routes && data.routes[0];
    if (!route || !Number.isFinite(route.distance) || !Number.isFinite(route.duration)) throw new Error('no route');
    const km = route.distance / 1000;
    const durationMin = route.duration / 60;
    const geometry = (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]).filter(([lat, lng]) => validCoords({ lat, lng }));
    return res.json({
      source: walking ? 'osrm-foot' : 'osrm', distance_km: km, duration_min: durationMin,
      geometry, stops,
    });
  } catch {
    const durationMin = walking
      ? Math.max(1, (straightKm / 5) * 60)
      : Math.max(3, (straightKm / 30) * 60);
    return res.json({
      source: 'fallback', distance_km: straightKm, duration_min: durationMin,
      geometry: points.map((pt) => [pt.lat, pt.lng]), stops,
    });
  }
});

// ---------- المحفظة الداخلية التجريبية ----------
app.get('/api/wallet', requireAuth, async (req, res) => {
  const [user, transactions] = await Promise.all([
    one('SELECT wallet_balance_cents FROM users WHERE id = $1', [req.user.id]),
    many(
      `SELECT wt.id, wt.ride_id, wt.type, wt.amount_cents, wt.balance_after_cents,
              wt.description, wt.created_at,
              r.pickup_label, r.dest_label, r.status AS ride_status,
              r.payment_status, r.commission_cents, r.driver_earning_cents,
              CASE WHEN wt.type IN ('ride_debit', 'family_debit') THEN driver.full_name
                   WHEN wt.type = 'ride_credit' THEN rider.full_name END AS counterparty_name
       FROM wallet_transactions wt
       LEFT JOIN rides r ON r.id = wt.ride_id
       LEFT JOIN users driver ON driver.id = r.driver_id
       LEFT JOIN users rider ON rider.id = r.rider_id
       WHERE wt.user_id = $1 ORDER BY wt.id DESC LIMIT 50`,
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
      COUNT(*) FILTER (WHERE is_driver = TRUE)::int AS driver_enabled,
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
  const extras = await one(
    `SELECT
       (SELECT COUNT(*)::int FROM withdrawal_requests WHERE status = 'pending') AS pending_withdrawals,
       (SELECT COUNT(*)::int FROM driver_verifications WHERE status = 'pending') AS pending_verifications,
       (SELECT COUNT(*)::int FROM safety_alerts WHERE status = 'open') AS open_safety_alerts,
       (SELECT COUNT(*)::int FROM users WHERE driver_verification_status = 'verified') AS verified_drivers`,
  );
  return res.json({ users, rides_by_status: ridesByStatus, money, extras, commission_percent: COMMISSION_PERCENT });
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
  return res.json({ rides: await enrichRidesAddresses(rows) });
});

// الرحلات المكتملة خلال آخر 7 أيام لصفحة الأدمن والطباعة الحرارية.
app.get('/api/admin/rides/completed', requireAuth, requireAdmin, async (req, res) => {
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
  const rows = await many(
    `SELECT r.*, rider.full_name AS rider_name, rider.phone AS rider_phone,
            driver.full_name AS driver_name, driver.phone AS driver_phone,
            driver.vehicle_model, driver.vehicle_color, driver.plate_number
     FROM rides r
     JOIN users rider ON rider.id = r.rider_id
     LEFT JOIN users driver ON driver.id = r.driver_id
     WHERE r.status = 'completed'
       AND COALESCE(r.completed_at, r.created_at) >= NOW() - ($1::int * INTERVAL '1 day')
     ORDER BY COALESCE(r.completed_at, r.created_at) DESC, r.id DESC
     LIMIT 500`,
    [days],
  );
  return res.json({ rides: await enrichRidesAddresses(rows), days });
});


// تتبع السائقين في حساب الإدارة: كل مشوار جاري بعد القبول، ومكان
// السائق الحالي وبُعده الدقيق عن العميل وحداثة/دقة GPS، حتى لو
// السائق ما ضغطش «وصلت». الوصول الجغرافي 20 متر أو أقل، والتحذير
// الخاص نطاق 10–20 متر.
app.get('/api/admin/driver-tracking', requireAuth, requireAdmin, async (req, res) => {
  const rows = await many(
    `SELECT r.*, rider.full_name AS rider_name, rider.phone AS rider_phone,
            driver.full_name AS driver_name, driver.phone AS driver_phone,
            driver.vehicle_model, driver.vehicle_color, driver.plate_number,
            COALESCE(driver.cancellation_warning_count, 0) AS cancellation_warning_count,
            (driver.driving_license_photo_data_url IS NOT NULL) AS has_driving_license_photo,
            loc.lat AS tracking_lat, loc.lng AS tracking_lng,
            loc.accuracy_m AS tracking_accuracy_m,
            loc.recorded_at AS tracking_recorded_at,
            loc.updated_at AS tracking_updated_at,
            loc.rejected_count AS tracking_rejected_count,
            loc.last_rejected_reason AS tracking_last_rejected_reason
       FROM rides r
       JOIN users rider ON rider.id = r.rider_id
       JOIN users driver ON driver.id = r.driver_id
       LEFT JOIN ride_locations loc ON loc.ride_id = r.id
      WHERE r.status IN ('accepted', 'arrived', 'started')
      ORDER BY CASE r.status WHEN 'arrived' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END,
               COALESCE(loc.recorded_at, r.accepted_at, r.created_at) DESC, r.id DESC
      LIMIT 300`,
  );
  const rides = (await enrichRidesAddresses(rows)).map((ride) => {
    const lat = ride.tracking_lat ?? ride.driver_lat;
    const lng = ride.tracking_lng ?? ride.driver_lng;
    const distanceKm = lat == null || lng == null ? null
      : haversineKm(lat, lng, ride.pickup_lat, ride.pickup_lng);
    const distanceM = distanceKm === null ? null : Math.round(distanceKm * 1000);
    const recordedAt = ride.tracking_recorded_at || ride.tracking_updated_at || ride.location_at;
    const ageSeconds = recordedAt
      ? Math.max(0, Math.round((Date.now() - new Date(recordedAt).getTime()) / 1000))
      : null;
    const geofence = pickupGeofence(distanceM, ride.tracking_accuracy_m);
    return {
      ...ride,
      tracking_lat: lat == null ? null : Number(lat),
      tracking_lng: lng == null ? null : Number(lng),
      distance_to_pickup_m: distanceM,
      tracking_age_seconds: ageSeconds,
      tracking_stale: ageSeconds === null || ageSeconds > 60,
      geofence_band: ride.driver_geofence_band || geofence?.band || null,
      geofence_warning: Boolean(geofence?.warning
        || ride.driver_geofence_band === 'warning_10_20'),
      arrived_by_tracking: Boolean(ride.driver_geofence_arrived_at),
      cancellation_warning_limit: MAX_CANCELLATION_WARNINGS,
    };
  });
  return res.json({ rides, generated_at: new Date().toISOString() });
});

// المشاوير الملغية بعد قبول الكابتن لمراجعة الإدارة ومنع التحايل على العمولة.
app.get('/api/admin/rides/cancelled', requireAuth, requireAdmin, async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  const review = ['pending', 'commission_charged', 'waived', 'none'].includes(req.query.review)
    ? req.query.review : null;
  const rows = await many(
    `SELECT r.*, rider.full_name AS rider_name, rider.phone AS rider_phone,
            driver.full_name AS driver_name, driver.phone AS driver_phone,
            driver.vehicle_model, driver.vehicle_color, driver.plate_number,
            COALESCE(driver.cancellation_warning_count, 0) AS cancellation_warning_count,
            (driver.driving_license_photo_data_url IS NOT NULL) AS has_driving_license_photo,
            canceller.full_name AS cancelled_by_name,
            requester.full_name AS cancel_requested_by_name,
            due_user.full_name AS cancel_due_user_name
     FROM rides r
     JOIN users rider ON rider.id = r.rider_id
     LEFT JOIN users driver ON driver.id = r.driver_id
     LEFT JOIN users canceller ON canceller.id = r.cancelled_by
     LEFT JOIN users requester ON requester.id = r.cancel_requested_by
     LEFT JOIN users due_user ON due_user.id = r.cancel_due_user_id
     WHERE r.status = 'cancelled' AND r.driver_id IS NOT NULL
       AND r.cancel_status IN ('accepted', 'arrived')
       AND COALESCE(r.cancelled_at, r.created_at) >= NOW() - ($1::int * INTERVAL '1 day')
       AND ($2::text IS NULL OR r.cancel_review_status = $2)
     ORDER BY (r.cancel_review_status = 'pending') DESC,
              r.cancel_suspicion_score DESC,
              COALESCE(r.cancelled_at, r.created_at) DESC, r.id DESC
     LIMIT 500`,
    [days, review],
  );
  return res.json({ rides: await enrichRidesAddresses(rows), days });
});

// قرار الإدارة في طلب إلغاء بعد تأكيد المشوار: سبب مقنع = إعفاء
// ورسالة «معفي» لصاحب الطلب؛ سبب مش مقنع = قيمة مستحقة على صاحب
// الطلب ورسالة بالمبلغ. لو ثبت المشوار بره المنصة، القيمة والإنذار
// على السائق. إنذارات الإلغاء 6 مستقلة عن إنذارات تأخير العمولة 3.
app.patch('/api/admin/rides/:id/cancel-review', requireAuth, requireAdmin, async (req, res) => {
  const rideId = validId(req.params.id);
  const action = req.body?.action;
  if (!rideId || !['charge_commission', 'waive'].includes(action)) {
    return res.status(400).json({ error: 'اختار: السبب مقنع وإعفاء، أو السبب مش مقنع وقيمة مستحقة' });
  }
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : null;
  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.status !== 'cancelled' || !ride.driver_id
      || !['accepted', 'arrived'].includes(ride.cancel_status)) {
      return { status: 409, error: 'المشوار ده مش ملغي بعد قبول الكابتن' };
    }
    const fare = ride.final_price ?? ride.price;
    const amountCents = action === 'charge_commission'
      ? (ride.commission_offer_applied
        ? 0 : rules.commissionSplit(fare, COMMISSION_PERCENT).commissionCents)
      : 0;
    const requesterId = ride.cancel_requested_by || ride.cancelled_by;
    const rodeAnyway = ride.cancel_other_response === 'rode_anyway';
    const dueUserId = action === 'charge_commission'
      ? (rodeAnyway ? ride.driver_id : requesterId) : null;
    const driverDue = action === 'charge_commission' && dueUserId === ride.driver_id;
    const updated = await one(
      `UPDATE rides SET cancel_review_status = $2,
              cancel_commission_cents = $3,
              cancel_request_status = $4,
              cancel_due_user_id = $5,
              cancel_due_cents = $6,
              cancel_reviewed_by = $7, cancel_reviewed_at = NOW(),
              cancel_review_note = $8
       WHERE id = $1 RETURNING *`,
      [ride.id,
        action === 'charge_commission' ? 'commission_charged' : 'waived',
        driverDue ? amountCents : 0,
        action === 'charge_commission' ? 'due' : 'exempt',
        dueUserId, amountCents, req.user.id, note],
      client,
    );
    let warning = null;
    if (driverDue) {
      warning = await recordDriverCancellationWarning({
        query, one, client, ride: updated, createdBy: req.user.id,
        reason: rodeAnyway ? 'rode_anyway_off_platform' : 'admin_rejected_cancellation',
      });
    } else {
      warning = await removeDriverCancellationWarning({
        query, one, client, ride: updated,
      });
    }
    return {
      ride: updated, action, amountCents, requesterId, dueUserId, warning,
    };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  const amount = (result.amountCents / 100).toFixed(2);
  if (result.action === 'waive') {
    await notifier.notifyUser(result.requesterId, {
      type: 'ride_cancel_exempt',
      message: `✅ الإدارة راجعت سبب إلغاء مشوار #${result.ride.id} ولقيته مقنع، وإنت معفي من أي قيمة مستحقة عن الإلغاء ده.`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_exempt:${Date.now()}`,
      extra: { cancel_request_status: 'exempt' },
    });
    if (result.ride.driver_id !== result.requesterId) {
      await notifier.notifyUser(result.ride.driver_id, {
        type: 'ride_cancel_exempt',
        message: `الإدارة راجعت إلغاء مشوار #${result.ride.id} وأعفت صاحب طلب الإلغاء، ومفيش عمولة إلغاء عليك في المشوار ده.`,
        rideId: result.ride.id,
        dedupeKey: `ride:${result.ride.id}:cancel_exempt_driver:${Date.now()}`,
        extra: { cancel_request_status: 'exempt' },
      });
    }
  } else {
    await notifier.notifyUser(result.dueUserId, {
      type: result.dueUserId === result.ride.driver_id
        ? 'ride_cancel_warning' : 'ride_cancel_due',
      message: result.dueUserId === result.ride.driver_id
        ? `⚠️ الإدارة راجعت سبب إلغاء مشوار #${result.ride.id} ولقيته مش مقنع. عليك قيمة مستحقة ${amount} جنيه هتظهر في مستحقاتك، واتحسب لك إنذار إلغاء ${result.warning?.count || 0} من ${MAX_CANCELLATION_WARNINGS}. بعد الإنذار السادس هيحصل حرمان نهائي للوحة والبيانات.`
        : `الإدارة راجعت سبب إلغاء مشوار #${result.ride.id} ولقيته مش مقنع. عليك قيمة مستحقة ${amount} جنيه عن الإلغاء ده، تواصل مع الإدارة لتسويتها.`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_due:${result.dueUserId}:${Date.now()}`,
      extra: {
        cancel_request_status: 'due', cancel_due_cents: result.amountCents,
        cancellation_warning_count: result.warning?.count || 0,
      },
    });
    if (result.requesterId !== result.dueUserId) {
      await notifier.notifyUser(result.requesterId, {
        type: 'ride_cancel_due',
        message: `الإدارة راجعت إلغاء مشوار #${result.ride.id} وفرضت القيمة المستحقة على السائق بعد ثبوت المشوار بره المنصة.`,
        rideId: result.ride.id,
        dedupeKey: `ride:${result.ride.id}:cancel_due_requester:${Date.now()}`,
        extra: { cancel_request_status: 'due' },
      });
    }
    if (result.warning?.permanent) {
      await notifier.notifyUser(result.ride.driver_id, {
        type: 'cancellation_permanent_ban',
        message: '⛔ خلصت 6 إنذارات إلغاء، فحصل حرمان نهائي لحسابك ولوحة سيارتك وبياناتك من منصة Sikka.',
        rideId: result.ride.id,
        dedupeKey: `driver:${result.ride.driver_id}:cancellation_permanent_ban`,
        extra: { cancellation_warning_count: MAX_CANCELLATION_WARNINGS },
      });
      const admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE")
        .catch(() => []);
      await Promise.all(admins.map((a) => notifier.notifyUser(a.id, {
        type: 'cancellation_permanent_ban',
        message: `السائق في مشوار #${result.ride.id} خلص 6 إنذارات إلغاء واتحظر نهائيًا هو ولوحته وبياناته.`,
        rideId: result.ride.id,
        dedupeKey: `ride:${result.ride.id}:cancellation_permanent_ban:admin:${a.id}`,
        extra: { cancellation_warning_count: MAX_CANCELLATION_WARNINGS },
      })));
    }
  }
  return res.json({
    ride: result.ride,
    cancellation_warning: result.warning,
    cancel_due_cents: result.amountCents,
    cancel_due_user_id: result.dueUserId,
  });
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

// طلب مشوار (للركاب): سعر عميل اختياري، مجدولة، محطات، اختيارات،
// سواق مفضل، استبدال نقاط، ودفع عائلي. السعر يثبت نهائيًا عند القبول.
app.post('/api/rides', requireAuth, async (req, res) => {
  if (req.user.role !== 'rider') {
    return res.status(403).json({ error: 'الطلب ده للركاب بس' });
  }
  const riderIncomplete = incompleteProfileError(req.dbUser, { asRider: true });
  if (riderIncomplete) {
    return res.status(403).json({ error: riderIncomplete, profile_incomplete: true });
  }
  const { pickup, dest } = req.body || {};
  if (!validCoords(pickup) || !validCoords(dest)) {
    return res.status(400).json({ error: 'إحداثيات الرحلة مش صحيحة' });
  }
  const stops = rules.normalizeStops(req.body.stops, validCoords);
  if (!stops) return res.status(400).json({ error: 'المحطات مش صحيحة (حد أقصى 3 محطات بإحداثيات صحيحة)' });
  const preferences = rules.normalizePreferences(req.body.preferences);
  if (!preferences) return res.status(400).json({ error: 'اختيارات الرحلة مش صحيحة' });

  let scheduledFor = null;
  if (req.body.scheduled_for) {
    const when = new Date(req.body.scheduled_for);
    if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 10 * 60 * 1000) {
      return res.status(400).json({ error: 'موعد الرحلة المجدولة لازم يكون بعد 10 دقائق على الأقل' });
    }
    if (when.getTime() > Date.now() + 30 * 24 * 3600 * 1000) {
      return res.status(400).json({ error: 'الحجز المجدول متاح لحد 30 يوم قدام بس' });
    }
    scheduledFor = when;
  }

  const familyPayerId = req.body.family_payer_id ? validId(req.body.family_payer_id) : null;
  if (req.body.family_payer_id && !familyPayerId) return res.status(400).json({ error: 'حساب العائلة مش صحيح' });
  const companyId = req.body.company_id ? validId(req.body.company_id) : null;
  if (req.body.company_id && !companyId) return res.status(400).json({ error: 'حساب الشركة مش صحيح' });
  if (familyPayerId && companyId) return res.status(400).json({ error: 'اختار دافع واحد: العائلة أو الشركة' });
  const paymentMethod = (familyPayerId || companyId) ? 'wallet' : (req.body.payment_method || 'cash');
  if (!['cash', 'wallet'].includes(paymentMethod)) return res.status(400).json({ error: 'طريقة الدفع مش صحيحة' });
  const cleanLabel = (value, fallback) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string') return null;
    return value.trim().slice(0, 220) || fallback;
  };
  const rawPickupLabel = cleanLabel(req.body.pickup_label, '');
  const rawDestLabel = cleanLabel(req.body.dest_label, '');
  if (rawPickupLabel === null || rawDestLabel === null) {
    return res.status(400).json({ error: 'أسماء الأماكن مش صحيحة' });
  }
  // السيرفر هو المرجع: أي وصف عام («موقعي الحالي»/«وجهة محددة من
  // الخريطة») يتحول لعنوان حقيقي قبل الحفظ، فالرحلة ما تتسجلش أبدًا
  // من غير ما نعرف العميل كان فين ورايح فين.
  const [pickupLabel, destLabel] = await Promise.all([
    reverseGeocoder.resolveLabel(rawPickupLabel, pickup),
    reverseGeocoder.resolveLabel(rawDestLabel, dest),
  ]);
  await Promise.all(stops.map(async (stop) => {
    stop.label = await reverseGeocoder.resolveLabel(stop.label, stop);
  }));

  const points = [pickup, ...stops, dest];
  let straightKm = 0;
  for (let i = 1; i < points.length; i += 1) {
    straightKm += distanceKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  let routeKm = Number(req.body.route_distance_km);
  let routeDuration = Number(req.body.route_duration_min);
  if (!Number.isFinite(routeKm) || routeKm <= 0 || routeKm > 500 || routeKm > straightKm * 3 + 10) routeKm = straightKm;
  if (!Number.isFinite(routeDuration) || routeDuration <= 0 || routeDuration > 24 * 60) {
    routeDuration = Math.max(3, (routeKm / 30) * 60);
  }
  const fareCheck = rules.validRiderFare(req.body.rider_fare);
  const suggested = fareCheck.fare;
  if (fareCheck.error) return res.status(400).json({ error: fareCheck.error });
  const price = fareCheck.fare;

  const rideType = ['city', 'intercity'].includes(req.body.ride_type) ? req.body.ride_type : 'city';
  const preferredDriverId = req.body.preferred_driver_id ? validId(req.body.preferred_driver_id) : null;
  if (req.body.preferred_driver_id && !preferredDriverId) return res.status(400).json({ error: 'السواق المفضل مش صحيح' });

  let result;
  try {
  result = await tx(async (client) => {
    const me = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [req.user.id], client);
    const redeem = rules.loyaltyRedemption(
      req.body.loyalty_points_to_redeem, Number(me.loyalty_points || 0), price,
    );
    if (redeem.error) return { status: 400, error: redeem.error };
    // خصم اشتراك شهري (طالب/موظف/راكب) ممول من المنصة، يطبق تلقائيًا
    // ما لم يرفضه العميل، ويُحجز دون استهلاك حتى إكمال الرحلة.
    let subscription = { subscription_id: null, discount_cents: 0, priority: false };
    if (req.body.use_subscription !== false) {
      subscription = await growthHelpers.subscriptionBenefit({
        userId: req.user.id, fareCents: price * 100, client,
      });
      if (subscription.ok === false) return { status: subscription.status || 400, error: subscription.error };
      subscription.discount_cents = Math.max(0, Math.min(
        Number(subscription.discount_cents || 0), price * 100 - redeem.discountCents,
      ));
      if (!subscription.discount_cents && !subscription.priority) subscription.subscription_id = null;
    }
    let couponPreview = null;
    if (req.body.coupon_code) {
      try {
        couponPreview = await promoHelpers.previewCoupon({
          userId: req.user.id, code: req.body.coupon_code,
          fareCents: price * 100, otherDiscountCents: redeem.discountCents + subscription.discount_cents, client,
        });
      } catch (err) {
        if (err instanceof PromoError) return { status: err.status, error: err.message };
        throw err;
      }
    }
    const couponDiscountCents = couponPreview ? couponPreview.discount_cents : 0;
    const netCents = Math.max(0, price * 100 - redeem.discountCents - couponDiscountCents - subscription.discount_cents);

    let payer = null;
    if (companyId) {
      if (netCents > 0) {
        const companyCheck = await growthHelpers.validateCompanyPayer({
          companyId, userId: req.user.id, netCents, client,
        });
        if (!companyCheck.ok) return { status: companyCheck.status || 402, error: companyCheck.error };
      } else {
        const companyCheck = await growthHelpers.validateCompanyPayer({
          companyId, userId: req.user.id, netCents: 1, client,
        });
        if (!companyCheck.ok && companyCheck.status !== 402) {
          return { status: companyCheck.status || 403, error: companyCheck.error };
        }
      }
    } else if (familyPayerId) {
      const link = await one(
        `SELECT * FROM family_members
         WHERE owner_id = $1 AND member_id = $2 AND status = 'accepted'`,
        [familyPayerId, req.user.id], client,
      );
      if (!link) return { status: 403, error: 'حساب العائلة ده مش موافق يدفع لرحلاتك' };
      payer = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [familyPayerId], client);
      if (!payer || payer.is_active === false) return { status: 409, error: 'حساب العائلة مش متاح' };
      if (Number(payer.wallet_balance_cents) < netCents) {
        return { status: 402, error: 'رصيد محفظة حساب العائلة مش كفاية' };
      }
      if (link.monthly_limit_cents != null) {
        const spent = await one(
          `SELECT COALESCE(SUM(amount_cents),0)::bigint AS total FROM (
             SELECT -amount_cents AS amount_cents FROM wallet_transactions
             WHERE user_id = $1 AND type = 'family_debit'
               AND created_at >= date_trunc('month', NOW())
           ) s`,
          [familyPayerId], client,
        );
        if (Number(spent.total) + netCents > Number(link.monthly_limit_cents)) {
          return { status: 402, error: 'الرحلة هتعدي الحد الشهري اللي حدده حساب العائلة' };
        }
      }
    } else if (paymentMethod === 'wallet' && Number(me.wallet_balance_cents || 0) < netCents) {
      return { status: 402, error: 'رصيد المحفظة مش كفاية للسعر، اختار كاش أو اشحن المحفظة' };
    }

    if (preferredDriverId) {
      const fav = await one(
        'SELECT id FROM favorite_drivers WHERE rider_id = $1 AND driver_id = $2',
        [req.user.id, preferredDriverId], client,
      );
      if (!fav) return { status: 400, error: 'السواق ده مش في مفضلتك' };
    }

    const inserted = await one(
      `INSERT INTO rides
         (rider_id, pickup_lat, pickup_lng, dest_lat, dest_lng, distance_km, price,
          suggested_price, rider_fare, pickup_label, dest_label, route_distance_km,
          route_duration_min, payment_method, scheduled_for, stops, preferences,
          loyalty_points_redeemed, loyalty_discount_cents, payer_id,
          preferred_driver_id, preferred_until, ride_type, company_id,
          subscription_reserved_id, subscription_discount_cents, subscription_priority)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,
               $18,$19,$20,$21, CASE WHEN $21::int IS NULL THEN NULL ELSE NOW() + INTERVAL '2 minutes' END, $22,
               $23,$24,$25,$26)
       RETURNING *`,
      [req.user.id, pickup.lat, pickup.lng, dest.lat, dest.lng, routeKm, price,
        suggested, price, pickupLabel, destLabel, routeKm, routeDuration, paymentMethod,
        scheduledFor, JSON.stringify(stops), JSON.stringify(preferences),
        redeem.points, redeem.discountCents, familyPayerId, preferredDriverId, rideType,
        companyId, subscription.subscription_id, subscription.discount_cents,
        subscription.priority === true],
      client,
    );
    if (couponPreview) {
      // reserve داخل نفس الـTransaction: أي فشل يلغي إنشاء الرحلة كله.
      await promoHelpers.reserveCoupon({
        userId: req.user.id, rideId: inserted.id, code: req.body.coupon_code,
        fareCents: price * 100,
        otherDiscountCents: redeem.discountCents + subscription.discount_cents, client,
      });
    }
    if (redeem.points > 0) {
      const after = await one(
        `UPDATE users SET loyalty_points = loyalty_points - $1
         WHERE id = $2 AND loyalty_points >= $1 RETURNING loyalty_points`,
        [redeem.points, req.user.id], client,
      );
      if (!after) throw Object.assign(new Error('نقاطك اتغيرت، حدّث الصفحة وحاول تاني'), { status: 409 });
      await query(
        `INSERT INTO loyalty_transactions (user_id, ride_id, type, points, balance_after, description)
         VALUES ($1,$2,'redeem',$3,$4,$5)`,
        [req.user.id, inserted.id, -redeem.points, after.loyalty_points,
          `خصم ${redeem.discountCents / 100} جنيه على رحلة ${inserted.id}`],
        client,
      );
    }
    const freshRide = await one('SELECT * FROM rides WHERE id = $1', [inserted.id], client);
    return { ride: freshRide || inserted };
  });
  } catch (err) {
    if (err instanceof PromoError || err.status) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    throw err;
  }
  if (result.error) return res.status(result.status).json({ error: result.error });

  const ride = await rideWithParties(result.ride, undefined, req.user.id);
  const dueSoon = !scheduledFor || scheduledFor.getTime() <= Date.now() + 60 * 60 * 1000;
  if (scheduledFor) {
    await notifier.notifyUser(req.user.id, {
      type: 'ride_scheduled',
      message: `رحلتك مجدولة ${scheduledFor.toLocaleString('ar-EG')} بسعر ${price} جنيه`,
      rideId: ride.id, dedupeKey: `ride:${ride.id}:scheduled:user:${req.user.id}`,
      extra: { scheduled_for: scheduledFor.toISOString() },
    });
  }
  if (dueSoon && preferredDriverId) {
    await notifier.notifyUser(preferredDriverId, {
      type: 'ride_requested', message: `طلب موجه ليك الأول: ${price} جنيه`,
      rideId: ride.id, dedupeKey: `ride:${ride.id}:preferred:user:${preferredDriverId}`,
      extra: { status: ride.status, price, pickup_label: pickupLabel, dest_label: destLabel },
    });
  } else if (dueSoon) {
    await notifier.notifyDrivers({
      type: 'ride_requested', message: `طلب مشوار جديد: ${price} جنيه`, rideId: ride.id,
      dedupeKeyFor: (driverId) => `ride:${ride.id}:ride_requested:user:${driverId}`,
      extra: { status: ride.status, price, pickup_label: pickupLabel, dest_label: destLabel },
    });
  }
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
            u.vehicle_model, u.vehicle_color, u.plate_number,
            u.driver_verification_status,
            (u.driver_verification_status = 'verified') AS driver_verified,
            (SELECT ROUND(AVG(r2.rating)::numeric, 2) FROM rides r2 WHERE r2.driver_id = u.id AND r2.rating IS NOT NULL) AS driver_rating,
            (SELECT COUNT(r2.rating)::int FROM rides r2 WHERE r2.driver_id = u.id AND r2.rating IS NOT NULL) AS driver_ratings_count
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
    const out = await rideWithParties(ride, undefined, req.user.id);
    out.offers = offersByRide.get(ride.id) || [];
    return out;
  }));
  return res.json({ rides });
});

// الرحلات المتاحة للسواق: المجدولة تظهر قبل موعدها بساعة، والموجهة
// لسواق مفضل تظهر له وحده أول دقيقتين. مع صافي الربح قبل القبول.
app.get('/api/rides/available', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'الصفحة دي للسواقين بس' });
  }
  const confirmationError = driverConfirmationError(req.dbUser);
  if (confirmationError) {
    return res.json({
      rides: [], driver_online: false,
      driver_confirmation_status: driverAdminConfirmationStatus(req.dbUser),
      driver_confirmation_message: confirmationError,
    });
  }
  if (req.dbUser && req.dbUser.driver_online === false) {
    return res.json({ rides: [], driver_online: false });
  }
  // إشعار كسول عند دخول رحلة مجدولة/موجهة نافذة الإتاحة العامة
  const due = await many(
    `SELECT * FROM rides WHERE status = 'requested' AND scheduled_notified_at IS NULL
       AND ((scheduled_for IS NOT NULL AND scheduled_for <= NOW() + INTERVAL '60 minutes')
         OR (preferred_driver_id IS NOT NULL AND preferred_until <= NOW()))
     LIMIT 20`,
  );
  for (const dueRide of due) {
    const marked = await one(
      `UPDATE rides SET scheduled_notified_at = NOW()
       WHERE id = $1 AND scheduled_notified_at IS NULL RETURNING id`,
      [dueRide.id],
    );
    if (marked) {
      await notifier.notifyDrivers({
        type: 'ride_requested',
        message: dueRide.scheduled_for ? `رحلة مجدولة قربت: ${dueRide.price} جنيه` : `طلب مشوار متاح: ${dueRide.price} جنيه`,
        rideId: dueRide.id,
        dedupeKeyFor: (driverId) => `ride:${dueRide.id}:ride_requested:user:${driverId}`,
        extra: { status: 'requested', price: dueRide.price },
      });
    }
  }
  const rows = await many(
    `SELECT r.id, r.rider_id, r.distance_km, r.route_distance_km, r.route_duration_min, r.price,
            r.suggested_price, r.rider_fare, r.final_price, r.payment_method,
            r.pickup_label, r.dest_label, r.pickup_lat, r.pickup_lng, r.dest_lat, r.dest_lng,
            r.scheduled_for, r.stops, r.preferences, r.preferred_driver_id, r.created_at,
            COALESCE(r.subscription_priority, FALSE) AS subscription_priority,
            COALESCE(r.subscription_discount_cents, 0) AS subscription_discount_cents,
            r.company_id,
            o.id AS my_offer_id, o.price AS my_offer_price,
            rider.full_name AS rider_name,
            (SELECT AVG(r2.rider_rating) FROM rides r2 WHERE r2.rider_id = r.rider_id AND r2.rider_rating IS NOT NULL) AS rider_rating,
            (SELECT COUNT(r2.rider_rating)::int FROM rides r2 WHERE r2.rider_id = r.rider_id AND r2.rider_rating IS NOT NULL) AS rider_ratings_count
     FROM rides r
     JOIN users rider ON rider.id = r.rider_id
     LEFT JOIN ride_offers o
       ON o.ride_id = r.id AND o.driver_id = $1 AND o.status = 'pending'
     WHERE r.status = 'requested'
       AND (r.scheduled_for IS NULL OR r.scheduled_for <= NOW() + INTERVAL '60 minutes')
       AND (r.preferred_driver_id IS NULL OR r.preferred_driver_id = $1 OR r.preferred_until <= NOW())
       AND COALESCE(r.ride_type, 'city') = ANY(
         SELECT jsonb_array_elements_text(COALESCE(
           (SELECT driver_types FROM users WHERE id = $1), '["city","intercity"]'::jsonb)))
     ORDER BY COALESCE(r.subscription_priority, FALSE) DESC, r.id DESC`,
    [req.user.id],
  );
  await enrichRidesAddresses(rows);
  const driverLat = Number(req.query.lat); const driverLng = Number(req.query.lng);
  const rides = rows.map((ride) => {
    const split = rules.commissionSplit(ride.price, COMMISSION_PERCENT);
    return {
      ...ride,
      stops: Array.isArray(ride.stops) ? ride.stops : [],
      preferences: Array.isArray(ride.preferences) ? ride.preferences : [],
      preference_labels: (Array.isArray(ride.preferences) ? ride.preferences : [])
        .map((key) => rules.PREFERENCE_LABELS[key] || key),
      is_scheduled: Boolean(ride.scheduled_for),
      directed_to_me: ride.preferred_driver_id === req.user.id,
      commission_percent: COMMISSION_PERCENT,
      commission_cents: split.commissionCents,
      driver_earning_cents: split.driverEarningCents,
      driver_earning: split.driverEarningCents / 100,
      pickup_distance_km: validCoords({ lat: driverLat, lng: driverLng })
        ? Math.round(distanceKm(driverLat, driverLng, ride.pickup_lat, ride.pickup_lng) * 10) / 10
        : null,
    };
  });
  return res.json({ rides, commission_percent: COMMISSION_PERCENT });
});

// خريطة أماكن الطلب العالي: تجميع تقريبي (~1 كم) دون عناوين دقيقة.
app.get('/api/driver/demand-heatmap', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') return res.status(403).json({ error: 'الخريطة دي للسواقين بس' });
  const cells = await many(
    `SELECT ROUND(pickup_lat::numeric, 2)::float AS lat,
            ROUND(pickup_lng::numeric, 2)::float AS lng,
            COUNT(*)::int AS count
     FROM rides
     WHERE created_at > NOW() - INTERVAL '2 hours'
       AND status IN ('requested','accepted','arrived')
       AND (scheduled_for IS NULL OR scheduled_for <= NOW() + INTERVAL '60 minutes')
     GROUP BY 1, 2 ORDER BY count DESC LIMIT 50`,
  );
  return res.json({
    cells: cells.map((cell) => ({ ...cell, label: `منطقة طلب تقريبية: ${cell.count} طلب` })),
    note: 'مواقع تقريبية مجمعة لحماية خصوصية العملاء، من غير عناوين دقيقة.',
  });
});

async function paidSplitCents(rideId, client) {
  const row = await one(
    `SELECT COALESCE(SUM(amount_cents),0)::bigint AS total
     FROM fare_split_shares WHERE ride_id = $1 AND status = 'paid'`,
    [rideId], client,
  );
  return Number(row?.total || 0);
}
function netPayableCents(ride, finalPrice, splitPaidCents = 0, couponDiscountCents = null) {
  const coupon = couponDiscountCents == null
    ? Number(ride.coupon_discount_cents || 0) : Number(couponDiscountCents || 0);
  return Math.max(0, finalPrice * 100 - Number(ride.loyalty_discount_cents || 0)
    - coupon - Number(ride.subscription_discount_cents || 0) - splitPaidCents);
}
async function repriceSubscription(ride, finalPrice, client, otherDiscountCents = 0) {
  if (!ride.subscription_reserved_id && !Number(ride.subscription_discount_cents || 0)) {
    return { subscription_id: null, discount_cents: 0, priority: ride.subscription_priority === true };
  }
  const benefit = await growthHelpers.subscriptionBenefit({
    userId: ride.rider_id, fareCents: finalPrice * 100, client,
  });
  if (benefit.ok === false) return benefit;
  const discount = Math.max(0, Math.min(
    Number(benefit.discount_cents || 0),
    finalPrice * 100 - Number(ride.loyalty_discount_cents || 0) - otherDiscountCents,
  ));
  return { ...benefit, discount_cents: discount };
}
async function walletCanCover(ride, finalPrice, client, couponDiscountCents = null, subscriptionDiscountCents = null) {
  if (ride.payment_method !== 'wallet') return true;
  const effectiveRide = subscriptionDiscountCents == null ? ride
    : { ...ride, subscription_discount_cents: subscriptionDiscountCents };
  if (ride.company_id) {
    const needed = netPayableCents(effectiveRide, finalPrice,
      await paidSplitCents(ride.id, client), couponDiscountCents);
    if (needed <= 0) return true;
    const check = await growthHelpers.validateCompanyPayer({
      companyId: ride.company_id, userId: ride.rider_id, netCents: needed, client,
    });
    return check.ok === true;
  }
  const payerId = ride.payer_id || ride.rider_id;
  const payer = await one(
    'SELECT wallet_balance_cents, is_active FROM users WHERE id = $1',
    [payerId], client,
  );
  const needed = netPayableCents(effectiveRide, finalPrice, await paidSplitCents(ride.id, client), couponDiscountCents);
  return Boolean(payer && payer.is_active !== false &&
    Number(payer.wallet_balance_cents) >= needed);
}
function rideAvailabilityError(ride, driverId) {
  if (ride.scheduled_for && new Date(ride.scheduled_for).getTime() > Date.now() + 60 * 60 * 1000) {
    return 'الرحلة مجدولة ولسه ما دخلتش وقت الإتاحة للسواقين';
  }
  if (ride.preferred_driver_id && ride.preferred_driver_id !== driverId
      && ride.preferred_until && new Date(ride.preferred_until).getTime() > Date.now()) {
    return 'الرحلة موجهة لسواق مفضل الأول، هتتاح للكل بعد دقيقتين';
  }
  return null;
}

// بعد إلغاء مشبوه، نفس العميل والكابتن ما يرتبطوش تاني فورًا:
// ده بيقفل حيلة «نلغي ونطلب من جديد/نتقابل بره» لحد ما الإدارة
// تراجع أو يعدي 24 ساعة. الإعفاء من الإدارة يلغي الحظر فورًا.
async function pairRematchError(riderId, driverId, client) {
  try {
    const row = await one(
      `SELECT id FROM rides
        WHERE rider_id = $1 AND driver_id = $2 AND status = 'cancelled'
          AND cancel_status IN ('accepted', 'arrived')
          AND cancel_suspicion_score >= 40
          AND cancel_review_status IN ('pending', 'commission_charged')
          AND cancelled_at >= NOW() - INTERVAL '24 hours'
        ORDER BY cancelled_at DESC LIMIT 1`,
      [riderId, driverId], client,
    );
    return row
      ? 'فيه إلغاء مشبوه بين نفس العميل والكابتن آخر 24 ساعة ولسه تحت مراجعة الإدارة، فمش ممكن ترتبطوا بمشوار جديد دلوقتي'
      : null;
  } catch { return null; }
}

// السواق يقبل رحلة
app.post('/api/rides/:id/accept', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'قبول الرحلات للسواقين بس' });
  }
  const driverIncomplete = incompleteProfileError(req.dbUser, { asDriver: true });
  if (driverIncomplete) {
    return res.status(403).json({ error: driverIncomplete, profile_incomplete: true });
  }
  const driverUnconfirmed = driverConfirmationError(req.dbUser);
  if (driverUnconfirmed) {
    return res.status(403).json({
      error: driverUnconfirmed, driver_unconfirmed: true,
      driver_confirmation_status: driverAdminConfirmationStatus(req.dbUser),
    });
  }
  if (req.dbUser && req.dbUser.driver_online === false) {
    return res.status(409).json({ error: 'انت غير متصل، فعّل استقبال الطلبات من الرئيسية الأول' });
  }
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  let result;
  try {
  result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.status !== 'requested') return { status: 409, error: 'الرحلة دي اتقبلت قبل كده' };
    const riderIncomplete = await otherPartyProfileError(ride.rider_id, 'rider', client);
    if (riderIncomplete) return { status: 403, error: riderIncomplete, profile_incomplete: true };
    const unavailable = rideAvailabilityError(ride, req.user.id);
    if (unavailable) return { status: 409, error: unavailable };
    const rematch = await pairRematchError(ride.rider_id, req.user.id, client);
    if (rematch) return { status: 409, error: rematch };
    const subscription = await repriceSubscription(ride, ride.price, client);
    if (subscription.ok === false) return { status: subscription.status || 400, error: subscription.error };
    let couponDiscount = Number(ride.coupon_discount_cents || 0);
    try {
      const repriced = await promoHelpers.repriceCouponReservation({
        rideId: ride.id, fareCents: ride.price * 100,
        otherDiscountCents: Number(ride.loyalty_discount_cents || 0) + subscription.discount_cents, client,
      });
      couponDiscount = repriced.discount_cents;
    } catch (err) {
      if (err instanceof PromoError && err.code === 'coupon_discount_zero') {
        await promoHelpers.releaseCouponForRide({ rideId: ride.id, reason: 'zero_discount_at_accept', client });
        couponDiscount = 0;
      } else if (err instanceof PromoError) return { status: err.status, error: err.message };
      else throw err;
    }
    if (!(await walletCanCover(ride, ride.price, client, couponDiscount, subscription.discount_cents))) {
      throw Object.assign(new Error('رصيد المحفظة مش كفاية'), { status: 402 });
    }
    const updated = await one(
      `UPDATE rides SET status = 'accepted', driver_id = $1, final_price = price, accepted_at = NOW(),
              price_locked = TRUE, price_locked_at = NOW(),
              subscription_reserved_id = $3, subscription_discount_cents = $4,
              subscription_priority = $5
       WHERE id = $2 AND status = 'requested' RETURNING *`,
      [req.user.id, ride.id, subscription.subscription_id,
        subscription.discount_cents, subscription.priority === true], client,
    );
    if (!updated) return { status: 409, error: 'الرحلة دي اتقبلت قبل كده' };
    await query(
      `UPDATE ride_offers SET status = 'rejected', updated_at = NOW()
       WHERE ride_id = $1 AND status = 'pending'`,
      [ride.id], client,
    );
    return { ride: await rideWithParties(updated, client) };
  });
  } catch (err) {
    if (err instanceof PromoError || err.status) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    throw err;
  }
  if (result.error) return res.status(result.status).json({ error: result.error });
  await emitRide(result.ride, 'ride_accepted', 'السواق قبل الرحلة');
  return res.json({ ride: result.ride });
});

// السواق يبعت أو يحدّث عرض سعر (تفاوض inDrive)
app.post('/api/rides/:id/offers', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') return res.status(403).json({ error: 'عروض السعر للسواقين بس' });
  const driverIncomplete = incompleteProfileError(req.dbUser, { asDriver: true });
  if (driverIncomplete) {
    return res.status(403).json({ error: driverIncomplete, profile_incomplete: true });
  }
  const driverUnconfirmed = driverConfirmationError(req.dbUser);
  if (driverUnconfirmed) {
    return res.status(403).json({
      error: driverUnconfirmed, driver_unconfirmed: true,
      driver_confirmation_status: driverAdminConfirmationStatus(req.dbUser),
    });
  }
  if (req.dbUser && req.dbUser.driver_online === false) {
    return res.status(409).json({ error: 'انت غير متصل، فعّل استقبال الطلبات من الرئيسية الأول' });
  }
  const price = Number(req.body?.price);
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.status !== 'requested') return { status: 409, error: 'الرحلة دي مش متاحة لعروض جديدة' };
    const riderIncomplete = await otherPartyProfileError(ride.rider_id, 'rider', client);
    if (riderIncomplete) return { status: 403, error: riderIncomplete, profile_incomplete: true };
    const unavailable = rideAvailabilityError(ride, req.user.id);
    if (unavailable) return { status: 409, error: unavailable };
    const rematch = await pairRematchError(ride.rider_id, req.user.id, client);
    if (rematch) return { status: 409, error: rematch };
    const base = ride.suggested_price ?? ride.price;
    const min = Math.max(5, Math.floor(base * 0.5));
    const max = Math.max(base * 3, base + 100);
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
  await notifier.notifyUser(result.ride.rider_id, {
    type: 'offer_received', message: `وصلك عرض سعر ${price} جنيه`,
    rideId: result.ride.id,
    dedupeKey: `offer:${result.offer.id}:price:${price}:user:${result.ride.rider_id}`,
    extra: { offer_id: result.offer.id, price },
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
            u.vehicle_model, u.vehicle_color, u.plate_number,
            u.driver_verification_status,
            (u.driver_verification_status = 'verified') AS driver_verified
     FROM ride_offers o JOIN users u ON u.id = o.driver_id
     WHERE o.ride_id = $1 AND o.status = 'pending'
     ORDER BY o.price ASC, o.id ASC`,
    [ride.id],
  );
  return res.json({ offers });
});

// الراكب يقبل عرض سعر
app.post('/api/rides/:id/offers/:offerId/accept', requireAuth, async (req, res) => {
  const riderIncomplete = incompleteProfileError(req.dbUser, { asRider: true });
  if (riderIncomplete) {
    return res.status(403).json({ error: riderIncomplete, profile_incomplete: true });
  }
  const rideId = validId(req.params.id);
  const offerId = validId(req.params.offerId);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (!offerId) return res.status(409).json({ error: 'العرض ده مش متاح' });

  let result;
  try {
  result = await tx(async (client) => {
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
      'SELECT * FROM users WHERE id = $1',
      [offer.driver_id], client,
    );
    if (!offerDriver || offerDriver.is_active === false) {
      return { status: 409, error: 'السواق ده مش متاح حاليًا' };
    }
    const driverIncomplete = incompleteProfileError(offerDriver, { who: 'driver', asDriver: true });
    if (driverIncomplete) return { status: 403, error: driverIncomplete, profile_incomplete: true };
    const driverUnconfirmed = driverConfirmationError(offerDriver, { who: 'driver' });
    if (driverUnconfirmed) return { status: 403, error: driverUnconfirmed, driver_unconfirmed: true };
    const rematch = await pairRematchError(ride.rider_id, offer.driver_id, client);
    if (rematch) return { status: 409, error: rematch };
    const subscription = await repriceSubscription(ride, offer.price, client);
    if (subscription.ok === false) return { status: subscription.status || 400, error: subscription.error };
    let couponDiscount = Number(ride.coupon_discount_cents || 0);
    try {
      const repriced = await promoHelpers.repriceCouponReservation({
        rideId: ride.id, fareCents: offer.price * 100,
        otherDiscountCents: Number(ride.loyalty_discount_cents || 0) + subscription.discount_cents, client,
      });
      couponDiscount = repriced.discount_cents;
    } catch (err) {
      if (err instanceof PromoError && err.code === 'coupon_discount_zero') {
        await promoHelpers.releaseCouponForRide({ rideId: ride.id, reason: 'zero_discount_at_offer_accept', client });
        couponDiscount = 0;
      } else if (err instanceof PromoError) return { status: err.status, error: err.message };
      else throw err;
    }
    if (!(await walletCanCover(ride, offer.price, client, couponDiscount, subscription.discount_cents))) {
      throw Object.assign(new Error('رصيد المحفظة مش كفاية لسعر العرض'), { status: 402 });
    }

    const updated = await one(
      `UPDATE rides
       SET status = 'accepted', driver_id = $1, final_price = $2, accepted_offer_id = $3, accepted_at = NOW(),
           price_locked = TRUE, price_locked_at = NOW(),
           subscription_reserved_id = $5, subscription_discount_cents = $6,
           subscription_priority = $7
       WHERE id = $4 AND status = 'requested'
       RETURNING *`,
      [offer.driver_id, offer.price, offer.id, ride.id, subscription.subscription_id,
        subscription.discount_cents, subscription.priority === true], client,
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
    return { ride: await rideWithParties(updated, client, req.user.id) };
  });
  } catch (err) {
    if (err instanceof PromoError || err.status) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    throw err;
  }
  if (result.error) return res.status(result.status).json({ error: result.error });
  await emitRide(result.ride, 'offer_accepted', 'تم قبول عرض السعر والرحلة اتأكدت');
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
    await emitRide(ride, `ride_${to}`, messages[to] || 'حالة الرحلة اتحدثت');
    return res.json({ ride });
  };
}
app.post('/api/rides/:id/arrived', requireAuth, driverTransition(['accepted'], 'arrived', 'arrived_at'));

// بدء الرحلة بكود PIN يقوله العميل للسواق (إلزامي، 5 محاولات كحد أقصى)
app.post('/api/rides/:id/start', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') return res.status(403).json({ error: 'الخطوة دي للسواقين بس' });
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  const pin = String(req.body?.pin || '').trim();
  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.driver_id !== req.user.id) return { status: 403, error: 'الرحلة دي مش من رحلاتك' };
    if (!['arrived', 'accepted'].includes(ride.status)) {
      return { status: 409, error: 'الرحلة مش في الحالة المناسبة للبدء' };
    }
    if (Number(ride.pin_attempts || 0) >= 5) {
      return { status: 429, error: 'محاولات كود PIN خلصت، تواصل مع الدعم' };
    }
    const expected = ridePin(ride);
    const ok = pin.length === 4 && crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(expected));
    if (!ok) {
      await query('UPDATE rides SET pin_attempts = pin_attempts + 1 WHERE id = $1', [ride.id], client);
      return { status: 400, error: 'كود PIN غلط، اسأل العميل عن الكود اللي ظاهر عنده' };
    }
    const updated = await one(
      `UPDATE rides SET status = 'started', started_at = NOW(), pin_verified_at = NOW()
       WHERE id = $1 AND driver_id = $2 AND status IN ('arrived','accepted')
       RETURNING *`,
      [ride.id, req.user.id], client,
    );
    if (!updated) return { status: 409, error: 'الرحلة مش في الحالة المناسبة للبدء' };
    return { ride: await rideWithParties(updated, client) };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  await emitRide(result.ride, 'ride_started', 'الرحلة بدأت');
  return res.json({ ride: result.ride });
});

// السواق يخلص رحلة ويسوّي الدفع ذريًا: خصم صافٍ بعد خصم النقاط وحصص
// التقسيم المدفوعة، من الراكب أو حساب العائلة، وصافي السواق بعد عمولة
// ثابتة معلنة من الإجمالي. ثم نقاط ولاء ومكافأة إحالة أول رحلة.
app.post('/api/rides/:id/complete', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ error: 'إنهاء الرحلات للسواقين بس' });
  }
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });

  let result;
  try {
  result = await tx(async (client) => {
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
    const couponRedeemed = await promoHelpers.redeemCouponForRide({
      rideId: ride.id, fareCents: finalPrice * 100,
      otherDiscountCents: Number(ride.loyalty_discount_cents || 0)
        + Number(ride.subscription_discount_cents || 0), client,
    });
    const offer = await promoHelpers.consumeDriverCommissionOffer({
      driverId: ride.driver_id, rideId: ride.id,
      fareCents: finalPrice * 100, baseCommissionPercent: COMMISSION_PERCENT, client,
    });
    const grossCents = offer.gross_cents;
    const commissionCents = offer.commission_cents;
    const driverEarningCents = offer.driver_earning_cents;
    const splitPaid = await paidSplitCents(ride.id, client);
    const netCents = netPayableCents(ride, finalPrice, splitPaid, couponRedeemed.discount_cents);
    const payerId = ride.payer_id || ride.rider_id;

    if (ride.payment_method === 'wallet' && ride.payment_status !== 'paid' && ride.company_id) {
      if (netCents > 0) {
        const settled = await growthHelpers.settleCompanyRide({
          companyId: ride.company_id, userId: ride.rider_id,
          rideId: ride.id, netCents, client,
        });
        if (!settled.ok) {
          throw Object.assign(new Error(settled.error || 'تعذر خصم رحلة الشركة'),
            { status: settled.status || 402 });
        }
      }
      const driverAfter = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
         WHERE id = $2 RETURNING wallet_balance_cents`,
        [driverEarningCents, ride.driver_id], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'ride_credit', $3, $4, $5)
         ON CONFLICT (user_id, ride_id, type) DO NOTHING`,
        [ride.driver_id, ride.id, driverEarningCents, driverAfter.wallet_balance_cents,
          `أرباح رحلة شركة رقم ${ride.id}`],
        client,
      );
    } else if (ride.payment_method === 'wallet' && ride.payment_status !== 'paid') {
      const ids = [...new Set([payerId, ride.driver_id])];
      const lockedUsers = await many(
        'SELECT * FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
        [ids], client,
      );
      const payer = lockedUsers.find((user) => user.id === payerId);
      if (!payer || Number(payer.wallet_balance_cents) < netCents) {
        throw Object.assign(new Error('رصيد المحفظة مش كفاية لإنهاء الرحلة'), { status: 402 });
      }
      if (netCents > 0) {
        const payerAfter = await one(
          `UPDATE users SET wallet_balance_cents = wallet_balance_cents - $1
           WHERE id = $2 AND wallet_balance_cents >= $1
           RETURNING wallet_balance_cents`,
          [netCents, payerId], client,
        );
        if (!payerAfter) throw Object.assign(
          new Error('رصيد المحفظة مش كفاية لإنهاء الرحلة'), { status: 402 },
        );
        await query(
          `INSERT INTO wallet_transactions
             (user_id, ride_id, type, amount_cents, balance_after_cents, description)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, ride_id, type) DO NOTHING`,
          [payerId, ride.id, ride.payer_id ? 'family_debit' : 'ride_debit',
            -netCents, payerAfter.wallet_balance_cents,
            `دفع رحلة رقم ${ride.id} من المحفظة${splitPaid ? ' بعد حصص التقسيم' : ''}${ride.loyalty_discount_cents ? ' بعد خصم النقاط' : ''}`],
          client,
        );
      }
      const driverAfter = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
         WHERE id = $2 RETURNING wallet_balance_cents`,
        [driverEarningCents, ride.driver_id], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'ride_credit', $3, $4, $5)
         ON CONFLICT (user_id, ride_id, type) DO NOTHING`,
        [ride.driver_id, ride.id, driverEarningCents, driverAfter.wallet_balance_cents,
          offer.applies ? `أرباح رحلة رقم ${ride.id} بدون عمولة بعرض السائق الجديد` : `أرباح رحلة رقم ${ride.id} بعد عمولة ${COMMISSION_PERCENT}%`],
        client,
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
    if (!updated) throw Object.assign(new Error('حالة الرحلة اتغيرت'), { status: 409 });

    if (ride.subscription_reserved_id) {
      const consumed = await growthHelpers.consumeSubscriptionRide({
        subscriptionId: ride.subscription_reserved_id, rideId: ride.id,
        discountCents: Number(ride.subscription_discount_cents || 0), client,
      });
      if (!consumed.ok && consumed.code !== 'subscription_expired'
          && consumed.code !== 'subscription_rides_exhausted') {
        throw Object.assign(new Error(consumed.error || 'تعذر تسجيل رحلة الاشتراك'),
          { status: consumed.status || 409 });
      }
    }
    // حصص تقسيم غير مدفوعة تنتهي؛ الراكب/العائلة دفع الباقي كله.
    await query(
      `UPDATE fare_split_shares SET status = 'expired'
       WHERE ride_id = $1 AND status = 'invited'`,
      [ride.id], client,
    );
    await query(
      `UPDATE fare_splits SET status = 'settled', updated_at = NOW() WHERE ride_id = $1`,
      [ride.id], client,
    );

    // نقاط ولاء للراكب عن رحلة مكتملة (نقطة/10 جنيه)، مرة واحدة.
    const earn = rules.loyaltyEarnPoints(finalPrice);
    if (earn > 0) {
      const after = await one(
        `UPDATE users SET loyalty_points = loyalty_points + $1 WHERE id = $2
         RETURNING loyalty_points`,
        [earn, ride.rider_id], client,
      );
      await query(
        `INSERT INTO loyalty_transactions (user_id, ride_id, type, points, balance_after, description)
         VALUES ($1,$2,'earn',$3,$4,$5) ON CONFLICT (user_id, ride_id, type) DO NOTHING`,
        [ride.rider_id, ride.id, earn, after.loyalty_points, `نقاط رحلة ${ride.id}`],
        client,
      );
    }

    // مكافأة إحالة بعد أول رحلة مكتملة للمدعو: 20 جنيه لكل طرف، مرة واحدة.
    const referral = await one(
      `SELECT * FROM referrals WHERE referred_id = $1 AND status = 'pending' FOR UPDATE`,
      [ride.rider_id], client,
    );
    if (referral) {
      const prior = await one(
        `SELECT COUNT(*)::int AS count FROM rides
         WHERE rider_id = $1 AND status = 'completed' AND id <> $2`,
        [ride.rider_id, ride.id], client,
      );
      if (Number(prior.count) === 0) {
        for (const userId of [referral.referrer_id, referral.referred_id]) {
          const after = await one(
            `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
             WHERE id = $2 RETURNING wallet_balance_cents`,
            [referral.reward_cents, userId], client,
          );
          await query(
            `INSERT INTO wallet_transactions
               (user_id, ride_id, type, amount_cents, balance_after_cents, description)
             VALUES ($1,$2,'referral_bonus',$3,$4,'مكافأة دعوة صديق بعد أول رحلة')
             ON CONFLICT (user_id, ride_id, type) DO NOTHING`,
            [userId, ride.id, referral.reward_cents, after.wallet_balance_cents],
            client,
          );
        }
        await query(
          `UPDATE referrals SET status = 'rewarded', ride_id = $1, rewarded_at = NOW()
           WHERE id = $2`,
          [ride.id, referral.id], client,
        );
      }
    }
    return { ride: await rideWithParties(updated, client), already: false };
  });
  } catch (err) {
    if (err instanceof PromoError || err.status) {
      return res.status(err.status || 400).json({ error: err.message });
    }
    throw err;
  }

  if (result.error) return res.status(result.status).json({ error: result.error });
  if (!result.already) await emitRide(result.ride, 'ride_completed', 'الرحلة خلصت، شكرًا لاستخدامك سكة');
  return res.json({ ride: result.ride, already_completed: Boolean(result.already) });
});

// إلغاء مشوار بعد تأكيده بزر «تواصل مع الإدارة»: العميل أو السائق
// يبعت السبب، الإلغاء يتنفذ فورًا عشان محدش يفضل محبوس في مشوار
// بايظ، لكن الطلب يفضل عند الإدارة للمراجعة: سبب مقنع = إعفاء،
// سبب مش مقنع = قيمة مستحقة على صاحب الطلب. الوصول بالتتبع أو
// القرب من العميل يفرض قيمة مؤقتة لحد ما الإدارة تقرر.
app.post(['/api/rides/:id/cancel', '/api/rides/:id/cancel-request'], requireAuth, async (req, res) => {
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
    const role = isDriver ? 'driver' : 'rider';
    const validated = validateCancelInput({
      role, status: ride.status, reason: req.body?.reason, note: req.body?.note,
    });
    if (validated.error) return { status: 400, error: validated.error };

    // أدلة الاشتباه: بُعد السائق عن العميل، الوقت من القبول، تكرار
    // الإلغاء بين نفس الطرفين أو من نفس السائق، وكلام الشات عن بره المنصة.
    let assessment = {
      score: 0, level: 'none', flags: [], needsReview: false,
      automaticCommission: false,
    };
    let driverDistanceM = null;
    let locationAgeSeconds = null;
    let locationAccuracyM = null;
    let automaticCommissionCents = 0;
    if (ride.driver_id && ['accepted', 'arrived'].includes(ride.status)) {
      const distKm = haversineKm(ride.driver_lat, ride.driver_lng, ride.pickup_lat, ride.pickup_lng);
      driverDistanceM = distKm === null ? null : Math.round(distKm * 1000);
      let locationRow = null;
      try {
        locationRow = await one(
          'SELECT * FROM ride_locations WHERE ride_id = $1', [ride.id], client,
        );
      } catch { /* جدول الموقع مش موجود في بيئة قديمة */ }
      const locationAt = locationRow?.recorded_at || locationRow?.updated_at
        || ride.location_at;
      locationAgeSeconds = locationAt
        ? Math.max(0, Math.round((Date.now() - new Date(locationAt).getTime()) / 1000))
        : null;
      locationAccuracyM = locationRow?.accuracy_m == null
        ? null : Math.round(Number(locationRow.accuracy_m));
      const acceptedAt = ride.accepted_at || ride.price_locked_at;
      const minutesSinceAccepted = acceptedAt
        ? Math.max(0, (Date.now() - new Date(acceptedAt).getTime()) / 60000) : null;
      const pairRow = await one(
        `SELECT COUNT(*)::int AS count FROM rides
          WHERE rider_id = $1 AND driver_id = $2 AND status = 'cancelled'
            AND cancel_status IN ('accepted', 'arrived')
            AND cancelled_at >= NOW() - INTERVAL '30 days' AND id <> $3`,
        [ride.rider_id, ride.driver_id, ride.id], client,
      ).catch(() => ({ count: 0 }));
      const driverRow = await one(
        `SELECT COUNT(*)::int AS count FROM rides
          WHERE driver_id = $1 AND status = 'cancelled'
            AND cancel_suspicion_score >= 40
            AND cancelled_at >= NOW() - INTERVAL '30 days' AND id <> $2`,
        [ride.driver_id, ride.id], client,
      ).catch(() => ({ count: 0 }));
      let chatOffPlatform = false;
      try {
        const messages = await many(
          'SELECT body FROM ride_messages WHERE ride_id = $1 ORDER BY id DESC LIMIT 50',
          [ride.id], client,
        );
        chatOffPlatform = chatSuggestsOffPlatform(messages);
      } catch { /* جدول الشات مش موجود في بيئة قديمة */ }
      assessment = assessCancellation({
        statusAtCancel: ride.status,
        driverDistanceToPickupKm: distKm,
        minutesSinceAccepted,
        pairPriorCancels30d: Number(pairRow?.count || 0),
        driverPriorSuspiciousCancels30d: Number(driverRow?.count || 0),
        chatOffPlatform,
        trackingAgeSeconds: locationAgeSeconds,
        trackingAccuracyM: locationAccuracyM,
        hasTracking: ride.driver_lat != null && ride.driver_lng != null,
      });
      if (ride.driver_geofence_arrived_at) {
        assessment = {
          ...assessment,
          score: Math.max(assessment.score, 70),
          automaticCommission: true,
          needsReview: true,
          flags: [...new Set([
            ...assessment.flags,
            'driver_geofence_arrived',
            ...(ride.driver_geofence_band === 'warning_10_20'
              ? ['driver_geofence_warning_10_20'] : []),
          ])],
        };
      }
      if (assessment.automaticCommission) {
        const fare = ride.final_price ?? ride.price;
        automaticCommissionCents = ride.commission_offer_applied
          ? 0 : rules.commissionSplit(fare, COMMISSION_PERCENT).commissionCents;
        if (!assessment.flags.includes('automatic_commission_hold')) {
          assessment = {
            ...assessment,
            flags: [...assessment.flags, 'automatic_commission_hold'],
          };
        }
      }
    }

    const updated = await one(
      `UPDATE rides SET status = 'cancelled', cancelled_at = NOW(),
              cancelled_by = $3, cancelled_by_role = $4,
              cancel_reason = $5, cancel_note = $6, cancel_status = $7,
              cancel_driver_distance_m = $8, cancel_suspicion_score = $9,
              cancel_suspicion_flags = $10::jsonb,
              cancel_review_status = $11,
              cancel_location_age_seconds = $12,
              cancel_location_accuracy_m = $13,
              cancel_commission_auto = $14,
              cancel_commission_cents = $15,
              cancel_reviewed_at = CASE WHEN $14 THEN NOW() ELSE cancel_reviewed_at END,
              cancel_review_note = CASE WHEN $14
                THEN 'قيمة مؤقتة بعد الوصول/القرب من العميل، والإدارة تقدر تعفي صاحب الطلب لو السبب مقنع'
                ELSE cancel_review_note END,
              cancel_request_status = $16,
              cancel_requested_by = $17,
              cancel_requested_by_role = $18,
              cancel_request_reason = $19,
              cancel_request_note = $20,
              cancel_requested_at = CASE WHEN $16 = 'pending' THEN NOW() ELSE NULL END,
              cancel_request_distance_m = $21,
              cancel_due_user_id = $22,
              cancel_due_cents = $23
       WHERE id = $1 AND status = ANY($2::text[]) RETURNING *`,
      [ride.id, allowed, req.user.id, role, validated.reason, validated.note,
        ride.status, driverDistanceM, assessment.score,
        JSON.stringify(assessment.flags),
        assessment.automaticCommission ? 'commission_charged'
          : ['accepted', 'arrived'].includes(ride.status) ? 'pending' : 'none',
        locationAgeSeconds, locationAccuracyM,
        assessment.automaticCommission === true, automaticCommissionCents,
        ['accepted', 'arrived'].includes(ride.status) ? 'pending' : 'none',
        ['accepted', 'arrived'].includes(ride.status) ? req.user.id : null,
        ['accepted', 'arrived'].includes(ride.status) ? role : null,
        ['accepted', 'arrived'].includes(ride.status) ? validated.reason : null,
        ['accepted', 'arrived'].includes(ride.status) ? validated.note : null,
        driverDistanceM,
        assessment.automaticCommission ? ride.driver_id : null,
        assessment.automaticCommission ? automaticCommissionCents : 0],
      client,
    );
    if (!updated) return { status: 409, error: 'حالة الرحلة اتغيرت، حدّث الصفحة' };
    await query(
      `UPDATE ride_offers SET status = 'rejected', updated_at = NOW()
       WHERE ride_id = $1 AND status = 'pending'`,
      [ride.id], client,
    );
    // تحرير حجز الكوبون داخل نفس معاملة الإلغاء حتى يعود متاحًا فورًا.
    await promoHelpers.releaseCouponForRide({
      rideId: ride.id, reason: 'ride_cancelled', client,
    });
    // رد نقاط مستبدلة وحصص تقسيم مدفوعة عند الإلغاء، مرة واحدة.
    if (Number(ride.loyalty_points_redeemed || 0) > 0 && !ride.loyalty_refunded) {
      const after = await one(
        `UPDATE users SET loyalty_points = loyalty_points + $1 WHERE id = $2
         RETURNING loyalty_points`,
        [ride.loyalty_points_redeemed, ride.rider_id], client,
      );
      await query(
        `INSERT INTO loyalty_transactions (user_id, ride_id, type, points, balance_after, description)
         VALUES ($1,$2,'refund',$3,$4,'رد نقاط رحلة ملغاة')
         ON CONFLICT (user_id, ride_id, type) DO NOTHING`,
        [ride.rider_id, ride.id, ride.loyalty_points_redeemed, after.loyalty_points], client,
      );
      await query('UPDATE rides SET loyalty_refunded = TRUE WHERE id = $1', [ride.id], client);
    }
    const paidShares = await many(
      `SELECT * FROM fare_split_shares WHERE ride_id = $1 AND status = 'paid' FOR UPDATE`,
      [ride.id], client,
    );
    for (const share of paidShares) {
      const after = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
         WHERE id = $2 RETURNING wallet_balance_cents`,
        [share.amount_cents, share.user_id], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1,$2,'adjustment',$3,$4,'رد حصة تقسيم رحلة ملغاة')`,
        [share.user_id, ride.id, share.amount_cents, after.wallet_balance_cents], client,
      );
    }
    await query(
      `UPDATE fare_split_shares SET status = 'cancelled'
       WHERE ride_id = $1 AND status IN ('invited','paid')`,
      [ride.id], client,
    );
    await query(
      `UPDATE fare_splits SET status = 'cancelled', updated_at = NOW() WHERE ride_id = $1`,
      [ride.id], client,
    );
    return {
      previousStatus: ride.status,
      assessment,
      automaticCommissionCents,
      reason: validated.reason,
      note: validated.note,
      requesterId: req.user.id,
      requesterRole: role,
      driverDistanceM,
      ride: await rideWithParties(updated, client, req.user.id),
    };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  const reasonLabel = CANCEL_REASON_LABELS[result.reason] || result.reason;
  await emitRide(result.ride, 'ride_cancelled', `الرحلة اتلغت — السبب: ${reasonLabel}`, {
    cancel_reason: result.reason,
    cancel_reason_label: reasonLabel,
    needs_cancel_response: Boolean(result.ride.driver_id)
      && ['accepted', 'arrived'].includes(result.previousStatus),
  });
  if (result.previousStatus === 'requested') {
    await notifier.notifyDrivers({
      type: 'ride_cancelled', message: 'طلب مشوار اتلغى', rideId: result.ride.id,
      dedupeKeyFor: (driverId) => `ride:${result.ride.id}:ride_cancelled:user:${driverId}`,
      extra: { status: 'cancelled' },
    });
  }
  if (['accepted', 'arrived'].includes(result.previousStatus)) {
    await notifier.notifyUser(result.requesterId, {
      type: 'ride_cancel_review',
      message: result.assessment?.automaticCommission
        ? `وصل طلب إلغاء مشوار #${result.ride.id} للإدارة وسببك هيتراجع. لأن السائق كان وصل أو قريب من العميل، في قيمة مؤقتة ${(result.automaticCommissionCents / 100).toFixed(2)} جنيه لحد ما الإدارة تقرر: لو السبب مقنع هتوصلك رسالة إنك معفي، ولو مش مقنع هتوصلك رسالة بالقيمة المستحقة.`
        : `وصل طلب إلغاء مشوار #${result.ride.id} للإدارة وسببك هيتراجع. لو السبب مقنع هتوصلك رسالة إنك معفي، ولو مش مقنع هتوصلك رسالة بالقيمة المستحقة عليك.`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_request:requester`,
      extra: { cancel_request_status: 'pending' },
    });
    const admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE")
      .catch(() => []);
    const distanceText = result.driverDistanceM === null
      ? 'مسافة السائق عن العميل مش معروفة من التتبع'
      : `السائق كان على بعد ${result.driverDistanceM} متر من العميل`;
    await Promise.all(admins.map((a) => notifier.notifyUser(a.id, {
      type: 'ride_cancel_review',
      message: `طلب إلغاء مشوار #${result.ride.id} من ${result.requesterRole === 'driver' ? 'السائق' : 'العميل'} محتاج مراجعة إدارة — السبب: ${reasonLabel}${result.note ? ` — ${result.note}` : ''}. ${distanceText}. اشتباه التحايل ${result.assessment?.score || 0}/100.`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_request:admin:${a.id}`,
      extra: {
        cancel_suspicion_score: result.assessment?.score || 0,
        cancel_request_status: 'pending',
        distance_to_pickup_m: result.driverDistanceM,
      },
    })));
  }
  if (result.assessment?.automaticCommission && result.ride.driver_id
    && result.requesterId !== result.ride.driver_id) {
    await notifier.notifyUser(result.ride.driver_id, {
      type: 'ride_cancel_commission_charged',
      message: `اتفرضت قيمة مؤقتة ${(result.automaticCommissionCents / 100).toFixed(2)} جنيه على مشوار ملغي #${result.ride.id} لأن الإلغاء حصل بعد وصولك أو وانت جنب العميل، وطلب الإلغاء عند الإدارة للمراجعة والإعفاء لو السبب مقنع.`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_auto_commission:driver`,
      extra: { cancel_commission_cents: result.automaticCommissionCents },
    });
  }
  return res.json({
    ride: result.ride,
    cancel_request_status: result.ride.cancel_request_status || 'none',
    message: ['accepted', 'arrived'].includes(result.previousStatus)
      ? 'وصل طلب الإلغاء وسببك للإدارة، وهيتراجع ويوصلك قرار الإعفاء أو القيمة المستحقة.'
      : 'اتلغى المشوار.',
  });
});

// رد الطرف التاني على الإلغاء: ركبت فعلًا ولا لأ؟
// لو ركب ودفع كاش بره المنصة، عمولة المنصة بتتفرض على السائق فورًا
// وتدخل في مستحقاته، والإدارة تقدر تعفيه بعد المراجعة لو فيه غلط.
app.post('/api/rides/:id/cancel-response', requireAuth, async (req, res) => {
  const rideId = validId(req.params.id);
  if (!rideId) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  const response = req.body?.response;
  if (!['not_ridden', 'rode_anyway'].includes(response)) {
    return res.status(400).json({ error: 'اختار: ما ركبتش، أو ركبت ودفعت بره المنصة' });
  }
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : null;

  const result = await tx(async (client) => {
    const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
    if (!ride) return { status: 404, error: 'الرحلة دي مش موجودة' };
    if (ride.status !== 'cancelled' || !ride.driver_id
      || !['accepted', 'arrived'].includes(ride.cancel_status)) {
      return { status: 409, error: 'المشوار ده مش ملغي بعد قبول الكابتن' };
    }
    const isParty = req.user.id === ride.rider_id || req.user.id === ride.driver_id;
    if (!isParty) return { status: 403, error: 'المشوار ده مش بتاعك' };
    if (req.user.id === ride.cancelled_by) {
      return { status: 403, error: 'اللي لغى المشوار ما يقدرش يرد على إلغائه، الرد للطرف التاني' };
    }
    if (ride.cancel_other_response) {
      return { status: 409, error: 'رديت على الإلغاء ده قبل كده' };
    }
    let commissionCents = Number(ride.cancel_commission_cents || 0);
    let reviewStatus = ride.cancel_review_status || 'none';
    let score = Number(ride.cancel_suspicion_score || 0);
    let flags = Array.isArray(ride.cancel_suspicion_flags) ? ride.cancel_suspicion_flags : [];
    if (response === 'rode_anyway') {
      const fare = ride.final_price ?? ride.price;
      commissionCents = ride.commission_offer_applied
        ? 0 : rules.commissionSplit(fare, COMMISSION_PERCENT).commissionCents;
      reviewStatus = 'commission_charged';
      score = Math.min(100, score + 50);
      if (!flags.includes('other_party_rode_anyway')) flags = [...flags, 'other_party_rode_anyway'];
    } else if (reviewStatus === 'pending' && ride.cancel_request_status !== 'pending'
      && !ride.cancel_commission_auto && score < 70
      && !flags.includes('same_pair_repeated_cancels')
      && !flags.includes('chat_off_platform')) {
      // طلبات «تواصل مع الإدارة» الجديدة ما تتعفيش تلقائيًا: الإدارة
      // لازم تراجع السبب بنفسها وتبعت قرار الإعفاء أو القيمة.
      reviewStatus = 'waived';
    }
    const updated = await one(
      `UPDATE rides SET cancel_other_response = $2,
              cancel_other_responded_at = NOW(), cancel_other_note = $3,
              cancel_commission_cents = $4, cancel_review_status = $5,
              cancel_suspicion_score = $6, cancel_suspicion_flags = $7::jsonb,
              cancel_reviewed_at = CASE WHEN $5 = 'commission_charged' THEN NOW() ELSE cancel_reviewed_at END,
              cancel_review_note = CASE WHEN $5 = 'commission_charged'
                THEN 'اتفرضت القيمة بعد تأكيد الطرف التاني إنه ركب ودفع بره المنصة'
                ELSE cancel_review_note END,
              cancel_request_status = CASE WHEN $2 = 'rode_anyway'
                THEN 'due' ELSE cancel_request_status END,
              cancel_due_user_id = CASE WHEN $2 = 'rode_anyway'
                THEN driver_id ELSE cancel_due_user_id END,
              cancel_due_cents = CASE WHEN $2 = 'rode_anyway'
                THEN $4 ELSE cancel_due_cents END
       WHERE id = $1 RETURNING *`,
      [ride.id, response, note, commissionCents, reviewStatus, score, JSON.stringify(flags)],
      client,
    );
    let warning = null;
    if (response === 'rode_anyway') {
      warning = await recordDriverCancellationWarning({
        query, one, client, ride: updated,
        reason: 'rode_anyway_off_platform',
      });
    }
    return {
      ride: await rideWithParties(updated, client, req.user.id),
      response, commissionCents, warning,
    };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  if (result.response === 'rode_anyway') {
    await notifier.notifyUser(result.ride.driver_id, {
      type: 'ride_cancel_warning',
      message: `⚠️ اتفرضت عليك قيمة مستحقة ${(result.commissionCents / 100).toFixed(2)} جنيه على مشوار ملغي #${result.ride.id} بعد تأكيد إن المشوار تم بره المنصة، واتحسب لك إنذار إلغاء ${result.warning?.count || 0} من ${MAX_CANCELLATION_WARNINGS}. بعد الإنذار السادس هيحصل حرمان نهائي للوحة والبيانات.`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_commission:driver`,
      extra: {
        cancel_commission_cents: result.commissionCents,
        cancellation_warning_count: result.warning?.count || 0,
      },
    });
    if (result.warning?.permanent) {
      await notifier.notifyUser(result.ride.driver_id, {
        type: 'cancellation_permanent_ban',
        message: '⛔ خلصت 6 إنذارات إلغاء، فحصل حرمان نهائي لحسابك ولوحة سيارتك وبياناتك من منصة Sikka.',
        rideId: result.ride.id,
        dedupeKey: `driver:${result.ride.driver_id}:cancellation_permanent_ban`,
        extra: { cancellation_warning_count: MAX_CANCELLATION_WARNINGS },
      });
    }
    const admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE")
      .catch(() => []);
    await Promise.all(admins.map((a) => notifier.notifyUser(a.id, {
      type: 'ride_cancel_review',
      message: `الطرف التاني أكد إنه ركب في مشوار ملغي #${result.ride.id} واتفرضت العمولة على الكابتن`,
      rideId: result.ride.id,
      dedupeKey: `ride:${result.ride.id}:cancel_rode_anyway:admin:${a.id}`,
      extra: { cancel_commission_cents: result.commissionCents },
    })));
  }
  return res.json({ ride: result.ride, cancellation_warning: result.warning || null });
});

// تقييم الكابتن بعد رحلة مكتملة: نجوم + تعليق اختياري (الراكب بس، مرة واحدة)
app.post('/api/rides/:id/rate', requireAuth, async (req, res) => {
  if (req.user.role !== 'rider') {
    return res.status(403).json({ error: 'التقييم للركاب بس' });
  }
  const rating = req.body?.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'التقييم لازم يكون من 1 لـ 5' });
  }
  const rawComment = req.body?.comment ?? req.body?.rating_comment ?? '';
  if (typeof rawComment !== 'string' || rawComment.trim().length > 500) {
    return res.status(400).json({ error: 'التعليق لازم يكون نص لحد 500 حرف' });
  }
  const comment = rawComment.trim() || null;
  const ride = await getRide(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  if (ride.status !== 'completed') {
    return res.status(409).json({ error: 'تقدر تقيّم الرحلة بعد ما تخلص بس' });
  }
  if (ride.rating) return res.status(409).json({ error: 'الرحلة دي اتقيمت قبل كده' });

  const updated = await one(
    `UPDATE rides
     SET rating = $1, rating_comment = $2, rating_created_at = NOW()
     WHERE id = $3 AND rider_id = $4 AND status = 'completed' AND rating IS NULL
     RETURNING id, driver_id, rating, rating_comment, rating_created_at`,
    [rating, comment, ride.id, req.user.id],
  );
  if (!updated) return res.status(409).json({ error: 'الرحلة دي اتقيمت قبل كده' });
  if (updated.driver_id) {
    await notifier.notifyUser(updated.driver_id, {
      type: 'driver_rated',
      message: `راكب قيّمك ${rating} من 5${comment ? ' وكتب تعليق' : ''}، شوف تقييماتك في حسابك.`,
      rideId: updated.id,
      dedupeKey: `ride:${updated.id}:driver_rated:user:${updated.driver_id}`,
      extra: { rating },
    });
  }
  return res.json({ ok: true, rating, comment });
});

// السواق يقيّم الراكب بعد رحلة مكتملة: نجوم + رسالة اختيارية، مرة واحدة
app.post('/api/rides/:id/rate-rider', requireAuth, async (req, res) => {
  if (req.user.role !== 'driver') return res.status(403).json({ error: 'تقييم الراكب للسواقين بس' });
  const rating = req.body?.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'التقييم لازم يكون من 1 لـ 5' });
  }
  const rawComment = req.body?.comment ?? req.body?.message ?? req.body?.rider_rating_comment ?? '';
  if (typeof rawComment !== 'string' || rawComment.trim().length > 500) {
    return res.status(400).json({ error: 'الرسالة لازم تكون نص لحد 500 حرف' });
  }
  const comment = rawComment.trim() || null;
  const ride = await getRide(req.params.id);
  if (!ride) return res.status(404).json({ error: 'الرحلة دي مش موجودة' });
  if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'الرحلة دي مش من رحلاتك' });
  if (ride.status !== 'completed') return res.status(409).json({ error: 'تقدر تقيّم الراكب بعد ما الرحلة تخلص بس' });
  if (ride.rider_rating) return res.status(409).json({ error: 'قيّمت الراكب في الرحلة دي قبل كده' });
  const updated = await one(
    `UPDATE rides
     SET rider_rating = $1, rider_rating_comment = $2, rider_rating_created_at = NOW()
     WHERE id = $3 AND driver_id = $4 AND status = 'completed' AND rider_rating IS NULL
     RETURNING id, rider_id, rider_rating, rider_rating_comment, rider_rating_created_at`,
    [rating, comment, ride.id, req.user.id],
  );
  if (!updated) return res.status(409).json({ error: 'قيّمت الراكب في الرحلة دي قبل كده' });
  await notifier.notifyUser(updated.rider_id, {
    type: 'rider_rated',
    message: `الكابتن قيّمك ${rating} من 5${comment ? ' وكتب رسالة' : ''}.`,
    rideId: updated.id,
    dedupeKey: `ride:${updated.id}:rider_rated:user:${updated.rider_id}`,
    extra: { rating },
  });
  return res.json({ ok: true, rating, comment });
});

// ---------- معالج الأخطاء ----------
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'الروت ده مش موجود' });
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).sendFile(path.join(__dirname, '..', 'public', 'maintenance.html'));
});

app.use((err, req, res, next) => {
  const status = Number(err.status || err.statusCode || 500);
  const safeStatus = status >= 400 && status < 600 ? status : 500;
  console.error(JSON.stringify({
    level: 'error', at: new Date().toISOString(), method: req.method,
    path: req.path, status: safeStatus,
    code: err.code || null, message: String(err.message || 'error').slice(0, 300),
  }));
  if (safeStatus >= 500) recordService('server', 'failure', err.code || 'http_500', 'خطأ سيرفر غير متوقع');
  if (res.headersSent) return next(err);
  return res.status(safeStatus).json({
    error: safeStatus === 403 && err.message === 'origin_not_allowed'
      ? 'طلب من مصدر غير مسموح'
      : safeStatus < 500 ? 'الطلب مش صحيح' : 'حصل خطأ في السيرفر، حاول تاني',
  });
});

// ---------- تشغيل السيرفر ----------
const PORT = process.env.PORT || 3000;

async function announcePlatformUpdateWithRetry(attempt = 0) {
  try {
    const result = await platformUpdateAnnouncer.announceCurrentPlatformUpdate();
    // لو نسخة تانية لسه بتبعت أو حصل فشل مؤقت، نعيد المحاولة في الخلفية.
    // dedupe في DB يمنع تكرار الإشعار لنفس المستخدم والإصدار.
    if (!result.announced && result.retryAfterMs && attempt < 5) {
      const timer = setTimeout(
        () => announcePlatformUpdateWithRetry(attempt + 1),
        result.retryAfterMs,
      );
      if (typeof timer.unref === 'function') timer.unref();
    }
    return result;
  } catch (err) {
    console.error('Platform update announcement failed:', err.message);
    if (attempt < 5) {
      const timer = setTimeout(
        () => announcePlatformUpdateWithRetry(attempt + 1),
        60 * 1000,
      );
      if (typeof timer.unref === 'function') timer.unref();
    }
    return null;
  }
}

async function start() {
  await initDb();
  await ensureCommsSchema({ query });
  await ensurePromosSchema({ query });
  await ensureGrowthSchema({ query });
  await ensureExpansionSchema({ query });
  await ensureCommissionSchema({ query });
  await ensureCancellationSchema({ query });
  startCommissionEnforcementScheduler({ query, one, many, tx, notifier });
  const server = app.listen(PORT, () => console.log(`سكة شغالة على http://localhost:${PORT}`));
  // عند نشر إصدار جديد يصل Push لكل المشتركين حتى لو التطبيق مغلق،
  // من غير تعطيل بدء السيرفر أو health check أثناء الإرسال.
  setImmediate(() => { void announcePlatformUpdateWithRetry(); });
  return server;
}

if (require.main === module) {
  start().catch((err) => {
    console.error('❌ فشل تشغيل سكة:', err.message);
    process.exit(1);
  });
}

module.exports = { app, start };
