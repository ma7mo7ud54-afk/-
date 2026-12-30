const crypto = require('crypto');
const net = require('net');

const DEFAULT_BASE_URL = 'https://api.otp.com/api/v1';
const BREVO_EMAIL_URL = 'https://api.brevo.com/v3/smtp/email';
const RESEND_EMAIL_URL = 'https://api.resend.com/emails';
const OTP_TTL_MS = 5 * 60 * 1000;
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const EMAIL_OTP_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAYS_MS = [1_500, 4_000];
const MAX_RETRY_DELAY_MS = 8_000;

class OtpError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'OtpError';
    this.status = status;
  }
}

function toE164Egypt(phone) {
  const value = String(phone || '').trim();
  if (/^01[0125][0-9]{8}$/.test(value)) return `+20${value.slice(1)}`;
  if (/^\+201[0125][0-9]{8}$/.test(value)) return value;
  throw new OtpError('رقم الموبايل مش صحيح', 400);
}

function normalizeClientIp(value) {
  if (!value) return undefined;
  let ip = String(value).split(',')[0].trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return net.isIP(ip) ? ip : undefined;
}

function channelLabel(channel) {
  return channel === 'email' ? 'الإيميل' : 'واتساب';
}

function providerError(status, channel = 'whatsapp') {
  const label = channelLabel(channel);
  if (status === 429) {
    return new OtpError(`استنى شوية قبل ما تطلب كود جديد على ${label}`, 429);
  }
  if (status === 409 || status === 422) {
    return new OtpError(channel === 'email'
      ? 'مش قادرين نبعت الكود للإيميل ده؛ اتأكد إن الإيميل صحيح'
      : 'مش قادرين نبعت الكود واتساب للرقم ده؛ اتأكد إن الرقم صحيح وعليه واتساب', 422);
  }
  return new OtpError(`تعذر إرسال كود التأكيد على ${label} دلوقتي، حاول تاني بعد شوية`, 502);
}

function normalizeChannel(channel) {
  return channel === 'email' ? 'email' : 'whatsapp';
}


