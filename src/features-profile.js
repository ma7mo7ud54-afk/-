const express = require('express');
const bcrypt = require('bcryptjs');
const { normalizePhone, normalizeEmail } = require('./auth');

// ===== البروفايل: صورة، مدينة، أنواع مشاوير السائق، تغيير إيميل/موبايل/كلمة مرور =====
// المنسق يركّب الـrouter على /api ويضيف الـschema:
//   users.avatar_data_url TEXT, avatar_updated_at TIMESTAMPTZ, city TEXT,
//   driver_types JSONB DEFAULT '["city","intercity"]'
//   contact_change_requests(id, user_id, channel CHECK email/phone, new_value,
//                           created_at, expires_at, consumed_at)
// وotpService يدعم purpose: email_change / phone_change / password_change.

const PHONE_RE = /^01[0125][0-9]{8}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_AVATAR_BYTES = 300 * 1024; // حد صارم بعد فك base64
const DRIVER_TYPES = ['city', 'intercity'];
const REQUEST_TTL_MINUTES = 15;
const RATE_LIMIT_COOLDOWN_MS = 60 * 1000; // طلب كل دقيقة
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // و5 طلبات في الساعة
const RATE_LIMIT_MAX_PER_HOUR = 5;
const PASSWORD_CODE_COOLDOWN_MS = 60 * 1000;

// مدن/محافظات مصرية معروفة: الاسم العربي هو اللي بيتحفظ، واللاتيني alias مقبول.
const EGYPT_CITIES = [
  ['القاهرة', 'Cairo'], ['الجيزة', 'Giza'], ['الإسكندرية', 'Alexandria'],
  ['المنصورة', 'Mansoura'], ['طنطا', 'Tanta'], ['الزقازيق', 'Zagazig'],
  ['الإسماعيلية', 'Ismailia'], ['بورسعيد', 'Port Said'], ['السويس', 'Suez'],
  ['أسيوط', 'Assiut'], ['المنيا', 'Minya'], ['سوهاج', 'Sohag'],
  ['قنا', 'Qena'], ['الأقصر', 'Luxor'], ['أسوان', 'Aswan'],
  ['بني سويف', 'Beni Suef'], ['الفيوم', 'Fayoum'], ['دمياط', 'Damietta'],
  ['كفر الشيخ', 'Kafr El Sheikh'], ['شبين الكوم', 'Shibin El Kom'],
  ['بنها', 'Banha'], ['دمنهور', 'Damanhur'], ['العريش', 'Arish'],
  ['الغردقة', 'Hurghada'], ['شرم الشيخ', 'Sharm El Sheikh'],
  ['مرسى مطروح', 'Marsa Matruh'], ['الوادي الجديد', 'New Valley'],
  ['حلوان', 'Helwan'], ['6 أكتوبر', '6th of October'],
  ['مدينة نصر', 'Nasr City'], ['مصر الجديدة', 'Heliopolis'],
  ['المعادي', 'Maadi'], ['شبرا الخيمة', 'Shubra El Kheima'],
  ['المحلة الكبرى', 'El Mahalla El Kubra'], ['العاشر من رمضان', '10th of Ramadan'],
  ['السادات', 'Sadat City'], ['برج العرب', 'Borg El Arab'],
  ['المنيا الجديدة', 'New Minya'], ['أسيوط الجديدة', 'New Assiut'],
  ['سوهاج الجديدة', 'New Sohag'], ['طيبة الجديدة', 'New Thebes'],
  ['العاصمة الإدارية', 'New Administrative Capital'],
];

function canonicalCity(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  if (text.length < 2 || text.length > 60) return null;
  const lower = text.toLowerCase();
  for (const [arabic, latin] of EGYPT_CITIES) {
    if (text === arabic || lower === latin.toLowerCase()) return arabic;
  }
  // نص حر: حروف عربي/لاتيني ومسافات وشرطة بس، من غير أرقام أو رموز.
  if (!/^[\u0621-\u064A\u066E-\u06D3A-Za-z][\u0621-\u064A\u066E-\u06D3A-Za-z\s-]*$/.test(text)) {
    return null;
  }
  return text;
}

