const crypto = require('crypto');
const net = require('net');

const DEFAULT_BASE_URL = 'https://api.otp.com/api/v1';
const OTP_TTL_MS = 5 * 60 * 1000;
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

function createOtpService({
  apiKey = process.env.OTP_COM_API_KEY,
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
  const enabled = Boolean(key);
  const root = String(baseUrl).replace(/\/$/, '');

  const retryDelays = (Array.isArray(retryDelaysMs) ? retryDelaysMs : [])
    .map((value) => Math.min(MAX_RETRY_DELAY_MS, Math.max(0, Number(value) || 0)));

  function logProviderFailure(status, channel, attempt) {
    const message = `OTP provider request failed: channel=${channel} status=${status} attempt=${attempt}`;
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

  async function store(phone, { channel = 'whatsapp', recipient = phone, code = null, providerOtpId = null }) {
    await query(
      `INSERT INTO otps (phone, channel, recipient, code, provider_otp_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (phone, channel) DO UPDATE
       SET recipient = EXCLUDED.recipient,
           code = EXCLUDED.code,
           provider_otp_id = EXCLUDED.provider_otp_id,
           expires_at = EXCLUDED.expires_at`,
      [phone, channel, recipient, code, providerOtpId, now() + OTP_TTL_MS],
    );
  }

  async function send(phone, { clientIp, channel: rawChannel = 'whatsapp', recipient } = {}) {
    const channel = normalizeChannel(rawChannel);
    const destination = channel === 'email' ? String(recipient || '').trim().toLowerCase() : phone;
    if (channel === 'email' && !destination) throw new OtpError('الإيميل مطلوب لتأكيد الحساب', 400);

    if (!enabled) {
      const code = String(crypto.randomInt(100000, 1000000));
      await store(phone, { channel, recipient: destination, code });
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

  return { enabled, send, resend, verify };
}

module.exports = { createOtpService, toE164Egypt, normalizeClientIp, OtpError };