function hashEmailCode(code) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(code), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function matchesEmailCode(code, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(code || ''), parts[1], expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function brandedEmailContent({ code, fromName }) {
  const safeName = escapeHtml(fromName);
  const subject = `كود تأكيد حسابك في ${fromName}`;
  const textContent = [
    `أهلًا بيك في ${fromName}`,
    '',
    `كود تأكيد الإيميل بتاعك هو: ${code}`,
    'الكود صالح لمدة 10 دقائق.',
    'ما تشاركش الكود ده مع أي حد. لو ما طلبتش إنشاء حساب، تجاهل الرسالة دي.',
  ].join('\n');
  const htmlContent = `<!doctype html>
<html lang="ar" dir="rtl"><body style="margin:0;background:#07131f;font-family:Arial,Tahoma,sans-serif;color:#102a43">
  <div style="max-width:560px;margin:0 auto;padding:32px 18px">
    <div style="background:#ffffff;border-radius:20px;padding:32px 28px;text-align:center;box-shadow:0 12px 35px rgba(0,0,0,.18)">
      <img src="https://sikka.storexia.site/assets/sikka-logo-circle.png" alt="${safeName}" width="88" height="88" style="display:block;margin:0 auto 16px;border-radius:50%">
      <h1 style="margin:0 0 8px;font-size:26px;color:#07131f">${safeName}</h1>
      <p style="margin:0 0 24px;font-size:16px;line-height:1.8">أهلًا بيك في منصتنا. استخدم كود تأكيد الإيميل ده لإكمال إنشاء حسابك:</p>
      <div dir="ltr" style="display:inline-block;background:#eef8f7;border:2px dashed #0f766e;border-radius:14px;padding:16px 28px;font-size:34px;font-weight:700;letter-spacing:8px;color:#0f766e">${code}</div>
      <p style="margin:24px 0 8px;font-size:15px;line-height:1.8">الكود صالح لمدة <strong>10 دقائق</strong>.</p>
      <p style="margin:0;font-size:14px;line-height:1.8;color:#52606d">ما تشاركش الكود ده مع أي حد. لو ما طلبتش إنشاء حساب، تجاهل الرسالة دي.</p>
    </div>
  </div>
</body></html>`;
  return { subject, textContent, htmlContent };
}

function createOtpService({
  apiKey = process.env.OTP_COM_API_KEY,
  resendApiKey = process.env.RESEND_API_KEY,
  brevoApiKey = process.env.BREVO_API_KEY,
  emailFromAddress = process.env.EMAIL_FROM_ADDRESS || 'no-reply@storexia.site',
  emailFromName = process.env.EMAIL_FROM_NAME || 'Sikka Safe Speed',
  resendEmailUrl = RESEND_EMAIL_URL,
  brevoEmailUrl = BREVO_EMAIL_URL,
  baseUrl = process.env.OTP_COM_BASE_URL || DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
  query,
  one,
  logger = console,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
} = {}) {
  if (typeof query !== 'function' || typeof one !== 'function') {
    throw new Error('OTP service requires query and one database helpers');
  }
  const key = String(apiKey || '').trim();
  const resendKey = String(resendApiKey || '').trim();
  const brevoKey = String(brevoApiKey || '').trim();
  const fromAddress = String(emailFromAddress || '').trim();
  const fromName = String(emailFromName || '').trim() || 'Sikka Safe Speed';
  const enabled = Boolean(key);
  const resendEnabled = Boolean(resendKey);
  const brevoEnabled = Boolean(brevoKey);
  const root = String(baseUrl).replace(/\/$/, '');

  const retryDelays = (Array.isArray(retryDelaysMs) ? retryDelaysMs : [])
    .map((value) => Math.min(MAX_RETRY_DELAY_MS, Math.max(0, Number(value) || 0)));

  function logProviderFailure(status, channel, attempt, provider = 'OTP') {
    const message = `${provider} provider request failed: channel=${channel} status=${status} attempt=${attempt}`;
    if (typeof logger.error === 'function') logger.error(message);
    else if (typeof logger.warn === 'function') logger.warn(message);
    else if (typeof logger.log === 'function') logger.log(message);
  }

  function retryDelay(response, attempt) {
    const fallback = retryDelays[attempt - 1] ?? 0;
    const retryAfter = response.headers?.get?.('retry-after');
    if (!retryAfter) return fallback;
    const seconds = Number(retryAfter);
    const retryAfterMs = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(retryAfter) - now();
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return fallback;
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(fallback, retryAfterMs));
  }

  async function providerRequest(path, body, channel = 'whatsapp', { retryOn429 = false } = {}) {
    if (typeof fetchImpl !== 'function') {
      logProviderFailure(0, channel, 1);
      throw providerError(0, channel);
    }

    const maxAttempts = retryOn429 ? retryDelays.length + 1 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(`${root}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        logProviderFailure(0, channel, attempt);
        throw providerError(0, channel);
      }

      let data = {};
      try { data = await response.json(); } catch { /* handled below */ }
      if (response.ok) return data || {};

      logProviderFailure(response.status, channel, attempt);
      if (response.status !== 429 || attempt === maxAttempts) {
        throw providerError(response.status, channel);
      }
      await sleep(retryDelay(response, attempt));
    }
    throw providerError(429, channel);
  }

  async function store(phone, {
    channel = 'whatsapp', recipient = phone, code = null, codeHash = null,
    providerOtpId = null, ttlMs = OTP_TTL_MS,
  }) {
    await query(
      `INSERT INTO otps (phone, channel, recipient, code, code_hash, provider_otp_id, attempts, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, 0, $7)
       ON CONFLICT (phone, channel) DO UPDATE
       SET recipient = EXCLUDED.recipient,
           code = EXCLUDED.code,
           code_hash = EXCLUDED.code_hash,
           provider_otp_id = EXCLUDED.provider_otp_id,
           attempts = 0,
           expires_at = EXCLUDED.expires_at`,
      [phone, channel, recipient, code, codeHash, providerOtpId, now() + ttlMs],
    );
  }

  async function invalidateLocalEmailCode(phone) {
    await query(
      `UPDATE otps SET attempts = $3, code_hash = NULL
        WHERE phone = $1 AND channel = $2`,
      [phone, 'email', EMAIL_OTP_MAX_ATTEMPTS],
    );
  }

  async function sendBrandedEmail(phone, destination, provider) {
    if (!fromAddress) throw providerError(0, 'email');
    const code = String(crypto.randomInt(100000, 1000000));
    await store(phone, {
      channel: 'email', recipient: destination, codeHash: hashEmailCode(code),
      ttlMs: EMAIL_OTP_TTL_MS,
    });
    const content = brandedEmailContent({ code, fromName });
    const isResend = provider === 'Resend';
    const url = isResend ? resendEmailUrl : brevoEmailUrl;
    const headers = isResend
      ? { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' }
      : { 'api-key': brevoKey, accept: 'application/json', 'Content-Type': 'application/json' };
    const payload = isResend
      ? {
        from: `${fromName} <${fromAddress}>`,
        to: [destination],
        subject: content.subject,
        html: content.htmlContent,
        text: content.textContent,
      }
      : {
        sender: { name: fromName, email: fromAddress },
        to: [{ email: destination }],
        subject: content.subject,
        htmlContent: content.htmlContent,
        textContent: content.textContent,
      };

    if (typeof fetchImpl !== 'function') {
      await invalidateLocalEmailCode(phone);
      logProviderFailure(0, 'email', 1, provider);
      throw providerError(0, 'email');
    }

    const maxAttempts = retryDelays.length + 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        await invalidateLocalEmailCode(phone);
        logProviderFailure(0, 'email', attempt, provider);
        throw providerError(0, 'email');
      }
      try { await response.json(); } catch { /* Provider may return an empty body. */ }
      if (response.ok) return { channel: 'email' };

      logProviderFailure(response.status, 'email', attempt, provider);
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === maxAttempts) {
        await invalidateLocalEmailCode(phone);
        throw providerError(response.status, 'email');
      }
      await sleep(retryDelay(response, attempt));
    }
    await invalidateLocalEmailCode(phone);
    throw providerError(502, 'email');
  }

  async function send(phone, { clientIp, channel: rawChannel = 'whatsapp', recipient } = {}) {
    const channel = normalizeChannel(rawChannel);
    const destination = channel === 'email' ? String(recipient || '').trim().toLowerCase() : phone;
    if (channel === 'email' && !destination) throw new OtpError('الإيميل مطلوب لتأكيد الحساب', 400);

    if (channel === 'email' && resendEnabled) return sendBrandedEmail(phone, destination, 'Resend');
    if (channel === 'email' && brevoEnabled) return sendBrandedEmail(phone, destination, 'Brevo');

    if (!enabled) {
      const code = String(crypto.randomInt(100000, 1000000));
      if (channel === 'email') {
        await store(phone, {
          channel, recipient: destination, codeHash: hashEmailCode(code), ttlMs: EMAIL_OTP_TTL_MS,
        });
      } else {
        await store(phone, { channel, recipient: destination, code });
      }
      logger.log(`📲 كود تأكيد ${channelLabel(channel)} للحساب ${phone} إلى ${destination}: ${code}`);
      return { channel: 'local', delivery_channel: channel };
    }

    const body = {
      recipient: channel === 'email' ? destination : toE164Egypt(phone),
      channel,
      locale: 'ar',
    };
    const ip = normalizeClientIp(clientIp);
    if (ip) body.client_ip = ip;

    const data = await providerRequest('/otp/send', body, channel, { retryOn429: true });
    const providerOtpId = data.otp_id || data.otpId;
    if (!providerOtpId) {
      logProviderFailure(0, channel, 1);
      throw providerError(0, channel);
    }
    await store(phone, { channel, recipient: destination, providerOtpId: String(providerOtpId) });
    return { channel };
  }

  async function resend(phone, { clientIp, channel: rawChannel = 'whatsapp', recipient } = {}) {
    const channel = normalizeChannel(rawChannel);
    if (channel === 'email' && (resendEnabled || brevoEnabled)) return send(phone, { clientIp, channel, recipient });
    if (!enabled) return send(phone, { clientIp, channel, recipient });

    const existing = await one('SELECT * FROM otps WHERE phone = $1 AND channel = $2', [phone, channel]);
    if (!existing?.provider_otp_id || now() > Number(existing.expires_at)) {
      return send(phone, { clientIp, channel, recipient });
    }

    const data = await providerRequest('/otp/resend', {
      otp_id: existing.provider_otp_id,
      channel,
    }, channel, { retryOn429: true });
    const providerOtpId = data.otp_id || data.otpId || existing.provider_otp_id;
    await store(phone, {
      channel,
      recipient: recipient || existing.recipient || phone,
      providerOtpId: String(providerOtpId),
    });
    return { channel };
  }

  async function verify(phone, code, { channel: rawChannel = 'whatsapp' } = {}) {
    const channel = normalizeChannel(rawChannel);
    const otp = await one('SELECT * FROM otps WHERE phone = $1 AND channel = $2', [phone || '', channel]);
    if (!otp) return { ok: false, status: 400, error: `اطلب كود تأكيد ${channelLabel(channel)} جديد الأول` };
    if (now() > Number(otp.expires_at)) {
      return { ok: false, status: 400, error: 'الكود انتهت صلاحيته، اطلب كود جديد' };
    }

    if (otp.code_hash) {
      const attempts = Number(otp.attempts || 0);
      if (attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
        return { ok: false, status: 400, error: 'محاولات التأكيد خلصت، اطلب كود جديد' };
      }
      if (matchesEmailCode(code, otp.code_hash)) {
        await query(
          `UPDATE otps SET code_hash = NULL, attempts = $3
            WHERE phone = $1 AND channel = $2`,
          [phone || '', channel, EMAIL_OTP_MAX_ATTEMPTS],
        );
        return { ok: true };
      }
      const nextAttempts = attempts + 1;
      await query(
        `UPDATE otps SET attempts = $3,
                code_hash = CASE WHEN $3 >= $4 THEN NULL ELSE code_hash END
          WHERE phone = $1 AND channel = $2`,
        [phone || '', channel, nextAttempts, EMAIL_OTP_MAX_ATTEMPTS],
      );
      return nextAttempts >= EMAIL_OTP_MAX_ATTEMPTS
        ? { ok: false, status: 400, error: 'محاولات التأكيد خلصت، اطلب كود جديد' }
        : { ok: false, status: 400, error: 'الكود غلط' };
    }

    if (!enabled) {
      if (!otp.code) {
        return { ok: false, status: 400, error: `اطلب كود تأكيد ${channelLabel(channel)} جديد الأول` };
      }
      return otp.code === String(code || '')
        ? { ok: true }
        : { ok: false, status: 400, error: 'الكود غلط' };
    }

    if (!otp.provider_otp_id) {
      return { ok: false, status: 400, error: `اطلب كود جديد على ${channelLabel(channel)} الأول` };
    }

    let data;
    try {
      data = await providerRequest('/otp/verify', {
        otp_id: otp.provider_otp_id,
        code: String(code || ''),
      }, channel);
    } catch (err) {
      if (err instanceof OtpError) return { ok: false, status: err.status, error: err.message };
      throw err;
    }

    if (data.matched === true || data.status === 'approved') return { ok: true };
    if (data.status === 'expired') {
      return { ok: false, status: 400, error: 'الكود انتهت صلاحيته، اطلب كود جديد' };
    }
    if (data.status === 'failed') {
      return { ok: false, status: 400, error: 'محاولات التأكيد خلصت، اطلب كود جديد' };
    }
    return { ok: false, status: 400, error: 'الكود غلط' };
  }

  return { enabled, resendEnabled, brevoEnabled, send, resend, verify };
}

module.exports = {
  createOtpService, toE164Egypt, normalizeClientIp, OtpError,
  BREVO_EMAIL_URL, RESEND_EMAIL_URL, EMAIL_OTP_TTL_MS, EMAIL_OTP_MAX_ATTEMPTS,
};