function parseDriverTypes(value) {
  let types = value;
  if (typeof types === 'string') {
    try { types = JSON.parse(types); } catch { types = null; }
  }
  if (!Array.isArray(types)) return [...DRIVER_TYPES];
  const clean = DRIVER_TYPES.filter((type) => types.includes(type));
  return clean.length ? clean : [...DRIVER_TYPES];
}

// تحقق صارم من صورة البروفايل: نوع مسموح + base64 سليم + حجم + magic bytes.
function validateAvatarDataUrl(value) {
  if (typeof value !== 'string') return { error: 'ابعت صورة البروفايل كـ image_data_url' };
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(value.trim());
  if (!match) {
    return { error: 'الصورة لازم تكون JPEG أو PNG أو WebP بصيغة data URL' };
  }
  const [, mimeSubtype, rawBase64] = match;
  const base64 = rawBase64.replace(/\s+/g, '');
  if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return { error: 'بيانات الصورة مش سليمة' };
  }
  const buffer = Buffer.from(base64, 'base64');
  // إعادة الترميز لازم تطابق الأصل، وإلا الـbase64 فيه حشو/تلاعب.
  if (buffer.toString('base64') !== base64) {
    return { error: 'بيانات الصورة مش سليمة' };
  }
  if (buffer.length > MAX_AVATAR_BYTES) {
    return { error: 'الصورة كبيرة؛ الحد الأقصى 300KB', status: 413 };
  }
  const magicOk =
    (mimeSubtype === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (mimeSubtype === 'png' &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (mimeSubtype === 'webp' &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!magicOk) {
    return { error: 'محتوى الملف مش صورة من النوع المعلن' };
  }
  return { dataUrl: `data:image/${mimeSubtype};base64,${base64}`, bytes: buffer.length };
}

function createProfileRouter({
  query, one, many, tx, requireAuth, requireAdmin,
  publicUser, signToken, issueAuth, otpService, notifier,
  now = Date.now,
} = {}) {
  const router = express.Router();
  void query; // موجود في العقد للتوافق؛ العمليات هنا RETURNING فتستخدم one/many.
  void requireAdmin; // مفيش مسارات إدارة في الحزمة دي.

  const passwordCodeSentAt = new Map(); // userId -> timestamp (cooldown كود كلمة المرور)

  async function currentUser(req) {
    if (req.dbUser) return req.dbUser;
    return one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  }

  function userPayload(user) {
    if (!user) return null;
    if (typeof publicUser === 'function') return publicUser(user);
    return {
      id: user.id, full_name: user.full_name, phone: user.phone,
      email: user.email, role: user.role,
      is_driver: user.role === 'driver',
      vehicle_model: user.vehicle_model || null,
      vehicle_color: user.vehicle_color || null,
      plate_number: user.plate_number || null,
      driver_verification_status: user.driver_verification_status || 'unverified',
    };
  }

  function profilePayload(user) {
    const avatar = user?.avatar_data_url || null;
    return {
      user: userPayload(user),
      avatar_data_url: avatar,
      avatar_updated_at: user?.avatar_updated_at || null,
      has_avatar: Boolean(avatar),
      city: user?.city || null,
      driver_types: parseDriverTypes(user?.driver_types),
      driver_verification_status: user?.driver_verification_status || 'unverified',
    };
  }

  async function notify(userId, payload) {
    if (!userId || !notifier || typeof notifier.notifyUser !== 'function') return null;
    try {
      return await notifier.notifyUser(userId, payload);
    } catch {
      return null; // فشل الإشعار لا يلغي تغييرًا تم حفظه.
    }
  }

  function withTx(fn) {
    return typeof tx === 'function' ? tx(fn) : fn(null);
  }

  function otpSendError(res, err) {
    const status = Number(err?.status) || 502;
    return res.status(status).json({
      error: err?.message || 'مش قادرين نبعت الكود دلوقتي، حاول تاني',
    });
  }

  // Rate limit من جدول الطلبات نفسه: طلب كل دقيقة و5 في الساعة لكل مستخدم وقناة.
  async function checkRateLimit(userId, channel) {
    const rows = await many(
      `SELECT created_at FROM contact_change_requests
       WHERE user_id = $1 AND channel = $2
       ORDER BY created_at DESC LIMIT $3`,
      [userId, channel, RATE_LIMIT_MAX_PER_HOUR],
    );
    const times = rows
      .map((row) => new Date(row.created_at).getTime())
      .filter((time) => Number.isFinite(time));
    const at = now();
    if (times.length && at - times[0] < RATE_LIMIT_COOLDOWN_MS) {
      return 'استنى دقيقة قبل ما تطلب كود جديد';
    }
    const inWindow = times.filter((time) => at - time < RATE_LIMIT_WINDOW_MS);
    if (inWindow.length >= RATE_LIMIT_MAX_PER_HOUR) {
      return 'طلبت أكواد كتير في آخر ساعة؛ حاول بعد شوية';
    }
    return null;
  }

  // طلب جديد يلغي أي طلب معلّق قبله لنفس القناة (consumed_at بدل الحذف
  // عشان سجل الـrate limit يفضل محفوظ في الجدول).
  async function createChangeRequest(userId, channel, newValue) {
    return withTx(async (client) => {
      await one(
        `UPDATE contact_change_requests SET consumed_at = NOW()
         WHERE user_id = $1 AND channel = $2 AND consumed_at IS NULL
         RETURNING id`,
        [userId, channel],
        client,
      );
      return one(
        `INSERT INTO contact_change_requests (user_id, channel, new_value, expires_at)
         VALUES ($1, $2, $3, NOW() + ($4 || ' minutes')::interval)
         RETURNING *`,
        [userId, channel, newValue, String(REQUEST_TTL_MINUTES)],
        client,
      );
    });
  }

  async function pendingChangeRequest(userId, channel) {
    return one(
      `SELECT * FROM contact_change_requests
       WHERE user_id = $1 AND channel = $2 AND consumed_at IS NULL
         AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [userId, channel],
    );
  }

  async function discardChangeRequest(id) {
    // فشل إرسال الكود: امسح الطلب عشان ما يتحسبش على الـrate limit.
    try {
      await one('DELETE FROM contact_change_requests WHERE id = $1 RETURNING id', [id]);
    } catch { /* الطلب هيتنتهي صلاحيته لوحده */ }
  }

  // ---------- البروفايل ----------
  router.get('/features/profile', requireAuth, async (req, res) => {
    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
    return res.json(profilePayload(user));
  });

  // حد جسم أكبر للمسار ده بس (صورة 300KB ≈ 400KB base64).
  // ملحوظة للمنسق: لو express.json() العام بحد 100KB شغال قبل الـrouter،
  // الطلب هيترفض 413 قبل ما يوصل هنا؛ لازم رفع الحد العام أو تركيب الـrouter قبله.
  const avatarJson = express.json({ limit: '768kb' });
  router.post('/features/profile/avatar', requireAuth, avatarJson, async (req, res) => {
    const checked = validateAvatarDataUrl(req.body?.image_data_url);
    if (checked.error) {
      return res.status(checked.status || 400).json({ error: checked.error });
    }
    const updated = await one(
      `UPDATE users SET avatar_data_url = $1, avatar_updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [checked.dataUrl, req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'الحساب مش موجود' });
    return res.json({
      ok: true,
      has_avatar: true,
      avatar_data_url: updated.avatar_data_url,
      avatar_updated_at: updated.avatar_updated_at || null,
      bytes: checked.bytes,
    });
  });

  router.delete('/features/profile/avatar', requireAuth, async (req, res) => {
    const updated = await one(
      `UPDATE users SET avatar_data_url = NULL, avatar_updated_at = NOW()
       WHERE id = $1 RETURNING id`,
      [req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'الحساب مش موجود' });
    return res.json({ ok: true, has_avatar: false, avatar_data_url: null });
  });

  router.post('/features/profile/city', requireAuth, async (req, res) => {
    const city = canonicalCity(req.body?.city);
    if (!city) {
      return res.status(400).json({ error: 'دخّل مدينة صحيحة من 2 لـ60 حرف' });
    }
    const updated = await one(
      'UPDATE users SET city = $1 WHERE id = $2 RETURNING *',
      [city, req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'الحساب مش موجود' });
    return res.json({ ok: true, city: updated.city });
  });

  // ---------- أنواع مشاوير السائق ----------
  router.post('/features/profile/driver-types', requireAuth, async (req, res) => {
    const raw = req.body?.types;
    if (!Array.isArray(raw) || !raw.length ||
        raw.some((type) => !DRIVER_TYPES.includes(type))) {
      return res.status(400).json({
        error: 'اختار نوع مشوار واحد على الأقل: city أو intercity',
      });
    }
    const types = DRIVER_TYPES.filter((type) => raw.includes(type));

    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
    const isDriver = user.role === 'driver';
    const hasVehicle = Boolean(
      String(user.vehicle_model || '').trim() && String(user.plate_number || '').trim(),
    );
    if (!isDriver) {
      return res.status(403).json({
        error: 'أنواع مشاوير السائق لحسابات السائقين بس، ونوع الحساب ثابت من التسجيل',
        code: 'driver_only',
      });
    }
    if (!hasVehicle) {
      return res.status(409).json({
        error: 'سجّل بيانات عربيتك الأول',
        code: 'needs_vehicle_data',
      });
    }

    const updated = await one(
      `UPDATE users
       SET driver_types = $1::jsonb, is_driver = TRUE
       WHERE id = $2 RETURNING *`,
      [JSON.stringify(types), req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'الحساب مش موجود' });

    const payload = {
      ok: true,
      driver_types: parseDriverTypes(updated.driver_types),
      is_driver: true,
      role: updated.role,
      user: userPayload(updated),
    };
    // الدور اتغير في التوكن، فبنرجع توكن جديد لو signToken متاح.
    if (typeof issueAuth === 'function') payload.token = issueAuth(res, updated, req.sessionId);
    else if (typeof signToken === 'function') payload.token = signToken(updated);
    return res.json(payload);
  });

  // ---------- تغيير الإيميل ----------
  router.post('/features/profile/change-email', requireAuth, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'دخّل إيميل صحيح' });
    }
    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
    if (normalizeEmail(user.email) === email) {
      return res.status(400).json({ error: 'ده إيميلك الحالي بالفعل' });
    }
    const taken = await one(
      'SELECT id FROM users WHERE lower(email) = $1 AND id <> $2',
      [email, req.user.id],
    );
    if (taken) {
      return res.status(409).json({ error: 'الإيميل ده مستخدم في حساب تاني' });
    }
    const limited = await checkRateLimit(req.user.id, 'email');
    if (limited) return res.status(429).json({ error: limited });

    const request = await createChangeRequest(req.user.id, 'email', email);
    try {
      await otpService.send(user.phone, {
        channel: 'email', recipient: email, purpose: 'email_change',
      });
    } catch (err) {
      await discardChangeRequest(request.id);
      return otpSendError(res, err);
    }
    return res.json({
      ok: true,
      channel: 'email',
      email,
      message: 'بعتنا كود تأكيد على الإيميل الجديد',
      expires_at: request.expires_at || null,
    });
  });

  router.post('/features/profile/change-email/confirm', requireAuth, async (req, res) => {
    const code = typeof req.body?.code === 'string' || typeof req.body?.code === 'number'
      ? String(req.body.code).trim() : '';
    if (!code) return res.status(400).json({ error: 'دخّل كود التأكيد' });

    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
    const request = await pendingChangeRequest(req.user.id, 'email');
    if (!request) {
      return res.status(400).json({ error: 'اطلب كود تغيير إيميل جديد الأول' });
    }

    const verified = await otpService.verify(user.phone, code, {
      channel: 'email', purpose: 'email_change',
    });
    if (!verified?.ok) {
      return res.status(verified?.status || 400)
        .json({ error: verified?.error || 'الكود غلط' });
    }

    const taken = await one(
      'SELECT id FROM users WHERE lower(email) = $1 AND id <> $2',
      [request.new_value, req.user.id],
    );
    if (taken) {
      return res.status(409).json({ error: 'الإيميل ده مستخدم في حساب تاني' });
    }

    let updated;
    try {
      updated = await withTx(async (client) => {
        const saved = await one(
          `UPDATE users SET email = $1, email_verified = TRUE
           WHERE id = $2 RETURNING *`,
          [request.new_value, req.user.id],
          client,
        );
        await one(
          `UPDATE contact_change_requests SET consumed_at = NOW()
           WHERE id = $1 RETURNING id`,
          [request.id],
          client,
        );
        return saved;
      });
    } catch (err) {
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'الإيميل ده مستخدم في حساب تاني' });
      }
      throw err;
    }

    await notify(req.user.id, {
      type: 'email_changed',
      message: 'اتغيّر إيميل حسابك على Sikka وتم تأكيده',
      dedupeKey: `email-change:${request.id}:user:${req.user.id}`,
      extra: { contact_change_request_id: request.id },
    });
    return res.json({
      ok: true,
      email: updated.email,
      email_verified: true,
      user: userPayload(updated),
    });
  });

  // ---------- تغيير الموبايل ----------
  router.post('/features/profile/change-phone', requireAuth, async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    if (!PHONE_RE.test(phone)) {
      return res.status(400).json({ error: 'دخّل رقم موبايل مصري صحيح' });
    }
    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
    if (normalizePhone(user.phone) === phone) {
      return res.status(400).json({ error: 'ده رقم موبايلك الحالي بالفعل' });
    }
    const taken = await one(
      'SELECT id FROM users WHERE phone = $1 AND id <> $2',
      [phone, req.user.id],
    );
    if (taken) {
      return res.status(409).json({ error: 'الرقم ده مستخدم في حساب تاني' });
    }
    const limited = await checkRateLimit(req.user.id, 'phone');
    if (limited) return res.status(429).json({ error: limited });

    const request = await createChangeRequest(req.user.id, 'phone', phone);
    try {
      // otpService بيخزن الكود برقم الموبايل، فالمفتاح هنا الرقم الجديد نفسه.
      await otpService.send(phone, { channel: 'whatsapp', purpose: 'phone_change' });
    } catch (err) {
      await discardChangeRequest(request.id);
      return otpSendError(res, err);
    }
    return res.json({
      ok: true,
      channel: 'whatsapp',
      phone,
      message: 'بعتنا كود تأكيد واتساب على الرقم الجديد',
      expires_at: request.expires_at || null,
    });
  });

  router.post('/features/profile/change-phone/confirm', requireAuth, async (req, res) => {
    const code = typeof req.body?.code === 'string' || typeof req.body?.code === 'number'
      ? String(req.body.code).trim() : '';
    if (!code) return res.status(400).json({ error: 'دخّل كود التأكيد' });

    const request = await pendingChangeRequest(req.user.id, 'phone');
    if (!request) {
      return res.status(400).json({ error: 'اطلب كود تغيير موبايل جديد الأول' });
    }

    const verified = await otpService.verify(request.new_value, code, {
      channel: 'whatsapp', purpose: 'phone_change',
    });
    if (!verified?.ok) {
      return res.status(verified?.status || 400)
        .json({ error: verified?.error || 'الكود غلط' });
    }

    const taken = await one(
      'SELECT id FROM users WHERE phone = $1 AND id <> $2',
      [request.new_value, req.user.id],
    );
    if (taken) {
      return res.status(409).json({ error: 'الرقم ده مستخدم في حساب تاني' });
    }

    let updated;
    try {
      updated = await withTx(async (client) => {
        const saved = await one(
          `UPDATE users SET phone = $1, phone_verified = TRUE
           WHERE id = $2 RETURNING *`,
          [request.new_value, req.user.id],
          client,
        );
        await one(
          `UPDATE contact_change_requests SET consumed_at = NOW()
           WHERE id = $1 RETURNING id`,
          [request.id],
          client,
        );
        return saved;
      });
    } catch (err) {
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'الرقم ده مستخدم في حساب تاني' });
      }
      throw err;
    }

    await notify(req.user.id, {
      type: 'phone_changed',
      message: 'اتغيّر رقم موبايل حسابك على Sikka وتم تأكيده',
      dedupeKey: `phone-change:${request.id}:user:${req.user.id}`,
      extra: { contact_change_request_id: request.id },
    });
    const payload = {
      ok: true,
      phone: updated.phone,
      phone_verified: true,
      user: userPayload(updated),
    };
    // توكن جديد عشان الجلسة ما تتكسرش بعد تغيير الرقم.
    if (typeof issueAuth === 'function') payload.token = issueAuth(res, updated, req.sessionId);
    else if (typeof signToken === 'function') payload.token = signToken(updated);
    return res.json(payload);
  });

  // ---------- تغيير كلمة المرور بكود إيميل ----------
  const PASSWORD_GENERIC_ERROR = 'مش قادرين نكمل طلب تغيير كلمة المرور بالبيانات دي';

  router.post('/features/profile/password-code', requireAuth, async (req, res) => {
    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });
    const email = normalizeEmail(req.body?.email);
    // خطأ عام لو الإيميل مش مطابق لإيميل الحساب، من غير كشف أي معلومة.
    if (!user.email || email !== normalizeEmail(user.email)) {
      return res.status(400).json({ error: PASSWORD_GENERIC_ERROR });
    }
    const lastSent = passwordCodeSentAt.get(req.user.id) || 0;
    if (now() - lastSent < PASSWORD_CODE_COOLDOWN_MS) {
      return res.status(429).json({ error: 'استنى دقيقة قبل ما تطلب كود جديد' });
    }
    try {
      await otpService.send(user.phone, {
        channel: 'email', recipient: user.email, purpose: 'password_change',
      });
    } catch (err) {
      return otpSendError(res, err);
    }
    passwordCodeSentAt.set(req.user.id, now());
    return res.json({
      ok: true,
      channel: 'email',
      message: 'بعتنا كود تغيير كلمة المرور على إيميل حسابك',
    });
  });

  router.post('/features/profile/password', requireAuth, async (req, res) => {
    const user = await currentUser(req);
    if (!user) return res.status(404).json({ error: 'الحساب مش موجود' });

    const email = normalizeEmail(req.body?.email);
    if (!user.email || email !== normalizeEmail(user.email)) {
      return res.status(400).json({ error: PASSWORD_GENERIC_ERROR });
    }
    const code = typeof req.body?.code === 'string' || typeof req.body?.code === 'number'
      ? String(req.body.code).trim() : '';
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
    const confirmPassword = typeof req.body?.confirm_password === 'string'
      ? req.body.confirm_password : '';
    // فحص كلمة المرور قبل التحقق من الكود عشان ما نحرقش محاولات الكود على خطأ إدخال.
    if (newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'كلمة المرور لازم تكون 8 حروف على الأقل' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'تأكيد كلمة المرور مش مطابق' });
    }
    if (!code) return res.status(400).json({ error: 'دخّل كود التأكيد' });

    const verified = await otpService.verify(user.phone, code, {
      channel: 'email', purpose: 'password_change',
    });
    if (!verified?.ok) {
      return res.status(verified?.status || 400)
        .json({ error: verified?.error || 'الكود غلط' });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    const updated = await one(
      'UPDATE users SET password_hash = $1 WHERE id = $2 RETURNING *',
      [hash, req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'الحساب مش موجود' });
    passwordCodeSentAt.delete(req.user.id);

    await notify(req.user.id, {
      type: 'password_changed',
      message: 'اتغيّرت كلمة مرور حسابك على Sikka',
      dedupeKey: `password-change:${req.user.id}:${now()}`,
      extra: {},
    });
    return res.json({ ok: true, message: 'اتغيّرت كلمة المرور بنجاح' });
  });

  return router;
}

module.exports = {
  createProfileRouter,
  EGYPT_CITIES,
  MAX_AVATAR_BYTES,
  validateAvatarDataUrl,
  canonicalCity,
};
