'use strict';

// Web Push حقيقي دون أي مكتبة خارجية:
// - VAPID (RFC 8292): JWT موقّع ES256 بمفتاح P-256 من البيئة فقط.
// - تشفير الحمولة aes128gcm (RFC 8291): ECDH P-256 + HKDF-SHA256 + AES-128-GCM.
//
// لا توجد أي مفاتيح في الكود. الإعداد من البيئة فقط:
//   VAPID_PUBLIC_KEY   مفتاح عام base64url لنقطة غير مضغوطة (65 بايت، تبدأ 0x04)
//   VAPID_PRIVATE_KEY  مفتاح خاص base64url (32 بايت)
//   VAPID_SUBJECT      mailto:... أو https://... (جهة اتصال المشغّل)
// غياب أيٍّ منها (أو فساد صيغته) يعطّل الـpush نظيفًا: enabled=false ولا
// استثناءات ولا إرسال. لتوليد زوج مفاتيح مرة واحدة خارج الكود استخدم
// generateVapidKeys() من سطر أوامر/سكربت إعداد، واحفظ الناتج في بيئة التشغيل
// فقط (Railway variables) — لا يُرفع إلى Git أبدًا.
//
// الحمولة المرسلة آمنة بالتصميم: عنوان/نص عام قصير ورابط نسبي داخل المنصة
// فقط. لا أرقام موبايل، لا نص رسائل شات، لا مبالغ، لا إحداثيات.

const crypto = require('crypto');

const PUSH_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    expiration_time TIMESTAMPTZ,
    user_agent TEXT,
    last_success_at TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
    ON push_subscriptions(user_id, id DESC);
