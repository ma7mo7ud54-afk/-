const express = require('express');
const bcrypt = require('bcryptjs');
const { OtpError } = require('./otp');
const { verificationState } = require('./verification');
const { findCommissionBan, getAccountLock } = require('./commission-payments');
const { validNationalId, validCompressedPhoto } = require('./profile-completeness');
const { DRIVER_TERMS_VERSION } = require('./driver-terms');

const PHONE_RE = /^01[0125][0-9]{8}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RECOVERY_GENERIC_MESSAGE = 'لو الحساب موجود ومتفعّل، هنبعت كود استعادة على واتساب أو الإيميل اللي دخلته.';

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizePhone(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let phone = String(value).trim().replace(/[\s()-]/g, '');
  if (phone.startsWith('+20')) phone = `0${phone.slice(3)}`;
  else if (phone.startsWith('0020')) phone = `0${phone.slice(4)}`;
  else if (/^201[0125][0-9]{8}$/.test(phone)) phone = `0${phone.slice(2)}`;
  return phone;
}

function parseIdentifier(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  if (raw.includes('@')) {
    const email = normalizeEmail(raw);
    return EMAIL_RE.test(email) ? { type: 'email', value: email, channel: 'email' } : null;
  }
  const phone = normalizePhone(raw);
  return PHONE_RE.test(phone) ? { type: 'phone', value: phone, channel: 'whatsapp' } : null;
}

