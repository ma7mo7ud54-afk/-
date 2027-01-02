'use strict';

// التواصل داخل الرحلة: شات نصي، مكالمات صوت WebRTC (signaling فقط)،
// موقع السائق اللحظي مع ETA تقريبي، واشتراكات Web Push.
//
// حدود صريحة حتى لا تُقرأ الميزة أكبر مما هي:
// - المكالمة WebRTC بين متصفحي الطرفين (P2P). السيرفر يمرّر إشارات
//   offer/answer/ICE فقط ولا يمرّ به الصوت. ليست مكالمة هاتفية (PSTN)
//   ولا تتصل بأرقام موبايل، ولا يوجد أي رقم في أي حمولة هنا.
// - STUN وحده لا يكفي عمليًا: شبكات موبايل كثيرة (CGNAT/NAT متماثل،
//   شائعة في مصر) تمنع الاتصال المباشر، فلا بد من خادم TURN (مثل coturn)
//   بمنافذ UDP/TCP وTLS على 443 ليعمل الصوت بثبات. الإعداد من البيئة:
//   STUN_URLS (قائمة بفواصل، افتراضي Google STUN)، وTURN_URLS +
//   TURN_USERNAME + TURN_CREDENTIAL. الأفضل بيانات TURN مؤقتة (coturn
//   REST API)؛ البيانات الثابتة في البيئة تُسلَّم لطرفي الرحلة فقط لكنها
//   تظل قابلة لإعادة الاستخدام حتى تدويرها.
// - حدود المعدل (rate limits) في ذاكرة العملية الواحدة: كافية لنسخة
//   واحدة، وعند التوسع لأكثر من نسخة تُنقل إلى Redis/قاعدة البيانات.
// - الشات والمكالمات لا تُحفظ كإشعارات notifications (حتى لا تغرق القائمة)؛
//   التوصيل الفوري SSE عبر emitToUser، والتنبيه عند غلق التطبيق Web Push
//   بحمولة عامة بلا نص الرسالة.

const express = require('express');
const crypto = require('crypto');
const { PUSH_SCHEMA_SQL, createPushService } = require('./push');
const { pickupGeofence } = require('./ride-cancellation');

const ACTIVE_RIDE_STATUSES = ['accepted', 'arrived', 'started'];
const CHAT_MAX_LENGTH = 1000;
const CHAT_COMPLETED_GRACE_MS = 24 * 60 * 60 * 1000; // شات بعد الإكمال ليوم واحد
const CALL_RING_MS = 45 * 1000; // صلاحية الرنين القصيرة
const CALL_SESSION_MS = 2 * 60 * 60 * 1000; // صلاحية جلسة الإشارات بعد القبول
const SDP_MAX_LENGTH = 64 * 1024;
const ICE_CANDIDATE_MAX_LENGTH = 4096;
const LOCATION_STALE_MS = 60 * 1000;
const DEFAULT_CITY_SPEED_KMH = 25;
const ROAD_FACTOR = 1.3; // المسافة المستقيمة أقل من مسافة الطريق عادة

const WEBRTC_NOTES =
  'المكالمة صوت WebRTC بين جهازي الطرفين داخل المنصة، والسيرفر يمرّر إشارات الاتصال فقط. ' +
  'ليست مكالمة لرقم موبايل. تحتاج خادم TURN (مثل coturn) بجانب STUN لتعمل عبر شبكات ' +
  'الموبايل ذات NAT المتماثل/CGNAT، وإلا قد يفشل الاتصال في حالات كثيرة.';

// رسائل جاهزة يرسلها العميل كنص عادي عبر نفس endpoint الشات.
const QUICK_MESSAGES = {
  rider: [
    'أنا في الطريق لنقطة الركوب',
    'وصلت، أنا واقف بره',
    'ممكن تستنى دقيقتين؟',
    'أنا لابس/لابسة لون مميز، هتشوفني',
    'اتصل بيا هنا لو مش لاقيني',
  ],
  driver: [
    'أنا في الطريق إليك',
    'وصلت لنقطة الركوب',
    'أنا واقف عند المكان المحدد',
    'الطريق زحمة، هتأخر شوية',
    'اتصل بيا هنا لو مش شايفني',
  ],
};