`;

async function ensurePushSchema({ query }) {
  await query(PUSH_SCHEMA_SQL);
}

// ---------- base64url ----------
function b64urlEncode(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function b64urlDecode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(value.trim())) return null;
  try {
    return Buffer.from(value.trim(), 'base64url');
  } catch {
    return null;
  }
}

// نقطة P-256 غير مضغوطة صالحة الشكل: 65 بايت تبدأ بـ0x04.
function decodeP256Point(value) {
  const buf = b64urlDecode(value);
  return buf && buf.length === 65 && buf[0] === 0x04 ? buf : null;
}

function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  const publicKey = ecdh.generateKeys();
  // المفتاح الخاص قد يأتي أقصر من 32 بايت لو بدأ بصفر؛ نبطّنه يسارًا.
  const privateKey = Buffer.alloc(32);
  ecdh.getPrivateKey().copy(privateKey, 32 - ecdh.getPrivateKey().length);
  return {
    publicKey: b64urlEncode(publicKey),
    privateKey: b64urlEncode(privateKey),
  };
}

// يقرأ إعداد VAPID من البيئة ويتحقق من صيغته. أي نقص/فساد => null (معطّل).
function vapidConfigFromEnv(env = process.env) {
  const publicKey = String(env?.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(env?.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(env?.VAPID_SUBJECT || '').trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) return null;
  const publicPoint = decodeP256Point(publicKey);
  const privateBytes = b64urlDecode(privateKey);
  if (!publicPoint || !privateBytes || privateBytes.length !== 32) return null;
  let signingKey;
  try {
    signingKey = crypto.createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: b64urlEncode(publicPoint.subarray(1, 33)),
        y: b64urlEncode(publicPoint.subarray(33, 65)),
        d: b64urlEncode(privateBytes),
      },
      format: 'jwk',
    });
    // توقيع تجريبي يكشف عدم تطابق الزوج مبكرًا بدل الفشل وقت الإرسال.
    crypto.sign('sha256', Buffer.from('sikka-vapid-check'), {
      key: signingKey,
      dsaEncoding: 'ieee-p1363',
    });
  } catch {
    return null;
  }
  return { publicKey, privateKey, subject, signingKey };
}

// JWT ‏VAPID: aud هو أصل خدمة الـpush المستقبِلة، وexp قصير (12 ساعة).
function vapidJwt(vapid, endpoint, nowMs = Date.now()) {
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(Buffer.from(JSON.stringify({
    aud,
    exp: Math.floor(nowMs / 1000) + 12 * 60 * 60,
    sub: vapid.subject,
  })));
  const signingInput = `${header}.${claims}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: vapid.signingKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${b64urlEncode(signature)}`;
}

function hkdf(ikm, salt, info, length) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length));
}

// تشفير RFC 8291 (aes128gcm). يعيد جسم الطلب كاملًا:
// salt(16) || recordSize(4) || idlen(1) || senderPublicKey(65) || ciphertext+tag
function encryptPushPayload(subscription, plaintext) {
  const receiverPublic = decodeP256Point(subscription?.keys?.p256dh);
  const authSecret = b64urlDecode(subscription?.keys?.auth || '');
  if (!receiverPublic) throw new Error('مفتاح p256dh غير صالح');
  if (!authSecret || authSecret.length < 16) throw new Error('سر auth غير صالح');

  const sender = crypto.createECDH('prime256v1');
  const senderPublic = sender.generateKeys();
  const sharedSecret = sender.computeSecret(receiverPublic);

  // IKM مشتق بملح هو سر auth ومعلومة تربط مفتاحي الطرفين.
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    receiverPublic,
    senderPublic,
  ]);
  const ikm = hkdf(sharedSecret, authSecret, keyInfo, 32);

  const salt = crypto.randomBytes(16);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12);

  // الحشو: بايت فاصل 0x02 في نهاية آخر سجل (لا حشو إضافي).
  const padded = Buffer.concat([Buffer.from(String(plaintext), 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, recordSize, Buffer.from([senderPublic.length]), senderPublic, ciphertext]);
}

// تحقق من اشتراك قادم من المتصفح. endpoint يجب أن يكون https (http مسموح
// لـlocalhost فقط أثناء التطوير/الاختبار)، والمفاتيح بصيغها القياسية.
function validateSubscription(input) {
  const endpoint = typeof input?.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 2048) return null;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  const p256dh = typeof input?.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
  const auth = typeof input?.keys?.auth === 'string' ? input.keys.auth.trim() : '';
  if (!decodeP256Point(p256dh)) return null;
  const authBytes = b64urlDecode(auth);
  if (!authBytes || authBytes.length < 16 || authBytes.length > 64) return null;
  let expirationTime = null;
  if (input?.expirationTime != null) {
    const ms = Number(input.expirationTime);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    expirationTime = new Date(ms).toISOString();
  }
  return { endpoint, keys: { p256dh, auth }, expirationTime };
}

// حمولة آمنة: قائمة بيضاء صارمة، فلا تتسرب بيانات حساسة حتى لو مرّر
// المستدعي كائنًا أكبر. الرابط نسبي داخل المنصة فقط.
function safePushPayload(input = {}) {
  const clean = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const title = clean(input.title, 80) || 'Sikka Safe Speed';
  const body = clean(input.body, 180) || 'عندك تحديث جديد في سكة';
  let url = clean(input.url, 300);
  if (!url.startsWith('/') || url.startsWith('//')) url = '/';
  const tag = clean(input.tag, 64).replace(/[^A-Za-z0-9_-]/g, '') || 'sikka';
  // kind=warning وحده يمر: الـservice worker يعرض أيقونة الإنذار واهتزازًا
  // أقوى بره التطبيق، والصفحة المفتوحة تشغّل صوت الإنذار بدل صوت العربية.
  const kind = input.kind === 'warning' ? 'warning' : '';
  return kind ? { title, body, url, tag, kind } : { title, body, url, tag };
}

// نصوص عامة لأنواع الإشعارات المعروفة — بلا مبالغ أو أرقام أو نصوص خاصة.
const PUSH_TEXT_BY_TYPE = {
  platform_update: 'فيه تحديث جديد لسكة، افتح المنصة عشان تشوف الجديد',
  ride_message: 'وصلك رسالة جديدة في رحلتك',
  ride_call: 'مكالمة واردة داخل رحلتك',
  ride_call_rejected: 'المكالمة داخل رحلتك اترفضت',
  ride_call_ended: 'المكالمة داخل رحلتك انتهت',
  ride_scheduled: 'مشوارك اتجدول بنجاح',
  ride_requested: 'في طلب مشوار جديد قريب منك',
  ride_accepted: 'السواق قبل رحلتك',
  ride_arrived: 'السواق وصل لنقطة الركوب',
  ride_started: 'رحلتك بدأت',
  ride_completed: 'رحلتك خلصت، قيّم تجربتك',
  ride_cancelled: 'الرحلة اتلغت، افتح المنصة عشان تعرف السبب وترد',
  ride_cancel_review: 'إلغاء مشوار محتاج مراجعة الإدارة',
  ride_cancel_commission_charged: 'اتفرضت عمولة المنصة على مشوار ملغي، راجع مستحقاتك',
  ride_cancel_commission_waived: 'الإدارة أعفتك من عمولة مشوار ملغي',
  ride_offer: 'وصلك عرض سعر جديد لرحلتك',
  offer_received: 'وصلك عرض سعر جديد لرحلتك',
  offer_accepted: 'تم قبول عرض السعر ورحلتك اتأكدت',
  driver_rated: 'العميل قيّم رحلتك',
  rider_rated: 'الكابتن قيّم رحلتك',
  complaint_created: 'وصلت شكوى جديدة محتاجة مراجعة',
  complaint_updated: 'في تحديث على شكواك من إدارة سكة',
  driver_verification_submitted: 'وصل طلب توثيق سائق جديد',
  driver_verification_reviewed: 'في تحديث على طلب توثيقك كسائق',
  safety_alert: 'في تنبيه أمان مهم في سكة',
  safety_alert_update: 'في تحديث على تنبيه الأمان',
  audio_consent: 'في طلب موافقة على التسجيل الصوتي في رحلتك',
  audio_recording_started: 'بدأ التسجيل الصوتي في رحلتك',
  audio_recording_stopped: 'توقف التسجيل الصوتي في رحلتك',
  lost_item_reported: 'وصل بلاغ عن حاجة مفقودة في رحلة',
  lost_item_message: 'وصلك رد جديد بخصوص الحاجة المفقودة',
  lost_item_status: 'في تحديث على بلاغ الحاجة المفقودة',
  family_invitation: 'وصلك دعوة للانضمام لحساب عائلي في سكة',
  family_invitation_response: 'في رد على دعوة الحساب العائلي',
  family_updated: 'في تحديث على الحساب العائلي',
  family_removed: 'اتشلت من الحساب العائلي في سكة',
  fare_split_invite: 'اتدعيت لتقسيم أجرة رحلة',
  fare_split_paid: 'تم دفع حصتك من أجرة الرحلة',
  tip_received: 'وصلك إكرامية في محفظتك',
  withdrawal_paid: 'طلب السحب بتاعك اتعالج',
  withdrawal_rejected: 'طلب السحب بتاعك اترفض والمبلغ رجع لمحفظتك',
  manual_transfer_approved: 'تم اعتماد طلب الشحن/التحويل بتاعك',
  manual_transfer_rejected: 'طلب الشحن/التحويل بتاعك اترفض',
  email_changed: 'تم تغيير إيميل حسابك في سكة',
  phone_changed: 'تم تغيير رقم موبايل حسابك في سكة',
  password_changed: 'تم تغيير كلمة مرور حسابك في سكة',
  delivery_requested: 'في طلب توصيل طرد جديد قريب منك',
  delivery_offer_received: 'وصلك عرض سعر جديد لتوصيل الطرد',
  delivery_offer_accepted: 'تم قبول عرض توصيل الطرد',
  delivery_accepted: 'الكابتن قبل توصيل الطرد',
  delivery_picked_up: 'الكابتن استلم الطرد',
  delivery_delivered: 'الطرد اتسلّم بنجاح',
  delivery_cancelled: 'طلب توصيل الطرد اتلغى',
  delivery_message: 'وصلك رسالة جديدة بخصوص توصيل الطرد',
  company_invite: 'وصلك دعوة للانضمام لحساب شركة في سكة',
  company_invite_response: 'في رد على دعوة حساب الشركة',
  contest_prize: 'مبروك، كسبت جائزة في مسابقة سكة',
  ad_approved: 'تم اعتماد إعلانك في سكة',
  ad_rejected: 'إعلانك في سكة اترفض',
  shop_order_new: 'وصلك طلب جديد في محلك',
  shop_order_available: 'في طلب محل جديد متاح للتوصيل',
  shop_order_accepted: 'المحل قبل طلبك',
  shop_order_rejected: 'المحل رفض طلبك',
  shop_order_driver: 'في تحديث على كابتن توصيل طلب المحل',
  shop_order_picked_up: 'الكابتن استلم طلب المحل',
  shop_order_delivered: 'طلب المحل اتسلّم بنجاح',
  shop_order_cancelled: 'طلب المحل اتلغى',
  recurring_ride_scheduled: 'مشوارك المتكرر اتجدول',
  rental_offer: 'وصلك عرض جديد لتأجير عربية بسائق',
  rental_offer_accepted: 'تم قبول عرض تأجير العربية',
  rental_cancelled: 'طلب تأجير العربية اتلغى',
  rental_completed: 'طلب تأجير العربية خلص',
  commission_payment_pending: 'وصل تحويل عمولة جديد محتاج مراجعة الإدارة',
  commission_payment_approved: 'اتعتمد تحويل عمولة المنصة بتاعك',
  commission_payment_rejected: 'اترفض تحويل عمولة المنصة، راجع الإدارة',
  commission_due_reminder: 'تذكير: عليك قيمة مستحقة للمنصة، افتح المحفظة وحوّلها',
  commission_overdue_warning: 'إنذار: حوّل عمولة المنصة المستحقة فورًا قبل إغلاق حسابك',
  commission_account_closed: 'اتغلق حسابك لعدم تحويل عمولة المنصة، ادفع الغرامة والمستحق لتشغيله',
  commission_permanent_ban: 'اتغلق حسابك نهائيًا واتحظرت بياناتك ولوحة سيارتك من المنصة',
  commission_account_reopened: 'اتفتح حسابك تاني بعد دفع الغرامة وعمولة المنصة',
  driver_admin_confirmed: 'تم تأكيد حسابك كسائق في سكة، تقدر تستقبل طلبات دلوقتي',
  driver_admin_rejected: 'تم رفض قبولك في المنصة، افتح الإشعار عشان تشوف الأسباب',
  driver_confirmation_due_soon: 'حساب سائق لازم يتأكد من الإدارة خلال 24 ساعة والمهلة قربت تخلص',
  driver_confirmation_overdue: 'عدّت 24 ساعة وحساب سائق لسه ما اتأكدش من الإدارة',
  driver_arrived_geofence: 'السائق وصل مكان العميل واتسجل الوصول بالتتبع',
  driver_near_pickup_warning: 'تحذير: السائق بقى على بعد 10–20 متر من العميل',
  ride_cancel_warning: 'إنذار إلغاء من إدارة سكة، راجع الإشعار',
  ride_cancel_exempt: 'الإدارة راجعت سبب الإلغاء وأعفتك من القيمة المستحقة',
  ride_cancel_due: 'الإدارة راجعت سبب الإلغاء وعليك قيمة مستحقة',
  cancellation_permanent_ban: 'اتحظرت نهائيًا بعد 6 إنذارات إلغاء، واتحظرت لوحتك وبياناتك',
};

// إنذارات عمولة المنصة وتبعاتها: أيقونة وصوت إنذار مخصوصين.
const WARNING_PUSH_TYPES = new Set([
  'commission_overdue_warning',
  'commission_account_closed',
  'commission_permanent_ban',
  'driver_near_pickup_warning',
  'ride_cancel_warning',
  'cancellation_permanent_ban',
]);

function createPushService({
  query,
  one,
  many,
  env = process.env,
  fetchImpl = globalThis.fetch,
  logger = console,
  now = () => Date.now(),
} = {}) {
  const vapid = vapidConfigFromEnv(env);
  const enabled = Boolean(vapid);

  function publicDevice(row) {
    let host = null;
    try {
      host = new URL(row.endpoint).host;
    } catch { /* endpoint محفوظ كان صالحًا وقت الاشتراك */ }
    // لا endpoint كامل ولا مفاتيح في أي رد: المضيف وبيانات الجهاز تكفي للإدارة.
    return {
      id: row.id,
      endpoint_host: host,
      user_agent: row.user_agent || null,
      expiration_time: row.expiration_time || null,
      last_success_at: row.last_success_at || null,
      created_at: row.created_at || null,
      updated_at: row.updated_at || null,
    };
  }

  async function subscribe(userId, input, userAgent = null) {
    if (!enabled) return { ok: false, status: 503, error: 'إشعارات المتصفح مش مفعّلة على السيرفر لسه' };
    const subscription = validateSubscription(input);
    if (!subscription) return { ok: false, status: 400, error: 'بيانات اشتراك الإشعارات مش صحيحة' };
    const agent = typeof userAgent === 'string' ? userAgent.trim().slice(0, 300) || null : null;
    const stamp = new Date(now()).toISOString();
    // endpoint فريد: إعادة الاشتراك من نفس الجهاز تحدّث الصف، ولو الجهاز
    // انتقل لحساب آخر على نفس المتصفح ينتقل الاشتراك لصاحبه الجديد.
    const row = await one(
      `INSERT INTO push_subscriptions
         (user_id, endpoint, p256dh, auth, expiration_time, user_agent, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         expiration_time = EXCLUDED.expiration_time,
         user_agent = EXCLUDED.user_agent,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [userId, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth,
        subscription.expirationTime, agent, stamp],
    );
    return { ok: true, device: publicDevice(row) };
  }

  async function unsubscribe(userId, { endpoint = null, id = null } = {}) {
    if (typeof endpoint === 'string' && endpoint.trim()) {
      const result = await query(
        'DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
        [userId, endpoint.trim()],
      );
      return { ok: true, removed: Number(result?.rowCount || 0) };
    }
    const deviceId = Number(id);
    if (Number.isInteger(deviceId) && deviceId > 0) {
      const result = await query(
        'DELETE FROM push_subscriptions WHERE user_id = $1 AND id = $2',
        [userId, deviceId],
      );
      return { ok: true, removed: Number(result?.rowCount || 0) };
    }
    return { ok: false, status: 400, error: 'حدد endpoint أو id الجهاز اللي هتلغي اشتراكه' };
  }

  async function listDevices(userId) {
    const rows = await many(
      'SELECT * FROM push_subscriptions WHERE user_id = $1 ORDER BY id DESC',
      [userId],
    );
    return rows.map(publicDevice);
  }

  // إرسال خام لاشتراك واحد. يعيد {status, ok, gone} ولا يرمي أبدًا.
  async function sendToSubscription(row, payload, { ttlSeconds = 3600, urgency = 'normal' } = {}) {
    try {
      const body = encryptPushPayload(
        { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
        JSON.stringify(payload),
      );
      const response = await fetchImpl(row.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${vapidJwt(vapid, row.endpoint, now())}, k=${vapid.publicKey}`,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(Math.max(0, Math.min(2419200, Math.floor(ttlSeconds) || 0))),
          Urgency: ['very-low', 'low', 'normal', 'high'].includes(urgency) ? urgency : 'normal',
        },
        body,
      });
      const status = Number(response?.status || 0);
      return { status, ok: status >= 200 && status < 300, gone: status === 404 || status === 410 };
    } catch (err) {
      if (logger && typeof logger.error === 'function') {
        logger.error('Web Push send failed:', err.message);
      }
      return { status: 0, ok: false, gone: false };
    }
  }

  // Hook المنسق: يُستدعى بعد حفظ إشعار/بث SSE. لا يرمي أبدًا، والمعطّل
  // يعيد نتيجة نظيفة. اشتراكات 404/410 تُحذف فورًا.
  async function sendPushToUser(userId, input = {}, options = {}) {
    if (!enabled) return { enabled: false, sent: 0, failed: 0, removed: 0 };
    if (!userId) return { enabled: true, sent: 0, failed: 0, removed: 0 };
    const payload = safePushPayload(input);
    let rows;
    try {
      rows = await many(
        'SELECT * FROM push_subscriptions WHERE user_id = $1 ORDER BY id DESC',
        [userId],
      );
    } catch (err) {
      if (logger && typeof logger.error === 'function') {
        logger.error('Web Push lookup failed:', err.message);
      }
      return { enabled: true, sent: 0, failed: 0, removed: 0 };
    }
    let sent = 0;
    let failed = 0;
    let removed = 0;
    for (const row of rows) {
      const result = await sendToSubscription(row, payload, options);
      const stamp = new Date(now()).toISOString();
      try {
        if (result.gone) {
          await query('DELETE FROM push_subscriptions WHERE id = $1', [row.id]);
          removed += 1;
        } else if (result.ok) {
          sent += 1;
          await query(
            'UPDATE push_subscriptions SET last_success_at = $2, updated_at = $2 WHERE id = $1',
            [row.id, stamp],
          );
        } else {
          failed += 1;
          await query(
            'UPDATE push_subscriptions SET last_failure_at = $2, updated_at = $2 WHERE id = $1',
            [row.id, stamp],
          );
        }
      } catch { /* تنظيف/ختم الوقت لا يفشل الإرسال */ }
    }
    return { enabled: true, sent, failed, removed };
  }

  // يحوّل إشعار المنصة (نفس شكل notifier.notifyUser) لحمولة push آمنة.
  // النص الافتراضي عام حسب النوع حتى لا تتسرب بيانات خاصة لشاشة القفل؛
  // إعلان تحديث المنصة وحده يمرر نصًا عامًا صريحًا برقم الإصدار.
  async function notify(userId, { type, rideId = null, push = null } = {}) {
    const explicit = push && typeof push === 'object' ? push : {};
    const warning = WARNING_PUSH_TYPES.has(type);
    return sendPushToUser(userId, {
      title: explicit.title || (warning ? 'إنذار من سكة' : 'Sikka Safe Speed'),
      body: explicit.body || PUSH_TEXT_BY_TYPE[type] || 'عندك تحديث جديد في سكة',
      url: explicit.url || (rideId ? `/?ride=${encodeURIComponent(rideId)}` : '/'),
      tag: explicit.tag || (type ? `sikka-${type}` : 'sikka'),
      kind: warning ? 'warning' : '',
    }, {
      urgency: explicit.urgency || (type === 'ride_call' || warning ? 'high' : 'normal'),
      ttlSeconds: explicit.ttlSeconds || (type === 'ride_call' ? 60 : warning ? 21600 : 3600),
    });
  }

  return {
    enabled,
    publicKey: enabled ? vapid.publicKey : null,
    subscribe,
    unsubscribe,
    listDevices,
    sendPushToUser,
    notify,
    // للاختبار/التشخيص فقط: لا يكشف المفتاح الخاص أبدًا.
    config: () => ({ enabled, public_key: enabled ? vapid.publicKey : null }),
  };
}

// Hook جاهز للربط بالإشعارات عند المنسق، مثلًا:
//   const pushHook = createPushNotificationHook(pushService);
//   // بعد notifier.notifyUser(userId, payload): void pushHook(userId, payload);
function createPushNotificationHook(pushService) {
  return async (userId, notification = {}) => {
    try {
      if (!pushService || typeof pushService.notify !== 'function') {
        return { enabled: false, sent: 0, failed: 0, removed: 0 };
      }
      return await pushService.notify(userId, notification);
    } catch {
      return { enabled: false, sent: 0, failed: 0, removed: 0 };
    }
  };
}

module.exports = {
  PUSH_SCHEMA_SQL,
  ensurePushSchema,
  createPushService,
  createPushNotificationHook,
  generateVapidKeys,
  vapidConfigFromEnv,
  vapidJwt,
  encryptPushPayload,
  validateSubscription,
  safePushPayload,
  PUSH_TEXT_BY_TYPE,
  WARNING_PUSH_TYPES,
};
