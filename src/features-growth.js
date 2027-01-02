const express = require('express');
const crypto = require('crypto');
const { normalizePhone } = require('./auth');
const { incompleteProfileError, driverAdminConfirmationStatus, driverConfirmationError } = require('./profile-completeness');

// ===== حزمة النمو: بانرات، توصيل طرود، اشتراكات، حسابات شركات،
// تحويلات يدوية، مستندات سواقين، وحالة نظام للإدارة =====
// المنسق يركّب الـrouter على /api، ويستدعي ensureGrowthSchema({ query })
// بعد initDb() لأن الجداول تشير إلى users/rides، ويمرر secret ثابتًا
// (مثل JWT_SECRET) حتى تظل أكواد PIN التوصيل ثابتة بعد إعادة التشغيل.
//
// اتفاقات المبالغ (زي باقي المشروع):
// - المحافظ والاشتراكات والشركات والتحويلات: قرش داخليًا (cents)،
//   والمدخلات تقبل amount بالجنيه أو amount_cents بالقرش.
// - أسعار التوصيل والعروض: جنيه صحيح (price/suggested_price/final_price)
//   زي rides.price، والتسوية تحوّل لقرش عند خصم/إضافة المحفظة.
// - خصم الاشتراك ممول من المنصة: العميل يدفع أقل، وصافي السواق/عمولته
//   عند المنسق يُحسبان من الأجرة الإجمالية ما لم يقرر غير ذلك.
// - دفع التوصيل كاش: لا حركة محفظة، payment_status='cash_due' والعمولة
//   مسجلة فقط (زي رحلات الكاش). دفع محفظة: خصم المرسل الإجمالي وإضافة
//   صافي السواق بعد العمولة، ذريًا مع انتقال الحالة لـdelivered.
//
// ملحوظة للمنسق عن helpers الرحلات:
// - subscriptionBenefit حساب فقط ولا يستهلك. consumeSubscriptionRide هو
//   الذي يضع rides.subscription_id كعلامة استهلاك، فلا تضع subscription_id
//   على الرحلة قبل استدعائه وإلا سيعتبرها مستهلكة أصلًا.
// - settleCompanyRide يتحقق من جديد (عضوية/حدود/رصيد) ويخصم مرة واحدة
//   بفضل قفل صف الشركة وقيد company_transactions الفريد.

const MAX_MONEY_CENTS = 2_000_000_000;
const MAX_IMAGE_BYTES = 380 * 1024; // حد صارم لصور المستندات/الإثباتات
const MAX_PROOF_BYTES = 250 * 1024; // إثبات تسليم الطرد أصغر
const PHONE_RE = /^01[0125][0-9]{8}$/;
const CODE_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const BANNER_PLACEMENTS = ['landing', 'drawer', 'rider_sheet', 'driver_sheet', 'home', 'waiting_offers', 'post_ride', 'driver_idle', 'history_empty', 'account'];
const DELIVERY_SIZES = ['small', 'medium', 'large'];
const DOCUMENT_TYPES = ['national_id', 'driving_license', 'vehicle_license'];
const MANUAL_TOPUP_METHODS = [
  'vodafone_cash', 'orange_cash', 'etisalat_cash', 'instapay', 'bank_transfer',
];
const PLAN_AUDIENCES = ['rider', 'student', 'employee'];
const TRANSFER_KINDS = ['topup', 'withdrawal_proof', 'company_topup'];
const WALLET_TYPES = [
  'test_topup', 'ride_debit', 'ride_credit', 'adjustment', 'tip_debit', 'tip_credit',
  'split_debit', 'referral_bonus', 'withdrawal_hold', 'withdrawal_refund', 'family_debit',
  'subscription_debit', 'manual_topup', 'delivery_debit', 'delivery_credit', 'company_debit',
];

class GrowthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'GrowthError';
    this.status = status;
    this.code = code;
  }
}
function growthError(status, code, message) {
  return new GrowthError(status, code, message);
}
function errResult(status, error, extra = {}) {
  return { status, error, ...extra };
}

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}
function egp(cents) {
  return Number((Number(cents || 0) / 100).toFixed(2));
}
function iso(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
// مبلغ بالجنيه (كسور حتى قرش) -> قرش صحيح أو null.
function egpToCents(value) {
  if (typeof value === 'string') value = value.trim();
  if (value === '' || value == null || typeof value === 'boolean') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  const cents = Math.round(amount * 100);
  if (Math.abs(amount * 100 - cents) > 1e-6) return null;
  return cents;
}
function integerValue(value) {
  if (typeof value === 'string') value = value.trim();
  if (value === '' || value == null || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}
// يقرأ مبلغًا من body بصيغة جنيه أو قرش؛ يعيد {cents} أو {error} أو {} لو غائب.
function moneyInput(body, egpFields, centsFields) {
  let fromEgp;
  let fromCents;
  for (const field of egpFields) {
    if (body?.[field] !== undefined && body?.[field] !== null && body?.[field] !== '') {
      fromEgp = egpToCents(body[field]);
      if (fromEgp === null) return { error: 'المبلغ مش صحيح' };
      break;
    }
  }
  for (const field of centsFields) {
    if (body?.[field] !== undefined && body?.[field] !== null && body?.[field] !== '') {
      fromCents = integerValue(body[field]);
      if (fromCents === null) return { error: 'المبلغ بالقرش مش صحيح' };
      break;
    }
  }
  if (fromEgp !== undefined && fromCents !== undefined && fromEgp !== fromCents) {
    return { error: 'المبلغ بالجنيه والقرش مش متطابقين' };
  }
  const cents = fromCents !== undefined ? fromCents : fromEgp;
  return cents === undefined ? {} : { cents };
}
// نص اختياري: null لو غائب/فارغ، undefined لو غير صالح.
function cleanText(value, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return null;
  return text.length <= max ? text : undefined;
}
function boolInput(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1) return true;
  if (value === 'false' || value === 0) return false;
  return undefined;
}
function dateInput(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}
function normalizeCode(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toLowerCase();
  return CODE_RE.test(code) ? code : undefined;
}
// روابط البانرات: https خارجية أو مسار داخلي يبدأ بـ/ واحد فقط.
function validateBannerLink(value) {
  if (value === undefined || value === null || value === '') return { link: null };
  if (typeof value !== 'string') return { error: 'رابط البانر مش صحيح' };
  const link = value.trim();
  if (!link || link.length > 500 || /[\s\\]/.test(link)) return { error: 'رابط البانر مش صحيح' };
  if (link.startsWith('/')) {
    if (link.startsWith('//')) return { error: 'رابط البانر مش صحيح' };
    return { link };
  }
  let url;
  try { url = new URL(link); } catch { return { error: 'رابط البانر مش صحيح' }; }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return { error: 'رابط البانر لازم يكون https أو مسارًا داخليًا' };
  }
  return { link };
}
// تحقق صارم من صورة data URL: نوع مسموح + base64 سليم + حجم + magic bytes.
function validateImageDataUrl(value, maxBytes = MAX_IMAGE_BYTES) {
  if (typeof value !== 'string') return { error: 'ابعت الصورة كـ data URL' };
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(value.trim());
  if (!match) return { error: 'الصورة لازم تكون JPEG أو PNG أو WebP بصيغة data URL' };
  const [, subtype, rawBase64] = match;
  const base64 = rawBase64.replace(/\s+/g, '');
  if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return { error: 'بيانات الصورة مش سليمة' };
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.toString('base64') !== base64) return { error: 'بيانات الصورة مش سليمة' };
  if (buffer.length > maxBytes) {
    return { error: `الصورة كبيرة؛ الحد الأقصى ${Math.round(maxBytes / 1024)}KB`, status: 413 };
  }
  const magicOk =
    (subtype === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (subtype === 'png' &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (subtype === 'webp' &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!magicOk) return { error: 'محتوى الملف مش صورة من النوع المعلن' };
  return {
    dataUrl: `data:image/${subtype};base64,${base64}`,
    mime: `image/${subtype}`,
    bytes: buffer.length,
  };
}
function validCoords(point) {
  return point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) &&
    Number(point.lat) >= -90 && Number(point.lat) <= 90 &&
    Number(point.lng) >= -180 && Number(point.lng) <= 180;
}
function haversineKm(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(Number(b.lat) - Number(a.lat));
  const dLng = rad(Number(b.lng) - Number(a.lng));
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(Number(a.lat))) * Math.cos(rad(Number(b.lat))) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// سعر توصيل مقترح بالجنيه: أساس + مسافة + حجم + وزن فوق 2كجم.
function deliveryQuote({ pickup, dest, packageSize = 'small', weightKg = 1 } = {}) {
  const distanceKm = haversineKm(pickup, dest);
  const sizeFee = { small: 0, medium: 10, large: 25 }[packageSize] ?? 0;
  const weightFee = Math.max(0, Math.ceil(Number(weightKg || 0) - 2)) * 3;
  const suggested = Math.max(20, Math.round(15 + distanceKm * 8) + sizeFee + weightFee);
  return {
    distance_km: Number(distanceKm.toFixed(2)),
    suggested_price: suggested,
    min_price: Math.max(10, Math.ceil(suggested * 0.5)),
    max_price: suggested * 2,
  };
}
function suggestedDeliveryPriceEgp(input) {
  return deliveryQuote(input).suggested_price;
}
// كود PIN مشتق بـHMAC: لا يُخزن، ويظهر للمرسل فقط.
function deliveryPin(secret, deliveryId, senderId, kind) {
  const digest = crypto.createHmac('sha256', String(secret))
    .update(`sikka:delivery:${deliveryId}:sender:${senderId}:${kind}`)
    .digest();
  return String(digest.readUInt32BE(0) % 10000).padStart(4, '0');
}
// رسالة خدمة آمنة للتخزين: بلا إيميلات/أرقام كاملة/توكنات، ومقصوصة.
function sanitizeServiceMessage(value) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  text = text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|token|secret|password|authorization)\b\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/https?:\/\/[^\s?#]+(?:\?[^\s#]*)?/gi, (url) => url.split('?')[0])
    .replace(/(?:\+?20|0)?1[0125][0-9]{8}\b/g, '[phone]')
    .replace(/\b[0-9]{7,}\b/g, '[number]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 300) || null;
}
function csvEscape(value) {
  let text = value === undefined || value === null ? '' : String(value);
  // منع حقن صيغ جداول البيانات عند فتح CSV في Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
// حدود شهر بتوقيت القاهرة كتواريخ UTC، لحدود الشركات الشهرية والتقارير.
function cairoYearMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return { year: get('year'), month: get('month') };
}
function zonedMidnightUtc(year, month, day) {
  let guess = Date.UTC(year, month - 1, day);
  for (let i = 0; i < 2; i += 1) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date(guess));
    const get = (type) => Number(parts.find((part) => part.type === type).value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'),
      get('hour') % 24, get('minute'), get('second'));
    guess -= asUtc - Date.UTC(year, month - 1, day);
  }
  return new Date(guess);
}
function cairoMonthBounds(year, month) {
  const start = zonedMidnightUtc(year, month, 1);
  const end = month === 12
    ? zonedMidnightUtc(year + 1, 1, 1)
    : zonedMidnightUtc(year, month + 1, 1);
  return { start, end };
}
function parseMonthParam(value, now = new Date()) {
  if (value === undefined || value === null || value === '') {
    const { year, month } = cairoYearMonth(now);
    return { year, month, label: `${year}-${String(month).padStart(2, '0')}` };
  }
  const match = /^([0-9]{4})-([0-9]{2})$/.exec(String(value).trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2020 || year > 2100 || month < 1 || month > 12) return null;
  return { year, month, label: `${year}-${String(month).padStart(2, '0')}` };
}
// أرقام الشحن اليدوي المعروضة للعميل من env MANUAL_TOPUP_NUMBERS (JSON)،
// مثل {"vodafone_cash":"010...","instapay":"name@instapay"}؛ فارغ لو غائب/تالف.
function manualTopupNumbers() {
  const raw = process.env.MANUAL_TOPUP_NUMBERS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (/^[a-z0-9_]{1,40}$/.test(key) &&
          (typeof value === 'string' || typeof value === 'number')) {
        out[key] = String(value).slice(0, 80);
      }
    }
    return out;
  } catch {
    return {};
  }
}
function parseSettingValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value;
}