const COMMS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ride_messages (
    id BIGSERIAL PRIMARY KEY,
    ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND ${CHAT_MAX_LENGTH}),
    client_message_id TEXT,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (sender_id <> recipient_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ride_messages_ride ON ride_messages(ride_id, id);
  CREATE INDEX IF NOT EXISTS idx_ride_messages_unread
    ON ride_messages(recipient_id, ride_id) WHERE read_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS ride_messages_client_id_unique
    ON ride_messages(ride_id, sender_id, client_message_id)
    WHERE client_message_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS ride_calls (
    id TEXT PRIMARY KEY,
    ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    caller_id INTEGER NOT NULL REFERENCES users(id),
    callee_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'ringing'
      CHECK (status IN ('ringing', 'active', 'rejected', 'ended', 'expired')),
    end_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    answered_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (caller_id <> callee_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ride_calls_ride ON ride_calls(ride_id, created_at DESC);
  -- مكالمة واحدة حية كحد أقصى لكل رحلة حتى تحت طلبات متزامنة.
  CREATE UNIQUE INDEX IF NOT EXISTS ride_calls_one_live_per_ride
    ON ride_calls(ride_id) WHERE status IN ('ringing', 'active');
  CREATE INDEX IF NOT EXISTS idx_ride_calls_callee
    ON ride_calls(callee_id, status, created_at DESC);

  -- إشارات WebRTC مؤقتة: تُحذف عند رفض/إنهاء/انتهاء المكالمة، ولا يُحتفظ
  -- بـSDP بعد الجلسة. expires_at يطابق صلاحية جلسة المكالمة.
  CREATE TABLE IF NOT EXISTS call_signals (
    id BIGSERIAL PRIMARY KEY,
    call_id TEXT NOT NULL REFERENCES ride_calls(id) ON DELETE CASCADE,
    ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('offer', 'answer', 'ice')),
    payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_call_signals_call ON call_signals(call_id, id);
  CREATE INDEX IF NOT EXISTS idx_call_signals_expiry ON call_signals(expires_at);

  -- آخر موقع فقط لكل رحلة (لا سجل تتبع تاريخي)، ويُزامَن مع
  -- rides.driver_lat/driver_lng/location_at لتوافق رابط المشاركة الحالي.
  CREATE TABLE IF NOT EXISTS ride_locations (
    ride_id INTEGER PRIMARY KEY REFERENCES rides(id) ON DELETE CASCADE,
    driver_id INTEGER NOT NULL REFERENCES users(id),
    lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
    heading DOUBLE PRECISION CHECK (heading IS NULL OR heading BETWEEN 0 AND 360),
    speed_mps DOUBLE PRECISION CHECK (speed_mps IS NULL OR speed_mps BETWEEN 0 AND 70),
    accuracy_m DOUBLE PRECISION CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 10000),
    recorded_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE ride_locations ADD COLUMN IF NOT EXISTS seq BIGINT;
  ALTER TABLE ride_locations ADD COLUMN IF NOT EXISTS rejected_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ride_locations ADD COLUMN IF NOT EXISTS last_rejected_at TIMESTAMPTZ;
  ALTER TABLE ride_locations ADD COLUMN IF NOT EXISTS last_rejected_reason TEXT;

  -- أثر موقع مختصر كدليل عند نزاع الإلغاء/العمولة: نقطة كل 30 ثانية
  -- تقريبًا، للإدارة فقط، وتتحذف بعد 30 يوم عند كتابة نقطة جديدة.
  CREATE TABLE IF NOT EXISTS ride_location_points (
    id BIGSERIAL PRIMARY KEY,
    ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    driver_id INTEGER NOT NULL REFERENCES users(id),
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    accuracy_m DOUBLE PRECISION,
    recorded_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ride_location_points_ride_time
    ON ride_location_points(ride_id, recorded_at DESC);
${PUSH_SCHEMA_SQL}`;

// المنسق يدمجها في db.js (داخل SCHEMA_SQL أو استدعاء بعد initDb).
// idempotent بالكامل: IF NOT EXISTS في كل جدول وفهرس.
async function ensureCommsSchema({ query }) {
  await query(COMMS_SCHEMA_SQL);
}

// خوادم ICE من البيئة. TURN الناقص يُتجاهل بدل تسليم إعداد مكسور للعميل.
function iceServersFromEnv(env = process.env) {
  const split = (value) => String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
  const stunUrls = split(env?.STUN_URLS);
  const servers = [{ urls: stunUrls.length ? stunUrls : ['stun:stun.l.google.com:19302'] }];
  const turnUrls = split(env?.TURN_URLS);
  const username = String(env?.TURN_USERNAME || '').trim();
  const credential = String(env?.TURN_CREDENTIAL || '').trim();
  if (turnUrls.length && username && credential) {
    servers.push({ urls: turnUrls, username, credential });
  }
  return servers;
}

function haversineKm(from, to) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(to.lat - from.lat);
  const dLng = rad(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ETA تقريبي فقط: مسافة مستقيمة × معامل طريق ÷ سرعة (المُبلَّغة إن كانت
// معقولة، وإلا سرعة مدينة افتراضية). ليس توجيهًا مروريًا حقيقيًا.
function estimateEta({ from, to, speedMps = null, status = null, targetType = null }) {
  if (!from || !to) return null;
  const straightKm = haversineKm(from, to);
  const roadKm = straightKm * ROAD_FACTOR;
  if (status === 'arrived' && targetType === 'pickup') {
    return {
      target_type: targetType, distance_km: round3(straightKm),
      road_distance_km: round3(roadKm), eta_seconds: 0, eta_minutes: 0,
      assumed_speed_kmh: 0, approximate: true,
    };
  }
  const reportedKmh = Number.isFinite(speedMps) && speedMps >= 2 ? speedMps * 3.6 : null;
  const speedKmh = reportedKmh ? Math.min(90, Math.max(10, reportedKmh)) : DEFAULT_CITY_SPEED_KMH;
  const etaSeconds = Math.round((roadKm / speedKmh) * 3600);
  return {
    target_type: targetType,
    distance_km: round3(straightKm),
    road_distance_km: round3(roadKm),
    eta_seconds: etaSeconds,
    eta_minutes: Math.round((etaSeconds / 60) * 10) / 10,
    assumed_speed_kmh: Math.round(speedKmh * 10) / 10,
    approximate: true,
  };
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function toIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// حمولة موقع آمنة لرابط المشاركة العام: بلا معرفات مستخدمين أو أرقام،
// والموقع يختفي بعد انتهاء الرحلة. المنسق يستخدمها عند دمج رابط المشاركة.
function publicShareLocation(ride, location, nowMs = Date.now()) {
  const active = ACTIVE_RIDE_STATUSES.includes(ride?.status);
  const driver = active && location
    ? {
      lat: Number(location.lat),
      lng: Number(location.lng),
      heading: location.heading == null ? null : Number(location.heading),
    }
    : null;
  const targetType = ride?.status === 'started' ? 'destination' : 'pickup';
  const target = targetType === 'destination'
    ? { lat: Number(ride.dest_lat), lng: Number(ride.dest_lng) }
    : { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) };
  return {
    status: ride?.status || null,
    driver,
    location_at: active && location ? toIso(location.recorded_at || location.updated_at) : null,
    pickup: { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) },
    dest: { lat: Number(ride.dest_lat), lng: Number(ride.dest_lng) },
    eta: driver
      ? estimateEta({
        from: driver, to: target, speedMps: location.speed_mps,
        status: ride.status, targetType,
      })
      : null,
    computed_at: new Date(nowMs).toISOString(),
  };
}

// إخفاء وسائل التواصل بره المنصة من الشات قبل بدء المشوار على
// السيرفر نفسه، مش الواجهة بس: الرقم ممكن يتبعت بأرقام عربية أو
// مفصول بمسافات/شرط، أو رابط واتساب/تليجرام. النص الأصلي يفضل
// محفوظًا كدليل للإدارة، والمستلم يشوف النسخة المخفية.
function maskContactInfo(value) {
  let text = String(value || '');
  text = text.replace(/\b(?:https?:\/\/)?(?:wa\.me|api\.whatsapp\.com|t\.me|telegram\.me)\/\S+/gi,
    '••• وسيلة تواصل مخفية •••');
  const digitClass = '[0-9\u0660-\u0669\u06F0-\u06F9]';
  const sep = '[\\s().\u00A0-]*';
  const phoneRe = new RegExp(
    `(?:\\+?${digitClass}{2}${sep})?0${sep}1${sep}[0125](?:${sep}${digitClass}){8}`,
    'g',
  );
  text = text.replace(phoneRe, '••• رقم مخفي •••');
  // أي سلسلة أرقام طويلة مفصولة ممكن تكون رقمًا متنكرًا.
  text = text.replace(new RegExp(`(?:${digitClass}${sep}){10,}${digitClass}`, 'g'),
    '••• رقم مخفي •••');
  return text;
}

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function rideParty(ride, userId) {
  if (!ride) return null;
  if (ride.rider_id === userId) return 'rider';
  if (ride.driver_id === userId) return 'driver';
  return null;
}

function otherPartyId(ride, userId) {
  if (ride.rider_id === userId) return ride.driver_id || null;
  if (ride.driver_id === userId) return ride.rider_id || null;
  return null;
}

// محدد معدل نافذة منزلقة في الذاكرة (عملية واحدة — انظر ملحوظة أعلى الملف).
function createRateLimiter({ max, windowMs, now }) {
  const hits = new Map();
  return function check(key) {
    const nowMs = now();
    const recent = (hits.get(key) || []).filter((t) => nowMs - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return { allowed: false, retryAfterMs: Math.max(1, windowMs - (nowMs - recent[0])) };
    }
    recent.push(nowMs);
    hits.set(key, recent);
    if (hits.size > 10000) {
      for (const [k, list] of hits) {
        if (!list.some((t) => nowMs - t < windowMs)) hits.delete(k);
      }
    }
    return { allowed: true, retryAfterMs: 0 };
  };
}

function createCommsRouter({
  query,
  one,
  many,
  tx,
  requireAuth,
  requireAdmin, // للتوافق مع عقد بقية الـrouters؛ لا endpoints إدارية هنا
  notifier, // إشعارات وصول السائق لنقطة العميل للإدارة والطرفين
  emitToUser,
  pushService,
  env = process.env,
  fetchImpl,
  now = () => Date.now(),
  limits = {},
} = {}) {
  void requireAdmin;
  const router = express.Router();
  const runTx = typeof tx === 'function' ? tx : async (fn) => fn(null);
  const push = pushService || createPushService({ query, one, many, env, fetchImpl, now });
  const iceServers = iceServersFromEnv(env);

  const chatLimit = createRateLimiter({
    max: limits.chatMaxPerMinute ?? 20, windowMs: 60 * 1000, now,
  });
  const callStartLimit = createRateLimiter({
    max: limits.callStartsPerMinute ?? 5, windowMs: 60 * 1000, now,
  });
  const signalLimit = createRateLimiter({
    max: limits.signalsPerMinute ?? 120, windowMs: 60 * 1000, now,
  });
  const pushTestLimit = createRateLimiter({
    max: limits.pushTestsPerMinute ?? 5, windowMs: 60 * 1000, now,
  });
  const locationMinIntervalMs = limits.locationMinIntervalMs ?? 2000;
  const lastLocationAt = new Map();

  const stamp = (ms = now()) => new Date(ms).toISOString();

  function safeEmit(userId, event, data) {
    try {
      if (userId && typeof emitToUser === 'function') emitToUser(userId, event, data);
    } catch { /* البث لا يفشل العملية المحفوظة */ }
  }

  function safePush(userId, notification) {
    try {
      if (push && typeof push.notify === 'function') {
        Promise.resolve(push.notify(userId, notification)).catch(() => {});
      }
    } catch { /* التنبيه اختياري */ }
  }

  async function getRide(rideId, client) {
    return one('SELECT * FROM rides WHERE id = $1', [rideId], client);
  }

  // يرد 404/403 بنفسه ويعيد null، أو يعيد {ride, party, otherId}.
  async function requireRideParty(req, res) {
    const rideId = validId(req.params.id);
    if (!rideId) {
      res.status(404).json({ error: 'الرحلة مش موجودة' });
      return null;
    }
    const ride = await getRide(rideId);
    if (!ride) {
      res.status(404).json({ error: 'الرحلة مش موجودة' });
      return null;
    }
    const party = rideParty(ride, req.user.id);
    if (!party) {
      res.status(403).json({ error: 'التواصل ده لطرفي الرحلة بس' });
      return null;
    }
    return { ride, party, otherId: otherPartyId(ride, req.user.id) };
  }

  function rateLimited(res, check, message) {
    return res.status(429).json({
      error: message,
      retry_after_ms: check.retryAfterMs,
      retry_after_seconds: Math.ceil(check.retryAfterMs / 1000),
    });
  }

  // ================= الشات =================

  function publicMessage(row, ride, viewerId) {
    const contactVisible = ['started', 'completed'].includes(ride?.status)
      || viewerId === row.sender_id;
    return {
      id: Number(row.id),
      ride_id: row.ride_id,
      sender_id: row.sender_id,
      sender_role: ride && row.sender_id === ride.driver_id ? 'driver' : 'rider',
      body: contactVisible ? row.body : maskContactInfo(row.body),
      read_at: toIso(row.read_at),
      created_at: toIso(row.created_at),
      is_mine: row.sender_id === viewerId,
    };
  }

  function chatSendable(ride) {
    if (!ride.driver_id || ride.driver_id === ride.rider_id) return false;
    if (ACTIVE_RIDE_STATUSES.includes(ride.status)) return true;
    if (ride.status === 'completed') {
      if (!ride.completed_at) return true;
      return now() - new Date(ride.completed_at).getTime() <= CHAT_COMPLETED_GRACE_MS;
    }
    return false;
  }

  router.post('/rides/:id/messages', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const { ride, otherId } = ctx;

    const rawBody = req.body?.body ?? req.body?.message ?? req.body?.text;
    if (typeof rawBody !== 'string') {
      return res.status(400).json({ error: 'اكتب رسالة الأول' });
    }
    const body = rawBody.trim();
    if (!body) return res.status(400).json({ error: 'اكتب رسالة الأول' });
    if (body.length > CHAT_MAX_LENGTH) {
      return res.status(400).json({ error: `الرسالة بحد أقصى ${CHAT_MAX_LENGTH} حرف` });
    }
    // أحرف تحكم (عدا سطر جديد/تاب) تُرفض حتى لا تفسد العرض عند الطرف الآخر.
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(body)) {
      return res.status(400).json({ error: 'الرسالة فيها أحرف غير مسموحة' });
    }
    const clientMessageId = req.body?.client_message_id ?? null;
    if (clientMessageId !== null
      && (typeof clientMessageId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(clientMessageId))) {
      return res.status(400).json({ error: 'معرف الرسالة من العميل مش صحيح' });
    }
    if (!otherId || otherId === req.user.id) {
      return res.status(409).json({ error: 'الرحلة لسه ملهاش سواق، الشات يفتح بعد قبول الرحلة' });
    }
    if (!chatSendable(ride)) {
      return res.status(409).json({ error: 'الشات متاح أثناء الرحلة ولمدة يوم بعد ما تخلص بس' });
    }

    // إعادة إرسال بنفس client_message_id ترجع نفس الرسالة دون ازدواج أو بث.
    if (clientMessageId) {
      const existing = await one(
        `SELECT * FROM ride_messages
         WHERE ride_id = $1 AND sender_id = $2 AND client_message_id = $3`,
        [ride.id, req.user.id, clientMessageId],
      );
      if (existing) {
        return res.json({ ok: true, duplicate: true, message: publicMessage(existing, ride, req.user.id) });
      }
    }

    const check = chatLimit(`chat:${ride.id}:${req.user.id}`);
    if (!check.allowed) return rateLimited(res, check, 'بتبعت رسايل بسرعة، استنى شوية');

    let row;
    try {
      row = await one(
        `INSERT INTO ride_messages
           (ride_id, sender_id, recipient_id, body, client_message_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [ride.id, req.user.id, otherId, body, clientMessageId, stamp()],
      );
    } catch (err) {
      if (err.code === '23505' && clientMessageId) {
        const existing = await one(
          `SELECT * FROM ride_messages
           WHERE ride_id = $1 AND sender_id = $2 AND client_message_id = $3`,
          [ride.id, req.user.id, clientMessageId],
        );
        if (existing) {
          return res.json({ ok: true, duplicate: true, message: publicMessage(existing, ride, req.user.id) });
        }
      }
      throw err;
    }

    const message = publicMessage(row, ride, req.user.id);
    // بث للطرف الآخر فقط، وبلا أسماء أو أرقام — الدور يكفي للعرض.
    safeEmit(otherId, 'ride_message', {
      type: 'ride_message', ride_id: ride.id,
      message: { ...publicMessage(row, ride, otherId), is_mine: false },
    });
    safePush(otherId, { type: 'ride_message', rideId: ride.id });
    return res.status(201).json({ ok: true, message });
  });

  router.get('/rides/:id/messages', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const { ride, party } = ctx;

    const limitRaw = req.query.limit === undefined ? 50 : Number(req.query.limit);
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
      return res.status(400).json({ error: 'عدد الرسايل لازم يكون من 1 لـ100' });
    }
    const beforeId = req.query.before_id === undefined ? null : validId(req.query.before_id);
    const afterId = req.query.after_id === undefined ? null : validId(req.query.after_id);
    if ((req.query.before_id !== undefined && !beforeId)
      || (req.query.after_id !== undefined && !afterId)
      || (beforeId && afterId)) {
      return res.status(400).json({ error: 'مؤشر تصفح الرسايل مش صحيح' });
    }

    let rows;
    let hasMore = false;
    if (afterId) {
      rows = await many(
        `SELECT * FROM ride_messages WHERE ride_id = $1 AND id > $2
         ORDER BY id ASC LIMIT $3`,
        [ride.id, afterId, limitRaw + 1],
      );
      hasMore = rows.length > limitRaw;
      rows = rows.slice(0, limitRaw);
    } else if (beforeId) {
      rows = await many(
        `SELECT * FROM ride_messages WHERE ride_id = $1 AND id < $2
         ORDER BY id DESC LIMIT $3`,
        [ride.id, beforeId, limitRaw + 1],
      );
      hasMore = rows.length > limitRaw;
      rows = rows.slice(0, limitRaw).reverse();
    } else {
      rows = await many(
        `SELECT * FROM ride_messages WHERE ride_id = $1
         ORDER BY id DESC LIMIT $2`,
        [ride.id, limitRaw + 1],
      );
      hasMore = rows.length > limitRaw;
      rows = rows.slice(0, limitRaw).reverse();
    }

    const unread = await one(
      `SELECT COUNT(*)::int AS count FROM ride_messages
       WHERE ride_id = $1 AND recipient_id = $2 AND read_at IS NULL`,
      [ride.id, req.user.id],
    );
    return res.json({
      ride_id: ride.id,
      ride_status: ride.status,
      can_send: chatSendable(ride),
      messages: rows.map((row) => publicMessage(row, ride, req.user.id)),
      unread_count: Number(unread?.count || 0),
      has_more: hasMore,
      next_before_id: hasMore && rows.length ? Number(rows[0].id) : null,
      quick_messages: QUICK_MESSAGES[party],
    });
  });

  router.get('/rides/:id/messages/quick-messages', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    return res.json({
      ride_id: ctx.ride.id,
      role: ctx.party,
      quick_messages: QUICK_MESSAGES[ctx.party],
    });
  });

  router.post('/rides/:id/messages/read', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const { ride, otherId } = ctx;
    const upToId = req.body?.up_to_id === undefined || req.body?.up_to_id === null
      ? null
      : validId(req.body.up_to_id);
    if (req.body?.up_to_id != null && !upToId) {
      return res.status(400).json({ error: 'معرف آخر رسالة مقروءة مش صحيح' });
    }
    const result = await query(
      `UPDATE ride_messages SET read_at = $1
       WHERE ride_id = $2 AND recipient_id = $3 AND read_at IS NULL
         AND ($4::bigint IS NULL OR id <= $4)`,
      [stamp(), ride.id, req.user.id, upToId],
    );
    const unread = await one(
      `SELECT COUNT(*)::int AS count FROM ride_messages
       WHERE ride_id = $1 AND recipient_id = $2 AND read_at IS NULL`,
      [ride.id, req.user.id],
    );
    const updated = Number(result?.rowCount || 0);
    if (updated > 0 && otherId) {
      safeEmit(otherId, 'ride_message_read', {
        type: 'ride_message_read', ride_id: ride.id,
        read_up_to_id: upToId, reader_role: ctx.party,
      });
    }
    return res.json({ ok: true, updated, unread_count: Number(unread?.count || 0) });
  });

  // ================= مكالمات WebRTC (signaling فقط) =================

  function publicCall(row, viewerId) {
    if (!row) return null;
    return {
      id: row.id,
      ride_id: row.ride_id,
      caller_id: row.caller_id,
      callee_id: row.callee_id,
      status: row.status,
      end_reason: row.end_reason || null,
      is_caller: row.caller_id === viewerId,
      created_at: toIso(row.created_at),
      expires_at: toIso(row.expires_at),
      answered_at: toIso(row.answered_at),
      ended_at: toIso(row.ended_at),
      transport: 'webrtc_p2p',
    };
  }

  async function updateCall(callId, { status, answeredAt = null, endedAt = null, endReason = null, expiresAt = null, fromStatuses }) {
    return one(
      `UPDATE ride_calls SET
         status = $2,
         answered_at = COALESCE($3::timestamptz, answered_at),
         ended_at = COALESCE($4::timestamptz, ended_at),
         end_reason = COALESCE($5, end_reason),
         expires_at = COALESCE($6::timestamptz, expires_at),
         updated_at = $7
       WHERE id = $1 AND status = ANY($8::text[]) RETURNING *`,
      [callId, status, answeredAt, endedAt, endReason, expiresAt, stamp(), fromStatuses],
    );
  }

  async function deleteCallSignals(callId) {
    try {
      await query('DELETE FROM call_signals WHERE call_id = $1', [callId]);
    } catch { /* التنظيف لا يفشل إنهاء المكالمة؛ انتهاء الصلاحية شبكة أمان */ }
  }

  // مكالمة رنّت وانتهت صلاحيتها أو جلسة نشطة تجاوزت صلاحيتها تُغلق هنا
  // عند أول لمس لها (لا عملية خلفية)، وتُمسح إشاراتها ويُبلَّغ الطرفان.
  async function expireCallIfStale(call) {
    if (!call || !['ringing', 'active'].includes(call.status)) return call;
    if (new Date(call.expires_at).getTime() > now()) return call;
    const expired = await updateCall(call.id, {
      status: call.status === 'ringing' ? 'expired' : 'ended',
      endedAt: stamp(),
      endReason: call.status === 'ringing' ? 'no_answer' : 'session_expired',
      fromStatuses: [call.status],
    });
    const finalCall = expired || call;
    await deleteCallSignals(call.id);
    for (const userId of [call.caller_id, call.callee_id]) {
      safeEmit(userId, 'ride_call', {
        type: 'ride_call_ended', ride_id: call.ride_id,
        call: publicCall(finalCall, userId),
      });
      safePush(userId, { type: 'ride_call_ended', rideId: call.ride_id });
    }
    return finalCall;
  }

  // يحمّل مكالمة ويتحقق أن الطالب أحد طرفيها حصرًا (طرف ثالث = 403 دائمًا).
  async function requireCallParty(req, res) {
    const callId = String(req.params.callId || '');
    if (!/^[A-Za-z0-9-]{8,64}$/.test(callId)) {
      res.status(404).json({ error: 'المكالمة مش موجودة' });
      return null;
    }
    const call = await one('SELECT * FROM ride_calls WHERE id = $1', [callId]);
    if (!call) {
      res.status(404).json({ error: 'المكالمة مش موجودة' });
      return null;
    }
    if (call.caller_id !== req.user.id && call.callee_id !== req.user.id) {
      res.status(403).json({ error: 'المكالمة دي مش بتاعتك' });
      return null;
    }
    const fresh = await expireCallIfStale(call);
    return {
      call: fresh,
      otherId: fresh.caller_id === req.user.id ? fresh.callee_id : fresh.caller_id,
    };
  }

  router.post('/rides/:id/calls', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const { ride, otherId } = ctx;
    if (!ACTIVE_RIDE_STATUSES.includes(ride.status) || !otherId || otherId === req.user.id) {
      return res.status(409).json({ error: 'المكالمة متاحة أثناء الرحلة الجارية بس' });
    }

    // تنظيف انتهازي لإشارات منتهية من جلسات سابقة.
    try {
      await query('DELETE FROM call_signals WHERE expires_at < $1', [stamp()]);
    } catch { /* اختياري */ }

    const existing = await one(
      `SELECT * FROM ride_calls
       WHERE ride_id = $1 AND status IN ('ringing', 'active')
       ORDER BY created_at DESC LIMIT 1`,
      [ride.id],
    );
    if (existing) {
      const fresh = await expireCallIfStale(existing);
      if (['ringing', 'active'].includes(fresh.status)) {
        return res.status(409).json({
          error: 'فيه مكالمة شغالة أو بترن في الرحلة دي بالفعل',
          call: publicCall(fresh, req.user.id),
        });
      }
    }

    const check = callStartLimit(`call-start:${req.user.id}`);
    if (!check.allowed) return rateLimited(res, check, 'حاولت تتصل كتير، استنى شوية');

    let call;
    try {
      call = await one(
        `INSERT INTO ride_calls
           (id, ride_id, caller_id, callee_id, status, created_at, expires_at, updated_at)
         VALUES ($1, $2, $3, $4, 'ringing', $5, $6, $5) RETURNING *`,
        [crypto.randomUUID(), ride.id, req.user.id, otherId, stamp(), stamp(now() + CALL_RING_MS)],
      );
    } catch (err) {
      // سباق بدء مكالمتين: الفهرس الفريد الجزئي حسمه لصالح الأولى.
      if (err.code === '23505') {
        return res.status(409).json({ error: 'فيه مكالمة شغالة أو بترن في الرحلة دي بالفعل' });
      }
      throw err;
    }
    safeEmit(otherId, 'ride_call', {
      type: 'ride_call_incoming', ride_id: ride.id,
      call: publicCall(call, otherId), ice_servers: iceServers,
    });
    safePush(otherId, { type: 'ride_call', rideId: ride.id });
    return res.status(201).json({
      ok: true,
      call: publicCall(call, req.user.id),
      ice_servers: iceServers,
      note: WEBRTC_NOTES,
    });
  });

  router.get('/rides/:id/calls/active', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const existing = await one(
      `SELECT * FROM ride_calls
       WHERE ride_id = $1 AND status IN ('ringing', 'active')
       ORDER BY created_at DESC LIMIT 1`,
      [ctx.ride.id],
    );
    const fresh = existing ? await expireCallIfStale(existing) : null;
    return res.json({
      ride_id: ctx.ride.id,
      call: fresh && ['ringing', 'active'].includes(fresh.status)
        ? publicCall(fresh, req.user.id)
        : null,
      ice_servers: iceServers,
      note: WEBRTC_NOTES,
    });
  });

  router.get('/rides/:id/call/ice-servers', requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    return res.json({ ice_servers: iceServers, note: WEBRTC_NOTES });
  });

  router.get('/calls/:callId', requireAuth, async (req, res) => {
    const ctx = await requireCallParty(req, res);
    if (!ctx) return undefined;
    return res.json({ call: publicCall(ctx.call, req.user.id), ice_servers: iceServers });
  });

  router.post('/calls/:callId/accept', requireAuth, async (req, res) => {
    const ctx = await requireCallParty(req, res);
    if (!ctx) return undefined;
    const { call, otherId } = ctx;
    if (call.callee_id !== req.user.id) {
      return res.status(403).json({ error: 'قبول المكالمة للطرف المستقبِل بس' });
    }
    if (call.status === 'expired') {
      return res.status(410).json({ error: 'المكالمة انتهت قبل ما ترد' });
    }
    if (call.status !== 'ringing') {
      return res.status(409).json({ error: 'المكالمة مش بترن دلوقتي' });
    }
    const updated = await updateCall(call.id, {
      status: 'active',
      answeredAt: stamp(),
      expiresAt: stamp(now() + CALL_SESSION_MS),
      fromStatuses: ['ringing'],
    });
    if (!updated) return res.status(409).json({ error: 'حالة المكالمة اتغيرت' });
    safeEmit(otherId, 'ride_call', {
      type: 'ride_call_accepted', ride_id: updated.ride_id,
      call: publicCall(updated, otherId), ice_servers: iceServers,
    });
    return res.json({ ok: true, call: publicCall(updated, req.user.id), ice_servers: iceServers });
  });

  router.post('/calls/:callId/reject', requireAuth, async (req, res) => {
    const ctx = await requireCallParty(req, res);
    if (!ctx) return undefined;
    const { call, otherId } = ctx;
    if (call.callee_id !== req.user.id) {
      return res.status(403).json({ error: 'رفض المكالمة للطرف المستقبِل بس' });
    }
    if (call.status === 'expired') {
      return res.status(410).json({ error: 'المكالمة انتهت قبل ما ترد' });
    }
    if (call.status !== 'ringing') {
      return res.status(409).json({ error: 'المكالمة مش بترن دلوقتي، استخدم إنهاء المكالمة' });
    }
    const updated = await updateCall(call.id, {
      status: 'rejected', endedAt: stamp(), endReason: 'rejected',
      fromStatuses: ['ringing'],
    });
    if (!updated) return res.status(409).json({ error: 'حالة المكالمة اتغيرت' });
    await deleteCallSignals(call.id);
    safeEmit(otherId, 'ride_call', {
      type: 'ride_call_rejected', ride_id: updated.ride_id,
      call: publicCall(updated, otherId),
    });
    safePush(otherId, { type: 'ride_call_rejected', rideId: updated.ride_id });
    return res.json({ ok: true, call: publicCall(updated, req.user.id) });
  });

  router.post('/calls/:callId/end', requireAuth, async (req, res) => {
    const ctx = await requireCallParty(req, res);
    if (!ctx) return undefined;
    const { call, otherId } = ctx;
    if (!['ringing', 'active'].includes(call.status)) {
      return res.json({ ok: true, already_ended: true, call: publicCall(call, req.user.id) });
    }
    const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const reason = /^[a-z_]{1,40}$/.test(rawReason)
      ? rawReason
      : (call.status === 'ringing' && call.caller_id === req.user.id
        ? 'cancelled_by_caller'
        : 'ended');
    const updated = await updateCall(call.id, {
      status: 'ended', endedAt: stamp(), endReason: reason,
      fromStatuses: ['ringing', 'active'],
    });
    if (!updated) {
      const fresh = await one('SELECT * FROM ride_calls WHERE id = $1', [call.id]);
      return res.json({ ok: true, already_ended: true, call: publicCall(fresh, req.user.id) });
    }
    await deleteCallSignals(call.id);
    safeEmit(otherId, 'ride_call', {
      type: 'ride_call_ended', ride_id: updated.ride_id,
      call: publicCall(updated, otherId),
    });
    safePush(otherId, { type: 'ride_call_ended', rideId: updated.ride_id });
    return res.json({ ok: true, already_ended: false, call: publicCall(updated, req.user.id) });
  });

  function cleanSignalPayload(kind, payload) {
    if (kind === 'offer' || kind === 'answer') {
      if (!payload || typeof payload !== 'object' || payload.type !== kind) return undefined;
      if (typeof payload.sdp !== 'string'
        || payload.sdp.length < 10 || payload.sdp.length > SDP_MAX_LENGTH) return undefined;
      return { type: kind, sdp: payload.sdp };
    }
    // ice: null أو candidate فارغ يعني نهاية المرشحين.
    if (payload === null) return null;
    if (!payload || typeof payload !== 'object') return undefined;
    if (typeof payload.candidate !== 'string'
      || payload.candidate.length > ICE_CANDIDATE_MAX_LENGTH) return undefined;
    const clean = { candidate: payload.candidate };
    if (typeof payload.sdpMid === 'string' && payload.sdpMid.length <= 64) {
      clean.sdpMid = payload.sdpMid;
    }
    if (Number.isInteger(payload.sdpMLineIndex)
      && payload.sdpMLineIndex >= 0 && payload.sdpMLineIndex <= 64) {
      clean.sdpMLineIndex = payload.sdpMLineIndex;
    }
    if (typeof payload.usernameFragment === 'string'
      && payload.usernameFragment.length <= 128) {
      clean.usernameFragment = payload.usernameFragment;
    }
    return clean;
  }

  router.post('/calls/:callId/signal', requireAuth, async (req, res) => {
    const ctx = await requireCallParty(req, res);
    if (!ctx) return undefined;
    const { call, otherId } = ctx;
    const kind = req.body?.kind;
    if (!['offer', 'answer', 'ice'].includes(kind)) {
      return res.status(400).json({ error: 'نوع إشارة المكالمة لازم يكون offer أو answer أو ice' });
    }
    if (!['ringing', 'active'].includes(call.status)) {
      return res.status(call.status === 'expired' ? 410 : 409)
        .json({ error: 'جلسة المكالمة مش شغالة' });
    }
    // اتجاه الإشارات صارم: offer من المتصل، answer من المستقبِل بعد القبول.
    if (kind === 'offer' && call.caller_id !== req.user.id) {
      return res.status(403).json({ error: 'الـoffer بيتبعت من المتصل بس' });
    }
    if (kind === 'answer' && call.callee_id !== req.user.id) {
      return res.status(403).json({ error: 'الـanswer بيتبعت من المستقبِل بس' });
    }
    if (kind === 'answer' && call.status !== 'active') {
      return res.status(409).json({ error: 'اقبل المكالمة الأول قبل ما تبعت answer' });
    }
    const payload = cleanSignalPayload(kind, req.body?.payload);
    if (payload === undefined) {
      return res.status(400).json({ error: 'حمولة إشارة المكالمة مش صحيحة أو كبيرة زيادة' });
    }
    const check = signalLimit(`signal:${call.id}:${req.user.id}`);
    if (!check.allowed) return rateLimited(res, check, 'إشارات مكالمة كتير بسرعة، استنى شوية');

    const row = await one(
      `INSERT INTO call_signals
         (call_id, ride_id, sender_id, recipient_id, kind, payload, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [call.id, call.ride_id, req.user.id, otherId, kind,
        payload === null ? null : JSON.stringify(payload),
        stamp(), toIso(call.expires_at)],
    );
    const signal = {
      id: Number(row.id),
      call_id: call.id,
      ride_id: call.ride_id,
      kind,
      payload,
      sender_id: req.user.id,
      created_at: toIso(row.created_at),
    };
    safeEmit(otherId, 'ride_call_signal', { type: 'ride_call_signal', ...signal });
    return res.status(201).json({ ok: true, signal_id: signal.id });
  });

  // بديل استرجاع لو فاتت إشارة SSE (انقطاع لحظي): المستقبِل فقط يقرأ ما له.
  router.get('/calls/:callId/signals', requireAuth, async (req, res) => {
    const ctx = await requireCallParty(req, res);
    if (!ctx) return undefined;
    const afterId = req.query.after_id === undefined ? 0 : Number(req.query.after_id);
    if (!Number.isInteger(afterId) || afterId < 0) {
      return res.status(400).json({ error: 'مؤشر الإشارات مش صحيح' });
    }
    const rows = await many(
      `SELECT * FROM call_signals
       WHERE call_id = $1 AND recipient_id = $2 AND id > $3
       ORDER BY id ASC LIMIT 200`,
      [ctx.call.id, req.user.id, afterId],
    );
    return res.json({
      call: publicCall(ctx.call, req.user.id),
      signals: rows.map((row) => ({
        id: Number(row.id),
        call_id: row.call_id,
        ride_id: row.ride_id,
        kind: row.kind,
        payload: typeof row.payload === 'string'
          ? JSON.parse(row.payload)
          : (row.payload ?? null),
        sender_id: row.sender_id,
        created_at: toIso(row.created_at),
      })),
    });
  });

  // ================= موقع السائق اللحظي وETA =================
  // ملحوظة دمج: نفس مساري /rides/:id/location الحاليين في index.js، لكن
  // بشكل أغنى (heading/speed/ETA/SSE) ومتوافق رجعيًا في شكل GET. على المنسق
  // تركيب هذا الـrouter قبل معالجات الموقع القديمة أو حذف القديمة.

  function numberOrNull(value) {
    if (value === undefined || value === null || value === '' || typeof value === 'boolean') {
      return null;
    }
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }

  function locationPayload(ride, location) {
    const active = ACTIVE_RIDE_STATUSES.includes(ride.status);
    const driver = active && location
      ? {
        lat: Number(location.lat),
        lng: Number(location.lng),
        heading: location.heading == null ? null : Number(location.heading),
        speed_mps: location.speed_mps == null ? null : Number(location.speed_mps),
        accuracy_m: location.accuracy_m == null ? null : Number(location.accuracy_m),
      }
      : null;
    const recordedAt = active && location
      ? toIso(location.recorded_at || location.updated_at)
      : null;
    const ageSeconds = recordedAt
      ? Math.max(0, Math.round((now() - new Date(recordedAt).getTime()) / 1000))
      : null;
    const targetType = ride.status === 'started' ? 'destination' : 'pickup';
    const target = targetType === 'destination'
      ? { lat: Number(ride.dest_lat), lng: Number(ride.dest_lng) }
      : { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) };
    const eta = driver
      ? estimateEta({
        from: driver, to: target,
        speedMps: driver.speed_mps, status: ride.status, targetType,
      })
      : null;
    return {
      ride_id: ride.id,
      status: ride.status,
      driver,
      location_at: recordedAt,
      location_age_seconds: ageSeconds,
      stale: ageSeconds == null ? null : ageSeconds * 1000 > LOCATION_STALE_MS,
      pickup: { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) },
      dest: { lat: Number(ride.dest_lat), lng: Number(ride.dest_lng) },
      target: { type: targetType, ...target },
      eta,
      eta_minutes: eta ? eta.eta_minutes : null,
      distance_to_pickup_m: driver && ride.pickup_lat != null && ride.pickup_lng != null
        ? Math.round(haversineKm(driver, {
          lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng),
        }) * 1000)
        : null,
      driver_geofence_arrived_at: toIso(ride.driver_geofence_arrived_at),
      driver_geofence_distance_m: ride.driver_geofence_distance_m ?? null,
      driver_geofence_band: ride.driver_geofence_band || null,
      computed_at: stamp(),
    };
  }

  async function latestLocation(ride) {
    const row = await one(
      'SELECT * FROM ride_locations WHERE ride_id = $1',
      [ride.id],
    );
    if (row) return row;
    // توافق مع تحديثات قديمة كتبت في rides فقط.
    if (ride.driver_lat != null && ride.driver_lng != null) {
      return {
        ride_id: ride.id,
        driver_id: ride.driver_id,
        lat: ride.driver_lat,
        lng: ride.driver_lng,
        heading: null,
        speed_mps: null,
        accuracy_m: null,
        recorded_at: ride.location_at,
        updated_at: ride.location_at,
      };
    }
    return null;
  }

  router.post(['/rides/:id/location', '/rides/:id/live-location'], requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const { ride } = ctx;
    if (ride.driver_id !== req.user.id) {
      return res.status(403).json({ error: 'إرسال الموقع لسواق الرحلة بس' });
    }
    if (!ACTIVE_RIDE_STATUSES.includes(ride.status)) {
      return res.status(409).json({ error: 'الموقع بيتبعت للرحلات الجارية بس' });
    }

    const lat = numberOrNull(req.body?.lat);
    const lng = numberOrNull(req.body?.lng);
    if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'إحداثيات مش صحيحة' });
    }
    // المنصة داخل مصر بس: موقع بره مصر إما GPS مزيف أو جهاز غلط،
    // وما ينفعش يبقى دليل وصول/إلغاء.
    if (lat < 21.5 || lat > 32.1 || lng < 24.5 || lng > 37.1) {
      return res.status(422).json({ error: 'موقع السائق بره مصر، شغّل GPS الحقيقي وحاول تاني', code: 'location_outside_egypt' });
    }
    const seq = req.body?.seq === undefined || req.body?.seq === null
      ? null : Number(req.body.seq);
    if (seq !== null && (!Number.isSafeInteger(seq) || seq <= 0)) {
      return res.status(400).json({ error: 'تسلسل الموقع مش صحيح' });
    }
    const heading = req.body?.heading === undefined ? null : numberOrNull(req.body.heading);
    if (req.body?.heading !== undefined && req.body?.heading !== null
      && (heading === null || heading < 0 || heading > 360)) {
      return res.status(400).json({ error: 'اتجاه الحركة لازم يكون من 0 لـ360' });
    }
    const speedMps = req.body?.speed_mps === undefined
      ? numberOrNull(req.body?.speed)
      : numberOrNull(req.body.speed_mps);
    if ((req.body?.speed_mps !== undefined || req.body?.speed !== undefined)
      && req.body?.speed_mps !== null && req.body?.speed !== null
      && (speedMps === null || speedMps < 0 || speedMps > 70)) {
      return res.status(400).json({ error: 'السرعة مش صحيحة' });
    }
    const accuracyM = req.body?.accuracy_m === undefined
      ? numberOrNull(req.body?.accuracy)
      : numberOrNull(req.body.accuracy_m);
    if ((req.body?.accuracy_m !== undefined || req.body?.accuracy !== undefined)
      && req.body?.accuracy_m !== null && req.body?.accuracy !== null
      && (accuracyM === null || accuracyM < 0 || accuracyM > 10000)) {
      return res.status(400).json({ error: 'دقة الموقع مش صحيحة' });
    }
    if (accuracyM !== null && accuracyM > 1000) {
      return res.status(422).json({
        error: 'دقة GPS ضعيفة جدًا، اقف في مكان مفتوح وشغّل الموقع الدقيق',
        code: 'location_accuracy_too_poor',
      });
    }

    let recordedMs = now();
    if (req.body?.recorded_at !== undefined && req.body?.recorded_at !== null) {
      recordedMs = new Date(req.body.recorded_at).getTime();
      if (!Number.isFinite(recordedMs)
        || recordedMs > now() + 30 * 1000
        || recordedMs < now() - 2 * 60 * 1000) {
        return res.status(400).json({ error: 'وقت الموقع مش صحيح أو قديم زيادة' });
      }
    }

    const rateKey = `location:${ride.id}:${req.user.id}`;
    const last = lastLocationAt.get(rateKey) || 0;
    if (now() - last < locationMinIntervalMs) {
      return rateLimited(
        res,
        { retryAfterMs: locationMinIntervalMs - (now() - last) },
        'بتبعت موقعك بسرعة، استنى ثواني',
      );
    }

    const recordedAt = stamp(recordedMs);
    const updatedAt = stamp();
    const result = await runTx(async (client) => {
      // قفل صف الرحلة الأول يسرّع فحوص التسلسل/التنقل ويغلق سباق
      // انتهاء الرحلة أو إرسال موقعين متزامنين من جهازين.
      const lockedRide = await one(
        'SELECT * FROM rides WHERE id = $1 FOR UPDATE', [ride.id], client,
      );
      if (!lockedRide || lockedRide.driver_id !== req.user.id
        || !ACTIVE_RIDE_STATUSES.includes(lockedRide.status)) {
        return { status: 409, error: 'الموقع بيتبعت للرحلات الجارية بس' };
      }
      const previous = await one(
        'SELECT * FROM ride_locations WHERE ride_id = $1 FOR UPDATE',
        [ride.id], client,
      );
      const rejectLocation = async (status, error, code) => {
        if (previous) {
          await query(
            `UPDATE ride_locations
                SET rejected_count = COALESCE(rejected_count, 0) + 1,
                    last_rejected_at = $2, last_rejected_reason = $3
              WHERE ride_id = $1`,
            [ride.id, updatedAt, code], client,
          ).catch(() => {});
        }
        return { status, error, code };
      };
      // منع إعادة تشغيل نقطة قديمة أو جهاز تاني بيبعت بتسلسل أقدم.
      if (seq !== null && previous?.seq != null && seq <= Number(previous.seq)) {
        return rejectLocation(409, 'وصل موقع أحدث من ده بالفعل، هنكمل بأحدث موقع', 'location_replay');
      }
      if (previous) {
        const previousMs = new Date(previous.recorded_at || previous.updated_at).getTime();
        const elapsedSeconds = Math.max(1, (recordedMs - previousMs) / 1000);
        const jumpKm = haversineKm(
          { lat: Number(previous.lat), lng: Number(previous.lng) },
          { lat, lng },
        );
        const impliedKmh = (jumpKm / elapsedSeconds) * 3600;
        // قفزة مستحيلة = GPS مزيف/متنقل. ما نكتبش فوق آخر موقع
        // سليم، عشان الموقع المزيف ما يبقاش دليل وصول أو إلغاء.
        if (jumpKm > 0.5 && impliedKmh > 200) {
          return rejectLocation(
            422,
            'الموقع اتنقل فجأة بشكل مستحيل، شغّل GPS الحقيقي وحاول تاني',
            'location_teleport',
          );
        }
      }
      const updatedRide = await one(
        `UPDATE rides SET driver_lat = $1, driver_lng = $2, location_at = $3
         WHERE id = $4 AND driver_id = $5 AND status = ANY($6::text[])
         RETURNING id`,
        [lat, lng, recordedAt, ride.id, req.user.id, ACTIVE_RIDE_STATUSES], client,
      );
      if (!updatedRide) return { status: 409, error: 'الموقع بيتبعت للرحلات الجارية بس' };
      const location = await one(
        `INSERT INTO ride_locations
           (ride_id, driver_id, lat, lng, heading, speed_mps, accuracy_m, recorded_at, updated_at, seq)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (ride_id) DO UPDATE SET
           driver_id = EXCLUDED.driver_id,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           heading = EXCLUDED.heading,
           speed_mps = EXCLUDED.speed_mps,
           accuracy_m = EXCLUDED.accuracy_m,
           recorded_at = EXCLUDED.recorded_at,
           updated_at = EXCLUDED.updated_at,
           seq = COALESCE(EXCLUDED.seq, ride_locations.seq)
         RETURNING *`,
        [ride.id, req.user.id, lat, lng, heading, speedMps, accuracyM,
          recordedAt, updatedAt, seq],
        client,
      );
      // أثر دليل مختصر: أول نقطة، وبعدها كل 30 ثانية أو حركة
      // واضحة. فشل الأثر ما يوقفش التتبع الحي نفسه.
      try {
        const lastPoint = await one(
          `SELECT * FROM ride_location_points
            WHERE ride_id = $1 ORDER BY recorded_at DESC LIMIT 1`,
          [ride.id], client,
        );
        const lastPointMs = lastPoint
          ? new Date(lastPoint.recorded_at).getTime() : 0;
        const movedKm = lastPoint ? haversineKm(
          { lat: Number(lastPoint.lat), lng: Number(lastPoint.lng) }, { lat, lng },
        ) : 0;
        if (!lastPoint || recordedMs - lastPointMs >= 30000 || movedKm >= 0.1) {
          await query(
            `INSERT INTO ride_location_points
               (ride_id, driver_id, lat, lng, accuracy_m, recorded_at)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [ride.id, req.user.id, lat, lng, accuracyM, recordedAt], client,
          );
          await query(
            `DELETE FROM ride_location_points
              WHERE ride_id = $1 AND recorded_at < $2`,
            [ride.id, stamp(now() - 30 * 24 * 60 * 60 * 1000)], client,
          );
        }
      } catch { /* التتبع الحي أهم من أثر الدليل */ }
      // وصول جغرافي تلقائي: لو التتبع أثبت إن السائق بقى على بعد
      // 20 متر أو أقل من العميل بدقة GPS مقبولة، الرحلة تبقى «وصل»
      // حتى لو ما ضغطش الزرار. نطاق 10–20 متر تحذير خاص، وكل نطاق
      // يتنبه مرة واحدة بس عشان تحديثات الموقع ما تغرقش الإدارة.
      let geofenceEvent = null;
      let rideStatus = lockedRide.status;
      if (['accepted', 'arrived'].includes(lockedRide.status)
        && lockedRide.pickup_lat != null && lockedRide.pickup_lng != null) {
        const distanceM = haversineKm(
          { lat, lng },
          { lat: Number(lockedRide.pickup_lat), lng: Number(lockedRide.pickup_lng) },
        ) * 1000;
        const geofence = pickupGeofence(distanceM, accuracyM);
        if (geofence) {
          const claimed = await one(
            `UPDATE rides
                SET driver_geofence_arrived_at =
                      COALESCE(driver_geofence_arrived_at, $2),
                    driver_geofence_distance_m = $3,
                    driver_geofence_accuracy_m = $4,
                    driver_geofence_band = $5,
                    status = CASE WHEN status = 'accepted' THEN 'arrived' ELSE status END,
                    arrived_at = COALESCE(arrived_at, $2)
              WHERE id = $1
                AND status IN ('accepted', 'arrived')
                AND (driver_geofence_band IS NULL
                  OR (driver_geofence_band = 'warning_10_20'
                      AND $5 = 'arrived_0_10'))
              RETURNING *`,
            [ride.id, recordedAt, geofence.distance_m,
              accuracyM == null ? null : Math.round(accuracyM), geofence.band],
            client,
          ).catch(() => null);
          if (claimed) {
            rideStatus = claimed.status;
            geofenceEvent = { ...geofence, accuracy_m: accuracyM };
          } else if (lockedRide.driver_geofence_band) {
            rideStatus = lockedRide.status === 'accepted' ? 'arrived' : lockedRide.status;
          }
        }
      }
      return { location, geofenceEvent, rideStatus };
    });
    if (result.error) {
      return res.status(result.status).json({ error: result.error, code: result.code || null });
    }

    lastLocationAt.set(rateKey, now());
    if (lastLocationAt.size > 10000) {
      for (const [key, at] of lastLocationAt) {
        if (now() - at > 60 * 1000) lastLocationAt.delete(key);
      }
    }
    const effectiveRide = { ...ride, status: result.rideStatus || ride.status };
    const payload = locationPayload(effectiveRide, result.location);
    safeEmit(ride.rider_id, 'ride_location', { type: 'ride_location', ...payload });
    if (result.geofenceEvent) {
      const event = result.geofenceEvent;
      payload.geofence = event;
      payload.driver_arrived_by_tracking = true;
      const people = await many(
        `SELECT id, full_name, role FROM users
          WHERE id = ANY($1::int[]) OR role = 'admin'`,
        [[ride.rider_id, ride.driver_id].filter(Boolean)],
      ).catch(() => []);
      const driverName = people.find((u) => u.id === ride.driver_id)?.full_name || 'السائق';
      const riderName = people.find((u) => u.id === ride.rider_id)?.full_name || 'العميل';
      const admins = people.filter((u) => u.role === 'admin');
      if (notifier && typeof notifier.notifyUser === 'function') {
        const adminType = event.warning
          ? 'driver_near_pickup_warning' : 'driver_arrived_geofence';
        const adminMessage = event.warning
          ? `⚠️ تحذير تتبع: السائق ${driverName} بقى على بعد ${event.distance_m} متر من العميل ${riderName} في المشوار #${ride.id} (نطاق 10–20 متر)، والرحلة اتسجلت وصول بالتتبع حتى لو ما ضغطش «وصلت».`
          : `📍 السائق ${driverName} وصل مكان العميل ${riderName} في المشوار #${ride.id} وبقى على بعد ${event.distance_m} متر منه، واتسجل الوصول بالتتبع حتى لو ما ضغطش «وصلت».`;
        await Promise.all(admins.map((admin) => notifier.notifyUser(admin.id, {
          type: adminType,
          message: adminMessage,
          rideId: ride.id,
          dedupeKey: `ride:${ride.id}:geofence:${event.band}:admin:${admin.id}`,
          extra: { status: 'arrived', distance_m: event.distance_m, geofence_band: event.band },
        })));
        await notifier.notifyUser(ride.driver_id, {
          type: event.warning ? 'ride_cancel_warning' : 'driver_arrived_geofence',
          message: event.warning
            ? `⚠️ تحذير: إنت على بعد ${event.distance_m} متر من العميل واتسجل وصولك بالتتبع. لو لغيت دلوقتي السبب هيتراجع من الإدارة، ولو مش مقنع هتتحسب عليك قيمة مستحقة وإنذار إلغاء.`
            : `📍 وصلت مكان العميل وبقيت على بعد ${event.distance_m} متر منه، واتسجل وصولك بالتتبع.`,
          rideId: ride.id,
          dedupeKey: `ride:${ride.id}:geofence:${event.band}:driver`,
          extra: { status: 'arrived', distance_m: event.distance_m, geofence_band: event.band },
        });
        await notifier.notifyUser(ride.rider_id, {
          type: 'driver_arrived_geofence',
          message: `📍 الكابتن وصل مكانك وبقى على بعد ${event.distance_m} متر منك.`,
          rideId: ride.id,
          dedupeKey: `ride:${ride.id}:geofence:${event.band}:rider`,
          extra: { status: 'arrived', distance_m: event.distance_m, geofence_band: event.band },
        });
      }
      safeEmit(ride.rider_id, 'ride', {
        type: 'driver_arrived_geofence', ride_id: ride.id, status: 'arrived',
        distance_m: event.distance_m,
      });
      safeEmit(ride.driver_id, 'ride', {
        type: event.warning ? 'ride_cancel_warning' : 'driver_arrived_geofence',
        ride_id: ride.id, status: 'arrived', distance_m: event.distance_m,
      });
    }
    return res.json({ ok: true, ...payload });
  });

  router.get(['/rides/:id/location', '/rides/:id/live-location'], requireAuth, async (req, res) => {
    const ctx = await requireRideParty(req, res);
    if (!ctx) return undefined;
    const location = await latestLocation(ctx.ride);
    return res.json(locationPayload(ctx.ride, location));
  });

  // ================= Web Push =================

  const pushConfigHandler = async (req, res) => res.json({
    enabled: push.enabled === true,
    public_key: push.enabled ? push.publicKey : null,
    publicKey: push.enabled ? push.publicKey : null,
  });
  router.get('/features/push/config', requireAuth, pushConfigHandler);
  router.get('/push/vapid-public-key', requireAuth, pushConfigHandler);
  router.get('/push/config', requireAuth, pushConfigHandler);

  router.post(['/features/push/subscriptions', '/push/subscriptions'], requireAuth, async (req, res) => {
    const subscription = req.body?.subscription || req.body;
    const result = await push.subscribe(
      req.user.id,
      subscription,
      req.headers['user-agent'] || null,
    );
    if (!result.ok) {
      return res.status(result.status || 400).json({
        error: result.error,
        push_enabled: push.enabled === true,
      });
    }
    return res.status(201).json({ ok: true, push_enabled: true, device: result.device });
  });

  router.get(['/features/push/subscriptions', '/push/subscriptions'], requireAuth, async (req, res) => {
    return res.json({
      push_enabled: push.enabled === true,
      devices: await push.listDevices(req.user.id),
    });
  });

  router.delete(['/features/push/subscriptions', '/push/subscriptions'], requireAuth, async (req, res) => {
    const result = await push.unsubscribe(req.user.id, {
      endpoint: req.body?.endpoint || null,
      id: req.body?.id ?? null,
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json({ ok: true, removed: result.removed });
  });

  router.post(['/features/push/test', '/push/test'], requireAuth, async (req, res) => {
    if (!push.enabled) {
      return res.status(503).json({
        error: 'إشعارات المتصفح مش مفعّلة على السيرفر لسه',
        push_enabled: false,
      });
    }
    const check = pushTestLimit(`push-test:${req.user.id}`);
    if (!check.allowed) return rateLimited(res, check, 'جربت الإشعارات كتير، استنى شوية');
    const result = await push.sendPushToUser(req.user.id, {
      title: 'Sikka Safe Speed',
      body: 'إشعارات سكة شغالة على الجهاز ده',
      url: '/',
      tag: 'sikka-test',
    });
    return res.json({ ok: true, push_enabled: true, ...result });
  });

  // المنسق يربط pushService.notify بالإشعارات (انظر createPushNotificationHook
  // في push.js) ويمرّر emitToUser الحقيقي حتى يصل SSE.
  router.pushService = push;
  return router;
}

module.exports = {
  createCommsRouter,
  COMMS_SCHEMA_SQL,
  ensureCommsSchema,
  QUICK_MESSAGES,
  ACTIVE_RIDE_STATUSES,
  CHAT_MAX_LENGTH,
  CALL_RING_MS,
  CALL_SESSION_MS,
  WEBRTC_NOTES,
  iceServersFromEnv,
  haversineKm,
  estimateEta,
  publicShareLocation,
  maskContactInfo,
};