function createAuthRouter({
  query, one, tx, otpService, signToken, issueAuth, renewAuth, refreshAuth, logoutAuth,
  publicUser, requireAuth,
  now = Date.now,
  recoveryCooldownMs = 60_000,
  recoveryWindowMs = 60 * 60 * 1000,
  recoveryMaxPerIdentifier = 5,
  recoveryMaxPerIp = 10,
  logger = console,
} = {}) {
  const router = express.Router();
  const recoveryAttempts = new Map();
  // إصدار جلسة محفوظة (توكن + كوكي تحديث) مع fallback للاختبارات.
  const issue = (res, user) =>
    (typeof issueAuth === 'function' ? issueAuth(res, user) : signToken(user));

  function verificationPayload(user, extra = {}) {
    const verification = verificationState(user);
    return {
      needs_verification: !verification.verified,
      phone: user.phone,
      email: user.email,
      verification,
      channels: (otpService.enabled || otpService.resendEnabled || otpService.brevoEnabled)
        ? ['whatsapp', 'email'] : ['local'],
      ...extra,
    };
  }

  async function sendPendingCodes(user, clientIp) {
    const state = verificationState(user);
    const errors = [];
    if (!state.phone_verified) {
      try {
        await otpService.send(user.phone, { clientIp, channel: 'whatsapp', purpose: 'verification' });
      } catch (err) { errors.push(err); }
    }
    if (!state.email_verified) {
      if (!user.email) {
        errors.push(new OtpError('لازم تسجل الإيميل الأول عشان نبعت كود تأكيده', 400));
      } else {
        try {
          await otpService.send(user.phone, {
            clientIp, channel: 'email', recipient: user.email, purpose: 'verification',
          });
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

  function accountExists(res) {
    return res.status(409).json({
      error: 'الحساب ده موجود قبل كده. سجّل دخول بالموبايل أو الإيميل، أو استعد كلمة المرور لو نسيتها.',
      account_exists: true,
      actions: ['login', 'forgot_password'],
    });
  }

  async function findByIdentifier(identifier) {
    if (!identifier) return null;
    return identifier.type === 'email'
      ? one('SELECT * FROM users WHERE lower(email) = $1', [identifier.value])
      : one('SELECT * FROM users WHERE phone = $1', [identifier.value]);
  }

  function recoveryAllowed(identifier, ip) {
    const current = now();
    const cutoff = current - recoveryWindowMs;
    for (const [key, times] of recoveryAttempts) {
      const fresh = times.filter((time) => time > cutoff);
      if (fresh.length) recoveryAttempts.set(key, fresh);
      else recoveryAttempts.delete(key);
    }
    const identifierKey = `id:${identifier.type}:${identifier.value}`;
    const ipKey = `ip:${ip || 'unknown'}`;
    const identifierTimes = recoveryAttempts.get(identifierKey) || [];
    const ipTimes = recoveryAttempts.get(ipKey) || [];
    const last = identifierTimes.at(-1);
    if (last && current - last < recoveryCooldownMs) return false;
    if (identifierTimes.length >= recoveryMaxPerIdentifier) return false;
    if (ipTimes.length >= recoveryMaxPerIp) return false;
    recoveryAttempts.set(identifierKey, [...identifierTimes, current]);
    recoveryAttempts.set(ipKey, [...ipTimes, current]);
    return true;
  }

  // ---------- الحسابات ----------

  router.post('/register', async (req, res) => {
    const { full_name, password, role = 'rider' } = req.body || {};
    const phone = normalizePhone(req.body?.phone);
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
    // السائق لازم يدخل رقمه القومي الكامل من التسجيل، وهو شرط
    // اكتمال بياناته قبل ما يقدر يقبل أي طلب.
    const nationalId = role === 'driver' ? validNationalId(req.body?.national_id) : null;
    if (role === 'driver' && !nationalId) {
      return res.status(400).json({
        error: 'دخّل الرقم القومي الكامل (14 رقم) عشان تسجل كسائق',
      });
    }
    const drivingLicensePhoto = role === 'driver'
      ? validCompressedPhoto(req.body?.driving_license_photo_data_url) : null;
    if (role === 'driver' && !drivingLicensePhoto) {
      return res.status(400).json({
        error: 'صوّر رخصة القيادة صورة واضحة عشان تسجل كسائق',
      });
    }
    if (role === 'driver' && (req.body?.driver_terms_accepted !== true
      || req.body?.driver_terms_version !== DRIVER_TERMS_VERSION)) {
      return res.status(400).json({
        error: 'اقرأ شروط السائق واضغط «أنا أوافق على هذه الشروط» عشان تسجل كسائق',
        driver_terms_version: DRIVER_TERMS_VERSION,
      });
    }

    const ban = await findCommissionBan(one, { fullName: full_name, phone, email });
    if (ban) {
      return res.status(403).json({ error: 'الاسم أو البيانات دي محظورة تمامًا من منصة Sikka' });
    }
    const byPhone = await one('SELECT * FROM users WHERE phone = $1', [phone]);
    const byEmail = await one('SELECT * FROM users WHERE lower(email) = $1', [email]);

    if ((byPhone && verificationState(byPhone).verified)
      || (byEmail && verificationState(byEmail).verified)
      || (byEmail && (!byPhone || byEmail.id !== byPhone.id))) {
      return accountExists(res);
    }

    if (byPhone && byPhone.role !== role) {
      return res.status(403).json({
        error: 'الحساب ده مسجل بنوع ثابت من البداية ومش بيتحول لنوع تاني أبدًا',
      });
    }
    if (byPhone) {
      // إعادة محاولة لحساب لم يكتمل تأكيده: حدّث الإيميل إن تغيّر وأعد
      // تأكيده، ثم أرسل أكواد القنوات غير المؤكدة فقط.
      const sameEmail = normalizeEmail(byPhone.email) === email;
      const user = await one(
        `UPDATE users
            SET email = $1,
                email_verified = CASE WHEN $2 THEN email_verified ELSE FALSE END,
                verified = FALSE,
                role = role,
                is_driver = ($5),
                national_id = COALESCE($6, national_id),
                driving_license_photo_data_url =
                  COALESCE($7, driving_license_photo_data_url),
                driver_terms_accepted_at = CASE WHEN $5 THEN NOW()
                  ELSE driver_terms_accepted_at END,
                driver_terms_version = CASE WHEN $5 THEN $8
                  ELSE driver_terms_version END
          WHERE id = $3 RETURNING *`,
        [email, sameEmail, byPhone.id, role, role === 'driver', nationalId,
          drivingLicensePhoto, DRIVER_TERMS_VERSION],
      );
      try {
        await sendPendingCodes(user, req.ip);
      } catch (err) {
        return sendOtpError(res, err, user);
      }
      return res.json(verificationPayload(user));
    }

    // كود إحالة اختياري: يربط المدعو بصاحب الكود، والمكافأة بعد أول رحلة.
    let referrer = null;
    const referralCode = typeof req.body?.referral_code === 'string'
      ? req.body.referral_code.trim().toUpperCase() : '';
    if (referralCode) {
      referrer = await one('SELECT id, phone FROM users WHERE referral_code = $1', [referralCode]);
      if (!referrer) return res.status(400).json({ error: 'كود الإحالة مش صحيح' });
      if (referrer.phone === phone) return res.status(400).json({ error: 'مش ممكن تدعو نفسك' });
    }
    const hash = await bcrypt.hash(password, 10);
    let user;
    try {
      user = await tx(async (client) => {
        const created = await one(
          `INSERT INTO users
             (full_name, phone, email, password_hash, role, is_driver, verified,
              phone_verified, email_verified, referred_by, referral_code, national_id,
              driving_license_photo_data_url, driver_terms_accepted_at,
              driver_terms_version)
           VALUES ($1, $2, $3, $4, $5, $6, FALSE, FALSE, FALSE, $7,
                   'SIKKA-' || upper(substr(md5(random()::text || $2), 1, 6)), $8, $9,
                   CASE WHEN $6 THEN NOW() ELSE NULL END,
                   CASE WHEN $6 THEN $10 ELSE NULL END)
           RETURNING *`,
          [String(full_name).trim(), phone, email, hash, role, role === 'driver',
            referrer ? referrer.id : null, nationalId, drivingLicensePhoto,
            DRIVER_TERMS_VERSION],
          client,
        );
        if (referrer) {
          await query(
            `INSERT INTO referrals (referrer_id, referred_id, code)
             VALUES ($1, $2, $3) ON CONFLICT (referred_id) DO NOTHING`,
            [referrer.id, created.id, referralCode], client,
          );
        }
        return created;
      });
    } catch (err) {
      if (err.code === '23505') return accountExists(res);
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

  router.post('/verify', async (req, res) => {
    const { phone, code } = req.body || {};
    const channel = req.body?.channel === 'email' ? 'email' : 'whatsapp';
    const existing = await one('SELECT * FROM users WHERE phone = $1', [phone || '']);
    if (!existing) return res.status(404).json({ error: 'الحساب مش موجود' });
    if (existing.is_active === false) return res.status(403).json({ error: 'الحساب متوقف، تواصل مع الإدارة' });

    const before = verificationState(existing);
    if (before.verified) {
      return res.json({ token: issue(res, existing), user: publicUser(existing), verification: before });
    }
    const already = channel === 'email' ? before.email_verified : before.phone_verified;
    if (!already) {
      const check = await otpService.verify(phone, code, { channel, purpose: 'verification' });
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
      await query(
          'DELETE FROM otps WHERE phone = $1 AND channel = $2 AND purpose = $3',
          [phone, channel, 'verification'], client,
        );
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
    return res.json({ token: issue(res, user), user: publicUser(user), verification: state });
  });

  router.post('/resend', async (req, res) => {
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
      await otpService.resend(phone, {
        clientIp: req.ip, channel, recipient: user.email, purpose: 'verification',
      });
    } catch (err) {
      return sendOtpError(res, err, user);
    }
    return res.json({
      ok: true,
      channel: (otpService.enabled || (channel === 'email' && (otpService.resendEnabled || otpService.brevoEnabled))) ? channel : 'local',
      delivery_channel: channel,
      ...verificationPayload(user),
    });
  });

  router.post('/login', async (req, res) => {
    const identifier = parseIdentifier(req.body?.identifier ?? req.body?.phone ?? req.body?.email);
    const password = req.body?.password;
    const user = identifier ? await findByIdentifier(identifier) : null;
    const ok = user && typeof password === 'string'
      && (await bcrypt.compare(password, user.password_hash));
    if (!ok) return res.status(401).json({ error: 'الموبايل أو الإيميل أو كلمة السر غلط' });
    const accountLock = await getAccountLock(one, user).catch(() => null);
    if (user.is_active === false && !accountLock) {
      return res.status(403).json({ error: 'الحساب متوقف، تواصل مع الإدارة' });
    }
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
    return res.json({ token: issue(res, user), user: publicUser(user) });
  });

  router.post('/forgot-password', async (req, res) => {
    const identifier = parseIdentifier(req.body?.identifier ?? req.body?.phone ?? req.body?.email);
    if (!identifier) {
      return res.status(400).json({ error: 'دخّل رقم موبايل مصري صحيح أو إيميل صحيح' });
    }
    const generic = { ok: true, message: RECOVERY_GENERIC_MESSAGE };
    if (!recoveryAllowed(identifier, req.ip)) return res.json(generic);

    try {
      const user = await findByIdentifier(identifier);
      if (user && user.is_active !== false && verificationState(user).verified) {
        await otpService.send(user.phone, {
          clientIp: req.ip,
          channel: identifier.channel,
          recipient: user.email,
          purpose: 'password_reset',
        });
      }
    } catch (err) {
      // لا نكشف وجود الحساب أو سبب فشل المزود في الاستجابة العامة.
      if (typeof logger.error === 'function') {
        logger.error(`Password recovery send failed: status=${err?.status || 0}`);
      }
    }
    return res.json(generic);
  });

  router.post('/reset-password', async (req, res) => {
    const identifier = parseIdentifier(req.body?.identifier ?? req.body?.phone ?? req.body?.email);
    const code = String(req.body?.code || '').trim();
    const password = req.body?.password;
    const confirmPassword = req.body?.confirm_password;
    if (!identifier) {
      return res.status(400).json({ error: 'دخّل رقم موبايل مصري صحيح أو إيميل صحيح' });
    }
    if (!/^[0-9]{6}$/.test(code)) {
      return res.status(400).json({ error: 'الكود غلط' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'كلمة السر الجديدة لازم تكون 8 حروف على الأقل' });
    }
    if (confirmPassword !== undefined && confirmPassword !== password) {
      return res.status(400).json({ error: 'تأكيد كلمة السر مش زي كلمة السر الجديدة' });
    }

    const user = await findByIdentifier(identifier);
    if (!user || user.is_active === false || !verificationState(user).verified) {
      return res.status(400).json({ error: 'الكود غلط' });
    }
    const check = await otpService.verify(user.phone, code, {
      channel: identifier.channel,
      purpose: 'password_reset',
    });
    if (!check.ok) return res.status(check.status).json({ error: check.error });

    const hash = await bcrypt.hash(password, 10);
    const updated = await tx(async (client) => {
      const locked = await one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [user.id], client);
      if (!locked || locked.is_active === false || !verificationState(locked).verified) return null;
      const saved = await one(
        'UPDATE users SET password_hash = $1 WHERE id = $2 RETURNING *',
        [hash, locked.id], client,
      );
      await query(
        'DELETE FROM otps WHERE phone = $1 AND purpose = $2',
        [locked.phone, 'password_reset'], client,
      );
      return saved;
    });
    if (!updated) return res.status(400).json({ error: 'الكود غلط' });
    await getAccountLock(one, updated).catch(() => null);
    return res.json({
      ok: true,
      message: 'تم تعيين كلمة مرور جديدة وتسجيل دخولك بنجاح',
      token: issue(res, updated),
      user: publicUser(updated),
    });
  });

  // استرجاع الجلسة المحفوظة من كوكي التحديث (إعادة فتح الموقع).
  router.post('/refresh', async (req, res) => {
    if (typeof refreshAuth !== 'function') {
      return res.status(401).json({ error: 'مفيش جلسة محفوظة' });
    }
    return refreshAuth(req, res);
  });

  // تسجيل الخروج يلغي الجلسة على السيرفر ويمسح كوكي التحديث.
  router.post('/logout', async (req, res) => {
    if (typeof logoutAuth === 'function') return logoutAuth(req, res);
    return res.json({ ok: true, message: 'تم تسجيل الخروج' });
  });

  router.get('/me', requireAuth, async (req, res) => {
    const user = req.dbUser || await one('SELECT * FROM users WHERE id = $1', [req.user.id]);
    if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });
    // تجديد منزلق: توكن جديد قبل ما القديم يقرب ينتهي.
    const token = typeof renewAuth === 'function' ? await renewAuth(req, res, user) : null;
    return res.json({ user: publicUser(user), ...(token ? { token } : {}) });
  });

  // تحديث بيانات عربية السواق
  router.patch('/profile', requireAuth, async (req, res) => {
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

  return router;
}

module.exports = { createAuthRouter, parseIdentifier, normalizePhone, normalizeEmail, RECOVERY_GENERIC_MESSAGE };