const GROWTH_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS service_events (
    id SERIAL PRIMARY KEY,
    service TEXT NOT NULL CHECK (service ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
    status TEXT NOT NULL CHECK (status IN ('ok', 'failure')),
    code TEXT,
    message_safe TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_service_events_service_created
    ON service_events(service, id DESC);
  CREATE INDEX IF NOT EXISTS idx_service_events_created
    ON service_events(created_at DESC);

  CREATE TABLE IF NOT EXISTS driver_documents (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN (
      'national_id', 'driving_license', 'vehicle_license',
      'id_front', 'license', 'vehicle')),
    data_url TEXT NOT NULL CHECK (length(data_url) <= 520000),
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 389120),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'verified', 'rejected')),
    admin_note TEXT,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    delete_after TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, type)
  );
  CREATE INDEX IF NOT EXISTS idx_driver_documents_status
    ON driver_documents(status, id DESC);
  CREATE INDEX IF NOT EXISTS idx_driver_documents_delete_after
    ON driver_documents(delete_after);

  CREATE TABLE IF NOT EXISTS companies (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    wallet_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (wallet_balance_cents >= 0),
    monthly_limit_cents INTEGER CHECK (monthly_limit_cents IS NULL OR monthly_limit_cents >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_companies_owner ON companies(owner_id, id DESC);

  CREATE TABLE IF NOT EXISTS company_members (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'employee' CHECK (role IN ('manager', 'employee')),
    status TEXT NOT NULL DEFAULT 'invited'
      CHECK (status IN ('invited', 'accepted', 'declined')),
    monthly_limit_cents INTEGER CHECK (monthly_limit_cents IS NULL OR monthly_limit_cents >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_company_members_user
    ON company_members(user_id, status);
  CREATE INDEX IF NOT EXISTS idx_company_members_company
    ON company_members(company_id, status);

  CREATE TABLE IF NOT EXISTS manual_transfers (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('topup', 'withdrawal_proof', 'company_topup')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    method TEXT NOT NULL,
    transaction_ref TEXT NOT NULL UNIQUE,
    proof_data_url TEXT CHECK (proof_data_url IS NULL OR length(proof_data_url) <= 520000),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_note TEXT,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (kind <> 'topup' OR user_id IS NOT NULL),
    CHECK (kind <> 'company_topup' OR company_id IS NOT NULL),
    CHECK (user_id IS NOT NULL OR company_id IS NOT NULL)
  );
  CREATE INDEX IF NOT EXISTS idx_manual_transfers_user
    ON manual_transfers(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_manual_transfers_company
    ON manual_transfers(company_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_manual_transfers_status
    ON manual_transfers(status, id DESC);

  CREATE TABLE IF NOT EXISTS deliveries (
    id SERIAL PRIMARY KEY,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    driver_id INTEGER REFERENCES users(id),
    pickup_lat DOUBLE PRECISION NOT NULL CHECK (pickup_lat BETWEEN -90 AND 90),
    pickup_lng DOUBLE PRECISION NOT NULL CHECK (pickup_lng BETWEEN -180 AND 180),
    pickup_label TEXT NOT NULL,
    dest_lat DOUBLE PRECISION NOT NULL CHECK (dest_lat BETWEEN -90 AND 90),
    dest_lng DOUBLE PRECISION NOT NULL CHECK (dest_lng BETWEEN -180 AND 180),
    dest_label TEXT NOT NULL,
    recipient_name TEXT NOT NULL,
    recipient_phone TEXT NOT NULL,
    package_size TEXT NOT NULL DEFAULT 'small'
      CHECK (package_size IN ('small', 'medium', 'large')),
    weight_kg NUMERIC(6,2) NOT NULL DEFAULT 1 CHECK (weight_kg > 0 AND weight_kg <= 50),
    description TEXT,
    suggested_price INTEGER NOT NULL CHECK (suggested_price > 0),
    price INTEGER NOT NULL CHECK (price > 0),
    final_price INTEGER CHECK (final_price IS NULL OR final_price > 0),
    status TEXT NOT NULL DEFAULT 'requested'
      CHECK (status IN ('requested', 'accepted', 'picked_up', 'delivered', 'cancelled')),
    payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'wallet')),
    payment_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (payment_status IN ('pending', 'paid', 'cash_due')),
    commission_cents INTEGER NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
    driver_earning_cents INTEGER NOT NULL DEFAULT 0 CHECK (driver_earning_cents >= 0),
    pickup_pin_attempts INTEGER NOT NULL DEFAULT 0 CHECK (pickup_pin_attempts >= 0),
    delivery_pin_attempts INTEGER NOT NULL DEFAULT 0 CHECK (delivery_pin_attempts >= 0),
    proof_note TEXT,
    proof_data_url TEXT CHECK (proof_data_url IS NULL OR length(proof_data_url) <= 350000),
    driver_lat DOUBLE PRECISION,
    driver_lng DOUBLE PRECISION,
    location_at TIMESTAMPTZ,
    accepted_at TIMESTAMPTZ,
    picked_up_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (driver_id IS NULL OR driver_id <> sender_id)
  );
  CREATE INDEX IF NOT EXISTS idx_deliveries_status_created
    ON deliveries(status, id DESC);
  CREATE INDEX IF NOT EXISTS idx_deliveries_sender ON deliveries(sender_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_deliveries_driver ON deliveries(driver_id, id DESC);

  CREATE TABLE IF NOT EXISTS delivery_offers (
    id SERIAL PRIMARY KEY,
    delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
    driver_id INTEGER NOT NULL REFERENCES users(id),
    price INTEGER NOT NULL CHECK (price > 0),
    message TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'accepted', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (delivery_id, driver_id)
  );
  CREATE INDEX IF NOT EXISTS idx_delivery_offers_delivery
    ON delivery_offers(delivery_id, status, price);

  CREATE TABLE IF NOT EXISTS delivery_messages (
    id SERIAL PRIMARY KEY,
    delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_delivery_messages_delivery
    ON delivery_messages(delivery_id, id);

  CREATE TABLE IF NOT EXISTS subscription_plans (
    id SERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
    name TEXT NOT NULL,
    description TEXT,
    audience TEXT NOT NULL DEFAULT 'rider'
      CHECK (audience IN ('rider', 'student', 'employee')),
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    duration_days INTEGER NOT NULL DEFAULT 30 CHECK (duration_days BETWEEN 1 AND 366),
    discount_percent_bps INTEGER NOT NULL DEFAULT 0
      CHECK (discount_percent_bps BETWEEN 0 AND 10000),
    max_discount_cents_per_ride INTEGER
      CHECK (max_discount_cents_per_ride IS NULL OR max_discount_cents_per_ride > 0),
    included_rides INTEGER CHECK (included_rides IS NULL OR included_rides > 0),
    priority BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_subscription_plans_active
    ON subscription_plans(is_active, audience, price_cents);

  CREATE TABLE IF NOT EXISTS user_subscriptions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id INTEGER NOT NULL REFERENCES subscription_plans(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'cancelled', 'expired')),
    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ends_at TIMESTAMPTZ NOT NULL,
    rides_used INTEGER NOT NULL DEFAULT 0 CHECK (rides_used >= 0),
    auto_renew BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
  );
  CREATE INDEX IF NOT EXISTS idx_user_subscriptions_user
    ON user_subscriptions(user_id, ends_at DESC);
  CREATE INDEX IF NOT EXISTS idx_user_subscriptions_plan
    ON user_subscriptions(plan_id);

  CREATE TABLE IF NOT EXISTS company_transactions (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ride_id INTEGER REFERENCES rides(id) ON DELETE SET NULL,
    type TEXT NOT NULL CHECK (type IN ('topup', 'ride_debit', 'refund', 'adjustment')),
    amount_cents INTEGER NOT NULL,
    balance_after_cents INTEGER NOT NULL CHECK (balance_after_cents >= 0),
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_id, ride_id, type)
  );
  CREATE INDEX IF NOT EXISTS idx_company_transactions_company
    ON company_transactions(company_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_company_transactions_user
    ON company_transactions(company_id, user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS banners (
    id SERIAL PRIMARY KEY,
    code TEXT UNIQUE CHECK (code IS NULL OR code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
    title TEXT NOT NULL,
    body TEXT,
    link_url TEXT,
    placement TEXT NOT NULL DEFAULT 'landing'
      CHECK (placement IN ('landing', 'drawer', 'rider_sheet', 'driver_sheet', 'home')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    impressions BIGINT NOT NULL DEFAULT 0 CHECK (impressions >= 0),
    clicks BIGINT NOT NULL DEFAULT 0 CHECK (clicks >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
  );
  CREATE INDEX IF NOT EXISTS idx_banners_placement_active
    ON banners(placement, is_active, sort_order, id);

  -- أعمدة إضافية لو جدول اتعمل جزئيًا في محاولة سابقة؛ كلها idempotent.
  ALTER TABLE banners ADD COLUMN IF NOT EXISTS code TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS banners_code_unique ON banners(code);
  ALTER TABLE delivery_offers ADD COLUMN IF NOT EXISTS message TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS company_id INTEGER
    REFERENCES companies(id) ON DELETE SET NULL;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS subscription_id INTEGER
    REFERENCES user_subscriptions(id) ON DELETE SET NULL;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS subscription_discount_cents INTEGER
    NOT NULL DEFAULT 0 CHECK (subscription_discount_cents >= 0);
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS subscription_reserved_id INTEGER
    REFERENCES user_subscriptions(id) ON DELETE SET NULL;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS subscription_priority BOOLEAN NOT NULL DEFAULT FALSE;
  CREATE INDEX IF NOT EXISTS idx_rides_company ON rides(company_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_rides_subscription ON rides(subscription_id);

  -- أنواع مستندات الواجهة مع قبول المرادفات القديمة في القيد نفسه؛
  -- التطبيق يطبّع الكل إلى national_id/driving_license/vehicle_license.
  DO $$
  DECLARE cname text;
  BEGIN
    SELECT conname INTO cname FROM pg_constraint
     WHERE conrelid = 'driver_documents'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%id_front%';
    IF cname IS NOT NULL AND cname <> 'driver_documents_type_check_v2' THEN
      EXECUTE 'ALTER TABLE driver_documents DROP CONSTRAINT ' || quote_ident(cname);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='driver_documents_type_check_v2') THEN
      ALTER TABLE driver_documents ADD CONSTRAINT driver_documents_type_check_v2 CHECK (type IN (
        'national_id','driving_license','vehicle_license','id_front','license','vehicle'));
    END IF;
  END $$;

  -- توسيع أنواع حركات المحفظة مع الحفاظ على كل الأنواع القديمة.
  DO $$
  DECLARE cname text;
  BEGIN
    SELECT conname INTO cname FROM pg_constraint
     WHERE conrelid = 'wallet_transactions'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%test_topup%';
    IF cname IS NOT NULL AND cname <> 'wallet_transactions_type_check_v3' THEN
      EXECUTE 'ALTER TABLE wallet_transactions DROP CONSTRAINT ' || quote_ident(cname);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallet_transactions_type_check_v3') THEN
      ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_type_check_v3 CHECK (type IN (
        'test_topup','ride_debit','ride_credit','adjustment','tip_debit','tip_credit',
        'split_debit','referral_bonus','withdrawal_hold','withdrawal_refund','family_debit',
        'subscription_debit','manual_topup','delivery_debit','delivery_credit','company_debit'));
    END IF;
  END $$;

  INSERT INTO app_settings (key, value)
  VALUES ('maintenance', '{"enabled": false, "message": null}'::jsonb)
  ON CONFLICT (key) DO NOTHING;

  INSERT INTO subscription_plans
    (code, name, description, audience, price_cents, duration_days,
     discount_percent_bps, max_discount_cents_per_ride, included_rides, priority)
  VALUES
    ('student', 'اشتراك الطلاب', 'خصم 15% على رحلاتك لمدة شهر، بحد أقصى 15 جنيه في الرحلة',
     'student', 4900, 30, 1500, 1500, 30, FALSE),
    ('employee', 'اشتراك الموظفين', 'خصم 20% على رحلاتك لمدة شهر، بحد أقصى 25 جنيه في الرحلة، مع أولوية طلب',
     'employee', 9900, 30, 2000, 2500, 60, TRUE),
    ('rider', 'اشتراك سكة بلس', 'خصم 10% على رحلاتك لمدة شهر، بحد أقصى 20 جنيه في الرحلة، مع أولوية طلب',
     'rider', 7900, 30, 1000, 2000, 40, TRUE)
  ON CONFLICT (code) DO NOTHING;

  INSERT INTO banners (code, title, body, link_url, placement, sort_order)
  VALUES
    ('storexia', 'Storexia — متجرك الإلكتروني جاهز',
     'اعمل متجرك أو موقعك مع Storexia وابدأ البيع أونلاين',
     'https://storexia.site', 'landing', 10),
    ('referral', 'ادعُ صاحبك واكسبوا انتوا الاتنين',
     'شارك كود الإحالة، ولما صاحبك يخلص أول رحلة توصلك مكافأة في محفظتك',
     '/?tab=referral', 'drawer', 10),
    ('driver_recruitment', 'اشتغل سواق مع سكة',
     'فعّل وضع السواق وابدأ استقبل طلبات رحلات وتوصيل طرود',
     '/?driver=1', 'rider_sheet', 10)
  ON CONFLICT (code) DO NOTHING;
`;

async function ensureGrowthSchema(deps = {}) {
  const query = typeof deps === 'function' ? deps : deps.query;
  if (typeof query !== 'function') {
    throw new Error('ensureGrowthSchema يحتاج { query }');
  }
  await query(GROWTH_SCHEMA_SQL);
  return true;
}

// ---------- Payloads (لا تسرب data_url في القوائم أبدًا) ----------
function bannerPayload(row, { admin = false } = {}) {
  if (!row) return null;
  const out = {
    id: row.id,
    code: row.code || null,
    title: row.title,
    body: row.body || null,
    link_url: row.link_url || null,
    placement: row.placement,
    sort_order: Number(row.sort_order || 0),
    is_active: row.is_active !== false,
    starts_at: iso(row.starts_at),
    ends_at: iso(row.ends_at),
  };
  if (admin) {
    out.created_by = row.created_by ?? null;
    out.impressions = Number(row.impressions || 0);
    out.clicks = Number(row.clicks || 0);
    out.ctr = out.impressions > 0 ? Number((out.clicks / out.impressions).toFixed(4)) : 0;
    out.created_at = iso(row.created_at);
    out.updated_at = iso(row.updated_at);
  }
  return out;
}
function planPayload(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description || null,
    audience: row.audience,
    price_cents: Number(row.price_cents),
    price: egp(row.price_cents),
    duration_days: Number(row.duration_days),
    discount_percent_bps: Number(row.discount_percent_bps || 0),
    discount_percent: Number(row.discount_percent_bps || 0) / 100,
    max_discount_cents_per_ride: row.max_discount_cents_per_ride == null
      ? null : Number(row.max_discount_cents_per_ride),
    max_discount_per_ride: row.max_discount_cents_per_ride == null
      ? null : egp(row.max_discount_cents_per_ride),
    included_rides: row.included_rides == null ? null : Number(row.included_rides),
    priority: row.priority === true,
    is_active: row.is_active !== false,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function subscriptionPayload(row, plan = null, now = new Date()) {
  if (!row) return null;
  const endsAt = row.ends_at ? new Date(row.ends_at) : null;
  const inPeriod = endsAt && endsAt.getTime() > now.getTime();
  const benefitsActive = inPeriod && ['active', 'cancelled'].includes(row.status);
  const included = plan?.included_rides == null ? null : Number(plan.included_rides);
  return {
    id: row.id,
    user_id: row.user_id,
    plan_id: row.plan_id,
    plan: plan ? planPayload(plan) : null,
    status: row.status,
    effective_status: benefitsActive ? row.status : 'expired',
    benefits_active: Boolean(benefitsActive),
    starts_at: iso(row.starts_at),
    ends_at: iso(row.ends_at),
    rides_used: Number(row.rides_used || 0),
    rides_remaining: included === null
      ? null : Math.max(0, included - Number(row.rides_used || 0)),
    auto_renew: false,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function companyPayload(row, membership = null) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    owner_id: row.owner_id,
    wallet_balance_cents: Number(row.wallet_balance_cents || 0),
    wallet_balance: egp(row.wallet_balance_cents),
    monthly_limit_cents: row.monthly_limit_cents == null ? null : Number(row.monthly_limit_cents),
    monthly_limit: row.monthly_limit_cents == null ? null : egp(row.monthly_limit_cents),
    is_active: row.is_active !== false,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    ...(membership ? {
      my_role: membership.role,
      my_status: membership.status,
      membership_id: membership.id,
      my_monthly_limit_cents: membership.monthly_limit_cents == null
        ? null : Number(membership.monthly_limit_cents),
    } : {}),
  };
}
function memberPayload(row, user = null, { includePhone = false } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    company_id: row.company_id,
    user_id: row.user_id,
    role: row.role,
    status: row.status,
    monthly_limit_cents: row.monthly_limit_cents == null ? null : Number(row.monthly_limit_cents),
    monthly_limit: row.monthly_limit_cents == null ? null : egp(row.monthly_limit_cents),
    full_name: user?.full_name || row.full_name || null,
    ...(includePhone ? { phone: user?.phone || row.phone || null } : {}),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
function transferPayload(row, { admin = false, user = null, company = null } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id ?? null,
    company_id: row.company_id ?? null,
    kind: row.kind,
    amount_cents: Number(row.amount_cents),
    amount: egp(row.amount_cents),
    method: row.method,
    transaction_ref: row.transaction_ref,
    has_proof: Boolean(row.proof_data_url || row.has_proof),
    status: row.status,
    admin_note: row.admin_note || null,
    reviewed_by: row.reviewed_by ?? null,
    reviewed_at: iso(row.reviewed_at),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    ...(admin ? {
      user_name: user?.full_name || null,
      user_phone: user?.phone || null,
      company_name: company?.name || null,
    } : {}),
  };
}
function documentMetaPayload(row, { admin = false, user = null } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    type: row.type,
    mime: row.mime,
    size_bytes: Number(row.size_bytes || 0),
    status: row.status,
    admin_note: row.admin_note || null,
    reviewed_by: row.reviewed_by ?? null,
    reviewed_at: iso(row.reviewed_at),
    expires_at: iso(row.expires_at),
    delete_after: iso(row.delete_after),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    ...(admin ? {
      user_name: user?.full_name || null,
      user_phone: user?.phone || null,
    } : {}),
  };
}
function calculateSubscriptionDiscountCents(plan, fareCents) {
  const fare = Math.max(0, Math.floor(Number(fareCents || 0)));
  if (!plan || fare <= 0) return 0;
  let discount = Math.floor((fare * Number(plan.discount_percent_bps || 0)) / 10000);
  if (plan.max_discount_cents_per_ride != null) {
    discount = Math.min(discount, Number(plan.max_discount_cents_per_ride));
  }
  return Math.max(0, Math.min(discount, fare));
}

// ---------- Helpers للمنسق ----------
function createGrowthHelpers(deps = {}) {
  const query = typeof deps.query === 'function' ? deps.query
    : (typeof deps.one === 'function'
      ? async (sql, params, client) => ({ rows: [await deps.one(sql, params, client)].filter(Boolean) })
      : null);
  const one = typeof deps.one === 'function' ? deps.one
    : (query ? async (sql, params, client) => (await query(sql, params, client)).rows[0] || null : null);
  const many = typeof deps.many === 'function' ? deps.many
    : (query ? async (sql, params, client) => (await query(sql, params, client)).rows : null);
  const { tx } = deps;
  if (!one || !many || !query) {
    throw new Error('createGrowthHelpers يحتاج query أو one/many');
  }
  const secret = deps.secret || process.env.JWT_SECRET ||
    crypto.randomBytes(32).toString('hex');
  const nowFn = typeof deps.now === 'function' ? deps.now : Date.now;
  const nowDate = () => {
    const raw = nowFn();
    return raw instanceof Date ? new Date(raw.getTime()) : new Date(raw);
  };
  async function withClient(client, fn) {
    if (client) return fn(client);
    if (typeof tx === 'function') return tx(fn);
    return fn(undefined);
  }
  async function planById(planId, client) {
    return one('/*growth:plan_by_id*/ SELECT * FROM subscription_plans WHERE id = $1',
      [planId], client);
  }
  async function subscriptionsForUser(userId, client, forUpdate = false) {
    return many(
      `/*growth:${forUpdate ? 'subs_for_user_for_update' : 'subs_for_user'}*/
       SELECT * FROM user_subscriptions WHERE user_id = $1
       ORDER BY ends_at DESC, id DESC LIMIT 10${forUpdate ? ' FOR UPDATE' : ''}`,
      [userId], client,
    );
  }
  // اشتراك ساري المزايا: active أو cancelled (إلغاء التجديد) قبل ends_at.
  function currentSubscription(rows, now = nowDate()) {
    return (rows || []).find((row) =>
      ['active', 'cancelled'].includes(row.status) &&
      row.ends_at && new Date(row.ends_at).getTime() > now.getTime()) || null;
  }

  // حساب فقط، لا يستهلك أي رحلة.
  async function subscriptionBenefit({ userId, fareCents, client } = {}) {
    const uid = validId(userId);
    const fare = integerValue(fareCents);
    if (!uid || fare === null || fare < 0 || fare > MAX_MONEY_CENTS) {
      return {
        ok: false, status: 400, code: 'invalid_fare',
        error: 'بيانات حساب خصم الاشتراك مش صحيحة',
        subscription_id: null, discount_cents: 0, priority: false,
      };
    }
    const sub = currentSubscription(await subscriptionsForUser(uid, client));
    if (!sub) {
      return { ok: true, subscription_id: null, discount_cents: 0, priority: false, rides_remaining: null };
    }
    const plan = await planById(sub.plan_id, client);
    if (!plan) {
      return { ok: true, subscription_id: null, discount_cents: 0, priority: false, rides_remaining: null };
    }
    const included = plan.included_rides == null ? null : Number(plan.included_rides);
    const ridesRemaining = included === null
      ? null : Math.max(0, included - Number(sub.rides_used || 0));
    if (ridesRemaining !== null && ridesRemaining <= 0) {
      return {
        ok: true, subscription_id: sub.id, plan_id: plan.id,
        discount_cents: 0, priority: plan.priority === true, rides_remaining: 0,
        exhausted: true,
      };
    }
    return {
      ok: true,
      subscription_id: sub.id,
      plan_id: plan.id,
      discount_cents: calculateSubscriptionDiscountCents(plan, fare),
      priority: plan.priority === true,
      rides_remaining: ridesRemaining,
      ends_at: iso(sub.ends_at),
    };
  }

  // يزيد rides_used مرة واحدة لكل رحلة؛ rides.subscription_id علامة الاستهلاك.
  async function consumeSubscriptionRide({
    subscriptionId, rideId, discountCents = null, client,
  } = {}) {
    const subId = validId(subscriptionId);
    const rid = validId(rideId);
    if (!subId || !rid) {
      return { ok: false, status: 400, code: 'invalid_ids', error: 'بيانات الاشتراك أو الرحلة مش صحيحة' };
    }
    return withClient(client, async (dbClient) => {
      const ride = await one(
        '/*growth:ride_by_id_for_update*/ SELECT * FROM rides WHERE id = $1 FOR UPDATE',
        [rid], dbClient,
      );
      if (!ride) return { ok: false, status: 404, code: 'ride_not_found', error: 'الرحلة مش موجودة' };
      if (ride.subscription_id != null) {
        if (Number(ride.subscription_id) === subId) {
          return { ok: true, already_consumed: true, subscription_id: subId, ride_id: rid };
        }
        return {
          ok: false, status: 409, code: 'ride_has_other_subscription',
          error: 'الرحلة مرتبطة باشتراك تاني أصلًا',
        };
      }
      const sub = await one(
        '/*growth:sub_by_id_for_update*/ SELECT * FROM user_subscriptions WHERE id = $1 FOR UPDATE',
        [subId], dbClient,
      );
      if (!sub) return { ok: false, status: 404, code: 'subscription_not_found', error: 'الاشتراك مش موجود' };
      if (Number(sub.user_id) !== Number(ride.rider_id)) {
        return { ok: false, status: 403, code: 'subscription_not_owned', error: 'الاشتراك ده مش لصاحب الرحلة' };
      }
      const now = nowDate();
      if (!['active', 'cancelled'].includes(sub.status) ||
          !sub.ends_at || new Date(sub.ends_at).getTime() <= now.getTime()) {
        return { ok: false, status: 409, code: 'subscription_expired', error: 'الاشتراك منتهي' };
      }
      const plan = await planById(sub.plan_id, dbClient);
      const included = plan?.included_rides == null ? null : Number(plan.included_rides);
      if (included !== null && Number(sub.rides_used || 0) >= included) {
        return { ok: false, status: 409, code: 'subscription_rides_exhausted', error: 'رحلات الاشتراك خلصت' };
      }
      const discount = discountCents == null
        ? Number(ride.subscription_discount_cents || 0)
        : Math.max(0, Math.min(integerValue(discountCents) || 0, MAX_MONEY_CENTS));
      await query(
        `/*growth:ride_set_subscription*/
         UPDATE rides SET subscription_id = $1, subscription_discount_cents = $2
         WHERE id = $3 AND subscription_id IS NULL`,
        [subId, discount, rid], dbClient,
      );
      const updated = await one(
        `/*growth:sub_consume_ride*/
         UPDATE user_subscriptions SET rides_used = rides_used + 1, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [subId], dbClient,
      );
      return {
        ok: true, already_consumed: false, subscription_id: subId, ride_id: rid,
        rides_used: Number(updated?.rides_used ?? Number(sub.rides_used || 0) + 1),
        rides_remaining: included === null
          ? null : Math.max(0, included - Number(updated?.rides_used || 0)),
      };
    });
  }

  async function companySpentCents(companyId, userId, client, now = nowDate()) {
    const { year, month } = cairoYearMonth(now);
    const { start } = cairoMonthBounds(year, month);
    if (userId) {
      const row = await one(
        `/*growth:member_spent*/
         SELECT COALESCE(SUM(CASE WHEN type = 'ride_debit' THEN -amount_cents
                                  WHEN type = 'refund' THEN -amount_cents ELSE 0 END), 0)::int
                  AS spent_cents
         FROM company_transactions
         WHERE company_id = $1 AND user_id = $2 AND type IN ('ride_debit', 'refund')
           AND created_at >= $3::timestamptz`,
        [companyId, userId, start.toISOString()], client,
      );
      return Number(row?.spent_cents || 0);
    }
    const row = await one(
      `/*growth:company_spent*/
       SELECT COALESCE(SUM(CASE WHEN type = 'ride_debit' THEN -amount_cents
                                WHEN type = 'refund' THEN -amount_cents ELSE 0 END), 0)::int
                AS spent_cents
       FROM company_transactions
       WHERE company_id = $1 AND type IN ('ride_debit', 'refund')
         AND created_at >= $2::timestamptz`,
      [companyId, start.toISOString()], client,
    );
    return Number(row?.spent_cents || 0);
  }

  async function validateCompanyPayerInternal({ companyId, userId, netCents }, client, { forUpdate = false } = {}) {
    const cid = validId(companyId);
    const uid = validId(userId);
    const net = integerValue(netCents);
    if (!cid || !uid || net === null || net <= 0 || net > MAX_MONEY_CENTS) {
      return { ok: false, status: 400, code: 'invalid_company_payment', error: 'بيانات دفع الشركة مش صحيحة' };
    }
    const company = await one(
      `/*growth:${forUpdate ? 'company_by_id_for_update' : 'company_by_id'}*/
       SELECT * FROM companies WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
      [cid], client,
    );
    if (!company) return { ok: false, status: 404, code: 'company_not_found', error: 'الشركة مش موجودة' };
    if (company.is_active === false) {
      return { ok: false, status: 409, code: 'company_inactive', error: 'حساب الشركة متوقف' };
    }
    const member = await one(
      `/*growth:member_by_company_user*/
       SELECT * FROM company_members WHERE company_id = $1 AND user_id = $2`,
      [cid, uid], client,
    );
    if (!member || member.status !== 'accepted') {
      return { ok: false, status: 403, code: 'not_company_member', error: 'المستخدم مش عضو مقبول في الشركة دي' };
    }
    if (Number(company.wallet_balance_cents || 0) < net) {
      return { ok: false, status: 402, code: 'company_balance_low', error: 'رصيد محفظة الشركة مش كفاية' };
    }
    const [companySpent, memberSpent] = await Promise.all([
      companySpentCents(cid, null, client),
      companySpentCents(cid, uid, client),
    ]);
    if (company.monthly_limit_cents != null &&
        companySpent + net > Number(company.monthly_limit_cents)) {
      return { ok: false, status: 409, code: 'company_monthly_limit', error: 'الرحلة هتعدي الحد الشهري للشركة' };
    }
    if (member.monthly_limit_cents != null &&
        memberSpent + net > Number(member.monthly_limit_cents)) {
      return { ok: false, status: 409, code: 'member_monthly_limit', error: 'الرحلة هتعدي حدك الشهري في الشركة' };
    }
    return {
      ok: true, company, member, net_cents: net,
      company_spent_cents: companySpent, member_spent_cents: memberSpent,
    };
  }
  async function validateCompanyPayer(args = {}) {
    return validateCompanyPayerInternal(args, args.client);
  }

  async function companyTxByRide(companyId, rideId, type, client) {
    return one(
      `/*growth:company_tx_by_ride*/
       SELECT * FROM company_transactions
       WHERE company_id = $1 AND ride_id = $2 AND type = $3`,
      [companyId, rideId, type], client,
    );
  }

  // خصم رحلة من محفظة الشركة مرة واحدة، مع إعادة التحقق داخل القفل.
  async function settleCompanyRide({ companyId, userId, rideId, netCents, client } = {}) {
    const cid = validId(companyId);
    const uid = validId(userId);
    const rid = validId(rideId);
    const net = integerValue(netCents);
    if (!cid || !uid || !rid || net === null || net <= 0 || net > MAX_MONEY_CENTS) {
      return { ok: false, status: 400, code: 'invalid_company_payment', error: 'بيانات تسوية الشركة مش صحيحة' };
    }
    return withClient(client, async (dbClient) => {
      const ride = await one(
        '/*growth:ride_by_id_for_update*/ SELECT * FROM rides WHERE id = $1 FOR UPDATE',
        [rid], dbClient,
      );
      if (!ride) return { ok: false, status: 404, code: 'ride_not_found', error: 'الرحلة مش موجودة' };
      if (ride.company_id != null && Number(ride.company_id) !== cid) {
        return { ok: false, status: 409, code: 'ride_has_other_company', error: 'الرحلة مرتبطة بشركة تانية أصلًا' };
      }
      // قفل الشركة يسرّي التسويات والشحنات المتزامنة لنفس الشركة.
      const company = await one(
        '/*growth:company_by_id_for_update*/ SELECT * FROM companies WHERE id = $1 FOR UPDATE',
        [cid], dbClient,
      );
      if (!company) return { ok: false, status: 404, code: 'company_not_found', error: 'الشركة مش موجودة' };
      const existing = await companyTxByRide(cid, rid, 'ride_debit', dbClient);
      if (existing) {
        const refund = await companyTxByRide(cid, rid, 'refund', dbClient);
        if (refund) {
          return { ok: false, status: 409, code: 'already_refunded', error: 'رحلة الشركة دي اتردت قبل كده' };
        }
        return {
          ok: true, already_settled: true, transaction: existing,
          company_balance_cents: Number(company.wallet_balance_cents || 0),
        };
      }
      const validation = await validateCompanyPayerInternal(
        { companyId: cid, userId: uid, netCents: net }, dbClient,
      );
      if (!validation.ok) return validation;
      const debited = await one(
        `/*growth:company_wallet_debit*/
         UPDATE companies
         SET wallet_balance_cents = wallet_balance_cents - $1, updated_at = NOW()
         WHERE id = $2 AND wallet_balance_cents >= $1
         RETURNING wallet_balance_cents`,
        [net, cid], dbClient,
      );
      if (!debited) {
        return { ok: false, status: 402, code: 'company_balance_low', error: 'رصيد محفظة الشركة مش كفاية' };
      }
      const transaction = await one(
        `/*growth:company_tx_insert*/
         INSERT INTO company_transactions
           (company_id, user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [cid, uid, rid, 'ride_debit', -net, debited.wallet_balance_cents,
          `دفع رحلة رقم ${rid} من حساب الشركة`], dbClient,
      );
      if (ride.company_id == null) {
        await query(
          '/*growth:ride_set_company*/ UPDATE rides SET company_id = $1 WHERE id = $2 AND company_id IS NULL',
          [cid, rid], dbClient,
        );
      }
      return {
        ok: true, already_settled: false, transaction,
        company_balance_cents: Number(debited.wallet_balance_cents),
      };
    });
  }

  async function refundCompanyRide({ companyId, userId = null, rideId, netCents = null, client } = {}) {
    const cid = validId(companyId);
    const rid = validId(rideId);
    if (!cid || !rid) {
      return { ok: false, status: 400, code: 'invalid_company_payment', error: 'بيانات رد الشركة مش صحيحة' };
    }
    return withClient(client, async (dbClient) => {
      const company = await one(
        '/*growth:company_by_id_for_update*/ SELECT * FROM companies WHERE id = $1 FOR UPDATE',
        [cid], dbClient,
      );
      if (!company) return { ok: false, status: 404, code: 'company_not_found', error: 'الشركة مش موجودة' };
      const existingRefund = await companyTxByRide(cid, rid, 'refund', dbClient);
      if (existingRefund) {
        return {
          ok: true, already_refunded: true, transaction: existingRefund,
          company_balance_cents: Number(company.wallet_balance_cents || 0),
        };
      }
      const debit = await companyTxByRide(cid, rid, 'ride_debit', dbClient);
      if (!debit) {
        return { ok: false, status: 409, code: 'no_company_debit', error: 'مفيش خصم شركة للرحلة دي عشان يترد' };
      }
      const debitCents = Math.abs(Number(debit.amount_cents));
      const requested = netCents == null ? debitCents : integerValue(netCents);
      if (requested === null || requested <= 0 || requested > debitCents) {
        return { ok: false, status: 400, code: 'invalid_refund_amount', error: 'مبلغ الرد أكبر من الخصم الأصلي' };
      }
      const credited = await one(
        `/*growth:company_wallet_credit*/
         UPDATE companies
         SET wallet_balance_cents = wallet_balance_cents + $1, updated_at = NOW()
         WHERE id = $2 RETURNING wallet_balance_cents`,
        [requested, cid], dbClient,
      );
      const transaction = await one(
        `/*growth:company_tx_insert*/
         INSERT INTO company_transactions
           (company_id, user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [cid, validId(userId) || debit.user_id || null, rid, 'refund', requested,
          credited.wallet_balance_cents, `رد دفع رحلة رقم ${rid} لحساب الشركة`], dbClient,
      );
      return {
        ok: true, already_refunded: false, transaction,
        company_balance_cents: Number(credited.wallet_balance_cents),
      };
    });
  }

  // تسجيل حدث خدمة برسالة آمنة؛ لا يفشل العملية الأصلية أبدًا.
  async function recordServiceEvent(event = {}) {
    try {
      const service = normalizeCode(event.service);
      const status = event.status === 'success' ? 'ok'
        : event.status === 'error' ? 'failure' : event.status;
      if (!service || !['ok', 'failure'].includes(status)) {
        return { ok: false, error: 'بيانات حدث الخدمة مش صحيحة' };
      }
      const code = event.code == null || event.code === ''
        ? null : normalizeCode(String(event.code).slice(0, 64));
      const row = await one(
        `/*growth:service_event_insert*/
         INSERT INTO service_events (service, status, code, message_safe)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [service, status, code || null,
          sanitizeServiceMessage(event.message ?? event.message_safe ?? '')],
        event.client,
      );
      return { ok: true, event: row };
    } catch {
      return { ok: false, error: 'تعذر تسجيل حدث الخدمة' };
    }
  }

  return {
    subscriptionBenefit,
    consumeSubscriptionRide,
    validateCompanyPayer,
    settleCompanyRide,
    refundCompanyRide,
    recordServiceEvent,
    deliveryPin: (deliveryId, senderId, kind) => deliveryPin(secret, deliveryId, senderId, kind),
    // داخلي للـrouter في نفس الملف
    _internal: {
      secret, nowDate, withClient, planById, subscriptionsForUser,
      currentSubscription, companySpentCents,
    },
  };
}

// صيغة بديلة طلبها العقد: recordServiceEvent(deps, event)
async function recordServiceEvent(deps, event) {
  return createGrowthHelpers(deps).recordServiceEvent(event || {});
}

// ---------- Router ----------
function createGrowthRouter(deps = {}) {
  const {
    query, one, many, tx, requireAuth, requireAdmin, notifier,
  } = deps;
  if (typeof one !== 'function' || typeof many !== 'function' || typeof query !== 'function') {
    throw new Error('createGrowthRouter يحتاج query وone وmany');
  }
  const commissionPercent = Math.min(50, Math.max(0, Number(deps.commissionPercent ?? 10) || 0));
  const helpers = createGrowthHelpers(deps);
  const { secret, nowDate, withClient, planById, subscriptionsForUser, currentSubscription } =
    helpers._internal;
  const router = express.Router();
  const authMw = typeof requireAuth === 'function'
    ? requireAuth
    : (req, res) => res.status(401).json({ error: 'لازم تسجل دخولك الأول' });
  const adminMw = typeof requireAdmin === 'function'
    ? requireAdmin
    : (req, res, next) => (req.user?.role === 'admin'
      ? next()
      : res.status(403).json({ error: 'الصفحة دي للإدارة بس' }));

  // أي خطأ له status يرجع JSON عربي؛ غيره يروح لمعالج أخطاء السيرفر.
  const h = (fn) => async (req, res, next) => {
    try {
      return await fn(req, res, next);
    } catch (err) {
      if (err instanceof GrowthError || err?.status) {
        return res.status(err.status || 400).json({ error: err.message, code: err.code || undefined });
      }
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'البيانات دي موجودة قبل كده' });
      }
      return next(err);
    }
  };
  async function safeNotify(userId, payload) {
    try {
      if (userId && notifier && typeof notifier.notifyUser === 'function') {
        await notifier.notifyUser(userId, payload);
      }
    } catch { /* الإشعار اختياري ولا يكسر العملية */ }
  }
  async function safeNotifyDrivers(payload) {
    try {
      if (notifier && typeof notifier.notifyDrivers === 'function') {
        await notifier.notifyDrivers(payload);
      }
    } catch { /* الإشعار اختياري */ }
  }
  async function userById(userId, client, forUpdate = false) {
    return one(
      `/*growth:${forUpdate ? 'user_by_id_for_update' : 'user_by_id'}*/
       SELECT * FROM users WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
      [userId], client,
    );
  }
  async function usersByIds(ids, client) {
    const unique = [...new Set((ids || []).map(validId).filter(Boolean))];
    if (!unique.length) return new Map();
    const rows = await many(
      `/*growth:users_by_ids*/
       SELECT id, full_name, phone, email, role, is_driver, is_active, verified,
              vehicle_model, vehicle_color, plate_number, driver_verification_status
       FROM users WHERE id = ANY($1::int[])`,
      [unique], client,
    );
    return new Map(rows.map((row) => [Number(row.id), row]));
  }
  function isDriverUser(user) {
    return Boolean(user) && (user.role === 'driver') &&
      user.is_active !== false && user.verified !== false;
  }
  async function requireDriver(req) {
    const user = req.dbUser && Number(req.dbUser.id) === Number(req.user.id)
      ? req.dbUser : await userById(req.user.id);
    return isDriverUser(user) ? user : null;
  }
  async function walletDebit(userId, cents, client) {
    return one(
      `/*growth:wallet_debit*/
       UPDATE users SET wallet_balance_cents = wallet_balance_cents - $1
       WHERE id = $2 AND wallet_balance_cents >= $1
       RETURNING wallet_balance_cents`,
      [cents, userId], client,
    );
  }
  async function walletCredit(userId, cents, client) {
    return one(
      `/*growth:wallet_credit*/
       UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
       WHERE id = $2 RETURNING wallet_balance_cents`,
      [cents, userId], client,
    );
  }
  async function walletTx(userId, type, amountCents, balanceAfter, description, client) {
    await query(
      `/*growth:wallet_tx_insert*/
       INSERT INTO wallet_transactions
         (user_id, ride_id, type, amount_cents, balance_after_cents, description)
       VALUES ($1, NULL, $2, $3, $4, $5)`,
      [userId, type, amountCents, balanceAfter, description], client,
    );
  }

  function deliveryPayload(row, viewerId, { includeProof = false } = {}) {
    if (!row) return null;
    const isSender = Number(row.sender_id) === Number(viewerId);
    const isAssignedDriver = row.driver_id != null && Number(row.driver_id) === Number(viewerId);
    const driverCanSeePhone = isAssignedDriver &&
      ['accepted', 'picked_up', 'delivered'].includes(row.status);
    return {
      id: row.id,
      sender_id: row.sender_id,
      driver_id: row.driver_id ?? null,
      pickup_lat: Number(row.pickup_lat),
      pickup_lng: Number(row.pickup_lng),
      pickup_label: row.pickup_label,
      dest_lat: Number(row.dest_lat),
      dest_lng: Number(row.dest_lng),
      dest_label: row.dest_label,
      recipient_name: row.recipient_name,
      // رقم المستلم للمرسل دائمًا، وللسواق المعيّن بعد القبول فقط.
      recipient_phone: isSender || driverCanSeePhone ? row.recipient_phone : null,
      package_size: row.package_size,
      weight_kg: Number(row.weight_kg),
      description: row.description || null,
      suggested_price: Number(row.suggested_price),
      price: Number(row.price),
      final_price: row.final_price == null ? null : Number(row.final_price),
      status: row.status,
      payment_method: row.payment_method,
      payment_status: row.payment_status,
      commission_cents: Number(row.commission_cents || 0),
      driver_earning_cents: Number(row.driver_earning_cents || 0),
      // أكواد PIN للمرسل فقط، أبدًا للسواق أو غيره.
      ...(isSender ? {
        pickup_pin: deliveryPin(secret, row.id, row.sender_id, 'pickup'),
        delivery_pin: deliveryPin(secret, row.id, row.sender_id, 'delivery'),
      } : {}),
      pickup_pin_attempts: Number(row.pickup_pin_attempts || 0),
      delivery_pin_attempts: Number(row.delivery_pin_attempts || 0),
      proof_note: row.proof_note || null,
      has_proof: Boolean(row.proof_data_url),
      ...(includeProof && (isSender || isAssignedDriver)
        ? { proof_data_url: row.proof_data_url || null } : {}),
      driver_lat: row.driver_lat == null ? null : Number(row.driver_lat),
      driver_lng: row.driver_lng == null ? null : Number(row.driver_lng),
      location_at: iso(row.location_at),
      accepted_at: iso(row.accepted_at),
      picked_up_at: iso(row.picked_up_at),
      delivered_at: iso(row.delivered_at),
      cancelled_at: iso(row.cancelled_at),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      is_sender: isSender,
      is_driver: isAssignedDriver,
    };
  }

  // ---------- البانرات ----------
  function parseBannerInput(body, existing = null) {
    const pick = (field, fallback) => (body?.[field] === undefined ? fallback : body[field]);
    const title = cleanText(pick('title', existing?.title), 120);
    if (!title) return { error: 'عنوان البانر لازم يكون نصًا حتى 120 حرف' };
    const bannerBody = cleanText(pick('body', existing?.body), 500);
    if (bannerBody === undefined) return { error: 'نص البانر طويل' };
    const link = validateBannerLink(pick('link_url', existing?.link_url));
    if (link.error) return link;
    const placement = pick('placement', existing?.placement || 'landing');
    if (!BANNER_PLACEMENTS.includes(placement)) return { error: 'مكان ظهور البانر مش صحيح' };
    const code = normalizeCode(pick('code', existing?.code));
    if (code === undefined) return { error: 'كود البانر لازم يكون حروفًا صغيرة وأرقامًا وشرطات' };
    const sortOrder = integerValue(pick('sort_order', existing?.sort_order ?? 0));
    if (sortOrder === null || sortOrder < -1000 || sortOrder > 1000) {
      return { error: 'ترتيب البانر مش صحيح' };
    }
    const isActive = boolInput(pick('is_active', existing ? existing.is_active !== false : true));
    if (isActive === undefined || isActive === null) return { error: 'حالة البانر مش صحيحة' };
    const startsAt = dateInput(pick('starts_at', existing?.starts_at));
    const endsAt = dateInput(pick('ends_at', existing?.ends_at));
    if (startsAt === undefined || endsAt === undefined) return { error: 'تواريخ البانر مش صحيحة' };
    if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
      return { error: 'تاريخ نهاية البانر لازم يكون بعد بدايته' };
    }
    return {
      value: {
        code, title, body: bannerBody, link_url: link.link, placement,
        sort_order: sortOrder, is_active: isActive,
        starts_at: startsAt ? startsAt.toISOString() : null,
        ends_at: endsAt ? endsAt.toISOString() : null,
      },
    };
  }
  async function publicBanners(placement, limit = 20) {
    return many(
      `/*growth:banners_public*/
       SELECT * FROM banners
       WHERE is_active = TRUE
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
         AND ($1::text IS NULL OR placement = $1)
       ORDER BY sort_order ASC, id ASC LIMIT $2`,
      [placement || null, limit],
    );
  }

  router.get('/banners', h(async (req, res) => {
    const placement = req.query.placement === undefined ? null : String(req.query.placement);
    if (placement !== null && !BANNER_PLACEMENTS.includes(placement)) {
      return res.status(400).json({ error: 'مكان ظهور البانر مش صحيح' });
    }
    const rows = await publicBanners(placement);
    return res.json({ banners: rows.map((row) => bannerPayload(row)) });
  }));

  // عدّادات مجمعة فقط، مع حد معدل بسيط في الذاكرة لكل IP/بانر/حدث.
  const bannerEventSeen = new Map();
  router.post('/banners/:id/event', h(async (req, res) => {
    const bannerId = validId(req.params.id);
    const event = req.body?.event;
    if (!bannerId) return res.status(404).json({ error: 'البانر مش موجود' });
    if (!['impression', 'click'].includes(event)) {
      return res.status(400).json({ error: 'حدث البانر لازم يكون impression أو click' });
    }
    const key = `${req.ip || 'unknown'}:${bannerId}:${event}`;
    const nowMs = Date.now();
    if (bannerEventSeen.size > 5000) {
      for (const [seenKey, at] of bannerEventSeen) {
        if (nowMs - at > 60_000) bannerEventSeen.delete(seenKey);
      }
    }
    if (nowMs - (bannerEventSeen.get(key) || 0) < 10_000) {
      return res.json({ ok: true, counted: false, rate_limited: true });
    }
    bannerEventSeen.set(key, nowMs);
    const column = event === 'click' ? 'clicks' : 'impressions';
    const updated = await one(
      `/*growth:banner_event*/
       UPDATE banners SET ${column} = ${column} + 1, updated_at = NOW()
       WHERE id = $1 AND is_active = TRUE
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
       RETURNING id, impressions, clicks`,
      [bannerId],
    );
    if (!updated) return res.status(404).json({ error: 'البانر مش موجود أو مش فعال' });
    return res.json({
      ok: true, counted: true,
      impressions: Number(updated.impressions), clicks: Number(updated.clicks),
    });
  }));

  router.get('/admin/banners', authMw, adminMw, h(async (req, res) => {
    const rows = await many(
      `/*growth:banners_admin*/
       SELECT * FROM banners ORDER BY placement ASC, sort_order ASC, id ASC LIMIT 200`,
    );
    return res.json({ banners: rows.map((row) => bannerPayload(row, { admin: true })) });
  }));
  router.post('/admin/banners', authMw, adminMw, h(async (req, res) => {
    const parsed = parseBannerInput(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const v = parsed.value;
    const row = await one(
      `/*growth:banner_insert*/
       INSERT INTO banners
         (code, title, body, link_url, placement, sort_order, is_active,
          starts_at, ends_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10)
       RETURNING *`,
      [v.code, v.title, v.body, v.link_url, v.placement, v.sort_order, v.is_active,
        v.starts_at, v.ends_at, req.user.id],
    );
    return res.status(201).json({ ok: true, banner: bannerPayload(row, { admin: true }) });
  }));
  router.patch('/admin/banners/:id', authMw, adminMw, h(async (req, res) => {
    const bannerId = validId(req.params.id);
    if (!bannerId) return res.status(404).json({ error: 'البانر مش موجود' });
    const existing = await one(
      '/*growth:banner_by_id*/ SELECT * FROM banners WHERE id = $1', [bannerId],
    );
    if (!existing) return res.status(404).json({ error: 'البانر مش موجود' });
    const parsed = parseBannerInput(req.body || {}, existing);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const v = parsed.value;
    const row = await one(
      `/*growth:banner_update*/
       UPDATE banners SET code = $1, title = $2, body = $3, link_url = $4,
         placement = $5, sort_order = $6, is_active = $7,
         starts_at = $8::timestamptz, ends_at = $9::timestamptz, updated_at = NOW()
       WHERE id = $10 RETURNING *`,
      [v.code, v.title, v.body, v.link_url, v.placement, v.sort_order, v.is_active,
        v.starts_at, v.ends_at, bannerId],
    );
    return res.json({ ok: true, banner: bannerPayload(row, { admin: true }) });
  }));
  router.delete('/admin/banners/:id', authMw, adminMw, h(async (req, res) => {
    const bannerId = validId(req.params.id);
    if (!bannerId) return res.status(404).json({ error: 'البانر مش موجود' });
    const deleted = await one(
      '/*growth:banner_delete*/ DELETE FROM banners WHERE id = $1 RETURNING id',
      [bannerId],
    );
    if (!deleted) return res.status(404).json({ error: 'البانر مش موجود' });
    return res.json({ ok: true, deleted: true });
  }));

  // ---------- صفحة نمو مختصرة ----------
  router.get('/growth/home', authMw, h(async (req, res) => {
    const user = await userById(req.user.id);
    if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });
    const [bannerRows, subRows, memberships, deliveryCounts, savedPlaces, nextRide] =
      await Promise.all([
        publicBanners(null, 30),
        subscriptionsForUser(req.user.id),
        many(
          `/*growth:memberships_for_user*/
           SELECT * FROM company_members WHERE user_id = $1
           ORDER BY id DESC LIMIT 20`,
          [req.user.id],
        ),
        one(
          `/*growth:deliveries_counts*/
           SELECT
             COUNT(*) FILTER (WHERE sender_id = $1 AND status IN ('requested','accepted','picked_up'))::int AS sender_active,
             COUNT(*) FILTER (WHERE sender_id = $1 AND status = 'delivered')::int AS sender_delivered,
             COUNT(*) FILTER (WHERE driver_id = $1 AND status IN ('accepted','picked_up'))::int AS driver_active,
             COUNT(*) FILTER (WHERE driver_id = $1 AND status = 'delivered')::int AS driver_delivered
           FROM deliveries WHERE sender_id = $1 OR driver_id = $1`,
          [req.user.id],
        ),
        one(
          '/*growth:saved_places_count*/ SELECT COUNT(*)::int AS count FROM saved_places WHERE user_id = $1',
          [req.user.id],
        ),
        one(
          `/*growth:next_scheduled_ride*/
           SELECT id, scheduled_for, pickup_label, dest_label, price, status
           FROM rides
           WHERE rider_id = $1 AND scheduled_for > NOW()
             AND status IN ('requested', 'accepted')
           ORDER BY scheduled_for ASC LIMIT 1`,
          [req.user.id],
        ),
      ]);
    const bannersByPlacement = {};
    for (const placement of BANNER_PLACEMENTS) bannersByPlacement[placement] = [];
    for (const row of bannerRows) {
      bannersByPlacement[row.placement]?.push(bannerPayload(row));
    }
    const currentSub = currentSubscription(subRows);
    const subPlan = currentSub ? await planById(currentSub.plan_id) : null;
    const companyRows = memberships.length
      ? await many(
        '/*growth:companies_by_ids*/ SELECT * FROM companies WHERE id = ANY($1::int[])',
        [[...new Set(memberships.map((m) => m.company_id))]],
      ) : [];
    const companyById = new Map(companyRows.map((row) => [Number(row.id), row]));
    const companies = memberships
      .filter((m) => companyById.has(Number(m.company_id)))
      .map((m) => companyPayload(companyById.get(Number(m.company_id)), m));
    const savedPlacesCount = Number(savedPlaces?.count || 0);
    const counts = {
      sender_active: Number(deliveryCounts?.sender_active || 0),
      sender_delivered: Number(deliveryCounts?.sender_delivered || 0),
      driver_active: Number(deliveryCounts?.driver_active || 0),
      driver_delivered: Number(deliveryCounts?.driver_delivered || 0),
    };
    const actions = [];
    if (!currentSub) {
      actions.push({ key: 'subscribe', title: 'اشترك ووفر في كل رحلة', path: '/?tab=subscriptions' });
    }
    if (!savedPlacesCount) {
      actions.push({ key: 'saved_places', title: 'احفظ أماكنك المتكررة', path: '/?tab=saved-places' });
    }
    if (!counts.sender_active && !counts.sender_delivered) {
      actions.push({ key: 'delivery', title: 'ابعت طرد مع سواق سكة', path: '/?tab=deliveries' });
    }
    if (!companies.length) {
      actions.push({ key: 'company', title: 'حساب شركة لرحلات موظفينك', path: '/?tab=companies' });
    }
    actions.push({ key: 'referral', title: 'ادعُ صاحبك واكسبوا انتوا الاتنين', path: '/?tab=referral' });
    return res.json({
      // banners قائمة مسطحة للواجهة، والمجمعة حسب المكان بجانبها.
      banners: bannerRows.map((row) => bannerPayload(row)),
      banners_by_placement: bannersByPlacement,
      subscription: currentSub ? subscriptionPayload(currentSub, subPlan, nowDate()) : null,
      companies,
      deliveries: counts,
      referral: {
        code: user.referral_code || null,
        referral_code: user.referral_code || null,
        link_path: user.referral_code ? `/?ref=${encodeURIComponent(user.referral_code)}` : null,
      },
      loyalty_points: Number(user.loyalty_points || 0),
      referral_code: user.referral_code || null,
      manual_topup_numbers: manualTopupNumbers(),
      manual_topup_methods: MANUAL_TOPUP_METHODS,
      loyalty: {
        points: Number(user.loyalty_points || 0),
        loyalty_points: Number(user.loyalty_points || 0),
      },
      wallet_balance_cents: Number(user.wallet_balance_cents || 0),
      wallet_balance: egp(user.wallet_balance_cents),
      saved_places_count: savedPlacesCount,
      next_scheduled_ride: nextRide ? {
        id: nextRide.id,
        scheduled_for: iso(nextRide.scheduled_for),
        pickup_label: nextRide.pickup_label || null,
        dest_label: nextRide.dest_label || null,
        price: Number(nextRide.price),
        status: nextRide.status,
      } : null,
      empty_state_actions: actions,
    });
  }));

  // ---------- توصيل الطرود ----------
  async function deliveryById(deliveryId, client, forUpdate = false) {
    return one(
      `/*growth:${forUpdate ? 'delivery_by_id_for_update' : 'delivery_by_id'}*/
       SELECT * FROM deliveries WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
      [deliveryId], client,
    );
  }
  function parseDeliveryPrice(value, quote) {
    if (value === undefined || value === null || value === '') return { price: quote.suggested_price };
    const price = integerValue(value);
    if (price === null || price < quote.min_price || price > quote.max_price) {
      return {
        error: `سعر التوصيل لازم يكون رقمًا صحيحًا بين ${quote.min_price} و ${quote.max_price} جنيه (المقترح ${quote.suggested_price})`,
      };
    }
    return { price };
  }

  router.post('/deliveries', authMw, h(async (req, res) => {
    const sender = await userById(req.user.id);
    // نوع الحساب ثابت: إرسال الطرود فعل راكب، والسائق ما يبعتش طرد
    // من «خدمات Sikka» ولا من أي مكان تاني.
    if (!sender || sender.role !== 'rider') {
      return res.status(403).json({ error: 'إرسال الطرود لحسابات الركاب بس، ونوع حسابك ثابت من التسجيل' });
    }
    if (!sender || sender.is_active === false || sender.verified === false) {
      return res.status(403).json({ error: 'لازم حسابك يكون مؤكد ونشط عشان تبعت طرد' });
    }
    const senderIncomplete = incompleteProfileError(sender, { asRider: true });
    if (senderIncomplete) {
      return res.status(403).json({ error: senderIncomplete, profile_incomplete: true });
    }
    const body = req.body || {};
    const pickup = body.pickup || { lat: body.pickup_lat, lng: body.pickup_lng };
    const dest = body.dest || body.destination || { lat: body.dest_lat ?? body.dropoff_lat, lng: body.dest_lng ?? body.dropoff_lng };
    if (!validCoords(pickup) || !validCoords(dest)) {
      return res.status(400).json({ error: 'حدد مكان الاستلام والتسليم على الخريطة' });
    }
    const pickupLabel = cleanText(body.pickup_label ?? pickup.label, 220);
    const destLabel = cleanText(body.dest_label ?? body.dropoff_label ?? dest.label, 220);
    if (!pickupLabel || !destLabel) {
      return res.status(400).json({ error: 'اكتب عنوان الاستلام وعنوان التسليم' });
    }
    const recipientName = cleanText(body.recipient_name, 80);
    if (!recipientName) return res.status(400).json({ error: 'اكتب اسم المستلم' });
    const recipientPhone = normalizePhone(body.recipient_phone);
    if (!PHONE_RE.test(recipientPhone)) {
      return res.status(400).json({ error: 'رقم موبايل المستلم لازم يكون مصري صحيح' });
    }
    const packageSize = body.package_size || 'small';
    if (!DELIVERY_SIZES.includes(packageSize)) {
      return res.status(400).json({ error: 'حجم الطرد لازم يكون small أو medium أو large' });
    }
    const weightKg = Number(body.weight_kg ?? 1);
    if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 50) {
      return res.status(400).json({ error: 'وزن الطرد لازم يكون أكبر من صفر وبحد أقصى 50 كجم' });
    }
    const description = cleanText(body.description, 500);
    if (description === undefined) return res.status(400).json({ error: 'وصف الطرد طويل' });
    const paymentMethod = body.payment_method || 'cash';
    if (!['cash', 'wallet'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'طريقة الدفع لازم تكون cash أو wallet' });
    }
    const quote = deliveryQuote({ pickup, dest, packageSize, weightKg });
    const parsedPrice = parseDeliveryPrice(body.price ?? body.price_egp, quote);
    if (parsedPrice.error) return res.status(400).json({ error: parsedPrice.error });
    if (paymentMethod === 'wallet' &&
        Number(sender.wallet_balance_cents || 0) < parsedPrice.price * 100) {
      return res.status(402).json({ error: 'رصيد محفظتك مش كفاية لسعر التوصيل، اشحنها أو ادفع كاش' });
    }
    const row = await one(
      `/*growth:delivery_insert*/
       INSERT INTO deliveries
         (sender_id, pickup_lat, pickup_lng, pickup_label, dest_lat, dest_lng, dest_label,
          recipient_name, recipient_phone, package_size, weight_kg, description,
          suggested_price, price, status, payment_method, payment_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'requested',$15,'pending')
       RETURNING *`,
      [req.user.id, Number(pickup.lat), Number(pickup.lng), pickupLabel,
        Number(dest.lat), Number(dest.lng), destLabel, recipientName, recipientPhone,
        packageSize, weightKg, description, quote.suggested_price, parsedPrice.price,
        paymentMethod],
    );
    await safeNotifyDrivers({
      type: 'delivery_requested',
      message: `طلب توصيل طرد جديد بسعر ${parsedPrice.price} جنيه من ${pickupLabel} إلى ${destLabel}`,
      dedupeKeyFor: (driverId) => `delivery:${row.id}:requested:user:${driverId}`,
      extra: { delivery_id: row.id, price: parsedPrice.price },
    });
    return res.status(201).json({
      ok: true,
      delivery: deliveryPayload(row, req.user.id),
      quote,
      message: 'احتفظ بكودي الاستلام والتسليم واديهم للمستلم/السواق في وقتهم بس',
    });
  }));

  router.get('/deliveries/mine', authMw, h(async (req, res) => {
    const as = req.query.as === undefined ? null : String(req.query.as);
    if (as !== null && !['sender', 'driver'].includes(as)) {
      return res.status(400).json({ error: 'فلتر التوصيل مش صحيح' });
    }
    const rows = await many(
      `/*growth:deliveries_mine*/
       SELECT * FROM deliveries
       WHERE ($2::text = 'sender' AND sender_id = $1)
          OR ($2::text = 'driver' AND driver_id = $1)
          OR ($2::text IS NULL AND (sender_id = $1 OR driver_id = $1))
       ORDER BY id DESC LIMIT 50`,
      [req.user.id, as],
    );
    return res.json({ deliveries: rows.map((row) => deliveryPayload(row, req.user.id)) });
  }));

  router.get('/deliveries/available', authMw, h(async (req, res) => {
    const driver = await requireDriver(req);
    if (!driver) return res.status(403).json({ error: 'طلبات التوصيل المتاحة للسواقين بس' });
    const confirmationError = driverConfirmationError(driver);
    if (confirmationError) {
      return res.json({
        deliveries: [], driver_confirmation_status: driverAdminConfirmationStatus(driver),
        driver_confirmation_message: confirmationError,
      });
    }
    const rows = await many(
      `/*growth:deliveries_available*/
       SELECT * FROM deliveries
       WHERE status = 'requested' AND sender_id <> $1
       ORDER BY id DESC LIMIT 50`,
      [req.user.id],
    );
    // رقم المستلم وأكواد PIN مخفيان في المعاينة قبل القبول.
    return res.json({ deliveries: rows.map((row) => deliveryPayload(row, req.user.id)) });
  }));

  router.get('/deliveries/:id', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const row = await deliveryById(deliveryId);
    if (!row) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const isParty = Number(row.sender_id) === Number(req.user.id) ||
      Number(row.driver_id) === Number(req.user.id);
    if (!isParty) {
      // معاينة سواق لطلب متاح فقط، دون رقم مستلم أو PIN.
      const driver = row.status === 'requested' ? await requireDriver(req) : null;
      if (!driver) return res.status(403).json({ error: 'مش مسموح تشوف طلب التوصيل ده' });
    }
    return res.json({ delivery: deliveryPayload(row, req.user.id, { includeProof: true }) });
  }));

  router.post('/deliveries/:id/offers', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const driver = await requireDriver(req);
    if (!driver) return res.status(403).json({ error: 'عروض التوصيل للسواقين بس' });
    const driverIncomplete = incompleteProfileError(driver, { asDriver: true });
    if (driverIncomplete) {
      return res.status(403).json({ error: driverIncomplete, profile_incomplete: true });
    }
    const driverUnconfirmed = driverConfirmationError(driver);
    if (driverUnconfirmed) {
      return res.status(403).json({ error: driverUnconfirmed, driver_unconfirmed: true });
    }
    const message = cleanText(req.body?.message, 300);
    if (message === undefined) return res.status(400).json({ error: 'رسالة العرض طويلة' });
    const result = await withClient(null, async (client) => {
      const delivery = await deliveryById(deliveryId, client, true);
      if (!delivery) return errResult(404, 'طلب التوصيل مش موجود');
      if (Number(delivery.sender_id) === Number(req.user.id)) {
        return errResult(403, 'مش هتعرض سعر على طردك');
      }
      if (delivery.status !== 'requested') return errResult(409, 'طلب التوصيل مش متاح لعروض جديدة');
      const sender = await userById(delivery.sender_id, client);
      const senderIncomplete = incompleteProfileError(sender, { who: 'sender', asRider: true });
      if (senderIncomplete) return errResult(403, senderIncomplete);
      const quote = {
        suggested_price: Number(delivery.suggested_price),
        min_price: Math.max(10, Math.ceil(Number(delivery.suggested_price) * 0.5)),
        max_price: Number(delivery.suggested_price) * 2,
      };
      const price = integerValue(req.body?.price ?? req.body?.price_egp);
      if (price === null || price < quote.min_price || price > quote.max_price) {
        return errResult(400,
          `عرضك لازم يكون رقمًا صحيحًا بين ${quote.min_price} و ${quote.max_price} جنيه`);
      }
      const offer = await one(
        `/*growth:offer_upsert*/
         INSERT INTO delivery_offers (delivery_id, driver_id, price, message, status)
         VALUES ($1, $2, $3, $4, 'pending')
         ON CONFLICT (delivery_id, driver_id) DO UPDATE
           SET price = EXCLUDED.price, message = EXCLUDED.message,
               status = 'pending', updated_at = NOW()
         RETURNING *`,
        [deliveryId, req.user.id, price, message], client,
      );
      return { offer, delivery, price };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    await safeNotify(result.delivery.sender_id, {
      type: 'delivery_offer_received',
      message: `وصلك عرض توصيل بسعر ${result.price} جنيه لطردك رقم ${deliveryId}`,
      dedupeKey: `delivery_offer:${result.offer.id}:price:${result.price}:user:${result.delivery.sender_id}`,
      extra: { delivery_id: deliveryId, offer_id: result.offer.id, price: result.price },
    });
    return res.status(201).json({
      ok: true,
      offer: {
        id: result.offer.id, delivery_id: deliveryId, driver_id: req.user.id,
        price: Number(result.offer.price), message: result.offer.message || null,
        status: result.offer.status, created_at: iso(result.offer.created_at),
      },
    });
  }));

  router.get('/deliveries/:id/offers', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const delivery = await deliveryById(deliveryId);
    if (!delivery) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const isSender = Number(delivery.sender_id) === Number(req.user.id);
    let rows = await many(
      `/*growth:offers_for_delivery*/
       SELECT * FROM delivery_offers WHERE delivery_id = $1
       ORDER BY price ASC, id ASC LIMIT 50`,
      [deliveryId],
    );
    if (!isSender) {
      rows = rows.filter((row) => Number(row.driver_id) === Number(req.user.id));
      if (!rows.length) return res.status(403).json({ error: 'عروض التوصيل لصاحب الطرد بس' });
    }
    const drivers = await usersByIds(rows.map((row) => row.driver_id));
    return res.json({
      offers: rows.map((row) => {
        const driver = drivers.get(Number(row.driver_id));
        return {
          id: row.id, delivery_id: row.delivery_id, driver_id: row.driver_id,
          price: Number(row.price), message: row.message || null, status: row.status,
          driver_name: driver?.full_name || null,
          vehicle_model: driver?.vehicle_model || null,
          vehicle_color: driver?.vehicle_color || null,
          plate_number: driver?.plate_number || null,
          driver_verified: driver?.driver_verification_status === 'verified',
          created_at: iso(row.created_at), updated_at: iso(row.updated_at),
        };
      }),
    });
  }));

  async function acceptDelivery(deliveryId, driverId, agreedPrice, offerId) {
    return withClient(null, async (client) => {
      const delivery = await deliveryById(deliveryId, client, true);
      if (!delivery) return errResult(404, 'طلب التوصيل مش موجود');
      if (delivery.status !== 'requested') {
        return errResult(409, 'طلب التوصيل اتقبل أو اتلغى قبل كده');
      }
      if (Number(delivery.sender_id) === Number(driverId)) {
        return errResult(403, 'مش هتوصّل طردك بنفسك');
      }
      const [acceptDriver, acceptSender] = await Promise.all([
        userById(driverId, client), userById(delivery.sender_id, client),
      ]);
      const driverIncomplete = incompleteProfileError(acceptDriver, { who: 'driver', asDriver: true });
      if (driverIncomplete) return errResult(403, driverIncomplete);
      const driverUnconfirmed = driverConfirmationError(acceptDriver, { who: 'driver' });
      if (driverUnconfirmed) return errResult(403, driverUnconfirmed);
      const senderIncomplete = incompleteProfileError(acceptSender, { who: 'sender', asRider: true });
      if (senderIncomplete) return errResult(403, senderIncomplete);
      if (delivery.payment_method === 'wallet') {
        const sender = await userById(delivery.sender_id, client);
        if (!sender || Number(sender.wallet_balance_cents || 0) < agreedPrice * 100) {
          return errResult(402, 'رصيد محفظة المرسل مش كفاية لسعر التوصيل');
        }
      }
      const updated = await one(
        `/*growth:delivery_accept*/
         UPDATE deliveries
         SET status = 'accepted', driver_id = $1, price = $2, final_price = $2,
             accepted_at = NOW(), updated_at = NOW()
         WHERE id = $3 AND status = 'requested' RETURNING *`,
        [driverId, agreedPrice, deliveryId], client,
      );
      if (!updated) return errResult(409, 'طلب التوصيل اتقبل قبل كده');
      if (offerId) {
        await query(
          `/*growth:offer_accept_update*/
           UPDATE delivery_offers SET status = 'accepted', updated_at = NOW()
           WHERE id = $1 AND delivery_id = $2`,
          [offerId, deliveryId], client,
        );
      }
      await query(
        `/*growth:offers_reject_others*/
         UPDATE delivery_offers SET status = 'rejected', updated_at = NOW()
         WHERE delivery_id = $1 AND status = 'pending'`,
        [deliveryId], client,
      );
      return { delivery: updated };
    });
  }

  router.post('/deliveries/:id/offers/:offerId/accept', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    const offerId = validId(req.params.offerId);
    if (!deliveryId || !offerId) return res.status(404).json({ error: 'طلب التوصيل أو العرض مش موجود' });
    const delivery = await deliveryById(deliveryId);
    if (!delivery) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    if (Number(delivery.sender_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'قبول عرض التوصيل لصاحب الطرد بس' });
    }
    const senderSelf = await userById(req.user.id);
    const senderIncomplete = incompleteProfileError(senderSelf, { asRider: true });
    if (senderIncomplete) {
      return res.status(403).json({ error: senderIncomplete, profile_incomplete: true });
    }
    const offer = await one(
      '/*growth:offer_by_id*/ SELECT * FROM delivery_offers WHERE id = $1',
      [offerId],
    );
    if (!offer || Number(offer.delivery_id) !== deliveryId || offer.status !== 'pending') {
      return res.status(409).json({ error: 'العرض ده مش متاح للقبول' });
    }
    const result = await acceptDelivery(deliveryId, offer.driver_id, Number(offer.price), offerId);
    if (result.error) return res.status(result.status).json({ error: result.error });
    await safeNotify(offer.driver_id, {
      type: 'delivery_offer_accepted',
      message: `اتقبل عرضك لتوصيل طرد رقم ${deliveryId} بسعر ${offer.price} جنيه`,
      dedupeKey: `delivery:${deliveryId}:accepted:user:${offer.driver_id}`,
      extra: { delivery_id: deliveryId, offer_id: offerId },
    });
    return res.json({ ok: true, delivery: deliveryPayload(result.delivery, req.user.id) });
  }));

  router.post('/deliveries/:id/accept', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const driver = await requireDriver(req);
    if (!driver) return res.status(403).json({ error: 'قبول التوصيل للسواقين بس' });
    const delivery = await deliveryById(deliveryId);
    if (!delivery) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const result = await acceptDelivery(deliveryId, req.user.id, Number(delivery.price), null);
    if (result.error) return res.status(result.status).json({ error: result.error });
    await safeNotify(result.delivery.sender_id, {
      type: 'delivery_accepted',
      message: `سواق قبل توصيل طردك رقم ${deliveryId} بسعر ${result.delivery.price} جنيه`,
      dedupeKey: `delivery:${deliveryId}:accepted:user:${result.delivery.sender_id}`,
      extra: { delivery_id: deliveryId },
    });
    return res.json({ ok: true, delivery: deliveryPayload(result.delivery, req.user.id) });
  }));

  async function checkDeliveryPin(delivery, kind, pin, client) {
    const attempts = Number(kind === 'pickup'
      ? delivery.pickup_pin_attempts || 0 : delivery.delivery_pin_attempts || 0);
    if (attempts >= 5) {
      return errResult(429, 'محاولات كود PIN خلصت، تواصل مع الدعم');
    }
    const expected = deliveryPin(secret, delivery.id, delivery.sender_id, kind);
    const given = String(pin || '').trim();
    const ok = given.length === 4 &&
      crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) {
      await query(
        `/*growth:delivery_pin_attempt*/
         UPDATE deliveries
         SET pickup_pin_attempts = pickup_pin_attempts + CASE WHEN $2 = 'pickup' THEN 1 ELSE 0 END,
             delivery_pin_attempts = delivery_pin_attempts + CASE WHEN $2 = 'delivery' THEN 1 ELSE 0 END,
             updated_at = NOW()
         WHERE id = $1`,
        [delivery.id, kind], client,
      );
      return errResult(400, kind === 'pickup'
        ? 'كود الاستلام غلط، اسأل المرسل عن الكود اللي ظاهر عنده'
        : 'كود التسليم غلط، اسأل المستلم عن الكود');
    }
    return { ok: true };
  }

  router.post('/deliveries/:id/pickup', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const result = await withClient(null, async (client) => {
      const delivery = await deliveryById(deliveryId, client, true);
      if (!delivery) return errResult(404, 'طلب التوصيل مش موجود');
      if (Number(delivery.driver_id) !== Number(req.user.id)) {
        return errResult(403, 'استلام الطرد للسواق المعيّن بس');
      }
      if (delivery.status !== 'accepted') return errResult(409, 'الطرد مش في حالة تسمح بالاستلام');
      const pinCheck = await checkDeliveryPin(delivery, 'pickup', req.body?.pin ?? req.body?.code, client);
      if (pinCheck.error) return pinCheck;
      const updated = await one(
        `/*growth:delivery_pickup*/
         UPDATE deliveries SET status = 'picked_up', picked_up_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'accepted' RETURNING *`,
        [deliveryId], client,
      );
      if (!updated) return errResult(409, 'حالة الطرد اتغيرت');
      return { delivery: updated };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    await safeNotify(result.delivery.sender_id, {
      type: 'delivery_picked_up',
      message: `السواق استلم طردك رقم ${deliveryId} وفي طريقه للمستلم`,
      dedupeKey: `delivery:${deliveryId}:picked_up:user:${result.delivery.sender_id}`,
      extra: { delivery_id: deliveryId },
    });
    return res.json({ ok: true, delivery: deliveryPayload(result.delivery, req.user.id) });
  }));

  router.post('/deliveries/:id/deliver', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const proofNote = cleanText(req.body?.proof_note, 500);
    if (proofNote === undefined) return res.status(400).json({ error: 'ملحوظة إثبات التسليم طويلة' });
    let proofDataUrl = null;
    if (req.body?.proof_data_url !== undefined && req.body?.proof_data_url !== null &&
        req.body?.proof_data_url !== '') {
      const checked = validateImageDataUrl(req.body.proof_data_url, MAX_PROOF_BYTES);
      if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });
      proofDataUrl = checked.dataUrl;
    }
    const result = await withClient(null, async (client) => {
      const delivery = await deliveryById(deliveryId, client, true);
      if (!delivery) return errResult(404, 'طلب التوصيل مش موجود');
      if (Number(delivery.driver_id) !== Number(req.user.id)) {
        return errResult(403, 'تسليم الطرد للسواق المعيّن بس');
      }
      if (delivery.status === 'delivered') return { delivery, already: true };
      if (delivery.status !== 'picked_up') return errResult(409, 'الطرد مش في حالة تسمح بالتسليم');
      const pinCheck = await checkDeliveryPin(delivery, 'delivery', req.body?.pin ?? req.body?.code, client);
      if (pinCheck.error) return pinCheck;

      const grossCents = Number(delivery.final_price ?? delivery.price) * 100;
      const commissionCents = Math.round((grossCents * commissionPercent) / 100);
      const earningCents = grossCents - commissionCents;
      let paymentStatus = 'cash_due';
      if (delivery.payment_method === 'wallet') {
        // قفل المحفظتين بترتيب الـid قبل أي حركة.
        const locked = await many(
          `/*growth:users_for_update*/
           SELECT * FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
          [[delivery.sender_id, delivery.driver_id]], client,
        );
        const sender = locked.find((u) => Number(u.id) === Number(delivery.sender_id));
        if (!sender || Number(sender.wallet_balance_cents || 0) < grossCents) {
          return errResult(402, 'رصيد محفظة المرسل مش كفاية لإتمام التوصيل');
        }
        const debited = await walletDebit(delivery.sender_id, grossCents, client);
        if (!debited) return errResult(402, 'رصيد محفظة المرسل مش كفاية لإتمام التوصيل');
        await walletTx(delivery.sender_id, 'delivery_debit', -grossCents,
          debited.wallet_balance_cents, `دفع توصيل طرد رقم ${deliveryId} من المحفظة`, client);
        const credited = await walletCredit(delivery.driver_id, earningCents, client);
        if (!credited) throw new Error('محفظة السواق مش موجودة');
        await walletTx(delivery.driver_id, 'delivery_credit', earningCents,
          credited.wallet_balance_cents,
          `أرباح توصيل طرد رقم ${deliveryId} بعد عمولة ${commissionPercent}%`, client);
        paymentStatus = 'paid';
      }
      const updated = await one(
        `/*growth:delivery_deliver*/
         UPDATE deliveries
         SET status = 'delivered', delivered_at = NOW(), updated_at = NOW(),
             payment_status = $1, commission_cents = $2, driver_earning_cents = $3,
             proof_note = $4, proof_data_url = $5
         WHERE id = $6 AND status = 'picked_up' RETURNING *`,
        [paymentStatus, commissionCents, earningCents, proofNote, proofDataUrl, deliveryId],
        client,
      );
      if (!updated) throw new Error('حالة الطرد اتغيرت أثناء التسليم');
      return { delivery: updated, already: false };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    if (!result.already) {
      await safeNotify(result.delivery.sender_id, {
        type: 'delivery_delivered',
        message: `طردك رقم ${deliveryId} اتسلم للمستلم، شكرًا لاستخدامك سكة`,
        dedupeKey: `delivery:${deliveryId}:delivered:user:${result.delivery.sender_id}`,
        extra: { delivery_id: deliveryId },
      });
    }
    return res.json({
      ok: true, already_delivered: Boolean(result.already),
      delivery: deliveryPayload(result.delivery, req.user.id, { includeProof: true }),
    });
  }));

  router.post('/deliveries/:id/cancel', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const result = await withClient(null, async (client) => {
      const delivery = await deliveryById(deliveryId, client, true);
      if (!delivery) return errResult(404, 'طلب التوصيل مش موجود');
      const isSender = Number(delivery.sender_id) === Number(req.user.id);
      const isDriver = Number(delivery.driver_id) === Number(req.user.id);
      if (!isSender && !isDriver) return errResult(403, 'مش مسموح تلغي طلب التوصيل ده');
      if (delivery.status === 'cancelled') return { delivery, already: true };
      if (!['requested', 'accepted'].includes(delivery.status)) {
        return errResult(409, 'الطرد اتستلم خلاص ومش ممكن يتلغي من هنا، تواصل مع الدعم');
      }
      if (isDriver && delivery.status !== 'accepted') {
        return errResult(409, 'الطرد مش في حالة تسمح بالإلغاء');
      }
      const updated = await one(
        `/*growth:delivery_cancel*/
         UPDATE deliveries SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status IN ('requested', 'accepted') RETURNING *`,
        [deliveryId], client,
      );
      if (!updated) return errResult(409, 'حالة الطرد اتغيرت');
      await query(
        `/*growth:offers_reject_others*/
         UPDATE delivery_offers SET status = 'rejected', updated_at = NOW()
         WHERE delivery_id = $1 AND status = 'pending'`,
        [deliveryId], client,
      );
      return { delivery: updated, already: false, notifyUserId: isSender ? delivery.driver_id : delivery.sender_id };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    if (!result.already && result.notifyUserId) {
      await safeNotify(result.notifyUserId, {
        type: 'delivery_cancelled',
        message: `طلب توصيل الطرد رقم ${deliveryId} اتلغى قبل الاستلام`,
        dedupeKey: `delivery:${deliveryId}:cancelled:user:${result.notifyUserId}`,
        extra: { delivery_id: deliveryId },
      });
    }
    return res.json({
      ok: true, already_cancelled: Boolean(result.already),
      delivery: deliveryPayload(result.delivery, req.user.id),
    });
  }));

  router.post('/deliveries/:id/location', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const point = { lat: Number(req.body?.lat), lng: Number(req.body?.lng) };
    if (!validCoords(point)) return res.status(400).json({ error: 'إحداثيات الموقع مش صحيحة' });
    const delivery = await deliveryById(deliveryId);
    if (!delivery) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    if (Number(delivery.driver_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'موقع التوصيل للسواق المعيّن بس' });
    }
    if (!['accepted', 'picked_up'].includes(delivery.status)) {
      return res.status(409).json({ error: 'الطرد مش في حالة تسمح بتحديث الموقع' });
    }
    const updated = await one(
      `/*growth:delivery_location*/
       UPDATE deliveries SET driver_lat = $1, driver_lng = $2,
         location_at = NOW(), updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [point.lat, point.lng, deliveryId],
    );
    return res.json({ ok: true, delivery: deliveryPayload(updated, req.user.id) });
  }));

  router.get('/deliveries/:id/messages', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const delivery = await deliveryById(deliveryId);
    if (!delivery) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const isParty = Number(delivery.sender_id) === Number(req.user.id) ||
      Number(delivery.driver_id) === Number(req.user.id);
    if (!isParty) return res.status(403).json({ error: 'رسائل التوصيل للمرسل والسواق المعيّن بس' });
    const rows = await many(
      `/*growth:messages_for_delivery*/
       SELECT * FROM delivery_messages WHERE delivery_id = $1 ORDER BY id ASC LIMIT 200`,
      [deliveryId],
    );
    return res.json({
      messages: rows.map((row) => ({
        id: row.id, delivery_id: row.delivery_id, sender_id: row.sender_id,
        message: row.message, created_at: iso(row.created_at),
        is_mine: Number(row.sender_id) === Number(req.user.id),
      })),
    });
  }));
  router.post('/deliveries/:id/messages', authMw, h(async (req, res) => {
    const deliveryId = validId(req.params.id);
    if (!deliveryId) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const message = cleanText(req.body?.message, 1000);
    if (!message) return res.status(400).json({ error: 'اكتب رسالة حتى 1000 حرف' });
    const delivery = await deliveryById(deliveryId);
    if (!delivery) return res.status(404).json({ error: 'طلب التوصيل مش موجود' });
    const isSender = Number(delivery.sender_id) === Number(req.user.id);
    const isDriver = Number(delivery.driver_id) === Number(req.user.id);
    if (!isSender && !isDriver) {
      return res.status(403).json({ error: 'رسائل التوصيل للمرسل والسواق المعيّن بس' });
    }
    if (['delivered', 'cancelled'].includes(delivery.status)) {
      return res.status(409).json({ error: 'طلب التوصيل خلص، الرسائل مقفولة' });
    }
    const row = await one(
      `/*growth:message_insert*/
       INSERT INTO delivery_messages (delivery_id, sender_id, message)
       VALUES ($1, $2, $3) RETURNING *`,
      [deliveryId, req.user.id, message],
    );
    const otherId = isSender ? delivery.driver_id : delivery.sender_id;
    if (otherId) {
      await safeNotify(otherId, {
        type: 'delivery_message',
        message: `رسالة جديدة عن توصيل طرد رقم ${deliveryId}`,
        dedupeKey: `delivery_message:${row.id}:user:${otherId}`,
        extra: { delivery_id: deliveryId, message_id: row.id },
      });
    }
    return res.status(201).json({
      ok: true,
      message: {
        id: row.id, delivery_id: deliveryId, sender_id: req.user.id,
        message: row.message, created_at: iso(row.created_at), is_mine: true,
      },
    });
  }));

  // ---------- الاشتراكات ----------
  function parsePlanInput(body, existing = null) {
    const pick = (field, fallback) => (body?.[field] === undefined ? fallback : body[field]);
    const code = normalizeCode(pick('code', existing?.code));
    if (!code) return { error: 'كود خطة الاشتراك لازم يكون حروفًا صغيرة وأرقامًا وشرطات' };
    const name = cleanText(pick('name', existing?.name), 80);
    if (!name) return { error: 'اسم خطة الاشتراك مطلوب' };
    const description = cleanText(pick('description', existing?.description), 500);
    if (description === undefined) return { error: 'وصف الخطة طويل' };
    const audience = pick('audience', existing?.audience || 'rider');
    if (!PLAN_AUDIENCES.includes(audience)) return { error: 'جمهور الخطة مش صحيح' };
    const price = moneyInput(body || {}, ['price', 'price_egp'], ['price_cents']);
    let priceCents = price.cents;
    if (price.error) return price;
    if (priceCents === undefined) priceCents = existing ? Number(existing.price_cents) : undefined;
    if (priceCents === undefined || priceCents < 0 || priceCents > MAX_MONEY_CENTS) {
      return { error: 'سعر الخطة مش صحيح' };
    }
    const durationDays = integerValue(pick('duration_days', existing?.duration_days ?? 30));
    if (durationDays === null || durationDays < 1 || durationDays > 366) {
      return { error: 'مدة الخطة لازم تكون من يوم لـ366 يوم' };
    }
    let discountBps = pick('discount_percent_bps', existing?.discount_percent_bps);
    if (body?.discount_percent !== undefined) {
      const percent = Number(body.discount_percent);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
        return { error: 'نسبة خصم الخطة مش صحيحة' };
      }
      discountBps = Math.round(percent * 100);
    }
    discountBps = integerValue(discountBps ?? 0);
    if (discountBps === null || discountBps < 0 || discountBps > 10000) {
      return { error: 'نسبة خصم الخطة مش صحيحة' };
    }
    const maxDiscount = moneyInput(body || {},
      ['max_discount_per_ride', 'max_discount_egp'],
      ['max_discount_cents_per_ride']);
    if (maxDiscount.error) return maxDiscount;
    let maxDiscountCents = maxDiscount.cents;
    if (maxDiscountCents === undefined) {
      maxDiscountCents = existing?.max_discount_cents_per_ride ?? null;
      if (body?.max_discount_cents_per_ride === null || body?.max_discount_per_ride === null) {
        maxDiscountCents = null;
      }
    }
    if (maxDiscountCents !== null &&
        (maxDiscountCents <= 0 || maxDiscountCents > MAX_MONEY_CENTS)) {
      return { error: 'أقصى خصم للرحلة مش صحيح' };
    }
    let includedRides = pick('included_rides', existing?.included_rides ?? null);
    if (includedRides !== null) {
      includedRides = integerValue(includedRides);
      if (includedRides === null || includedRides <= 0 || includedRides > 10000) {
        return { error: 'عدد رحلات الخطة مش صحيح' };
      }
    }
    const priority = boolInput(pick('priority', existing ? existing.priority === true : false));
    if (priority === undefined || priority === null) return { error: 'أولوية الخطة مش صحيحة' };
    const isActive = boolInput(pick('is_active', existing ? existing.is_active !== false : true));
    if (isActive === undefined || isActive === null) return { error: 'حالة الخطة مش صحيحة' };
    return {
      value: {
        code, name, description, audience, price_cents: priceCents,
        duration_days: durationDays, discount_percent_bps: discountBps,
        max_discount_cents_per_ride: maxDiscountCents,
        included_rides: includedRides, priority, is_active: isActive,
      },
    };
  }

  router.get('/subscriptions/plans', h(async (req, res) => {
    const rows = await many(
      `/*growth:plans_active*/
       SELECT * FROM subscription_plans WHERE is_active = TRUE
       ORDER BY price_cents ASC, id ASC LIMIT 50`,
    );
    return res.json({ plans: rows.map(planPayload) });
  }));

  router.get('/subscriptions/me', authMw, h(async (req, res) => {
    const rows = await subscriptionsForUser(req.user.id);
    const plans = new Map();
    for (const row of rows) {
      if (!plans.has(Number(row.plan_id))) plans.set(Number(row.plan_id), await planById(row.plan_id));
    }
    const current = currentSubscription(rows);
    return res.json({
      subscription: current
        ? subscriptionPayload(current, plans.get(Number(current.plan_id)), nowDate()) : null,
      history: rows.map((row) =>
        subscriptionPayload(row, plans.get(Number(row.plan_id)), nowDate())),
      auto_renew: false,
      message: 'الاشتراك مش بيتجدد تلقائيًا؛ التجديد يدوي من محفظتك الداخلية',
    });
  }));

  // شراء/تجديد يدوي: خصم محفظة ذري، بلا اشتراك نشط مكرر.
  // نفس الخطة وقربت تنتهي (7 أيام أو أقل) أو انتهت: تمديد من نهاية المدة
  // أو من دلوقتي أيهما أبعد، وتصفير rides_used. خطة مختلفة ولسه سارية: 409.
  // إلغاء التجديد ثم إعادة شراء نفس الخطة بدري: إعادة تفعيل بلا خصم.
  router.post('/subscriptions/:planId/buy', authMw, h(async (req, res) => {
    const planId = validId(req.params.planId);
    if (!planId) return res.status(404).json({ error: 'خطة الاشتراك مش موجودة' });
    const plan = await planById(planId);
    if (!plan || plan.is_active === false) {
      return res.status(404).json({ error: 'خطة الاشتراك مش متاحة' });
    }
    const result = await withClient(null, async (client) => {
      const user = await userById(req.user.id, client, true);
      if (!user) return errResult(404, 'المستخدم مش موجود');
      const rows = await subscriptionsForUser(req.user.id, client, true);
      const now = nowDate();
      const current = currentSubscription(rows, now);
      const samePlanRows = rows.filter((row) => Number(row.plan_id) === planId);
      let target = null;
      let baseEnd = now;
      if (current) {
        if (Number(current.plan_id) !== planId) {
          return errResult(409, 'عندك اشتراك ساري أصلًا، استنى يخلص أو جدد نفس الخطة لما يقرب ينتهي');
        }
        const msLeft = new Date(current.ends_at).getTime() - now.getTime();
        if (msLeft > 7 * 24 * 60 * 60 * 1000) {
          if (current.status === 'cancelled') {
            const reactivated = await one(
              `/*growth:sub_update*/
               UPDATE user_subscriptions
               SET status = 'active', auto_renew = FALSE, updated_at = NOW()
               WHERE id = $1 RETURNING *`,
              [current.id], client,
            );
            return {
              subscription: reactivated, reactivated: true, charged_cents: 0,
              walletBalanceCents: Number(user.wallet_balance_cents || 0),
            };
          }
          return errResult(409, 'اشتراكك ساري ولسه بدري على التجديد، جدد لما يقرب ينتهي');
        }
        target = current;
        baseEnd = new Date(current.ends_at);
      } else if (samePlanRows.length) {
        // تجديد منتهي: إعادة استخدام أحدث صف لنفس الخطة بدل تراكم صفوف.
        target = samePlanRows[0];
        baseEnd = now;
      }
      const priceCents = Number(plan.price_cents);
      let walletBalanceCents = Number(user.wallet_balance_cents || 0);
      if (priceCents > 0) {
        const debited = await walletDebit(req.user.id, priceCents, client);
        if (!debited) return errResult(402, 'رصيد محفظتك مش كفاية لشراء الاشتراك، اشحنها الأول');
        walletBalanceCents = Number(debited.wallet_balance_cents);
        await walletTx(req.user.id, 'subscription_debit', -priceCents, walletBalanceCents,
          `شراء/تجديد اشتراك ${plan.name}`, client);
      }
      const endsAt = new Date(baseEnd.getTime() +
        Number(plan.duration_days) * 24 * 60 * 60 * 1000);
      let subscription;
      if (target) {
        subscription = await one(
          `/*growth:sub_extend*/
           UPDATE user_subscriptions
           SET status = 'active', starts_at = $1::timestamptz, ends_at = $2::timestamptz,
               rides_used = 0, auto_renew = FALSE, updated_at = NOW()
           WHERE id = $3 RETURNING *`,
          [(current ? new Date(target.starts_at) : now).toISOString(),
            endsAt.toISOString(), target.id], client,
        );
      } else {
        subscription = await one(
          `/*growth:sub_insert*/
           INSERT INTO user_subscriptions
             (user_id, plan_id, status, starts_at, ends_at, rides_used, auto_renew)
           VALUES ($1, $2, 'active', $3::timestamptz, $4::timestamptz, 0, FALSE)
           RETURNING *`,
          [req.user.id, planId, now.toISOString(), endsAt.toISOString()], client,
        );
      }
      return {
        subscription, reactivated: false, charged_cents: priceCents, walletBalanceCents,
      };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    return res.status(result.reactivated ? 200 : 201).json({
      ok: true,
      subscription: subscriptionPayload(result.subscription, plan, nowDate()),
      charged_cents: result.charged_cents,
      charged: egp(result.charged_cents),
      reactivated: Boolean(result.reactivated),
      wallet_balance_cents: result.walletBalanceCents,
      wallet_balance: egp(result.walletBalanceCents),
      message: result.reactivated
        ? 'رجعنا تفعيل اشتراكك من غير خصم، ومزاياه شغالة لحد نهاية مدته'
        : 'اشتراكك بقى فعال، ومش هيتجدد تلقائيًا',
    });
  }));

  // إلغاء التجديد: المزايا تفضل شغالة حتى ends_at.
  router.post('/subscriptions/me/cancel', authMw, h(async (req, res) => {
    const result = await withClient(null, async (client) => {
      const rows = await subscriptionsForUser(req.user.id, client, true);
      const current = currentSubscription(rows);
      if (!current) return errResult(404, 'معندكش اشتراك ساري تلغيه');
      if (current.status === 'cancelled') return { subscription: current, already: true };
      const updated = await one(
        `/*growth:sub_update*/
         UPDATE user_subscriptions
         SET status = 'cancelled', auto_renew = FALSE, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [current.id], client,
      );
      return { subscription: updated, already: false };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    const plan = await planById(result.subscription.plan_id);
    return res.json({
      ok: true, already_cancelled: Boolean(result.already),
      subscription: subscriptionPayload(result.subscription, plan, nowDate()),
      message: 'اتلغى التجديد، ومزايا اشتراكك شغالة لحد نهاية مدته',
    });
  }));

  router.get('/admin/subscription-plans', authMw, adminMw, h(async (req, res) => {
    const rows = await many(
      '/*growth:plans_all*/ SELECT * FROM subscription_plans ORDER BY id ASC LIMIT 100',
    );
    return res.json({ plans: rows.map(planPayload) });
  }));
  router.post('/admin/subscription-plans', authMw, adminMw, h(async (req, res) => {
    const parsed = parsePlanInput(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const v = parsed.value;
    const row = await one(
      `/*growth:plan_insert*/
       INSERT INTO subscription_plans
         (code, name, description, audience, price_cents, duration_days,
          discount_percent_bps, max_discount_cents_per_ride, included_rides,
          priority, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [v.code, v.name, v.description, v.audience, v.price_cents, v.duration_days,
        v.discount_percent_bps, v.max_discount_cents_per_ride, v.included_rides,
        v.priority, v.is_active],
    );
    return res.status(201).json({ ok: true, plan: planPayload(row) });
  }));
  router.patch('/admin/subscription-plans/:id', authMw, adminMw, h(async (req, res) => {
    const planId = validId(req.params.id);
    if (!planId) return res.status(404).json({ error: 'خطة الاشتراك مش موجودة' });
    const existing = await planById(planId);
    if (!existing) return res.status(404).json({ error: 'خطة الاشتراك مش موجودة' });
    const parsed = parsePlanInput(req.body || {}, existing);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const v = parsed.value;
    const row = await one(
      `/*growth:plan_update*/
       UPDATE subscription_plans
       SET code = $1, name = $2, description = $3, audience = $4, price_cents = $5,
           duration_days = $6, discount_percent_bps = $7,
           max_discount_cents_per_ride = $8, included_rides = $9,
           priority = $10, is_active = $11, updated_at = NOW()
       WHERE id = $12 RETURNING *`,
      [v.code, v.name, v.description, v.audience, v.price_cents, v.duration_days,
        v.discount_percent_bps, v.max_discount_cents_per_ride, v.included_rides,
        v.priority, v.is_active, planId],
    );
    return res.json({ ok: true, plan: planPayload(row) });
  }));
  router.delete('/admin/subscription-plans/:id', authMw, adminMw, h(async (req, res) => {
    const planId = validId(req.params.id);
    if (!planId) return res.status(404).json({ error: 'خطة الاشتراك مش موجودة' });
    const used = await one(
      `/*growth:subs_count_for_plan*/
       SELECT COUNT(*)::int AS count FROM user_subscriptions WHERE plan_id = $1`,
      [planId],
    );
    if (Number(used?.count || 0) > 0) {
      const row = await one(
        `/*growth:plan_deactivate*/
         UPDATE subscription_plans SET is_active = FALSE, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [planId],
      );
      if (!row) return res.status(404).json({ error: 'خطة الاشتراك مش موجودة' });
      return res.json({
        ok: true, deactivated: true, plan: planPayload(row),
        message: 'الخطة عليها اشتراكات، فاتوقفت بدل ما تتمسح',
      });
    }
    const deleted = await one(
      '/*growth:plan_delete*/ DELETE FROM subscription_plans WHERE id = $1 RETURNING id',
      [planId],
    );
    if (!deleted) return res.status(404).json({ error: 'خطة الاشتراك مش موجودة' });
    return res.json({ ok: true, deleted: true });
  }));

  // ---------- حسابات الشركات ----------
  async function companyById(companyId, client, forUpdate = false) {
    return one(
      `/*growth:${forUpdate ? 'company_by_id_for_update' : 'company_by_id'}*/
       SELECT * FROM companies WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
      [companyId], client,
    );
  }
  async function membershipOf(companyId, userId, client) {
    return one(
      `/*growth:member_by_company_user*/
       SELECT * FROM company_members WHERE company_id = $1 AND user_id = $2`,
      [companyId, userId], client,
    );
  }
  // يعيد {company, member} أو {status,error} حسب الصلاحية المطلوبة.
  async function companyAccess(companyId, userId, { manager = false, client } = {}) {
    const company = await companyById(companyId, client);
    if (!company) return errResult(404, 'الشركة مش موجودة');
    const member = await membershipOf(companyId, userId, client);
    if (!member || member.status !== 'accepted') {
      return errResult(403, 'انت مش عضو مقبول في الشركة دي');
    }
    if (manager && member.role !== 'manager') {
      return errResult(403, 'العملية دي لمدير الشركة بس');
    }
    return { company, member };
  }
  function monthlyLimitInput(body) {
    if (body?.monthly_limit === null || body?.monthly_limit_cents === null) {
      return { cents: null, present: true };
    }
    const parsed = moneyInput(body || {}, ['monthly_limit', 'monthly_limit_egp'], ['monthly_limit_cents']);
    if (parsed.error) return parsed;
    if (parsed.cents === undefined) return { present: false };
    if (parsed.cents < 0 || parsed.cents > MAX_MONEY_CENTS) {
      return { error: 'الحد الشهري مش صحيح' };
    }
    return { cents: parsed.cents, present: true };
  }

  router.post('/companies', authMw, h(async (req, res) => {
    const name = cleanText(req.body?.name, 100);
    if (!name) return res.status(400).json({ error: 'اكتب اسم الشركة' });
    const limit = monthlyLimitInput(req.body || {});
    if (limit.error) return res.status(400).json({ error: limit.error });
    const result = await withClient(null, async (client) => {
      const owned = await one(
        `/*growth:companies_count_owner*/
         SELECT COUNT(*)::int AS count FROM companies
         WHERE owner_id = $1 AND is_active = TRUE`,
        [req.user.id], client,
      );
      if (Number(owned?.count || 0) >= 5) {
        return errResult(409, 'وصلت لحد 5 شركات نشطة لحسابك');
      }
      const company = await one(
        `/*growth:company_insert*/
         INSERT INTO companies (name, owner_id, monthly_limit_cents)
         VALUES ($1, $2, $3) RETURNING *`,
        [name, req.user.id, limit.present ? limit.cents : null], client,
      );
      const member = await one(
        `/*growth:member_insert*/
         INSERT INTO company_members (company_id, user_id, role, status, monthly_limit_cents)
         VALUES ($1, $2, 'manager', 'accepted', NULL) RETURNING *`,
        [company.id, req.user.id], client,
      );
      return { company, member };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    return res.status(201).json({
      ok: true, company: companyPayload(result.company, result.member),
      message: 'اتعمل حساب الشركة وانت مديرها، اشحنه بتحويل يدوي وادعُ موظفينك',
    });
  }));

  router.get('/companies/mine', authMw, h(async (req, res) => {
    const memberships = await many(
      `/*growth:memberships_for_user*/
       SELECT * FROM company_members WHERE user_id = $1 ORDER BY id DESC LIMIT 20`,
      [req.user.id],
    );
    const companies = memberships.length
      ? await many(
        '/*growth:companies_by_ids*/ SELECT * FROM companies WHERE id = ANY($1::int[])',
        [[...new Set(memberships.map((m) => m.company_id))]],
      ) : [];
    const byId = new Map(companies.map((row) => [Number(row.id), row]));
    return res.json({
      companies: memberships
        .filter((m) => byId.has(Number(m.company_id)))
        .map((m) => companyPayload(byId.get(Number(m.company_id)), m)),
    });
  }));

  router.patch('/companies/:id', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const access = await companyAccess(companyId, req.user.id, { manager: true });
    if (access.error) return res.status(access.status).json({ error: access.error });
    const name = req.body?.name === undefined
      ? access.company.name : cleanText(req.body.name, 100);
    if (!name) return res.status(400).json({ error: 'اسم الشركة مش صحيح' });
    const limit = monthlyLimitInput(req.body || {});
    if (limit.error) return res.status(400).json({ error: limit.error });
    const isActive = boolInput(req.body?.is_active);
    if (isActive === undefined) return res.status(400).json({ error: 'حالة الشركة مش صحيحة' });
    const row = await one(
      `/*growth:company_update*/
       UPDATE companies SET name = $1, monthly_limit_cents = $2,
         is_active = $3, updated_at = NOW()
       WHERE id = $4 RETURNING *`,
      [name,
        limit.present ? limit.cents : access.company.monthly_limit_cents,
        isActive === null ? access.company.is_active !== false : isActive,
        companyId],
    );
    return res.json({ ok: true, company: companyPayload(row, access.member) });
  }));

  router.post('/companies/:id/members', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const phone = normalizePhone(req.body?.phone);
    if (!PHONE_RE.test(phone)) {
      return res.status(400).json({ error: 'رقم موبايل الموظف لازم يكون مصري صحيح' });
    }
    const role = req.body?.role || 'employee';
    if (!['manager', 'employee'].includes(role)) {
      return res.status(400).json({ error: 'دور العضو لازم يكون manager أو employee' });
    }
    const limit = monthlyLimitInput(req.body || {});
    if (limit.error) return res.status(400).json({ error: limit.error });
    const result = await withClient(null, async (client) => {
      const access = await companyAccess(companyId, req.user.id, { manager: true, client });
      if (access.error) return access;
      const invitee = await one(
        '/*growth:user_by_phone*/ SELECT * FROM users WHERE phone = $1',
        [phone], client,
      );
      if (!invitee || invitee.is_active === false) {
        return errResult(404, 'الرقم ده مش مسجل في سكة أو حسابه متوقف');
      }
      if (Number(invitee.id) === Number(req.user.id)) {
        return errResult(400, 'انت أصلًا مدير الشركة دي');
      }
      const existing = await membershipOf(companyId, invitee.id, client);
      if (existing && existing.status !== 'declined') {
        return errResult(409, existing.status === 'accepted'
          ? 'الموظف ده عضو في الشركة أصلًا' : 'الموظف ده مدعو أصلًا ولسه ما ردش');
      }
      let member;
      if (existing) {
        member = await one(
          `/*growth:member_update*/
           UPDATE company_members SET role = $1, status = $2,
             monthly_limit_cents = $3, updated_at = NOW()
           WHERE id = $4 RETURNING *`,
          [role, 'invited', limit.present ? limit.cents : null, existing.id], client,
        );
      } else {
        member = await one(
          `/*growth:member_insert*/
           INSERT INTO company_members (company_id, user_id, role, status, monthly_limit_cents)
           VALUES ($1, $2, $3, 'invited', $4) RETURNING *`,
          [companyId, invitee.id, role, limit.present ? limit.cents : null], client,
        );
      }
      return { member, invitee, company: access.company };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    await safeNotify(result.invitee.id, {
      type: 'company_invite',
      message: `اتدعيت تنضم لشركة ${result.company.name} على سكة، رحلات الشغل ممكن تتدفع من حساب الشركة`,
      dedupeKey: `company_member:${result.member.id}:invited:${result.member.updated_at || ''}:user:${result.invitee.id}`,
      extra: { company_id: companyId, member_id: result.member.id },
    });
    return res.status(201).json({
      ok: true,
      member: memberPayload(result.member, result.invitee, { includePhone: true }),
    });
  }));

  router.get('/companies/:id/members', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const access = await companyAccess(companyId, req.user.id, { manager: true });
    if (access.error) return res.status(access.status).json({ error: access.error });
    const rows = await many(
      `/*growth:members_of_company*/
       SELECT * FROM company_members WHERE company_id = $1 ORDER BY id ASC LIMIT 200`,
      [companyId],
    );
    const users = await usersByIds(rows.map((row) => row.user_id));
    return res.json({
      members: rows.map((row) =>
        memberPayload(row, users.get(Number(row.user_id)), { includePhone: true })),
    });
  }));

  router.post('/companies/:id/respond', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const accept = boolInput(req.body?.accept);
    const status = req.body?.status ||
      (accept === true ? 'accepted' : accept === false ? 'declined' : null);
    if (!['accepted', 'declined'].includes(status)) {
      return res.status(400).json({ error: 'ابعت accept true/false أو status accepted/declined' });
    }
    const result = await withClient(null, async (client) => {
      const company = await companyById(companyId, client);
      if (!company) return errResult(404, 'الشركة مش موجودة');
      const member = await membershipOf(companyId, req.user.id, client);
      if (!member) return errResult(403, 'انت مش مدعو للشركة دي');
      if (member.status !== 'invited') {
        if (member.status === status) return { member, company, already: true };
        return errResult(409, 'رديت على الدعوة دي قبل كده');
      }
      const updated = await one(
        `/*growth:member_update*/
         UPDATE company_members SET role = $1, status = $2,
           monthly_limit_cents = $3, updated_at = NOW()
         WHERE id = $4 RETURNING *`,
        [member.role, status, member.monthly_limit_cents, member.id], client,
      );
      return { member: updated, company, already: false };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    if (!result.already && result.company.owner_id !== req.user.id) {
      await safeNotify(result.company.owner_id, {
        type: 'company_invite_response',
        message: status === 'accepted'
          ? `موظف قبل دعوة شركتك ${result.company.name}`
          : `موظف رفض دعوة شركتك ${result.company.name}`,
        dedupeKey: `company_member:${result.member.id}:${status}:user:${result.company.owner_id}`,
        extra: { company_id: companyId, member_id: result.member.id },
      });
    }
    return res.json({
      ok: true, already_responded: Boolean(result.already),
      member: memberPayload(result.member),
      company: companyPayload(result.company, result.member),
    });
  }));

  router.patch('/companies/:id/members/:memberId', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    const memberId = validId(req.params.memberId);
    if (!companyId || !memberId) return res.status(404).json({ error: 'الشركة أو العضو مش موجود' });
    const result = await withClient(null, async (client) => {
      const access = await companyAccess(companyId, req.user.id, { manager: true, client });
      if (access.error) return access;
      const member = await one(
        '/*growth:member_by_id*/ SELECT * FROM company_members WHERE id = $1',
        [memberId], client,
      );
      if (!member || Number(member.company_id) !== companyId) {
        return errResult(404, 'العضو مش موجود في الشركة دي');
      }
      const isOwner = Number(member.user_id) === Number(access.company.owner_id);
      const role = req.body?.role === undefined ? member.role : req.body.role;
      if (!['manager', 'employee'].includes(role)) {
        return errResult(400, 'دور العضو لازم يكون manager أو employee');
      }
      const status = req.body?.status === undefined ? member.status : req.body.status;
      if (!['invited', 'accepted', 'declined'].includes(status)) {
        return errResult(400, 'حالة العضو مش صحيحة');
      }
      if (isOwner && (role !== 'manager' || status !== 'accepted')) {
        return errResult(409, 'صاحب الشركة لازم يفضل مدير مقبول');
      }
      const limit = monthlyLimitInput(req.body || {});
      if (limit.error) return errResult(400, limit.error);
      const updated = await one(
        `/*growth:member_update*/
         UPDATE company_members SET role = $1, status = $2,
           monthly_limit_cents = $3, updated_at = NOW()
         WHERE id = $4 RETURNING *`,
        [role, status, limit.present ? limit.cents : member.monthly_limit_cents, memberId],
        client,
      );
      const user = await userById(member.user_id, client);
      return { member: updated, user };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    return res.json({
      ok: true,
      member: memberPayload(result.member, result.user, { includePhone: true }),
    });
  }));

  async function companyPeriodData(companyId, monthParam) {
    const period = parseMonthParam(monthParam, nowDate());
    if (!period) return { error: 'الشهر لازم يكون بصيغة YYYY-MM' };
    const { start, end } = cairoMonthBounds(period.year, period.month);
    const [transactions, rides] = await Promise.all([
      many(
        `/*growth:company_tx_period*/
         SELECT * FROM company_transactions
         WHERE company_id = $1 AND created_at >= $2::timestamptz
           AND created_at < $3::timestamptz
         ORDER BY created_at ASC, id ASC LIMIT 1000`,
        [companyId, start.toISOString(), end.toISOString()],
      ),
      many(
        `/*growth:rides_for_company_period*/
         SELECT id, rider_id, status, price, final_price, created_at, completed_at
         FROM rides
         WHERE company_id = $1 AND created_at >= $2::timestamptz
           AND created_at < $3::timestamptz
         ORDER BY id ASC LIMIT 1000`,
        [companyId, start.toISOString(), end.toISOString()],
      ),
    ]);
    return { period, start, end, transactions, rides };
  }

  router.get('/companies/:id/report', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const access = await companyAccess(companyId, req.user.id, { manager: true });
    if (access.error) return res.status(access.status).json({ error: access.error });
    const data = await companyPeriodData(companyId, req.query.month);
    if (data.error) return res.status(400).json({ error: data.error });
    const debits = data.transactions.filter((t) => t.type === 'ride_debit');
    const refunds = data.transactions.filter((t) => t.type === 'refund');
    const topups = data.transactions.filter((t) => t.type === 'topup');
    const totalDebits = debits.reduce((sum, t) => sum + Math.abs(Number(t.amount_cents)), 0);
    const totalRefunds = refunds.reduce((sum, t) => sum + Number(t.amount_cents), 0);
    const byEmployee = new Map();
    for (const txRow of [...debits, ...refunds]) {
      const key = txRow.user_id ?? 'unknown';
      if (!byEmployee.has(key)) {
        byEmployee.set(key, { user_id: txRow.user_id ?? null, rides: 0, total_cents: 0 });
      }
      const entry = byEmployee.get(key);
      if (txRow.type === 'ride_debit') {
        entry.rides += 1;
        entry.total_cents += Math.abs(Number(txRow.amount_cents));
      } else {
        entry.total_cents -= Number(txRow.amount_cents);
      }
    }
    const users = await usersByIds([...byEmployee.keys()]);
    return res.json({
      company: companyPayload(access.company, access.member),
      month: data.period.label,
      period_start: data.start.toISOString(),
      period_end: data.end.toISOString(),
      rides_count: debits.length,
      rides_in_period: data.rides.length,
      total_cents: totalDebits - totalRefunds,
      total: egp(totalDebits - totalRefunds),
      debits_cents: totalDebits,
      refunds_cents: totalRefunds,
      topups_cents: topups.reduce((sum, t) => sum + Number(t.amount_cents), 0),
      employees: [...byEmployee.values()]
        .sort((a, b) => b.total_cents - a.total_cents)
        .map((entry) => ({
          ...entry,
          total: egp(entry.total_cents),
          full_name: users.get(Number(entry.user_id))?.full_name || null,
          phone: users.get(Number(entry.user_id))?.phone || null,
        })),
    });
  }));

  router.get('/companies/:id/invoice.csv', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const access = await companyAccess(companyId, req.user.id, { manager: true });
    if (access.error) return res.status(access.status).json({ error: access.error });
    const data = await companyPeriodData(companyId, req.query.month);
    if (data.error) return res.status(400).json({ error: data.error });
    const users = await usersByIds(data.transactions.map((t) => t.user_id));
    const lines = [[
      'date', 'company', 'transaction_id', 'ride_id', 'employee_name',
      'employee_phone', 'type', 'amount_egp', 'balance_after_egp', 'description',
    ].map(csvEscape).join(',')];
    for (const txRow of data.transactions) {
      const user = users.get(Number(txRow.user_id));
      lines.push([
        iso(txRow.created_at), access.company.name, txRow.id, txRow.ride_id ?? '',
        user?.full_name || '', user?.phone || '', txRow.type,
        egp(txRow.amount_cents).toFixed(2), egp(txRow.balance_after_cents).toFixed(2),
        txRow.description || '',
      ].map(csvEscape).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename="sikka-company-${companyId}-${data.period.label}.csv"`);
    // BOM عشان Excel يقرأ العربي صح.
    return res.send(`\ufeff${lines.join('\r\n')}\r\n`);
  }));

  // ---------- التحويلات اليدوية (شحن محفظة/شركة وإثبات سحب) ----------

  // تطبيع الرقم المرجعي: أسماء بديلة من الواجهة، أرقام عربية ٠١٢٣ وفارسية ۰۱۲۳،
  // مسافات/شرطات داخلية، أو قيمة رقمية — كلها تتحول لصيغة واحدة قبل التحقق.
  function normalizeTransactionRef(body) {
    const raw = body?.transaction_ref ?? body?.transaction_reference ?? body?.reference;
    if (raw === undefined || raw === null) return '';
    return String(raw)
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/[\s\u00a0]+/g, '')
      .trim();
  }
  function parseTransferInput(body, { allowKind = false } = {}) {
    const amount = moneyInput(body || {}, ['amount', 'amount_egp'], ['amount_cents']);
    if (amount.error) return amount;
    if (amount.cents === undefined || amount.cents <= 0 || amount.cents > MAX_MONEY_CENTS) {
      return { error: 'مبلغ التحويل لازم يكون أكبر من صفر' };
    }
    const methodRaw = cleanText(body?.method, 40);
    if (!methodRaw) return { error: 'اكتب طريقة التحويل (فودافون كاش، إنستاباي...)' };
    // وسائل الواجهة المعيارية، مع تطبيع صيغ شائعة إليها؛ أي نص آخر مقبول كما هو.
    const methodAliases = {
      vodafone: 'vodafone_cash', 'vodafone cash': 'vodafone_cash',
      orange: 'orange_cash', 'orange cash': 'orange_cash',
      etisalat: 'etisalat_cash', 'etisalat cash': 'etisalat_cash',
      'insta pay': 'instapay', insta_pay: 'instapay',
      bank: 'bank_transfer', 'bank transfer': 'bank_transfer',
    };
    const method = methodAliases[methodRaw.toLowerCase()] || methodRaw;
    const refRaw = normalizeTransactionRef(body);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/.test(refRaw)) {
      return { error: 'رقم العملية المرجعي لازم يكون من 4 لـ64 حرفًا أو رقمًا' };
    }
    let proofDataUrl = null;
    const proofRaw = body?.proof_data_url ?? body?.proof_image ?? body?.proof;
    if (proofRaw !== undefined && proofRaw !== null && proofRaw !== '') {
      const checked = validateImageDataUrl(proofRaw, MAX_IMAGE_BYTES);
      if (checked.error) return { error: checked.error, status: checked.status || 400 };
      proofDataUrl = checked.dataUrl;
    }
    const kind = allowKind ? (body?.kind || 'topup') : null;
    if (allowKind && !TRANSFER_KINDS.includes(kind)) return { error: 'نوع التحويل مش صحيح' };
    return {
      value: {
        amount_cents: amount.cents, method, transaction_ref: refRaw,
        proof_data_url: proofDataUrl, kind,
      },
    };
  }
  async function insertTransfer({ userId, companyId, kind, value }) {
    return one(
      `/*growth:transfer_insert*/
       INSERT INTO manual_transfers
         (user_id, company_id, kind, amount_cents, method, transaction_ref,
          proof_data_url, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') RETURNING *`,
      [userId, companyId, kind, value.amount_cents, value.method,
        value.transaction_ref, value.proof_data_url],
    );
  }

  router.post('/wallet/manual-topup', authMw, h(async (req, res) => {
    const parsed = parseTransferInput(req.body || {}, { allowKind: true });
    if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
    if (parsed.value.kind === 'company_topup') {
      return res.status(400).json({ error: 'شحن الشركة من صفحة الشركة نفسها' });
    }
    let row;
    try {
      row = await insertTransfer({
        userId: req.user.id, companyId: null,
        kind: parsed.value.kind, value: parsed.value,
      });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'رقم العملية ده اتسجل قبل كده' });
      }
      throw err;
    }
    return res.status(201).json({
      ok: true, transfer: transferPayload(row),
      message: parsed.value.kind === 'withdrawal_proof'
        ? 'اتسجل إثبات التحويل وهنراجعه، ومفيش خصم إضافي من محفظتك'
        : 'طلب الشحن قيد مراجعة الإدارة، والرصيد هيتضاف بعد اعتماد التحويل',
    });
  }));

  router.get('/wallet/manual-transfers', authMw, h(async (req, res) => {
    const rows = await many(
      `/*growth:transfers_for_user*/
       SELECT id, user_id, company_id, kind, amount_cents, method, transaction_ref,
              (proof_data_url IS NOT NULL) AS has_proof, status, admin_note,
              reviewed_by, reviewed_at, created_at, updated_at
       FROM manual_transfers WHERE user_id = $1 ORDER BY id DESC LIMIT 50`,
      [req.user.id],
    );
    return res.json({ transfers: rows.map((row) => transferPayload(row)) });
  }));

  router.post('/companies/:id/topup-request', authMw, h(async (req, res) => {
    const companyId = validId(req.params.id);
    if (!companyId) return res.status(404).json({ error: 'الشركة مش موجودة' });
    const access = await companyAccess(companyId, req.user.id, { manager: true });
    if (access.error) return res.status(access.status).json({ error: access.error });
    const parsed = parseTransferInput(req.body || {});
    if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
    let row;
    try {
      row = await insertTransfer({
        userId: req.user.id, companyId, kind: 'company_topup', value: parsed.value,
      });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'رقم العملية ده اتسجل قبل كده' });
      }
      throw err;
    }
    return res.status(201).json({
      ok: true, transfer: transferPayload(row),
      message: 'طلب شحن الشركة قيد مراجعة الإدارة، والرصيد هيتضاف بعد اعتماد التحويل',
    });
  }));

  // الإدارة تسجل إثبات تحويل سحب لمستخدم (الخصم حصل أصلًا وقت طلب السحب).
  router.post('/admin/manual-transfers', authMw, adminMw, h(async (req, res) => {
    const userId = validId(req.body?.user_id);
    const companyId = req.body?.company_id === undefined || req.body?.company_id === null
      ? null : validId(req.body.company_id);
    if (!userId && !companyId) {
      return res.status(400).json({ error: 'حدد user_id أو company_id للتحويل' });
    }
    const parsed = parseTransferInput(req.body || {}, { allowKind: true });
    if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
    if (parsed.value.kind === 'company_topup' && !companyId) {
      return res.status(400).json({ error: 'شحن الشركة يحتاج company_id' });
    }
    if (parsed.value.kind !== 'company_topup' && !userId) {
      return res.status(400).json({ error: 'التحويل ده يحتاج user_id' });
    }
    let row;
    try {
      row = await insertTransfer({
        userId, companyId, kind: parsed.value.kind, value: parsed.value,
      });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'رقم العملية ده اتسجل قبل كده' });
      }
      throw err;
    }
    return res.status(201).json({ ok: true, transfer: transferPayload(row, { admin: true }) });
  }));

  router.get('/admin/manual-transfers', authMw, adminMw, h(async (req, res) => {
    const status = req.query.status === undefined ? null : String(req.query.status);
    if (status !== null && !['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'حالة التحويلات مش صحيحة' });
    }
    const kind = req.query.kind === undefined ? null : String(req.query.kind);
    if (kind !== null && !TRANSFER_KINDS.includes(kind)) {
      return res.status(400).json({ error: 'نوع التحويل مش صحيح' });
    }
    const rows = await many(
      `/*growth:transfers_admin*/
       SELECT id, user_id, company_id, kind, amount_cents, method, transaction_ref,
              (proof_data_url IS NOT NULL) AS has_proof, status, admin_note,
              reviewed_by, reviewed_at, created_at, updated_at
       FROM manual_transfers
       WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR kind = $2)
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, id DESC
       LIMIT 100`,
      [status, kind],
    );
    const users = await usersByIds(rows.map((row) => row.user_id));
    const companies = rows.some((row) => row.company_id)
      ? await many(
        '/*growth:companies_by_ids*/ SELECT * FROM companies WHERE id = ANY($1::int[])',
        [[...new Set(rows.map((row) => row.company_id).filter(Boolean))]],
      ) : [];
    const companyMap = new Map(companies.map((row) => [Number(row.id), row]));
    return res.json({
      transfers: rows.map((row) => transferPayload(row, {
        admin: true,
        user: users.get(Number(row.user_id)),
        company: companyMap.get(Number(row.company_id)),
      })),
    });
  }));

  router.get('/admin/manual-transfers/:id/proof', authMw, adminMw, h(async (req, res) => {
    const transferId = validId(req.params.id);
    if (!transferId) return res.status(404).json({ error: 'التحويل مش موجود' });
    const row = await one(
      `/*growth:transfer_proof*/
       SELECT id, proof_data_url FROM manual_transfers WHERE id = $1`,
      [transferId],
    );
    if (!row) return res.status(404).json({ error: 'التحويل مش موجود' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ id: row.id, proof_data_url: row.proof_data_url || null });
  }));

  // اعتماد/رفض: الإضافة للمحفظة مرة واحدة فقط بفضل قفل الصف وانتقال الحالة.
  router.patch('/admin/manual-transfers/:id', authMw, adminMw, h(async (req, res) => {
    const transferId = validId(req.params.id);
    if (!transferId) return res.status(404).json({ error: 'التحويل مش موجود' });
    const status = req.body?.status === undefined ? null : req.body.status;
    if (status !== null && !['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'حالة التحويل لازم تكون approved أو rejected' });
    }
    const adminNote = cleanText(req.body?.admin_note, 500);
    if (adminNote === undefined) return res.status(400).json({ error: 'ملحوظة الإدارة طويلة' });
    let newRef = null;
    if (req.body?.transaction_ref !== undefined) {
      newRef = normalizeTransactionRef(req.body);
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/.test(newRef)) {
        return res.status(400).json({ error: 'رقم العملية المرجعي مش صحيح' });
      }
    }
    const result = await withClient(null, async (client) => {
      const transfer = await one(
        '/*growth:transfer_by_id_for_update*/ SELECT * FROM manual_transfers WHERE id = $1 FOR UPDATE',
        [transferId], client,
      );
      if (!transfer) return errResult(404, 'التحويل مش موجود');
      if (status !== null && transfer.status !== 'pending') {
        if (transfer.status === status) return { transfer, already: true };
        return errResult(409, `التحويل اتعالج قبل كده بحالة ${transfer.status} ومش هيتغير`);
      }
      const finalStatus = status || transfer.status;
      const finalRef = newRef || transfer.transaction_ref;
      const updated = await one(
        `/*growth:transfer_update*/
         UPDATE manual_transfers
         SET status = $1, admin_note = COALESCE($2, admin_note),
             transaction_ref = $3,
             reviewed_by = CASE WHEN $1 <> 'pending' THEN $4 ELSE reviewed_by END,
             reviewed_at = CASE WHEN $1 <> 'pending' THEN NOW() ELSE reviewed_at END,
             updated_at = NOW()
         WHERE id = $5 RETURNING *`,
        [finalStatus, adminNote, finalRef, req.user.id, transferId], client,
      );
      let creditedCents = 0;
      if (status === 'approved') {
        const amount = Number(transfer.amount_cents);
        if (transfer.kind === 'topup') {
          const credited = await walletCredit(transfer.user_id, amount, client);
          if (!credited) throw new Error('محفظة المستخدم مش موجودة');
          await walletTx(transfer.user_id, 'manual_topup', amount,
            credited.wallet_balance_cents,
            `شحن يدوي معتمد برقم عملية ${finalRef}`, client);
          creditedCents = amount;
        } else if (transfer.kind === 'company_topup') {
          const company = await companyById(transfer.company_id, client, true);
          if (!company) throw new Error('الشركة مش موجودة');
          const credited = await one(
            `/*growth:company_wallet_credit*/
             UPDATE companies
             SET wallet_balance_cents = wallet_balance_cents + $1, updated_at = NOW()
             WHERE id = $2 RETURNING wallet_balance_cents`,
            [amount, transfer.company_id], client,
          );
          await one(
            `/*growth:company_tx_insert*/
             INSERT INTO company_transactions
               (company_id, user_id, ride_id, type, amount_cents, balance_after_cents, description)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [transfer.company_id, transfer.user_id || null, null, 'topup', amount,
              credited.wallet_balance_cents,
              `شحن يدوي معتمد برقم عملية ${finalRef}`], client,
          );
          creditedCents = amount;
        }
        // withdrawal_proof: إثبات فقط، الخصم حصل وقت طلب السحب فلا خصم ثانٍ.
      }
      return { transfer: updated, already: false, creditedCents };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    if (!result.already && status && result.transfer.user_id) {
      await safeNotify(result.transfer.user_id, {
        type: status === 'approved' ? 'manual_transfer_approved' : 'manual_transfer_rejected',
        message: status === 'approved'
          ? `اتعتمد تحويلك اليدوي بمبلغ ${egp(result.transfer.amount_cents)} جنيه`
          : 'اترفض تحويلك اليدوي، راجع ملحوظة الإدارة أو تواصل مع الدعم',
        dedupeKey: `manual_transfer:${transferId}:${status}:user:${result.transfer.user_id}`,
        extra: { transfer_id: transferId, amount_cents: Number(result.transfer.amount_cents) },
      });
    }
    return res.json({
      ok: true, already_processed: Boolean(result.already),
      transfer: transferPayload(result.transfer, { admin: true }),
      credited_cents: result.creditedCents || 0,
      message: status === 'approved' && result.transfer.kind === 'withdrawal_proof'
        ? 'اتسجل إثبات التحويل من غير أي خصم إضافي'
        : undefined,
    });
  }));

  // ---------- مستندات السواقين ----------
  // أنواع الواجهة هي المعيارية في التخزين والردود، والأنواع القديمة
  // (id_front/license/vehicle) مرادفات تُطبّع إليها عند الإدخال والقراءة.
  const DOCUMENT_TYPE_ALIASES = {
    national_id: 'national_id',
    driving_license: 'driving_license',
    vehicle_license: 'vehicle_license',
    id_front: 'national_id',
    license: 'driving_license',
    vehicle: 'vehicle_license',
  };
  function normalizeDocumentType(value) {
    return DOCUMENT_TYPE_ALIASES[String(value || '').trim()] || null;
  }
  const documentMeta = (row, opts) => {
    const payload = documentMetaPayload(row, opts);
    if (payload) payload.type = normalizeDocumentType(payload.type) || payload.type;
    return payload;
  };

  router.post('/driver/documents', authMw, h(async (req, res) => {
    const driver = await requireDriver(req);
    if (!driver) return res.status(403).json({ error: 'رفع المستندات للسواقين بس، فعّل وضع السواق الأول' });
    const type = normalizeDocumentType(req.body?.type);
    if (!type) {
      return res.status(400).json({
        error: 'نوع المستند لازم يكون national_id أو driving_license أو vehicle_license',
      });
    }
    const checked = validateImageDataUrl(
      req.body?.data_url ?? req.body?.image_data_url, MAX_IMAGE_BYTES,
    );
    if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });
    const expiresAt = dateInput(req.body?.expires_at);
    if (expiresAt === undefined) return res.status(400).json({ error: 'تاريخ انتهاء المستند مش صحيح' });
    const deleteAfter = new Date(nowDate().getTime() + 90 * 24 * 60 * 60 * 1000);
    const row = await one(
      `/*growth:document_upsert*/
       INSERT INTO driver_documents
         (user_id, type, data_url, mime, size_bytes, status, admin_note,
          reviewed_by, reviewed_at, expires_at, delete_after)
       VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, NULL,
               $6::timestamptz, $7::timestamptz)
       ON CONFLICT (user_id, type) DO UPDATE
         SET data_url = EXCLUDED.data_url, mime = EXCLUDED.mime,
             size_bytes = EXCLUDED.size_bytes, status = 'pending',
             admin_note = NULL, reviewed_by = NULL, reviewed_at = NULL,
             expires_at = EXCLUDED.expires_at, delete_after = EXCLUDED.delete_after,
             updated_at = NOW()
       RETURNING id, user_id, type, mime, size_bytes, status, admin_note,
                 reviewed_by, reviewed_at, expires_at, delete_after,
                 created_at, updated_at`,
      [req.user.id, type, checked.dataUrl, checked.mime, checked.bytes,
        expiresAt ? expiresAt.toISOString() : null, deleteAfter.toISOString()],
    );
    return res.status(201).json({
      ok: true, document: documentMeta(row),
      message: 'اترفع المستند وهو قيد مراجعة الإدارة',
    });
  }));

  router.get('/driver/documents/me', authMw, h(async (req, res) => {
    const rows = await many(
      `/*growth:documents_for_user*/
       SELECT id, user_id, type, mime, size_bytes, status, admin_note,
              reviewed_by, reviewed_at, expires_at, delete_after,
              created_at, updated_at
       FROM driver_documents WHERE user_id = $1 ORDER BY type ASC`,
      [req.user.id],
    );
    return res.json({ documents: rows.map((row) => documentMeta(row)) });
  }));

  router.delete('/driver/documents/:type', authMw, h(async (req, res) => {
    const type = normalizeDocumentType(req.params.type);
    if (!type) return res.status(400).json({ error: 'نوع المستند مش صحيح' });
    // نحذف بالاسم المعياري ومرادفه القديم لو فيه صف قديم.
    const aliases = Object.keys(DOCUMENT_TYPE_ALIASES)
      .filter((key) => DOCUMENT_TYPE_ALIASES[key] === type);
    const deleted = await many(
      `/*growth:document_delete*/
       DELETE FROM driver_documents
       WHERE user_id = $1 AND type = ANY($2::text[]) RETURNING id`,
      [req.user.id, aliases],
    );
    if (!deleted.length) return res.status(404).json({ error: 'المستند ده مش موجود' });
    return res.json({ ok: true, deleted: true, type });
  }));

  router.get('/admin/driver-documents', authMw, adminMw, h(async (req, res) => {
    const status = req.query.status === undefined ? null : String(req.query.status);
    if (status !== null && !['pending', 'verified', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'حالة المستندات مش صحيحة' });
    }
    const type = req.query.type === undefined
      ? null : normalizeDocumentType(req.query.type);
    if (req.query.type !== undefined && !type) {
      return res.status(400).json({ error: 'نوع المستند مش صحيح' });
    }
    const rows = await many(
      `/*growth:documents_admin*/
       SELECT id, user_id, type, mime, size_bytes, status, admin_note,
              reviewed_by, reviewed_at, expires_at, delete_after,
              created_at, updated_at
       FROM driver_documents
       WHERE ($1::text IS NULL OR status = $1)
         AND ($2::text IS NULL OR type = $2 OR type = $3)
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, id DESC
       LIMIT 100`,
      [status, type, type
        ? Object.keys(DOCUMENT_TYPE_ALIASES).find(
          (key) => DOCUMENT_TYPE_ALIASES[key] === type && key !== type) || type
        : null],
    );
    const users = await usersByIds(rows.map((row) => row.user_id));
    return res.json({
      documents: rows.map((row) => documentMeta(row, {
        admin: true, user: users.get(Number(row.user_id)),
      })),
    });
  }));

  router.get('/admin/driver-documents/:id/content', authMw, adminMw, h(async (req, res) => {
    const documentId = validId(req.params.id);
    if (!documentId) return res.status(404).json({ error: 'المستند مش موجود' });
    const row = await one(
      `/*growth:document_by_id*/
       SELECT * FROM driver_documents WHERE id = $1`,
      [documentId],
    );
    if (!row) return res.status(404).json({ error: 'المستند مش موجود' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      id: row.id, user_id: row.user_id,
      type: normalizeDocumentType(row.type) || row.type,
      mime: row.mime, size_bytes: Number(row.size_bytes),
      status: row.status, data_url: row.data_url,
    });
  }));

  router.patch('/admin/driver-documents/:id', authMw, adminMw, h(async (req, res) => {
    const documentId = validId(req.params.id);
    if (!documentId) return res.status(404).json({ error: 'المستند مش موجود' });
    const status = req.body?.status;
    if (!['verified', 'rejected', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'حالة المستند لازم تكون verified أو rejected أو pending' });
    }
    const adminNote = cleanText(req.body?.admin_note, 500);
    if (adminNote === undefined) return res.status(400).json({ error: 'ملحوظة الإدارة طويلة' });
    const existing = await one(
      '/*growth:document_by_id*/ SELECT * FROM driver_documents WHERE id = $1',
      [documentId],
    );
    if (!existing) return res.status(404).json({ error: 'المستند مش موجود' });
    // بعد التحقق لا نحتاج الصورة طويلًا: حذف تلقائي بعد 30 يوم.
    const deleteAfter = status === 'verified'
      ? new Date(nowDate().getTime() + 30 * 24 * 60 * 60 * 1000)
      : (existing.delete_after ? new Date(existing.delete_after) : null);
    const row = await one(
      `/*growth:document_review*/
       UPDATE driver_documents
       SET status = $1, admin_note = COALESCE($2, admin_note),
           reviewed_by = $3, reviewed_at = NOW(),
           delete_after = $4::timestamptz, updated_at = NOW()
       WHERE id = $5
       RETURNING id, user_id, type, mime, size_bytes, status, admin_note,
                 reviewed_by, reviewed_at, expires_at, delete_after,
                 created_at, updated_at`,
      [status, adminNote, req.user.id,
        deleteAfter ? deleteAfter.toISOString() : null, documentId],
    );
    const typeLabel = {
      national_id: 'البطاقة', driving_license: 'رخصة القيادة',
      vehicle_license: 'رخصة العربية',
    }[normalizeDocumentType(row.type)] || 'المستند';
    if (status !== 'pending') {
      await safeNotify(row.user_id, {
        type: status === 'verified' ? 'driver_document_verified' : 'driver_document_rejected',
        message: status === 'verified'
          ? `اتوثق مستند ${typeLabel} بتاعك، شكرًا`
          : `مستند ${typeLabel} اترفض، راجع ملحوظة الإدارة وارفعه تاني`,
        dedupeKey: `driver_document:${documentId}:${status}:${row.reviewed_at || ''}:user:${row.user_id}`,
        extra: { document_id: documentId, document_type: normalizeDocumentType(row.type) },
      });
    }
    return res.json({ ok: true, document: documentMeta(row, { admin: true }) });
  }));

  router.post('/admin/driver-documents/purge-expired', authMw, adminMw, h(async (req, res) => {
    const deleted = await many(
      `/*growth:documents_purge*/
       DELETE FROM driver_documents WHERE delete_after <= NOW() RETURNING id`,
    );
    return res.json({ ok: true, deleted_count: deleted.length });
  }));

  // ---------- حالة النظام والصيانة ----------
  async function getSetting(key) {
    const row = await one(
      '/*growth:settings_get*/ SELECT * FROM app_settings WHERE key = $1', [key],
    );
    return row ? parseSettingValue(row.value) : null;
  }
  async function maintenanceState() {
    const value = await getSetting('maintenance');
    if (!value || typeof value !== 'object') return { enabled: false, message: null };
    return { enabled: value.enabled === true, message: value.message || null };
  }

  router.get('/system/maintenance', h(async (req, res) => {
    return res.json({ maintenance: await maintenanceState() });
  }));

  router.patch('/admin/maintenance', authMw, adminMw, h(async (req, res) => {
    const enabled = boolInput(req.body?.enabled);
    if (enabled === undefined || enabled === null) {
      return res.status(400).json({ error: 'ابعت enabled true أو false' });
    }
    const message = cleanText(req.body?.message, 300);
    if (message === undefined) return res.status(400).json({ error: 'رسالة الصيانة طويلة' });
    const value = { enabled, message: enabled ? message : null };
    await one(
      `/*growth:settings_upsert*/
       INSERT INTO app_settings (key, value, updated_by, updated_at)
       VALUES ('maintenance', $1::jsonb, $2, NOW())
       ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
       RETURNING *`,
      [JSON.stringify(value), req.user.id],
    );
    return res.json({ ok: true, maintenance: value });
  }));

  router.get('/admin/system-status', authMw, adminMw, h(async (req, res) => {
    const [counts, events, maintenance, backupLast, lastBackup] = await Promise.all([
      one(
        `/*growth:counts_all*/
         SELECT
           (SELECT COUNT(*)::int FROM users) AS users,
           (SELECT COUNT(*)::int FROM users WHERE is_driver = TRUE OR role = 'driver') AS drivers,
           (SELECT COUNT(*)::int FROM rides) AS rides,
           (SELECT COUNT(*)::int FROM deliveries) AS deliveries,
           (SELECT COUNT(*)::int FROM companies) AS companies,
           (SELECT COUNT(*)::int FROM user_subscriptions
             WHERE status IN ('active','cancelled') AND ends_at > NOW()) AS active_subscriptions,
           (SELECT COUNT(*)::int FROM manual_transfers WHERE status = 'pending') AS pending_manual_transfers,
           (SELECT COUNT(*)::int FROM driver_documents WHERE status = 'pending') AS pending_driver_documents,
           (SELECT COUNT(*)::int FROM deliveries WHERE status = 'requested') AS pending_deliveries,
           (SELECT COUNT(*)::int FROM support_messages WHERE status = 'open') AS open_support_messages`,
      ),
      many(
        `/*growth:service_events_recent*/
         SELECT * FROM service_events ORDER BY id DESC LIMIT 100`,
      ),
      maintenanceState(),
      getSetting('backup_last'),
      getSetting('last_backup'),
    ]);
    const lastByService = {};
    for (const event of events) {
      if (!lastByService[event.service]) {
        lastByService[event.service] = {
          service: event.service, status: event.status, code: event.code || null,
          message_safe: event.message_safe || null, created_at: iso(event.created_at),
        };
      }
    }
    const num = (value) => Number(value || 0);
    return res.json({
      ok: true,
      counts: {
        users: num(counts?.users), drivers: num(counts?.drivers),
        rides: num(counts?.rides), deliveries: num(counts?.deliveries),
        companies: num(counts?.companies),
        active_subscriptions: num(counts?.active_subscriptions),
      },
      pending_queues: {
        manual_transfers: num(counts?.pending_manual_transfers),
        driver_documents: num(counts?.pending_driver_documents),
        deliveries: num(counts?.pending_deliveries),
        support_messages: num(counts?.open_support_messages),
      },
      services: lastByService,
      last_service_events: Object.values(lastByService),
      maintenance,
      backup_last: backupLast ?? lastBackup ?? null,
      checked_at: nowDate().toISOString(),
    });
  }));

  return router;
}

module.exports = {
  ensureGrowthSchema,
  createGrowthRouter,
  createGrowthHelpers,
  recordServiceEvent,
  GROWTH_SCHEMA_SQL,
  GrowthError,
  // أدوات نقية للاختبار والمنسق
  deliveryQuote,
  suggestedDeliveryPriceEgp,
  deliveryPin,
  validateBannerLink,
  validateImageDataUrl,
  sanitizeServiceMessage,
  calculateSubscriptionDiscountCents,
  csvEscape,
  BANNER_PLACEMENTS,
  DOCUMENT_TYPES,
  MANUAL_TOPUP_METHODS,
  manualTopupNumbers,
  WALLET_TYPES,
  MAX_IMAGE_BYTES,
};
