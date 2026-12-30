const crypto = require('crypto');
const net = require('net');

const DEFAULT_BASE_URL = 'https://api.otp.com/api/v1';
const OTP_TTL_MS = 5 * 60 * 1000;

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
} = {}) {
  if (typeof query !== 'function' || typeof one !== 'function') {
    throw new Error('OTP service requires query and one database helpers');
  }
  const key = String(apiKey || '').trim();
  const enabled = Boolean(key);
  const root = String(baseUrl).replace(/\/$/, '');

  async function providerRequest(path, body, channel = 'whatsapp') {
    if (typeof fetchImpl !== 'function') throw providerError(0, channel);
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
      throw providerError(0, channel);
    }

    let data = {};
    try { data = await response.json(); } catch { /* handled below */ }
    if (!response.ok) throw providerError(response.status, channel);
    return data || {};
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

    const data = await providerRequest('/otp/send', body, channel);
    const providerOtpId = data.otp_id || data.otpId;
    if (!providerOtpId) throw providerError(0, channel);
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
    }, channel);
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
