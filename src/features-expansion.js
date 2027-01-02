const express = require('express');
const { fareForKm } = require('./ride-rules');
const { driverConfirmationError } = require('./profile-completeness');

// ============================================================================
// Expansion: عروض ترحيبية، مسابقات، إعلانات، محلات، رحلات متكررة،
// تأجير عربية بسواق، اقتراحات سريعة، صفحات مدن + تسجيل اهتمام.
//
// التركيب (في index.js — مش من اختصاص الملف ده):
//   const { ensureExpansionSchema, createExpansionRouter } =
//     require('./features-expansion');
//   await ensureExpansionSchema({ query });   // بعد ensureGrowthSchema حتمًا:
//   // قيد أنواع المحفظة v4 هنا بيوسّع v3، ولو growth اشتغل بعده هيرجع v3
//   // ويشيل الأنواع الجديدة. الترتيب: db -> promos/growth -> expansion.
//   app.use('/api', createExpansionRouter({
//     query, one, many, tx, requireAuth, requireAdmin, notifier,
//     commissionPercent: COMMISSION_PERCENT,
//   }));
//   // المسارات مسجلة بـ /expansion/... و /api/expansion/... معًا، فالتركيب
//   // على '/api' (أسلوب المشروع) أو على الجذر الاتنين شغالين، والنتيجة
//   // النهائية دايمًا تحت /api/expansion.
//
// قرارات فلوس (كلها بالقرش، وكل حركة داخل transaction مع قفل صف الكيان):
// - إعلان بالمحفظة: الخصم ذريًا عند الإنشاء (حجز)، الاعتماد لا يخصم تاني،
//   الرفض/إلغاء المعلن قبل الاعتماد يرد المبلغ كاملًا (ad_refund).
//   الدفع اليدوي: لا حركة محفظة، واعتماد الأدمن معناه تأكيد الاستلام اليدوي.
// - طلب محل بالمحفظة: لا خصم عند الإنشاء؛ الخصم الكامل عند قبول المحل
//   (shop_debit). الإلغاء قبل الاستلام من المحل (picked_up) يرد كاملًا.
//   عند التسليم: السواق ياخد رسوم التوصيل ناقص العمولة، والمحل ياخد قيمة
//   المنتجات (لصاحب المحل في محفظته، ولو مفيش صاحب يتسجل payable للإدارة)،
//   والعمولة تفضل للمنصة من المبلغ المحجوز. الكاش: لا حركة محفظة خالص،
//   والتسوية بتتسجل أرقامًا + payable لقيمة المنتجات لو لم تُدفع بالمحفظة.
// - تأجير بالمحفظة: الخصم عند قبول صاحب الطلب لعرض السواق (rental_debit)،
//   الإلغاء قبل البدء يرد كاملًا، والإكمال يحوّل للسواق المتفق عليه ناقص
//   العمولة مرة واحدة. الكاش: لا حركة محفظة.
// - جائزة مسابقة: الأدمن يصرف يدويًا مرة واحدة فقط (contest_prize)، مفيش
//   صرف تلقائي أبدًا.
// ============================================================================

const WALLET_TYPES_V4 = [
  // كل أنواع v3 الحالية (db.js v2 + features-growth v3) بدون حذف أي نوع:
  'test_topup', 'ride_debit', 'ride_credit', 'adjustment', 'tip_debit',
  'tip_credit', 'split_debit', 'referral_bonus', 'withdrawal_hold',
  'withdrawal_refund', 'family_debit', 'subscription_debit', 'manual_topup',
  'delivery_debit', 'delivery_credit', 'company_debit',
  // أنواع expansion الجديدة:
  'contest_prize', 'ad_debit', 'ad_refund', 'shop_debit', 'shop_credit',
  'rental_debit', 'rental_credit',
];

const AUDIENCES = ['rider', 'driver'];
const CONTEST_METRICS = ['referrals', 'driver_rides', 'rider_rides'];
const AD_PLACEMENTS = [
  'landing', 'drawer', 'rider_sheet', 'driver_sheet', 'home',
  'waiting_offers', 'post_ride', 'driver_idle', 'history_empty', 'account',
];
const SHOP_CATEGORIES = ['food', 'pharmacy', 'grocery'];
const RECURRING_KINDS = ['airport', 'university', 'school', 'work'];
const PAYMENT_METHODS = ['cash', 'wallet'];
const MAX_CENTS = 100000000; // مليون جنيه بالقرش — سقف أمان لعمود INTEGER
const PHONE_RE = /^01[0125][0-9]{8}$/;

class ExpansionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ExpansionError';
    this.status = status;
    this.code = code;
  }
}
function fail(status, code, message) {
  throw new ExpansionError(status, code, message);
}
function bad(message) { fail(400, 'validation_error', message); }

// ---------- تحقق وتنقية (نقية، قابلة للاختبار عبر الـ endpoints) ----------
function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}
function reqId(value, label) {
  const id = validId(value);
  if (!id) bad(`${label} مش صحيح`);
  return id;
}
function cleanText(value, { max = 200, required = false, label = 'النص' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${label} مطلوب`);
    return null;
  }
  if (typeof value !== 'string') bad(`${label} مش صحيح`);
  const text = value.trim();
  if (!text) {
    if (required) bad(`${label} مطلوب`);
    return null;
  }
  if (text.length > max) bad(`${label} طويل زيادة (الحد ${max} حرف)`);
  return text;
}
function centsValue(value, { min = 0, max = MAX_CENTS, required = false, fallback = null, label = 'المبلغ' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${label} مطلوب (بالقرش)`);
    return fallback;
  }
  const n = typeof value === 'string' ? Number(value.trim()) : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    bad(`${label} لازم يكون عدد صحيح بالقرش بين ${min} و ${max}`);
  }
  return n;
}
function intValue(value, { min, max, required = false, fallback = null, label = 'الرقم' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${label} مطلوب`);
    return fallback;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${label} لازم يكون بين ${min} و ${max}`);
  return n;
}
function boolValue(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1) return true;
  if (value === 'false' || value === 0) return false;
  bad('قيمة منطقية مش صحيحة');
  return fallback;
}
function enumValue(value, allowed, { required = false, fallback = null, label = 'الاختيار' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${label} مطلوب`);
    return fallback;
  }
  if (!allowed.includes(value)) bad(`${label} لازم يكون واحد من: ${allowed.join('، ')}`);
  return value;
}
function dateValue(value, { required = false, label = 'التاريخ' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) bad(`${label} مطلوب`);
    return null;
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) bad(`${label} مش صحيح`);
  return d;
}
function checkDateRange(startsAt, endsAt) {
  if (startsAt && endsAt && endsAt <= startsAt) bad('تاريخ النهاية لازم يكون بعد البداية');
}
function coordsPair(body, latKey, lngKey, { required = false, label = 'الإحداثيات' } = {}) {
  const hasLat = body[latKey] !== undefined && body[latKey] !== null && body[latKey] !== '';
  const hasLng = body[lngKey] !== undefined && body[lngKey] !== null && body[lngKey] !== '';
  if (!hasLat && !hasLng) {
    if (required) bad(`${label} مطلوبة`);
    return { lat: null, lng: null };
  }
  const lat = Number(body[latKey]);
  const lng = Number(body[lngKey]);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90
    || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    bad(`${label} مش صحيحة`);
  }
  return { lat, lng };
}
function normalizePhone(value) {
  if (value === undefined || value === null || value === '') return null;
  let phone = String(value).replace(/[\s-]/g, '');
  if (phone.startsWith('+20')) phone = `0${phone.slice(3)}`;
  else if (phone.startsWith('0020')) phone = `0${phone.slice(4)}`;
  else if (/^20[0-9]{10}$/.test(phone)) phone = `0${phone.slice(2)}`;
  if (!PHONE_RE.test(phone)) bad('رقم الموبايل مش صحيح (مثال: 01012345678)');
  return phone;
}
function linkValue(value) {
  const link = cleanText(value, { max: 500, label: 'رابط الإعلان' });
  if (!link) return null;
  if (link.startsWith('/') && !link.startsWith('//')) return link;
  let url;
  try { url = new URL(link); } catch { bad('رابط الإعلان مش صحيح'); }
  if (!['http:', 'https:'].includes(url.protocol)) bad('رابط الإعلان لازم يكون http أو https');
  return link;
}
function egp(cents) { return Number((Number(cents || 0) / 100).toFixed(2)); }
function iso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function jsonOut(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}
// اسم أول + أول حرف من الاسم التاني بس — مفيش اسم كامل ولا موبايل في العلن.
function shortDisplayName(firstName, lastInitial) {
  const first = String(firstName || '').trim().split(/\s+/)[0] || 'مستخدم';
  const initial = String(lastInitial || '').trim().charAt(0);
  return initial ? `${first} ${initial}.` : first;
}
function haversineKm(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.max(0.1, 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
}
function commissionOf(amountCents, commissionPercent) {
  const pct = Math.min(50, Math.max(0, Number(commissionPercent ?? 10) || 0));
  const commissionCents = Math.round((amountCents * pct) / 100);
  return { commissionPercent: pct, commissionCents, netCents: amountCents - commissionCents };
}

// ---------- حسابات نقية ----------
function expansionQuote(input = {}) {
  if (!input || typeof input !== 'object') bad('بيانات الحساب مش صحيحة');
  const kind = enumValue(input.kind, ['shop', 'ad', 'rental', 'ride', 'recurring'], {
    required: true, label: 'نوع الحساب',
  });
  const pct = input.commission_percent ?? input.commissionPercent ?? 10;
  if (kind === 'shop') {
    const items = Array.isArray(input.items) ? input.items : null;
    if (!items || items.length === 0) bad('لازم صنف واحد على الأقل');
    let itemsTotal = 0;
    for (const item of items) {
      const price = centsValue(item.price_cents ?? item.priceCents, { min: 1, required: true, label: 'سعر الصنف' });
      const qty = intValue(item.qty ?? item.quantity ?? 1, { min: 1, max: 50, label: 'الكمية' });
      itemsTotal += price * qty;
    }
    const deliveryFee = centsValue(input.delivery_fee_cents ?? input.deliveryFeeCents, {
      min: 0, fallback: 0, label: 'رسوم التوصيل',
    });
    const split = commissionOf(deliveryFee, pct);
    return {
      kind, currency: 'EGP',
      items_total_cents: itemsTotal,
      delivery_fee_cents: deliveryFee,
      total_cents: itemsTotal + deliveryFee,
      total_egp: egp(itemsTotal + deliveryFee),
      commission_percent: split.commissionPercent,
      commission_cents: split.commissionCents,
      driver_earning_cents: split.netCents,
      shop_amount_cents: itemsTotal,
    };
  }
  if (kind === 'ad') {
    const days = intValue(input.days, { min: 1, max: 90, required: true, label: 'عدد الأيام' });
    const daily = centsValue(input.daily_budget_cents ?? input.dailyBudgetCents, { min: 1, label: 'الميزانية اليومية' });
    const budget = centsValue(input.budget_cents ?? input.budgetCents, { min: 1, label: 'ميزانية الإعلان' });
    const total = budget ?? (daily ? daily * days : null);
    if (!total) bad('لازم budget_cents أو daily_budget_cents');
    if (total > MAX_CENTS) bad('ميزانية الإعلان كبيرة زيادة');
    return {
      kind, currency: 'EGP', days,
      budget_cents: total, total_cents: total, total_egp: egp(total),
      daily_budget_cents: Math.round(total / days),
      charge_timing: 'wallet_debit_on_create_refund_on_reject',
    };
  }
  if (kind === 'rental') {
    const hours = input.hours != null ? Number(input.hours)
      : input.days != null ? Number(input.days) * 24 : null;
    if (hours !== null && (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 30)) {
      bad('مدة التأجير لازم تكون أكبر من صفر ولحد 30 يوم');
    }
    const hourly = centsValue(input.hourly_rate_cents ?? input.hourlyRateCents, { min: 1, label: 'سعر الساعة' });
    const agreed = centsValue(
      input.agreed_cents ?? input.offer_cents ?? input.price_cents ?? input.agreedCents,
      { min: 1, label: 'مبلغ التأجير' },
    );
    const total = agreed ?? (hourly && hours ? Math.round(hourly * hours) : null);
    if (!total) bad('لازم offer_cents أو hourly_rate_cents مع المدة');
    const split = commissionOf(total, pct);
    return {
      kind, currency: 'EGP', hours: hours ?? null,
      total_cents: total, total_egp: egp(total),
      commission_percent: split.commissionPercent,
      commission_cents: split.commissionCents,
      driver_earning_cents: split.netCents,
    };
  }
  // ride / recurring: نفس تسعير المشروع الحالي (fareForKm بالجنيه).
  const km = Number(input.distance_km ?? input.distanceKm);
  if (!Number.isFinite(km) || km <= 0 || km > 2000) bad('المسافة بالكيلومتر مش صحيحة');
  const fareEgp = fareForKm(km);
  const split = commissionOf(fareEgp * 100, pct);
  return {
    kind, currency: 'EGP', distance_km: Number(km.toFixed(2)),
    fare_cents: fareEgp * 100, fare_egp: fareEgp, total_cents: fareEgp * 100,
    commission_percent: split.commissionPercent,
    commission_cents: split.commissionCents,
    driver_earning_cents: split.netCents,
  };
}

function driverIncomeEstimate(input = {}) {
  const pick = (snake, camel, fallback) => {
    const v = input[snake] ?? input[camel];
    return v === undefined || v === null || v === '' ? fallback : Number(v);
  };
  const hoursPerDay = pick('hours_per_day', 'hoursPerDay', 8);
  const daysPerWeek = pick('days_per_week', 'daysPerWeek', 6);
  const tripsPerHour = pick('trips_per_hour', 'tripsPerHour', 1.5);
  const avgFareCents = pick('avg_fare_cents', 'avgFareCents', 6000);
  const expensesDailyCents = pick('expenses_daily_cents', 'expensesDailyCents', 0);
  const pctRaw = pick('commission_percent', 'commissionPercent', 10);
  const ranges = [
    [hoursPerDay, 0, 16, 'ساعات الشغل في اليوم'],
    [daysPerWeek, 0, 7, 'أيام الشغل في الأسبوع'],
    [tripsPerHour, 0, 6, 'عدد المشاوير في الساعة'],
    [avgFareCents, 0, 100000, 'متوسط أجرة المشوار بالقرش'],
    [expensesDailyCents, 0, MAX_CENTS, 'المصاريف اليومية بالقرش'],
    [pctRaw, 0, 50, 'نسبة العمولة'],
  ];
  for (const [value, min, max, label] of ranges) {
    if (!Number.isFinite(value) || value < min || value > max) {
      bad(`${label} لازم يكون بين ${min} و ${max}`);
    }
  }
  const tripsPerDay = hoursPerDay * tripsPerHour;
  const grossDaily = Math.round(tripsPerDay * avgFareCents);
  const split = commissionOf(grossDaily, pctRaw);
  const netDaily = Math.max(0, split.netCents - Math.round(expensesDailyCents));
  const netWeekly = Math.round(netDaily * daysPerWeek);
  const netMonthly = Math.round((netWeekly * 52) / 12);
  return {
    currency: 'EGP',
    assumptions: {
      hours_per_day: hoursPerDay,
      days_per_week: daysPerWeek,
      trips_per_hour: tripsPerHour,
      avg_fare_cents: Math.round(avgFareCents),
      expenses_daily_cents: Math.round(expensesDailyCents),
      commission_percent: split.commissionPercent,
    },
    trips_per_day: Number(tripsPerDay.toFixed(2)),
    gross_daily_cents: grossDaily,
    commission_daily_cents: split.commissionCents,
    net_daily_cents: netDaily,
    net_weekly_cents: netWeekly,
    net_monthly_cents: netMonthly,
    net_daily_egp: egp(netDaily),
    net_weekly_egp: egp(netWeekly),
    net_monthly_egp: egp(netMonthly),
    disclaimer: 'ده تقدير تقريبي على حسب افتراضاتك، مش دخل مضمون؛ الدخل الفعلي بيختلف حسب الطلب والمنطقة وأوقات الشغل.',
  };
}

// ---------- مواعيد الرحلات المتكررة (منطقة زمنية حقيقية عبر Intl) ----------
function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const out = {};
  for (const part of parts) if (part.type !== 'literal') out[part.type] = Number(part.value);
  return out;
}
function zonedTimeToUtc(year, month, day, hour, minute, timeZone) {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 3; i += 1) {
    const p = zonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second || 0);
    const diff = Date.UTC(year, month - 1, day, hour, minute, 0) - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}
// weekdays: 0=الأحد .. 6=السبت (نفس Date.getUTCDay). يرجع أول موعد مستقبلي.
function nextOccurrence({ weekdays, timeLocal, timeZone = 'Africa/Cairo' }, from = new Date()) {
  const [hour, minute] = String(timeLocal).split(':').map(Number);
  const today = zonedParts(from, timeZone);
  for (let add = 0; add <= 8; add += 1) {
    const base = new Date(Date.UTC(today.year, today.month - 1, today.day + add));
    if (!weekdays.includes(base.getUTCDay())) continue;
    const when = zonedTimeToUtc(
      base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(),
      hour, minute, timeZone,
    );
    if (when.getTime() > from.getTime() + 60 * 1000) return when;
  }
  return null;
}

// ---------- Schema (idempotent بالكامل) ----------
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS expansion_welcome_offers (
    id SERIAL PRIMARY KEY,
    code TEXT UNIQUE,
    title TEXT NOT NULL,
    body TEXT,
    audience TEXT NOT NULL CHECK (audience IN ('rider','driver')),
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    bonus_cents INTEGER NOT NULL DEFAULT 0 CHECK (bonus_cents >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (discount_cents > 0 OR bonus_cents > 0),
    CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
  );

  CREATE TABLE IF NOT EXISTS expansion_contests (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    prize_cents INTEGER NOT NULL CHECK (prize_cents > 0),
    metric TEXT NOT NULL DEFAULT 'driver_rides'
      CHECK (metric IN ('driver_rides','rider_rides')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    awarded_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    awarded_at TIMESTAMPTZ,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
  );

  CREATE TABLE IF NOT EXISTS expansion_city_pages (
    id SERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    city_name TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    service_status TEXT NOT NULL DEFAULT 'interest'
      CHECK (service_status IN ('interest','coming_soon','live')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  INSERT INTO expansion_city_pages (slug, city_name, title, description, sort_order) VALUES
    ('cairo','القاهرة','سكة في القاهرة','مشاوير وتوصيل داخل القاهرة — سجّل اهتمامك وهنبلغك عند الإطلاق الكامل.',10),
    ('giza','الجيزة','سكة في الجيزة','مشاوير وتوصيل داخل الجيزة — سجّل اهتمامك وهنبلغك عند الإطلاق الكامل.',20),
    ('alexandria','الإسكندرية','سكة في الإسكندرية','مشاوير وتوصيل داخل الإسكندرية — سجّل اهتمامك وهنبلغك عند الإطلاق.',30),
    ('mansoura','المنصورة','سكة في المنصورة','مشاوير وتوصيل داخل المنصورة — سجّل اهتمامك وهنبلغك عند الإطلاق.',40),
    ('tanta','طنطا','سكة في طنطا','مشاوير وتوصيل داخل طنطا — سجّل اهتمامك وهنبلغك عند الإطلاق.',50),
    ('zagazig','الزقازيق','سكة في الزقازيق','مشاوير وتوصيل داخل الزقازيق — سجّل اهتمامك وهنبلغك عند الإطلاق.',60),
    ('ismailia','الإسماعيلية','سكة في الإسماعيلية','مشاوير وتوصيل داخل الإسماعيلية — سجّل اهتمامك وهنبلغك عند الإطلاق.',70),
    ('port-said','بورسعيد','سكة في بورسعيد','مشاوير وتوصيل داخل بورسعيد — سجّل اهتمامك وهنبلغك عند الإطلاق.',80),
    ('suez','السويس','سكة في السويس','مشاوير وتوصيل داخل السويس — سجّل اهتمامك وهنبلغك عند الإطلاق.',90),
    ('asyut','أسيوط','سكة في أسيوط','مشاوير وتوصيل داخل أسيوط — سجّل اهتمامك وهنبلغك عند الإطلاق.',100),
    ('luxor','الأقصر','سكة في الأقصر','مشاوير وتوصيل داخل الأقصر — سجّل اهتمامك وهنبلغك عند الإطلاق.',110),
    ('aswan','أسوان','سكة في أسوان','مشاوير وتوصيل داخل أسوان — سجّل اهتمامك وهنبلغك عند الإطلاق.',120)
  ON CONFLICT (slug) DO NOTHING;

  CREATE TABLE IF NOT EXISTS expansion_city_interest (
    id SERIAL PRIMARY KEY,
    city TEXT NOT NULL,
    district TEXT,
    name TEXT,
    phone TEXT,
    note TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS expansion_city_interest_phone_city_unique
    ON expansion_city_interest (lower(city), phone) WHERE phone IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_expansion_city_interest_created
    ON expansion_city_interest (id DESC);

  CREATE TABLE IF NOT EXISTS expansion_ads (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    business_name TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    link_url TEXT,
    placement TEXT NOT NULL DEFAULT 'home'
      CHECK (placement IN ('landing','drawer','rider_sheet','driver_sheet','home',
        'waiting_offers','post_ride','driver_idle','history_empty','account')),
    days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 90),
    budget_cents INTEGER NOT NULL CHECK (budget_cents > 0),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('wallet','manual')),
    payment_status TEXT NOT NULL DEFAULT 'unpaid'
      CHECK (payment_status IN ('unpaid','held','paid','manual_pending','manual_confirmed','refunded')),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','approved','rejected','cancelled')),
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    impressions BIGINT NOT NULL DEFAULT 0 CHECK (impressions >= 0),
    clicks BIGINT NOT NULL DEFAULT 0 CHECK (clicks >= 0),
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    reject_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_ads_public
    ON expansion_ads (status, placement, ends_at);
  CREATE INDEX IF NOT EXISTS idx_expansion_ads_user
    ON expansion_ads (user_id, id DESC);

  CREATE TABLE IF NOT EXISTS expansion_shops (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('food','pharmacy','grocery')),
    description TEXT,
    city TEXT,
    address_label TEXT,
    lat DOUBLE PRECISION CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
    lng DOUBLE PRECISION CHECK (lng IS NULL OR lng BETWEEN -180 AND 180),
    phone TEXT,
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    delivery_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
    min_order_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_order_cents >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_approved BOOLEAN NOT NULL DEFAULT TRUE,
    is_demo BOOLEAN NOT NULL DEFAULT FALSE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_shops_public
    ON expansion_shops (is_approved, is_active, category, id);
  CREATE INDEX IF NOT EXISTS idx_expansion_shops_owner
    ON expansion_shops (owner_user_id, id DESC);

  CREATE TABLE IF NOT EXISTS expansion_shop_products (
    id SERIAL PRIMARY KEY,
    shop_id INTEGER NOT NULL REFERENCES expansion_shops(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    unit TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_shop_products_shop
    ON expansion_shop_products (shop_id, is_active, sort_order, id);

  CREATE TABLE IF NOT EXISTS expansion_shop_orders (
    id SERIAL PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES users(id),
    shop_id INTEGER NOT NULL REFERENCES expansion_shops(id),
    driver_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending_shop'
      CHECK (status IN ('pending_shop','accepted_shop','driver_requested',
        'accepted_driver','picked_up','delivered','cancelled')),
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    items_total_cents INTEGER NOT NULL CHECK (items_total_cents >= 0),
    delivery_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
    commission_cents INTEGER NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
    driver_earning_cents INTEGER NOT NULL DEFAULT 0 CHECK (driver_earning_cents >= 0),
    shop_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (shop_amount_cents >= 0),
    payment_method TEXT NOT NULL DEFAULT 'cash'
      CHECK (payment_method IN ('cash','wallet')),
    payment_status TEXT NOT NULL DEFAULT 'unpaid'
      CHECK (payment_status IN ('unpaid','held','settled','refunded','cash_due','cash_collected')),
    wallet_held_cents INTEGER NOT NULL DEFAULT 0 CHECK (wallet_held_cents >= 0),
    address_label TEXT,
    address_lat DOUBLE PRECISION CHECK (address_lat IS NULL OR address_lat BETWEEN -90 AND 90),
    address_lng DOUBLE PRECISION CHECK (address_lng IS NULL OR address_lng BETWEEN -180 AND 180),
    note TEXT,
    cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    cancel_reason TEXT,
    settled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_shop_orders_customer
    ON expansion_shop_orders (customer_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_expansion_shop_orders_shop
    ON expansion_shop_orders (shop_id, status, id DESC);
  CREATE INDEX IF NOT EXISTS idx_expansion_shop_orders_driver
    ON expansion_shop_orders (driver_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_expansion_shop_orders_available
    ON expansion_shop_orders (status, id DESC);

  -- مستحقات لم تُدفع بالمحفظة (محل بلا صاحب، أو طلب كاش): سجل للإدارة
  -- تسوّيه يدويًا، مش حركة محفظة.
  CREATE TABLE IF NOT EXISTS expansion_payables (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('shop_order','shop_order_cash')),
    ref_id INTEGER NOT NULL,
    shop_id INTEGER REFERENCES expansion_shops(id) ON DELETE SET NULL,
    beneficiary_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','paid','cancelled')),
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (kind, ref_id)
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_payables_status
    ON expansion_payables (status, id DESC);

  CREATE TABLE IF NOT EXISTS expansion_recurring_templates (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('airport','university','school','work')),
    title TEXT,
    pickup_label TEXT NOT NULL,
    pickup_lat DOUBLE PRECISION NOT NULL CHECK (pickup_lat BETWEEN -90 AND 90),
    pickup_lng DOUBLE PRECISION NOT NULL CHECK (pickup_lng BETWEEN -180 AND 180),
    dest_label TEXT NOT NULL,
    dest_lat DOUBLE PRECISION NOT NULL CHECK (dest_lat BETWEEN -90 AND 90),
    dest_lng DOUBLE PRECISION NOT NULL CHECK (dest_lng BETWEEN -180 AND 180),
    weekdays JSONB NOT NULL DEFAULT '[]'::jsonb,
    time_local TEXT NOT NULL CHECK (time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    timezone TEXT NOT NULL DEFAULT 'Africa/Cairo',
    price_estimate_cents INTEGER NOT NULL CHECK (price_estimate_cents >= 1500),
    payment_method TEXT NOT NULL DEFAULT 'cash'
      CHECK (payment_method IN ('cash','wallet')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_recurring_user
    ON expansion_recurring_templates (user_id, is_active, id DESC);

  CREATE TABLE IF NOT EXISTS expansion_recurring_occurrences (
    id SERIAL PRIMARY KEY,
    template_id INTEGER NOT NULL
      REFERENCES expansion_recurring_templates(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scheduled_for TIMESTAMPTZ NOT NULL,
    ride_id INTEGER REFERENCES rides(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (template_id, scheduled_for)
  );

  CREATE TABLE IF NOT EXISTS expansion_rentals (
    id SERIAL PRIMARY KEY,
    renter_id INTEGER NOT NULL REFERENCES users(id),
    driver_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    city TEXT NOT NULL,
    pickup_label TEXT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    duration_hours DOUBLE PRECISION NOT NULL CHECK (duration_hours > 0),
    offer_cents INTEGER NOT NULL CHECK (offer_cents > 0),
    agreed_cents INTEGER CHECK (agreed_cents IS NULL OR agreed_cents > 0),
    commission_cents INTEGER NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
    driver_earning_cents INTEGER NOT NULL DEFAULT 0 CHECK (driver_earning_cents >= 0),
    payment_method TEXT NOT NULL DEFAULT 'cash'
      CHECK (payment_method IN ('cash','wallet')),
    payment_status TEXT NOT NULL DEFAULT 'unpaid'
      CHECK (payment_status IN ('unpaid','held','settled','refunded','cash_due','cash_collected')),
    wallet_held_cents INTEGER NOT NULL DEFAULT 0 CHECK (wallet_held_cents >= 0),
    status TEXT NOT NULL DEFAULT 'open'
      CHECK (status IN ('open','accepted','completed','cancelled')),
    accepted_offer_id INTEGER,
    notes TEXT,
    cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    cancel_reason TEXT,
    settled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_rentals_open
    ON expansion_rentals (status, starts_at, id DESC);
  CREATE INDEX IF NOT EXISTS idx_expansion_rentals_renter
    ON expansion_rentals (renter_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_expansion_rentals_driver
    ON expansion_rentals (driver_id, id DESC);

  CREATE TABLE IF NOT EXISTS expansion_rental_offers (
    id SERIAL PRIMARY KEY,
    rental_id INTEGER NOT NULL REFERENCES expansion_rentals(id) ON DELETE CASCADE,
    driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    message TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','accepted','rejected','withdrawn')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (rental_id, driver_id)
  );
  CREATE INDEX IF NOT EXISTS idx_expansion_rental_offers_rental
    ON expansion_rental_offers (rental_id, status, price_cents);

  DO $$
  DECLARE cname text;
  BEGIN
    FOR cname IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = 'wallet_transactions'::regclass AND contype = 'c'
         AND pg_get_constraintdef(oid) LIKE '%test_topup%'
         AND conname <> 'wallet_transactions_type_check_v4'
    LOOP
      EXECUTE 'ALTER TABLE wallet_transactions DROP CONSTRAINT ' || quote_ident(cname);
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'wallet_transactions_type_check_v4') THEN
      ALTER TABLE wallet_transactions
        ADD CONSTRAINT wallet_transactions_type_check_v4 CHECK (type IN (
          ${WALLET_TYPES_V4.map((t) => `'${t}'`).join(', ')}));
    END IF;
  END $$;
`;

async function ensureExpansionSchema(deps = {}) {
  const query = typeof deps === 'function' ? deps : deps.query;
  if (typeof query !== 'function') {
    throw new Error('ensureExpansionSchema يحتاج { query }');
  }
  await query(SCHEMA_SQL);
  return true;
}

// ---------- Payloads (لا تسرب بيانات خاصة في العلن) ----------
function welcomePayload(row) {
  return {
    id: row.id, code: row.code || null, title: row.title, body: row.body || null,
    audience: row.audience,
    discount_cents: Number(row.discount_cents || 0),
    discount_egp: egp(row.discount_cents),
    bonus_cents: Number(row.bonus_cents || 0),
    bonus_egp: egp(row.bonus_cents),
    is_active: row.is_active !== false,
    starts_at: iso(row.starts_at), ends_at: iso(row.ends_at),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function contestPayload(row, { admin = false, leaderboard = null } = {}) {
  const out = {
    id: row.id, title: row.title, description: row.description || null,
    prize_cents: Number(row.prize_cents), prize_egp: egp(row.prize_cents),
    metric: row.metric,
    is_active: row.is_active !== false,
    starts_at: iso(row.starts_at), ends_at: iso(row.ends_at),
    awarded: Boolean(row.awarded_user_id),
    awarded_at: iso(row.awarded_at),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
  if (leaderboard) out.leaderboard = leaderboard;
  if (admin) out.awarded_user_id = row.awarded_user_id ?? null;
  return out;
}
function cityPagePayload(row) {
  return {
    id: row.id, slug: row.slug, city_name: row.city_name, title: row.title,
    description: row.description || null,
    path: `/cities/${row.slug}`,
    service_status: row.service_status,
    is_active: row.is_active !== false,
    sort_order: Number(row.sort_order || 0),
  };
}
function adPayload(row, { full = false } = {}) {
  const out = {
    id: row.id,
    is_ad: true, sponsored: true, label: 'إعلان',
    business_name: row.business_name, title: row.title, body: row.body || null,
    link_url: row.link_url || null, placement: row.placement,
    days: Number(row.days), status: row.status,
    starts_at: iso(row.starts_at), ends_at: iso(row.ends_at),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
  if (full) {
    out.user_id = row.user_id;
    out.budget_cents = Number(row.budget_cents);
    out.budget_egp = egp(row.budget_cents);
    out.payment_method = row.payment_method;
    out.payment_status = row.payment_status;
    out.charge_timing = row.payment_method === 'wallet'
      ? 'debited_on_create_refunded_on_reject' : 'manual_confirmed_on_approve';
    out.impressions = Number(row.impressions || 0);
    out.clicks = Number(row.clicks || 0);
    out.ctr = out.impressions > 0 ? Number((out.clicks / out.impressions).toFixed(4)) : 0;
    out.reject_reason = row.reject_reason || null;
    out.reviewed_at = iso(row.reviewed_at);
  }
  return out;
}
function productPayload(row) {
  return {
    id: row.id, shop_id: row.shop_id, name: row.name,
    description: row.description || null,
    price_cents: Number(row.price_cents), price_egp: egp(row.price_cents),
    unit: row.unit || null, is_active: row.is_active !== false,
    sort_order: Number(row.sort_order || 0),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function shopPayload(row, { admin = false, products = null } = {}) {
  const out = {
    id: row.id, name: row.name, category: row.category,
    description: row.description || null, city: row.city || null,
    address_label: row.address_label || null,
    lat: row.lat == null ? null : Number(row.lat),
    lng: row.lng == null ? null : Number(row.lng),
    delivery_fee_cents: Number(row.delivery_fee_cents || 0),
    delivery_fee_egp: egp(row.delivery_fee_cents),
    min_order_cents: Number(row.min_order_cents || 0),
    is_active: row.is_active !== false,
    is_approved: row.is_approved !== false,
    is_demo: row.is_demo === true,
    demo_label: row.is_demo === true ? 'محل تجريبي' : null,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
  if (admin) {
    out.owner_user_id = row.owner_user_id ?? null;
    out.phone = row.phone || null;
  }
  if (products) out.products = products.map(productPayload);
  return out;
}
function shopOrderPayload(row, shop, viewer) {
  const isCustomer = viewer && Number(row.customer_id) === Number(viewer.id);
  const isShopOwner = viewer && shop && shop.owner_user_id != null
    && Number(shop.owner_user_id) === Number(viewer.id);
  const isDriver = viewer && row.driver_id != null
    && Number(row.driver_id) === Number(viewer.id);
  const isAdmin = viewer && viewer.role === 'admin';
  const party = isCustomer || isShopOwner || isDriver || isAdmin;
  const out = {
    id: row.id, status: row.status,
    shop: shop ? {
      id: shop.id, name: shop.name, category: shop.category,
      city: shop.city || null, address_label: shop.address_label || null,
      is_demo: shop.is_demo === true,
    } : { id: row.shop_id },
    items: jsonOut(row.items, []),
    items_total_cents: Number(row.items_total_cents),
    delivery_fee_cents: Number(row.delivery_fee_cents || 0),
    total_cents: Number(row.total_cents), total_egp: egp(row.total_cents),
    payment_method: row.payment_method, payment_status: row.payment_status,
    charge_timing: row.payment_method === 'wallet'
      ? 'debited_on_shop_accept_settled_on_delivery' : 'cash_no_wallet_movement',
    // عنوان العميل للأطراف بس؛ السواق قبل القبول يشوف المحل والمبلغ فقط.
    address_label: party ? (row.address_label || null) : null,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    is_mine: Boolean(isCustomer),
  };
  if (party) {
    out.customer_id = row.customer_id;
    out.driver_id = row.driver_id ?? null;
    out.address_lat = row.address_lat == null ? null : Number(row.address_lat);
    out.address_lng = row.address_lng == null ? null : Number(row.address_lng);
    out.note = row.note || null;
    out.commission_cents = Number(row.commission_cents || 0);
    out.driver_earning_cents = Number(row.driver_earning_cents || 0);
    out.shop_amount_cents = Number(row.shop_amount_cents || 0);
    out.wallet_held_cents = Number(row.wallet_held_cents || 0);
    out.cancel_reason = row.cancel_reason || null;
    out.settled_at = iso(row.settled_at);
  }
  return out;
}
function recurringPayload(row) {
  const weekdays = jsonOut(row.weekdays, []);
  let nextRun = null;
  if (row.is_active !== false) {
    try {
      const when = nextOccurrence({
        weekdays, timeLocal: row.time_local, timeZone: row.timezone || 'Africa/Cairo',
      });
      nextRun = when ? when.toISOString() : null;
    } catch { nextRun = null; }
  }
  return {
    id: row.id, kind: row.kind, title: row.title || null,
    pickup_label: row.pickup_label,
    pickup_lat: Number(row.pickup_lat), pickup_lng: Number(row.pickup_lng),
    dest_label: row.dest_label,
    dest_lat: Number(row.dest_lat), dest_lng: Number(row.dest_lng),
    weekdays, time_local: row.time_local, timezone: row.timezone || 'Africa/Cairo',
    price_estimate_cents: Number(row.price_estimate_cents),
    price_estimate_egp: egp(row.price_estimate_cents),
    payment_method: row.payment_method,
    is_active: row.is_active !== false,
    next_run_at: nextRun,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
function rentalPayload(row, viewer, { offers = null } = {}) {
  const isOwner = viewer && Number(row.renter_id) === Number(viewer.id);
  const isDriver = viewer && row.driver_id != null
    && Number(row.driver_id) === Number(viewer.id);
  const isAdmin = viewer && viewer.role === 'admin';
  const out = {
    id: row.id, city: row.city, pickup_label: row.pickup_label || null,
    starts_at: iso(row.starts_at), ends_at: iso(row.ends_at),
    duration_hours: Number(row.duration_hours),
    offer_cents: Number(row.offer_cents), offer_egp: egp(row.offer_cents),
    agreed_cents: row.agreed_cents == null ? null : Number(row.agreed_cents),
    payment_method: row.payment_method, payment_status: row.payment_status,
    charge_timing: row.payment_method === 'wallet'
      ? 'debited_on_offer_accept_settled_on_complete' : 'cash_no_wallet_movement',
    status: row.status,
    is_mine: Boolean(isOwner),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
  if (isOwner || isDriver || isAdmin) {
    out.renter_id = row.renter_id;
    out.driver_id = row.driver_id ?? null;
    out.notes = row.notes || null;
    out.commission_cents = Number(row.commission_cents || 0);
    out.driver_earning_cents = Number(row.driver_earning_cents || 0);
    out.wallet_held_cents = Number(row.wallet_held_cents || 0);
    out.cancel_reason = row.cancel_reason || null;
    out.settled_at = iso(row.settled_at);
  }
  if (offers) out.offers = offers;
  return out;
}
function rentalOfferPayload(row, viewer) {
  return {
    id: row.id, rental_id: row.rental_id,
    driver_id: row.driver_id,
    driver_display_name: row.driver_first_name
      ? shortDisplayName(row.driver_first_name, row.driver_last_initial) : null,
    price_cents: Number(row.price_cents), price_egp: egp(row.price_cents),
    message: row.message || null, status: row.status,
    is_mine: Boolean(viewer && Number(row.driver_id) === Number(viewer.id)),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}

// ---------- Router ----------
function createExpansionRouter(deps = {}) {
  const {
    query, one, many, tx, requireAuth, requireAdmin, notifier, commissionPercent,
  } = deps;
  for (const [name, fn] of Object.entries({ query, one, many, tx, requireAuth })) {
    if (typeof fn !== 'function') throw new Error(`createExpansionRouter يحتاج ${name}`);
  }
  const router = express.Router();
  const requireAdminMw = typeof requireAdmin === 'function'
    ? requireAdmin
    : (req, res, next) => (req.user?.role === 'admin'
      ? next() : res.status(403).json({ error: 'الصفحة دي للإدارة بس' }));
  const pct = () => {
    const raw = typeof commissionPercent === 'function'
      ? commissionPercent() : commissionPercent;
    return Math.min(50, Math.max(0, Number(raw ?? 15) || 0));
  };

  function sendError(res, err) {
    if (err instanceof ExpansionError || err.status) {
      return res.status(err.status || 400).json({ error: err.message, code: err.code || 'error' });
    }
    if (err.code === '23505') {
      return res.status(409).json({ error: 'البيانات دي موجودة قبل كده', code: 'duplicate' });
    }
    console.error('Expansion error:', err);
    return res.status(500).json({ error: 'حصلت مشكلة، حاول تاني', code: 'server_error' });
  }
  const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => sendError(res, err));
  // تسجيل مزدوج: التركيب على '/api' أو الجذر الاتنين يوصلوا /api/expansion.
  function route(method, path, ...handlers) {
    router[method](`/expansion${path}`, ...handlers);
    router[method](`/api/expansion${path}`, ...handlers);
  }
  const auth = [requireAuth];
  const admin = [requireAuth, requireAdminMw];

  async function safeNotify(userId, payload) {
    try {
      if (userId && notifier && typeof notifier.notifyUser === 'function') {
        await notifier.notifyUser(userId, payload);
      }
    } catch { /* الإشعار اختياري ولا يفشل عملية فلوس */ }
  }
  function pagination(req, defaultLimit = 50) {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || defaultLimit));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    return { limit, offset };
  }
  // حدود معدل بسيطة في الذاكرة للمسارات العامة (instance واحد؛ عند التوسع
  // لأكتر من instance يلزم مخزن مشترك — مذكور في حدود التسليم).
  const rateBuckets = new Map();
  function rateLimit(key, max, windowMs) {
    const now = Date.now();
    const bucket = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    if (bucket.length >= max) {
      fail(429, 'rate_limited', 'طلبات كتير في وقت قصير، استنى شوية وحاول تاني');
    }
    bucket.push(now);
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 5000) rateBuckets.clear();
  }
  const clientIp = (req) => String(req.ip || req.headers['x-forwarded-for'] || 'unknown')
    .split(',')[0].trim();

  // --- طبقة بيانات صغيرة: أسماء جداول/أعمدة من قوائم داخلية فقط ---
  // client الفاضي يتبعت undefined عشان db.js يستخدم الـ pool الافتراضي
  // (الـ default parameter هناك لا يشتغل مع null).
  async function insertRow(client, table, obj) {
    const cols = Object.keys(obj);
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
    return one(
      `/*expansion:insert:${table}*/ INSERT INTO ${table} (${cols.join(', ')})
       VALUES (${placeholders}) RETURNING *`,
      cols.map((c) => obj[c]), client || undefined,
    );
  }
  async function updateRow(client, table, id, patch) {
    const cols = Object.keys(patch);
    if (cols.length === 0) return selectById(table, id, client);
    const sets = cols.map((c, i) => `${c} = $${i + 1}`).join(', ');
    return one(
      `/*expansion:update:${table}*/ UPDATE ${table}
       SET ${sets}, updated_at = NOW() WHERE id = $${cols.length + 1} RETURNING *`,
      [...cols.map((c) => patch[c]), id], client || undefined,
    );
  }
  async function selectById(table, id, client, { lock = false } = {}) {
    return one(
      `/*expansion:select:${table}*/ SELECT * FROM ${table} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id], client || undefined,
    );
  }
  async function mustExist(table, id, client, label, opts) {
    const row = await selectById(table, id, client, opts);
    if (!row) fail(404, 'not_found', `${label} مش موجود`);
    return row;
  }
  async function loadUser(userId, client, { lock = false } = {}) {
    return selectById('users', userId, client, { lock });
  }
  function isDriverUser(user) {
    return Boolean(user) && (user.role === 'driver')
      && user.is_active !== false;
  }
  async function requireDriver(userId, client) {
    const user = await loadUser(userId, client);
    if (!isDriverUser(user)) fail(403, 'driver_only', 'الخطوة دي للسواقين بس');
    return user;
  }
  // نوع الحساب ثابت: أفعال الراكب (طلب مشوار متكرر، تأجير كراكب،
  // طلب من محل، اقتراحات سريعة) لحسابات الركاب بس، والسائق ما يقدرش
  // يعملها من «اكتشف Sikka» ولا من أي مكان تاني. الدور بيتقرأ من
  // قاعدة البيانات مش من التوكن.
  async function requireRider(userId, client) {
    const user = await loadUser(userId, client);
    if (!user || user.role !== 'rider' || user.is_active === false) {
      fail(403, 'rider_only', 'الخطوة دي لحسابات الركاب بس، ونوع حسابك ثابت من التسجيل');
    }
    return user;
  }
  // خصم/إضافة محفظة ذرية + سجل حركة، داخل transaction المستدعي حتمًا.
  async function debitWallet(client, userId, cents, type, description) {
    if (!cents) return null;
    const updated = await one(
      `/*expansion:wallet_debit*/ UPDATE users
       SET wallet_balance_cents = wallet_balance_cents - $1
       WHERE id = $2 AND wallet_balance_cents >= $1
       RETURNING wallet_balance_cents`,
      [cents, userId], client,
    );
    if (!updated) {
      const user = await loadUser(userId, client);
      if (!user) fail(404, 'not_found', 'المستخدم مش موجود');
      fail(402, 'insufficient_balance', 'رصيد محفظتك مش كفاية للعملية دي');
    }
    return insertRow(client, 'wallet_transactions', {
      user_id: userId, ride_id: null, type,
      amount_cents: -cents, balance_after_cents: Number(updated.wallet_balance_cents),
      description,
    });
  }
  async function creditWallet(client, userId, cents, type, description) {
    if (!cents) return null;
    const updated = await one(
      `/*expansion:wallet_credit*/ UPDATE users
       SET wallet_balance_cents = wallet_balance_cents + $1
       WHERE id = $2 RETURNING wallet_balance_cents`,
      [cents, userId], client,
    );
    if (!updated) fail(404, 'not_found', 'المستخدم مش موجود');
    return insertRow(client, 'wallet_transactions', {
      user_id: userId, ride_id: null, type,
      amount_cents: cents, balance_after_cents: Number(updated.wallet_balance_cents),
      description,
    });
  }
  // إضافات متعددة بترتيب ثابت لمعرف المستخدم لتقليل فرص الـ deadlock.
  async function creditMany(client, credits) {
    const sorted = credits.filter((c) => c.cents > 0 && c.userId)
      .sort((a, b) => a.userId - b.userId);
    for (const credit of sorted) {
      // eslint-disable-next-line no-await-in-loop
      await creditWallet(client, credit.userId, credit.cents, credit.type, credit.description);
    }
  }

  // ---------- استعلامات عامة مشتركة ----------
  async function publicWelcomeOffers(audience) {
    return many(
      `/*expansion:public_welcome*/ SELECT * FROM expansion_welcome_offers
       WHERE is_active = TRUE
         AND ($1::text IS NULL OR audience = $1)
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
       ORDER BY id DESC LIMIT 20`,
      [audience || null],
    );
  }
  async function publicContests() {
    return many(
      `/*expansion:public_contests*/ SELECT * FROM expansion_contests
       WHERE is_active = TRUE AND (ends_at IS NULL OR ends_at > NOW())
       ORDER BY COALESCE(ends_at, 'infinity'::timestamptz) ASC, id DESC LIMIT 10`,
      [],
    );
  }
  async function contestLeaderboard(contest) {
    if (contest.metric === 'referrals') {
      const rows = await many(
        `/*expansion:contest_leaderboard*/
         SELECT split_part(trim(u.full_name), ' ', 1) AS first_name,
                CASE WHEN position(' ' in trim(u.full_name)) > 0
                     THEN substr(split_part(trim(u.full_name), ' ', 2), 1, 1)
                     ELSE NULL END AS last_initial,
                COUNT(*)::int AS rides_count
         FROM referrals rf
         JOIN users u ON u.id = rf.referrer_id
         WHERE rf.status = 'rewarded'
           AND ($1::timestamptz IS NULL OR rf.created_at >= $1)
           AND ($2::timestamptz IS NULL OR rf.created_at < $2)
         GROUP BY u.id, u.full_name
         ORDER BY rides_count DESC, u.id ASC LIMIT 10`,
        [contest.starts_at || null, contest.ends_at || null],
      );
      return rows.map((row, i) => ({
        rank: i + 1,
        display_name: shortDisplayName(row.first_name, row.last_initial),
        invites_count: Number(row.rides_count || 0),
        rides_count: Number(row.rides_count || 0),
      }));
    }
    const rows = await many(
      `/*expansion:contest_leaderboard*/
       SELECT split_part(trim(u.full_name), ' ', 1) AS first_name,
              CASE WHEN position(' ' in trim(u.full_name)) > 0
                   THEN substr(split_part(trim(u.full_name), ' ', 2), 1, 1)
                   ELSE NULL END AS last_initial,
              COUNT(*)::int AS rides_count
       FROM rides r
       JOIN users u ON u.id = CASE WHEN $3 = 'rider_rides' THEN r.rider_id ELSE r.driver_id END
       WHERE r.status = 'completed'
         AND (CASE WHEN $3 = 'rider_rides' THEN r.rider_id ELSE r.driver_id END) IS NOT NULL
         AND ($1::timestamptz IS NULL OR COALESCE(r.completed_at, r.created_at) >= $1)
         AND ($2::timestamptz IS NULL OR COALESCE(r.completed_at, r.created_at) < $2)
       GROUP BY u.id, u.full_name
       ORDER BY rides_count DESC, u.id ASC
       LIMIT 10`,
      [contest.starts_at || null, contest.ends_at || null, contest.metric],
    );
    return rows.map((row, i) => ({
      rank: i + 1,
      display_name: shortDisplayName(row.first_name, row.last_initial),
      rides_count: Number(row.rides_count || 0),
    }));
  }
  async function publicAds(placement) {
    return many(
      `/*expansion:public_ads*/ SELECT * FROM expansion_ads
       WHERE status = 'approved'
         AND ($1::text IS NULL OR placement = $1)
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
       ORDER BY id DESC LIMIT 20`,
      [placement || null],
    );
  }
  async function publicShops({ category = null, city = null, limit = 30 } = {}) {
    return many(
      `/*expansion:public_shops*/ SELECT * FROM expansion_shops
       WHERE is_approved = TRUE AND is_active = TRUE
         AND ($1::text IS NULL OR category = $1)
         AND ($2::text IS NULL OR lower(city) = lower($2))
       ORDER BY is_demo ASC, id DESC LIMIT $3`,
      [category, city, limit],
    );
  }
  async function productsForShops(shopIds, { activeOnly = true } = {}) {
    if (!shopIds.length) return [];
    return many(
      `/*expansion:products_for_shops*/ SELECT * FROM expansion_shop_products
       WHERE shop_id = ANY($1::int[]) AND ($2::boolean = FALSE OR is_active = TRUE)
       ORDER BY shop_id ASC, sort_order ASC, id ASC LIMIT 1500`,
      [shopIds, activeOnly],
    );
  }
  async function shopsWithProducts(shops) {
    const products = await productsForShops(shops.map((s) => s.id));
    const byShop = new Map();
    for (const product of products) {
      if (!byShop.has(product.shop_id)) byShop.set(product.shop_id, []);
      if (byShop.get(product.shop_id).length < 50) byShop.get(product.shop_id).push(product);
    }
    return shops.map((shop) => shopPayload(shop, { products: byShop.get(shop.id) || [] }));
  }
  async function publicCityPages() {
    return many(
      `/*expansion:city_pages*/ SELECT * FROM expansion_city_pages
       WHERE is_active = TRUE ORDER BY sort_order ASC, id ASC LIMIT 100`,
      [],
    );
  }

  // ---------- Public ----------
  route('get', '/public', h(async (req, res) => {
    const audience = req.query.audience
      ? enumValue(req.query.audience, AUDIENCES, { label: 'الجمهور' }) : null;
    const placement = req.query.placement
      ? enumValue(req.query.placement, AD_PLACEMENTS, { label: 'مكان الإعلان' }) : null;
    const [offers, contests, ads, shops, cityPages] = await Promise.all([
      publicWelcomeOffers(audience), publicContests(), publicAds(placement),
      publicShops({}), publicCityPages(),
    ]);
    const contestOut = [];
    for (const contest of contests) {
      // eslint-disable-next-line no-await-in-loop
      const leaderboard = await contestLeaderboard(contest);
      contestOut.push(contestPayload(contest, { leaderboard }));
    }
    return res.json({
      welcome_offers: offers.map(welcomePayload),
      contests: contestOut,
      ads: ads.map((ad) => adPayload(ad)),
      shops: await shopsWithProducts(shops),
      city_pages: cityPages.map(cityPagePayload),
      generated_at: new Date().toISOString(),
    });
  }));
  route('get', '/welcome-offers', h(async (req, res) => {
    const audience = req.query.audience
      ? enumValue(req.query.audience, AUDIENCES, { label: 'الجمهور' }) : null;
    const rows = await publicWelcomeOffers(audience);
    return res.json({ welcome_offers: rows.map(welcomePayload) });
  }));
  route('get', '/contests', h(async (req, res) => {
    const contests = await publicContests();
    const out = [];
    for (const contest of contests) {
      // eslint-disable-next-line no-await-in-loop
      out.push(contestPayload(contest, { leaderboard: await contestLeaderboard(contest) }));
    }
    return res.json({ contests: out });
  }));
  route('get', '/city-pages', h(async (req, res) => {
    const rows = await publicCityPages();
    return res.json({ city_pages: rows.map(cityPagePayload) });
  }));
  route('post', '/quote', h(async (req, res) => {
    const body = req.body || {};
    return res.json({
      quote: expansionQuote({
        ...body,
        commission_percent: body.commission_percent ?? body.commissionPercent ?? pct(),
      }),
    });
  }));
  route('get', '/driver-estimate', h(async (req, res) => {
    return res.json({
      estimate: driverIncomeEstimate({
        ...req.query,
        commission_percent: req.query.commission_percent ?? pct(),
      }),
    });
  }));

  // ---------- City interest (عام، محمي بمعدل + منع تكرار) ----------
  route('post', '/city-interest', h(async (req, res) => {
    const body = req.body || {};
    if (body.website) { // honeypot: بوتات بس اللي بتملاه
      return res.status(201).json({ ok: true, duplicate: false });
    }
    const city = cleanText(body.city, { max: 60, required: true, label: 'المدينة' });
    const district = cleanText(body.district, { max: 80, label: 'الحي/المنطقة' });
    const name = cleanText(body.name, { max: 80, label: 'الاسم' });
    const note = cleanText(body.note, { max: 300, label: 'ملحوظة' });
    const phone = normalizePhone(body.phone);
    rateLimit(`city-interest:${clientIp(req)}`, 10, 60 * 60 * 1000);
    if (phone) {
      const existing = await one(
        `/*expansion:city_interest_existing*/ SELECT id FROM expansion_city_interest
         WHERE phone = $1 AND lower(city) = lower($2) LIMIT 1`,
        [phone, city],
      );
      if (existing) return res.json({ ok: true, duplicate: true });
    }
    try {
      const row = await insertRow(null, 'expansion_city_interest', {
        city, district, name, phone, note, user_id: null,
      });
      return res.status(201).json({ ok: true, duplicate: false, id: row.id });
    } catch (err) {
      if (err.code === '23505') return res.json({ ok: true, duplicate: true });
      throw err;
    }
  }));
  route('get', '/admin/city-interest', ...admin, h(async (req, res) => {
    const { limit, offset } = pagination(req);
    const city = cleanText(req.query.city, { max: 60, label: 'المدينة' });
    const rows = await many(
      `/*expansion:admin_city_interest*/ SELECT * FROM expansion_city_interest
       WHERE ($1::text IS NULL OR lower(city) = lower($1))
       ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [city, limit, offset],
    );
    return res.json({
      city_interest: rows.map((row) => ({
        id: row.id, city: row.city, district: row.district || null,
        name: row.name || null, phone: row.phone || null, note: row.note || null,
        created_at: iso(row.created_at),
      })),
      limit, offset,
    });
  }));

  // ---------- Admin: welcome offers ----------
  function parseWelcome(body, existing = {}) {
    const merged = { ...existing, ...body };
    const startsAt = dateValue(merged.starts_at, { label: 'تاريخ البداية' });
    const endsAt = dateValue(merged.ends_at, { label: 'تاريخ النهاية' });
    checkDateRange(startsAt, endsAt);
    const discount = centsValue(merged.discount_cents, { min: 0, fallback: 0, label: 'الخصم' });
    const bonus = centsValue(merged.bonus_cents, { min: 0, fallback: 0, label: 'المكافأة' });
    if (discount === 0 && bonus === 0) bad('لازم خصم أو مكافأة أكبر من صفر');
    const code = cleanText(merged.code, { max: 40, label: 'الكود' });
    if (code && !/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(code)) bad('الكود لازم حروف وأرقام وشرطات بس');
    return {
      code: code ? code.toLowerCase() : null,
      title: cleanText(merged.title, { max: 120, required: true, label: 'العنوان' }),
      body: cleanText(merged.body, { max: 500, label: 'النص' }),
      audience: enumValue(merged.audience, AUDIENCES, { required: true, label: 'الجمهور' }),
      discount_cents: discount,
      bonus_cents: bonus,
      is_active: boolValue(merged.is_active, true),
      starts_at: startsAt, ends_at: endsAt,
    };
  }
  route('get', '/admin/welcome-offers', ...admin, h(async (req, res) => {
    const rows = await many(
      `/*expansion:admin_welcome*/ SELECT * FROM expansion_welcome_offers
       ORDER BY id DESC LIMIT 100`, [],
    );
    return res.json({ welcome_offers: rows.map(welcomePayload) });
  }));
  route('post', '/admin/welcome-offers', ...admin, h(async (req, res) => {
    const data = parseWelcome(req.body || {});
    const row = await insertRow(null, 'expansion_welcome_offers', {
      ...data, created_by: req.user.id,
    });
    return res.status(201).json({ welcome_offer: welcomePayload(row) });
  }));
  route('patch', '/admin/welcome-offers/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'العرض');
    const existing = await mustExist('expansion_welcome_offers', id, null, 'العرض');
    const row = await updateRow(null, 'expansion_welcome_offers', id,
      parseWelcome(req.body || {}, existing));
    return res.json({ welcome_offer: welcomePayload(row) });
  }));
  route('delete', '/admin/welcome-offers/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'العرض');
    await mustExist('expansion_welcome_offers', id, null, 'العرض');
    const row = await updateRow(null, 'expansion_welcome_offers', id, { is_active: false });
    return res.json({ ok: true, deactivated: true, welcome_offer: welcomePayload(row) });
  }));

  // ---------- Admin: contests + award (يدوي، مرة واحدة) ----------
  function parseContest(body, existing = {}) {
    const merged = { ...existing, ...body };
    const startsAt = dateValue(merged.starts_at, { label: 'تاريخ البداية' });
    const endsAt = dateValue(merged.ends_at, { label: 'تاريخ النهاية' });
    checkDateRange(startsAt, endsAt);
    return {
      title: cleanText(merged.title, { max: 120, required: true, label: 'العنوان' }),
      description: cleanText(merged.description, { max: 500, label: 'الوصف' }),
      prize_cents: centsValue(merged.prize_cents, { min: 1, required: true, label: 'الجائزة' }),
      metric: enumValue(merged.metric, CONTEST_METRICS, { fallback: 'referrals', label: 'معيار المسابقة' }),
      is_active: boolValue(merged.is_active, true),
      starts_at: startsAt, ends_at: endsAt,
    };
  }
  route('get', '/admin/contests', ...admin, h(async (req, res) => {
    const rows = await many(
      `/*expansion:admin_contests*/ SELECT * FROM expansion_contests
       ORDER BY id DESC LIMIT 100`, [],
    );
    return res.json({ contests: rows.map((r) => contestPayload(r, { admin: true })) });
  }));
  route('post', '/admin/contests', ...admin, h(async (req, res) => {
    const row = await insertRow(null, 'expansion_contests', {
      ...parseContest(req.body || {}), created_by: req.user.id,
    });
    return res.status(201).json({ contest: contestPayload(row, { admin: true }) });
  }));
  route('patch', '/admin/contests/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المسابقة');
    const existing = await mustExist('expansion_contests', id, null, 'المسابقة');
    const data = parseContest(req.body || {}, existing);
    if (existing.awarded_user_id && data.prize_cents !== Number(existing.prize_cents)) {
      fail(409, 'already_awarded', 'الجائزة اتصرفت خلاص، مش هينفع تغير قيمتها');
    }
    const row = await updateRow(null, 'expansion_contests', id, data);
    return res.json({ contest: contestPayload(row, { admin: true }) });
  }));
  route('delete', '/admin/contests/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المسابقة');
    await mustExist('expansion_contests', id, null, 'المسابقة');
    const row = await updateRow(null, 'expansion_contests', id, { is_active: false });
    return res.json({ ok: true, deactivated: true, contest: contestPayload(row, { admin: true }) });
  }));
  const awardHandler = h(async (req, res) => {
    const contestId = reqId(req.params.id, 'المسابقة');
    const userId = reqId((req.body || {}).user_id, 'المستخدم الفائز');
    const result = await tx(async (client) => {
      const contest = await mustExist('expansion_contests', contestId, client, 'المسابقة', { lock: true });
      if (contest.awarded_user_id) {
        fail(409, 'already_awarded', 'جائزة المسابقة دي اتصرفت قبل كده');
      }
      const winner = await loadUser(userId, client);
      if (!winner) fail(404, 'not_found', 'المستخدم الفائز مش موجود');
      if (winner.is_active === false) fail(409, 'inactive_user', 'حساب الفائز متوقف');
      await creditWallet(client, userId, Number(contest.prize_cents), 'contest_prize',
        `جائزة مسابقة: ${contest.title}`);
      const updated = await updateRow(client, 'expansion_contests', contestId, {
        awarded_user_id: userId, awarded_at: new Date(),
      });
      return updated;
    });
    await safeNotify(userId, {
      type: 'contest_prize',
      message: `مبروك! كسبت جائزة مسابقة «${result.title}» بقيمة ${egp(result.prize_cents)} جنيه في محفظتك`,
      dedupeKey: `expansion:contest:${contestId}:prize:user:${userId}`,
      extra: { contest_id: contestId, prize_cents: Number(result.prize_cents) },
    });
    return res.json({ contest: contestPayload(result, { admin: true }) });
  });
  route('post', '/admin/contests/:id/award', ...admin, awardHandler);
  route('post', '/admin/contest/:id/award', ...admin, awardHandler);

  // ---------- Ads ----------
  route('post', '/ads', ...auth, h(async (req, res) => {
    const body = req.body || {};
    const days = intValue(body.days, { min: 1, max: 90, required: true, label: 'عدد الأيام' });
    const quote = expansionQuote({
      kind: 'ad', days,
      budget_cents: body.budget_cents, daily_budget_cents: body.daily_budget_cents,
    });
    if (quote.budget_cents < 500) bad('ميزانية الإعلان الحد الأدنى 5 جنيه (500 قرش)');
    let paymentMethod = body.payment_method || 'wallet';
    if (paymentMethod === 'manual_transfer') paymentMethod = 'manual';
    paymentMethod = enumValue(paymentMethod, ['wallet', 'manual'], { label: 'طريقة الدفع' });
    const data = {
      user_id: req.user.id,
      business_name: cleanText(body.business_name ?? body.business, { max: 120, required: true, label: 'اسم النشاط' }),
      title: cleanText(body.title, { max: 120, required: true, label: 'عنوان الإعلان' }),
      body: cleanText(body.body, { max: 500, label: 'نص الإعلان' }),
      link_url: linkValue(body.link_url ?? body.link),
      placement: enumValue(body.placement, AD_PLACEMENTS, { fallback: 'home', label: 'مكان الإعلان' }),
      days,
      budget_cents: quote.budget_cents,
      payment_method: paymentMethod,
      payment_status: paymentMethod === 'wallet' ? 'held' : 'manual_pending',
      status: 'pending',
    };
    const ad = await tx(async (client) => {
      const inserted = await insertRow(client, 'expansion_ads', data);
      if (paymentMethod === 'wallet') {
        // الخصم عند الإنشاء (حجز) — الاعتماد بعد كده لا يخصم تاني.
        await debitWallet(client, req.user.id, quote.budget_cents, 'ad_debit',
          `حجز إعلان رقم ${inserted.id}: ${data.title}`);
      }
      return inserted;
    });
    return res.status(201).json({ ad: adPayload(ad, { full: true }) });
  }));
  route('get', '/ads', h(async (req, res) => {
    const placement = req.query.placement
      ? enumValue(req.query.placement, AD_PLACEMENTS, { label: 'مكان الإعلان' }) : null;
    const rows = await publicAds(placement);
    return res.json({ ads: rows.map((ad) => adPayload(ad)) });
  }));
  route('get', '/ads/mine', ...auth, h(async (req, res) => {
    const rows = await many(
      `/*expansion:ads_mine*/ SELECT * FROM expansion_ads
       WHERE user_id = $1 ORDER BY id DESC LIMIT 100`,
      [req.user.id],
    );
    return res.json({ ads: rows.map((ad) => adPayload(ad, { full: true })) });
  }));
  route('get', '/admin/ads', ...admin, h(async (req, res) => {
    const { limit, offset } = pagination(req);
    const status = req.query.status
      ? enumValue(req.query.status, ['pending', 'approved', 'rejected', 'cancelled'], { label: 'الحالة' })
      : null;
    const rows = await many(
      `/*expansion:admin_ads*/ SELECT * FROM expansion_ads
       WHERE ($1::text IS NULL OR status = $1)
       ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset],
    );
    return res.json({ ads: rows.map((ad) => adPayload(ad, { full: true })), limit, offset });
  }));
  route('post', '/admin/ads/:id/approve', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'الإعلان');
    const ad = await tx(async (client) => {
      const existing = await mustExist('expansion_ads', id, client, 'الإعلان', { lock: true });
      if (existing.status !== 'pending') fail(409, 'invalid_status', 'الإعلان ده مش في انتظار الاعتماد');
      const now = new Date();
      return updateRow(client, 'expansion_ads', id, {
        status: 'approved',
        // المحفظة اتخصمت عند الإنشاء؛ اليدوي اعتماده تأكيد استلام.
        payment_status: existing.payment_method === 'wallet' ? 'paid' : 'manual_confirmed',
        starts_at: now,
        ends_at: new Date(now.getTime() + Number(existing.days) * 24 * 3600 * 1000),
        reviewed_by: req.user.id, reviewed_at: now, reject_reason: null,
      });
    });
    await safeNotify(ad.user_id, {
      type: 'ad_approved',
      message: `إعلانك «${ad.title}» اتعتمد وهيظهر لمدة ${ad.days} يوم`,
      dedupeKey: `expansion:ad:${id}:approved`,
      extra: { ad_id: id },
    });
    return res.json({ ad: adPayload(ad, { full: true }) });
  }));
  async function rejectOrCancelAd(req, { byAdmin }) {
    const id = reqId(req.params.id, 'الإعلان');
    const reason = cleanText((req.body || {}).reason, { max: 300, label: 'سبب الرفض' });
    const ad = await tx(async (client) => {
      const existing = await mustExist('expansion_ads', id, client, 'الإعلان', { lock: true });
      if (!byAdmin && Number(existing.user_id) !== Number(req.user.id)) {
        fail(403, 'forbidden', 'الإعلان ده مش بتاعك');
      }
      if (existing.status !== 'pending') {
        fail(409, 'invalid_status', 'الإعلان ده مش في انتظار الاعتماد، مش هينفع يترفض أو يتلغي دلوقتي');
      }
      let paymentStatus = existing.payment_status;
      if (existing.payment_method === 'wallet' && existing.payment_status === 'held') {
        await creditWallet(client, existing.user_id, Number(existing.budget_cents),
          'ad_refund', `رد مبلغ إعلان رقم ${id} بعد ${byAdmin ? 'الرفض' : 'الإلغاء'}`);
        paymentStatus = 'refunded';
      }
      return updateRow(client, 'expansion_ads', id, {
        status: byAdmin ? 'rejected' : 'cancelled',
        payment_status: paymentStatus,
        reviewed_by: byAdmin ? req.user.id : existing.reviewed_by,
        reviewed_at: byAdmin ? new Date() : existing.reviewed_at,
        reject_reason: reason,
      });
    });
    if (byAdmin) {
      await safeNotify(ad.user_id, {
        type: 'ad_rejected',
        message: `إعلانك «${ad.title}» اترفض${ad.payment_status === 'refunded' ? ' والمبلغ رجع محفظتك' : ''}`,
        dedupeKey: `expansion:ad:${id}:rejected`,
        extra: { ad_id: id },
      });
    }
    return ad;
  }
  route('post', '/admin/ads/:id/reject', ...admin, h(async (req, res) => {
    const ad = await rejectOrCancelAd(req, { byAdmin: true });
    return res.json({ ad: adPayload(ad, { full: true }) });
  }));
  route('post', '/ads/:id/cancel', ...auth, h(async (req, res) => {
    const ad = await rejectOrCancelAd(req, { byAdmin: false });
    return res.json({ ad: adPayload(ad, { full: true }) });
  }));
  async function adCounter(req, res, column) {
    const id = reqId(req.params.id, 'الإعلان');
    // عدّادات مجمعة بس (من غير تتبع مستخدم)، مع تهدئة تكرار نفس الـ IP.
    rateLimit(`ad-${column}:${clientIp(req)}:${id}`, 30, 60 * 1000);
    const updated = await one(
      `/*expansion:ad_counter*/ UPDATE expansion_ads
       SET ${column} = ${column} + 1, updated_at = NOW()
       WHERE id = $1 AND status = 'approved'
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at > NOW())
       RETURNING id, impressions, clicks`,
      [id],
    );
    if (!updated) fail(404, 'not_found', 'الإعلان مش موجود أو مش شغال دلوقتي');
    return res.json({
      ok: true, ad_id: id,
      impressions: Number(updated.impressions || 0),
      clicks: Number(updated.clicks || 0),
    });
  }
  route('post', '/ads/:id/impression', h((req, res) => adCounter(req, res, 'impressions')));
  route('post', '/ads/:id/click', h((req, res) => adCounter(req, res, 'clicks')));

  // ---------- Shops: admin CRUD ----------
  async function parseShop(body, existing = {}) {
    const merged = { ...existing, ...body };
    const coords = coordsPair(merged, 'lat', 'lng', { label: 'إحداثيات المحل' });
    const ownerId = merged.owner_user_id === undefined || merged.owner_user_id === null
      || merged.owner_user_id === ''
      ? null : reqId(merged.owner_user_id, 'صاحب المحل');
    if (ownerId) {
      const owner = await loadUser(ownerId, null);
      if (!owner) bad('صاحب المحل مش موجود');
    }
    return {
      name: cleanText(merged.name, { max: 120, required: true, label: 'اسم المحل' }),
      category: enumValue(merged.category, SHOP_CATEGORIES, { required: true, label: 'تصنيف المحل' }),
      description: cleanText(merged.description, { max: 500, label: 'وصف المحل' }),
      city: cleanText(merged.city, { max: 60, label: 'المدينة' }),
      address_label: cleanText(merged.address_label, { max: 220, label: 'عنوان المحل' }),
      lat: coords.lat, lng: coords.lng,
      phone: normalizePhone(merged.phone),
      owner_user_id: ownerId,
      delivery_fee_cents: centsValue(merged.delivery_fee_cents, { min: 0, fallback: 0, label: 'رسوم التوصيل' }),
      min_order_cents: centsValue(merged.min_order_cents, { min: 0, fallback: 0, label: 'الحد الأدنى للطلب' }),
      is_active: boolValue(merged.is_active, true),
      is_approved: boolValue(merged.is_approved, true),
      is_demo: boolValue(merged.is_demo, false),
    };
  }
  function parseProduct(body, existing = {}) {
    const merged = { ...existing, ...body };
    return {
      name: cleanText(merged.name, { max: 120, required: true, label: 'اسم المنتج' }),
      description: cleanText(merged.description, { max: 500, label: 'وصف المنتج' }),
      price_cents: centsValue(merged.price_cents, { min: 1, required: true, label: 'سعر المنتج' }),
      unit: cleanText(merged.unit, { max: 40, label: 'الوحدة' }),
      is_active: boolValue(merged.is_active, true),
      sort_order: intValue(merged.sort_order, { min: -1000, max: 1000, fallback: 0, label: 'الترتيب' }),
    };
  }
  route('get', '/shops', h(async (req, res) => {
    const category = req.query.category
      ? enumValue(req.query.category, SHOP_CATEGORIES, { label: 'التصنيف' }) : null;
    const city = cleanText(req.query.city, { max: 60, label: 'المدينة' });
    const shops = await publicShops({ category, city, limit: 50 });
    return res.json({ shops: await shopsWithProducts(shops) });
  }));
  route('get', '/shops/:id', h(async (req, res) => {
    const id = reqId(req.params.id, 'المحل');
    const shop = await selectById('expansion_shops', id, null);
    if (!shop || shop.is_approved === false || shop.is_active === false) {
      fail(404, 'not_found', 'المحل مش موجود');
    }
    const [out] = await shopsWithProducts([shop]);
    return res.json({ shop: out });
  }));
  route('get', '/admin/shops', ...admin, h(async (req, res) => {
    const rows = await many(
      `/*expansion:admin_shops*/ SELECT * FROM expansion_shops ORDER BY id DESC LIMIT 100`, [],
    );
    return res.json({ shops: rows.map((s) => shopPayload(s, { admin: true })) });
  }));
  route('post', '/admin/shops', ...admin, h(async (req, res) => {
    const data = await parseShop(req.body || {});
    const row = await insertRow(null, 'expansion_shops', { ...data, created_by: req.user.id });
    return res.status(201).json({ shop: shopPayload(row, { admin: true, products: [] }) });
  }));
  route('patch', '/admin/shops/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المحل');
    const existing = await mustExist('expansion_shops', id, null, 'المحل');
    const row = await updateRow(null, 'expansion_shops', id,
      await parseShop(req.body || {}, existing));
    return res.json({ shop: shopPayload(row, { admin: true }) });
  }));
  route('delete', '/admin/shops/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المحل');
    await mustExist('expansion_shops', id, null, 'المحل');
    const row = await updateRow(null, 'expansion_shops', id, { is_active: false });
    return res.json({ ok: true, deactivated: true, shop: shopPayload(row, { admin: true }) });
  }));
  route('get', '/admin/shops/:id/products', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المحل');
    await mustExist('expansion_shops', id, null, 'المحل');
    const rows = await productsForShops([id], { activeOnly: false });
    return res.json({ products: rows.map(productPayload) });
  }));
  route('post', '/admin/shops/:id/products', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المحل');
    await mustExist('expansion_shops', id, null, 'المحل');
    const row = await insertRow(null, 'expansion_shop_products', {
      shop_id: id, ...parseProduct(req.body || {}),
    });
    return res.status(201).json({ product: productPayload(row) });
  }));
  route('patch', '/admin/products/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المنتج');
    const existing = await mustExist('expansion_shop_products', id, null, 'المنتج');
    const row = await updateRow(null, 'expansion_shop_products', id,
      parseProduct(req.body || {}, existing));
    return res.json({ product: productPayload(row) });
  }));
  route('delete', '/admin/products/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المنتج');
    await mustExist('expansion_shop_products', id, null, 'المنتج');
    const row = await updateRow(null, 'expansion_shop_products', id, { is_active: false });
    return res.json({ ok: true, deactivated: true, product: productPayload(row) });
  }));
  route('get', '/admin/payables', ...admin, h(async (req, res) => {
    const { limit, offset } = pagination(req);
    const status = req.query.status
      ? enumValue(req.query.status, ['pending', 'paid', 'cancelled'], { label: 'الحالة' }) : null;
    const rows = await many(
      `/*expansion:admin_payables*/ SELECT * FROM expansion_payables
       WHERE ($1::text IS NULL OR status = $1)
       ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset],
    );
    return res.json({
      payables: rows.map((row) => ({
        id: row.id, kind: row.kind, ref_id: row.ref_id, shop_id: row.shop_id,
        beneficiary_user_id: row.beneficiary_user_id,
        amount_cents: Number(row.amount_cents), amount_egp: egp(row.amount_cents),
        status: row.status, description: row.description || null,
        created_at: iso(row.created_at), updated_at: iso(row.updated_at),
      })),
      limit, offset,
    });
  }));
  route('patch', '/admin/payables/:id', ...admin, h(async (req, res) => {
    const id = reqId(req.params.id, 'المستحق');
    const status = enumValue((req.body || {}).status, ['pending', 'paid', 'cancelled'], {
      required: true, label: 'الحالة',
    });
    await mustExist('expansion_payables', id, null, 'المستحق');
    const row = await updateRow(null, 'expansion_payables', id, { status });
    return res.json({ payable: { id: row.id, status: row.status, amount_cents: Number(row.amount_cents) } });
  }));

  // ---------- Shop orders ----------
  async function shopsByIds(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return new Map();
    const rows = await many(
      `/*expansion:shops_by_ids*/ SELECT * FROM expansion_shops WHERE id = ANY($1::int[])`,
      [unique],
    );
    return new Map(rows.map((s) => [s.id, s]));
  }
  async function orderListPayload(orders, viewer) {
    const shops = await shopsByIds(orders.map((o) => o.shop_id));
    return orders.map((o) => shopOrderPayload(o, shops.get(o.shop_id), viewer));
  }
  route('post', '/shop-orders', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const body = req.body || {};
    const shopId = reqId(body.shop_id, 'المحل');
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 30) {
      bad('لازم أصناف الطلب (من 1 لـ 30 صنف)');
    }
    const wanted = new Map();
    for (const item of body.items) {
      const productId = reqId(item.product_id, 'المنتج');
      const qty = intValue(item.qty ?? item.quantity ?? 1, { min: 1, max: 50, label: 'الكمية' });
      wanted.set(productId, (wanted.get(productId) || 0) + qty);
      if (wanted.get(productId) > 50) bad('كمية الصنف الواحد الحد الأقصى 50');
    }
    const paymentMethod = enumValue(body.payment_method, PAYMENT_METHODS, {
      fallback: 'cash', label: 'طريقة الدفع',
    });
    const coords = coordsPair(body, 'address_lat', 'address_lng', { label: 'إحداثيات العنوان' });
    const addressLabel = cleanText(body.address_label ?? body.address, { max: 220, label: 'العنوان' });
    const note = cleanText(body.note, { max: 300, label: 'ملحوظة' });
    const result = await tx(async (client) => {
      const shop = await mustExist('expansion_shops', shopId, client, 'المحل', { lock: true });
      if (shop.is_approved === false || shop.is_active === false) {
        fail(409, 'shop_unavailable', 'المحل ده مش متاح للطلب دلوقتي');
      }
      const products = await many(
        `/*expansion:products_by_ids*/ SELECT * FROM expansion_shop_products
         WHERE id = ANY($1::int[]) AND shop_id = $2 AND is_active = TRUE`,
        [[...wanted.keys()], shopId],
        client,
      );
      if (products.length !== wanted.size) {
        bad('فيه صنف مش موجود أو مش تابع للمحل ده أو مش متاح');
      }
      // الأسعار من قاعدة البيانات حتمًا — العميل لا يحدد أي مبلغ.
      const items = products.map((p) => ({
        product_id: p.id, name: p.name, unit: p.unit || null,
        price_cents: Number(p.price_cents), qty: wanted.get(p.id),
        line_total_cents: Number(p.price_cents) * wanted.get(p.id),
      })).sort((a, b) => a.product_id - b.product_id);
      const quote = expansionQuote({
        kind: 'shop', items,
        delivery_fee_cents: Number(shop.delivery_fee_cents || 0),
        commission_percent: pct(),
      });
      if (quote.items_total_cents < Number(shop.min_order_cents || 0)) {
        bad(`الحد الأدنى لطلب المحل ده ${egp(shop.min_order_cents)} جنيه`);
      }
      const order = await insertRow(client, 'expansion_shop_orders', {
        customer_id: req.user.id, shop_id: shopId, status: 'pending_shop',
        items: JSON.stringify(items),
        items_total_cents: quote.items_total_cents,
        delivery_fee_cents: quote.delivery_fee_cents,
        total_cents: quote.total_cents,
        commission_cents: quote.commission_cents,
        driver_earning_cents: quote.driver_earning_cents,
        shop_amount_cents: quote.shop_amount_cents,
        payment_method: paymentMethod,
        payment_status: paymentMethod === 'wallet' ? 'unpaid' : 'cash_due',
        wallet_held_cents: 0,
        address_label: addressLabel, address_lat: coords.lat, address_lng: coords.lng,
        note,
      });
      return { order, shop };
    });
    if (result.shop.owner_user_id) {
      await safeNotify(result.shop.owner_user_id, {
        type: 'shop_order_new',
        message: `طلب جديد في ${result.shop.name} بقيمة ${egp(result.order.total_cents)} جنيه`,
        dedupeKey: `expansion:shop-order:${result.order.id}:new`,
        extra: { shop_order_id: result.order.id, shop_id: shopId },
      });
    }
    return res.status(201).json({
      shop_order: shopOrderPayload(result.order, result.shop, req.user),
    });
  }));
  route('get', '/shop-orders/mine', ...auth, h(async (req, res) => {
    const rows = await many(
      `/*expansion:shop_orders_mine*/ SELECT * FROM expansion_shop_orders
       WHERE customer_id = $1 ORDER BY id DESC LIMIT 100`,
      [req.user.id],
    );
    return res.json({ shop_orders: await orderListPayload(rows, req.user) });
  }));
  route('get', '/shop-orders/incoming', ...auth, h(async (req, res) => {
    const isAdmin = req.user.role === 'admin';
    const rows = await many(
      `/*expansion:shop_orders_incoming*/ SELECT o.* FROM expansion_shop_orders o
       JOIN expansion_shops s ON s.id = o.shop_id
       WHERE ($2::boolean = TRUE OR s.owner_user_id = $1)
       ORDER BY o.id DESC LIMIT 100`,
      [req.user.id, isAdmin],
    );
    return res.json({ shop_orders: await orderListPayload(rows, req.user) });
  }));
  route('get', '/shop-orders/available', ...auth, h(async (req, res) => {
    await requireDriver(req.user.id, null);
    const rows = await many(
      `/*expansion:shop_orders_available*/ SELECT * FROM expansion_shop_orders
       WHERE status = 'driver_requested' AND customer_id <> $1
       ORDER BY id DESC LIMIT 50`,
      [req.user.id],
    );
    // عرض محدود للسواق قبل القبول: لا اسم/موبايل عميل ولا إحداثيات دقيقة.
    return res.json({ shop_orders: await orderListPayload(rows, null) });
  }));
  route('get', '/shop-orders/:id', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'الطلب');
    const order = await mustExist('expansion_shop_orders', id, null, 'الطلب');
    const shop = await selectById('expansion_shops', order.shop_id, null);
    const isParty = Number(order.customer_id) === Number(req.user.id)
      || Number(order.driver_id) === Number(req.user.id)
      || (shop && Number(shop.owner_user_id) === Number(req.user.id))
      || req.user.role === 'admin';
    if (!isParty && order.status !== 'driver_requested') {
      fail(403, 'forbidden', 'الطلب ده مش بتاعك');
    }
    return res.json({
      shop_order: shopOrderPayload(order, shop, isParty ? req.user : null),
    });
  }));

  // انتقالات الطلب: قفل صف الطلب أولًا، فحص الحالة والملكية، ثم الفلوس.
  async function shopOrderTransition(req, action) {
    const id = reqId(req.params.id, 'الطلب');
    const reason = cleanText((req.body || {}).reason, { max: 300, label: 'السبب' });
    const notifications = [];
    const result = await tx(async (client) => {
      const order = await mustExist('expansion_shop_orders', id, client, 'الطلب', { lock: true });
      const shop = await mustExist('expansion_shops', order.shop_id, client, 'المحل');
      const me = req.user.id;
      const isAdmin = req.user.role === 'admin';
      const isCustomer = Number(order.customer_id) === Number(me);
      const isShopActor = isAdmin
        || (shop.owner_user_id != null && Number(shop.owner_user_id) === Number(me));
      const isAssignedDriver = order.driver_id != null && Number(order.driver_id) === Number(me);
      const expect = (statuses) => {
        if (!statuses.includes(order.status)) {
          fail(409, 'invalid_status', `الطلب في حالة «${order.status}» والخطوة دي مش متاحة دلوقتي`);
        }
      };
      const refundHeld = async () => {
        if (order.payment_method === 'wallet' && Number(order.wallet_held_cents) > 0
          && order.payment_status === 'held') {
          await creditWallet(client, order.customer_id, Number(order.wallet_held_cents),
            'shop_credit', `رد مبلغ طلب محل رقم ${id} بعد الإلغاء`);
          return 'refunded';
        }
        return order.payment_status;
      };
      let patch = null;
      if (action === 'shop-accept') {
        if (!isShopActor) fail(403, 'forbidden', 'قبول الطلب لصاحب المحل أو الإدارة بس');
        expect(['pending_shop']);
        patch = { status: 'accepted_shop' };
        if (order.payment_method === 'wallet') {
          // الخصم عند قبول المحل — مرة واحدة، وبفشل الرصيد يفضل الطلب معلقًا.
          await debitWallet(client, order.customer_id, Number(order.total_cents),
            'shop_debit', `دفع طلب محل رقم ${id} (${shop.name})`);
          patch.payment_status = 'held';
          patch.wallet_held_cents = Number(order.total_cents);
        }
        notifications.push([order.customer_id, 'shop_order_accepted',
          `المحل قبل طلبك رقم ${id} وبيجهزه`]);
      } else if (action === 'shop-reject') {
        if (!isShopActor) fail(403, 'forbidden', 'رفض الطلب لصاحب المحل أو الإدارة بس');
        expect(['pending_shop', 'accepted_shop']);
        patch = {
          status: 'cancelled', cancelled_by: me,
          cancel_reason: reason || 'shop_rejected',
          payment_status: await refundHeld(), wallet_held_cents: 0,
        };
        notifications.push([order.customer_id, 'shop_order_rejected',
          `المحل رفض طلبك رقم ${id}${patch.payment_status === 'refunded' ? ' والمبلغ رجع محفظتك' : ''}`]);
      } else if (action === 'request-driver') {
        if (!isShopActor) fail(403, 'forbidden', 'طلب السواق لصاحب المحل أو الإدارة بس');
        expect(['accepted_shop']);
        patch = { status: 'driver_requested' };
      } else if (action === 'driver-accept') {
        await requireDriver(me, client);
        if (isCustomer) fail(403, 'forbidden', 'مش هينفع توصّل طلبك بنفسك');
        if (shop.owner_user_id != null && Number(shop.owner_user_id) === Number(me)) {
          fail(403, 'forbidden', 'مش هينفع توصّل طلب محلك بنفسك');
        }
        expect(['driver_requested']);
        patch = { status: 'accepted_driver', driver_id: me };
        notifications.push([order.customer_id, 'shop_order_driver',
          `سواق قبل توصيل طلبك رقم ${id}`]);
        if (shop.owner_user_id) {
          notifications.push([shop.owner_user_id, 'shop_order_driver',
            `سواق قبل توصيل الطلب رقم ${id}`]);
        }
      } else if (action === 'driver-withdraw') {
        if (!isAssignedDriver) fail(403, 'forbidden', 'الطلب ده مش معاك');
        expect(['accepted_driver']);
        patch = { status: 'driver_requested', driver_id: null };
      } else if (action === 'picked-up') {
        if (!isAssignedDriver) fail(403, 'forbidden', 'الطلب ده مش معاك');
        expect(['accepted_driver']);
        patch = { status: 'picked_up' };
        notifications.push([order.customer_id, 'shop_order_picked_up',
          `طلبك رقم ${id} خرج للتوصيل`]);
      } else if (action === 'delivered') {
        if (!isAssignedDriver && !isAdmin) fail(403, 'forbidden', 'تأكيد التسليم للسواق المسند أو الإدارة');
        expect(['picked_up']);
        if (!order.driver_id) fail(409, 'invalid_status', 'مفيش سواق مسند للطلب');
        patch = {
          status: 'delivered', settled_at: new Date(), wallet_held_cents: 0,
          payment_status: order.payment_method === 'wallet' ? 'settled' : 'cash_collected',
        };
        if (order.payment_method === 'wallet') {
          if (order.payment_status !== 'held') {
            fail(409, 'invalid_status', 'مبلغ الطلب مش محجوز، التسوية مش هتتم مرتين');
          }
          // العميل اتخصم عند قبول المحل؛ هنا التوزيع بس، من غير خصم تاني.
          await creditMany(client, [
            {
              userId: order.driver_id, cents: Number(order.driver_earning_cents),
              type: 'shop_credit', description: `رسوم توصيل طلب محل رقم ${id} بعد العمولة`,
            },
            {
              userId: shop.owner_user_id, cents: Number(order.shop_amount_cents),
              type: 'shop_credit', description: `قيمة منتجات طلب محل رقم ${id} (${shop.name})`,
            },
          ]);
          if (!shop.owner_user_id && Number(order.shop_amount_cents) > 0) {
            await insertRow(client, 'expansion_payables', {
              kind: 'shop_order', ref_id: id, shop_id: shop.id,
              beneficiary_user_id: null,
              amount_cents: Number(order.shop_amount_cents),
              status: 'pending',
              description: `قيمة منتجات طلب ${id} لمحل بلا صاحب مسجل (${shop.name})`,
            });
          }
        } else if (Number(order.shop_amount_cents) > 0) {
          // كاش: لا حركة محفظة، بس قيمة المنتجات مستحق مسجل على التسوية اليدوية.
          await insertRow(client, 'expansion_payables', {
            kind: 'shop_order_cash', ref_id: id, shop_id: shop.id,
            beneficiary_user_id: shop.owner_user_id || null,
            amount_cents: Number(order.shop_amount_cents),
            status: 'pending',
            description: `قيمة منتجات طلب كاش رقم ${id} (${shop.name})`,
          });
        }
        notifications.push([order.customer_id, 'shop_order_delivered',
          `طلبك رقم ${id} اتسلم، بالهنا والشفا`]);
      } else if (action === 'cancel') {
        if (!isCustomer && !isShopActor && !isAdmin) {
          fail(403, 'forbidden', 'إلغاء الطلب للعميل أو المحل أو الإدارة بس');
        }
        expect(['pending_shop', 'accepted_shop', 'driver_requested', 'accepted_driver']);
        patch = {
          status: 'cancelled', cancelled_by: me, cancel_reason: reason || 'cancelled',
          payment_status: await refundHeld(), wallet_held_cents: 0,
        };
        const other = isCustomer ? shop.owner_user_id : order.customer_id;
        if (other) {
          notifications.push([other, 'shop_order_cancelled', `طلب المحل رقم ${id} اتلغى`]);
        }
        if (order.driver_id && Number(order.driver_id) !== Number(me)) {
          notifications.push([order.driver_id, 'shop_order_cancelled',
            `طلب المحل رقم ${id} اتلغى`]);
        }
      } else {
        fail(400, 'validation_error', 'خطوة مش معروفة');
      }
      const updated = await updateRow(client, 'expansion_shop_orders', id, patch);
      return { order: updated, shop };
    });
    for (const [userId, type, message] of notifications) {
      // eslint-disable-next-line no-await-in-loop
      await safeNotify(userId, {
        type, message,
        dedupeKey: `expansion:shop-order:${id}:${action}:${result.order.status}:user:${userId}`,
        extra: { shop_order_id: id, status: result.order.status },
      });
    }
    if (action === 'request-driver' && notifier
      && typeof notifier.notifyDrivers === 'function') {
      try {
        await notifier.notifyDrivers({
          type: 'shop_order_available',
          message: `طلب توصيل محل متاح: ${result.shop.name} — رسوم ${egp(result.order.delivery_fee_cents)} جنيه`,
          dedupeKeyFor: (driverId) => `expansion:shop-order:${id}:available:driver:${driverId}`,
          extra: { shop_order_id: id },
        });
      } catch { /* اختياري */ }
    }
    return result;
  }
  for (const action of ['shop-accept', 'shop-reject', 'request-driver', 'driver-accept',
    'driver-withdraw', 'picked-up', 'delivered', 'cancel']) {
    route('post', `/shop-orders/:id/${action}`, ...auth, h(async (req, res) => {
      const result = await shopOrderTransition(req, action);
      return res.json({
        shop_order: shopOrderPayload(result.order, result.shop, req.user),
      });
    }));
  }

  // ---------- Recurring templates ----------
  function parseRecurring(body, existing = {}) {
    const merged = { ...existing, ...body };
    const pickup = coordsPair(merged, 'pickup_lat', 'pickup_lng', {
      required: true, label: 'إحداثيات نقطة الركوب',
    });
    const dest = coordsPair(merged, 'dest_lat', 'dest_lng', {
      required: true, label: 'إحداثيات الوجهة',
    });
    let weekdays = jsonOut(merged.weekdays, null);
    if (!Array.isArray(weekdays) || weekdays.length === 0) {
      bad('لازم تختار يوم واحد على الأقل من أيام الأسبوع');
    }
    weekdays = [...new Set(weekdays.map((d) => intValue(d, {
      min: 0, max: 6, required: true, label: 'يوم الأسبوع (0=الأحد)',
    })))].sort((a, b) => a - b);
    const timeLocal = cleanText(merged.time_local ?? merged.time, {
      max: 5, required: true, label: 'الوقت',
    });
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(timeLocal)) {
      bad('الوقت لازم بصيغة HH:MM (مثال 07:30)');
    }
    const timezone = cleanText(merged.timezone, { max: 60, label: 'المنطقة الزمنية' })
      || 'Africa/Cairo';
    try {
      Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch { bad('المنطقة الزمنية مش صحيحة'); }
    let estimate = centsValue(merged.price_estimate_cents, { min: 1500, label: 'السعر التقديري' });
    if (!estimate) {
      const km = haversineKm(pickup, dest);
      estimate = fareForKm(km) * 100;
    }
    return {
      kind: enumValue(merged.kind, RECURRING_KINDS, { required: true, label: 'نوع الرحلة المتكررة' }),
      title: cleanText(merged.title, { max: 120, label: 'العنوان' }),
      pickup_label: cleanText(merged.pickup_label, { max: 220, required: true, label: 'نقطة الركوب' }),
      pickup_lat: pickup.lat, pickup_lng: pickup.lng,
      dest_label: cleanText(merged.dest_label, { max: 220, required: true, label: 'الوجهة' }),
      dest_lat: dest.lat, dest_lng: dest.lng,
      weekdays: JSON.stringify(weekdays),
      time_local: timeLocal,
      timezone,
      price_estimate_cents: estimate,
      payment_method: enumValue(merged.payment_method, PAYMENT_METHODS, {
        fallback: 'cash', label: 'طريقة الدفع',
      }),
      is_active: boolValue(merged.is_active, true),
    };
  }
  async function ownRecurring(req, client, { lock = false } = {}) {
    const id = reqId(req.params.id, 'القالب');
    const row = await mustExist('expansion_recurring_templates', id, client, 'القالب', { lock });
    if (Number(row.user_id) !== Number(req.user.id)) {
      fail(403, 'forbidden', 'القالب ده مش بتاعك');
    }
    return row;
  }
  route('get', '/recurring', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const rows = await many(
      `/*expansion:recurring_mine*/ SELECT * FROM expansion_recurring_templates
       WHERE user_id = $1 ORDER BY id DESC LIMIT 100`,
      [req.user.id],
    );
    return res.json({ recurring: rows.map(recurringPayload) });
  }));
  route('post', '/recurring', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const data = parseRecurring(req.body || {});
    const row = await insertRow(null, 'expansion_recurring_templates', {
      user_id: req.user.id, ...data,
    });
    return res.status(201).json({ recurring: recurringPayload(row) });
  }));
  route('patch', '/recurring/:id', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const existing = await ownRecurring(req, null);
    const row = await updateRow(null, 'expansion_recurring_templates', existing.id,
      parseRecurring(req.body || {}, existing));
    return res.json({ recurring: recurringPayload(row) });
  }));
  route('delete', '/recurring/:id', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const existing = await ownRecurring(req, null);
    const row = await updateRow(null, 'expansion_recurring_templates', existing.id,
      { is_active: false });
    return res.json({ ok: true, deactivated: true, recurring: recurringPayload(row) });
  }));
  route('post', '/recurring/:id/materialize', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const body = req.body || {};
    const result = await tx(async (client) => {
      // قفل القالب يسرّع أي materialize متزامن لنفس القالب، وقيد التفرد
      // على (template_id, scheduled_for) هو خط الدفاع الأخير ضد الازدواج.
      const template = await ownRecurring(req, client, { lock: true });
      if (template.is_active === false) fail(409, 'inactive', 'القالب ده متوقف');
      let scheduledFor;
      if (body.scheduled_for) {
        scheduledFor = dateValue(body.scheduled_for, { required: true, label: 'موعد الرحلة' });
        if (scheduledFor.getTime() < Date.now() + 10 * 60 * 1000) {
          bad('موعد الرحلة لازم يكون بعد 10 دقائق على الأقل');
        }
        if (scheduledFor.getTime() > Date.now() + 30 * 24 * 3600 * 1000) {
          bad('الحجز المجدول متاح لحد 30 يوم قدام بس');
        }
      } else {
        scheduledFor = nextOccurrence({
          weekdays: jsonOut(template.weekdays, []),
          timeLocal: template.time_local,
          timeZone: template.timezone || 'Africa/Cairo',
        });
        if (!scheduledFor) fail(409, 'no_occurrence', 'مش لاقي موعد جاي للقالب ده');
      }
      const existingOccurrence = await one(
        `/*expansion:recurring_occurrence_existing*/
         SELECT * FROM expansion_recurring_occurrences
         WHERE template_id = $1 AND scheduled_for = $2 LIMIT 1`,
        [template.id, scheduledFor],
        client,
      );
      if (existingOccurrence) {
        return { template, occurrence: existingOccurrence, ride: null, duplicate: true };
      }
      const pickup = { lat: Number(template.pickup_lat), lng: Number(template.pickup_lng) };
      const dest = { lat: Number(template.dest_lat), lng: Number(template.dest_lng) };
      const distanceKm = haversineKm(pickup, dest);
      // rides.price بالجنيه الصحيح في المشروع الحالي، وscheduled_for موجود
      // في db.js — فبننشئ رحلة مجدولة حقيقية بنفس أعمدة إنشاء الرحلات.
      const priceEgp = Math.max(15, Math.round(Number(template.price_estimate_cents) / 100));
      const occurrence = await insertRow(client, 'expansion_recurring_occurrences', {
        template_id: template.id, user_id: req.user.id,
        scheduled_for: scheduledFor, ride_id: null, status: 'created',
      });
      const ride = await insertRow(client, 'rides', {
        rider_id: req.user.id,
        pickup_lat: pickup.lat, pickup_lng: pickup.lng,
        dest_lat: dest.lat, dest_lng: dest.lng,
        distance_km: Number(distanceKm.toFixed(3)),
        price: priceEgp,
        suggested_price: priceEgp,
        rider_fare: priceEgp,
        pickup_label: template.pickup_label,
        dest_label: template.dest_label,
        payment_method: template.payment_method,
        scheduled_for: scheduledFor,
        status: 'requested',
      });
      const linked = await updateRow(client, 'expansion_recurring_occurrences',
        occurrence.id, { ride_id: ride.id });
      return { template, occurrence: linked, ride, duplicate: false };
    });
    if (!result.duplicate) {
      await safeNotify(req.user.id, {
        type: 'recurring_ride_scheduled',
        message: `رحلتك المتكررة اتجدولت: ${result.template.pickup_label} ← ${result.template.dest_label}`,
        rideId: result.ride.id,
        dedupeKey: `expansion:recurring:${result.template.id}:${iso(result.occurrence.scheduled_for)}`,
        extra: {
          recurring_id: result.template.id,
          scheduled_for: iso(result.occurrence.scheduled_for),
        },
      });
    }
    return res.status(result.duplicate ? 200 : 201).json({
      duplicate: result.duplicate,
      recurring: recurringPayload(result.template),
      occurrence: {
        id: result.occurrence.id,
        scheduled_for: iso(result.occurrence.scheduled_for),
        ride_id: result.occurrence.ride_id ?? (result.ride ? result.ride.id : null),
        status: result.occurrence.status,
      },
      ride: result.ride ? {
        id: result.ride.id, status: result.ride.status,
        price: Number(result.ride.price),
        scheduled_for: iso(result.ride.scheduled_for),
        pickup_label: result.ride.pickup_label, dest_label: result.ride.dest_label,
        payment_method: result.ride.payment_method,
      } : null,
    });
  }));

  // ---------- Rentals ----------
  route('post', '/rentals', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const body = req.body || {};
    const startsAt = dateValue(body.starts_at ?? body.start, { required: true, label: 'بداية التأجير' });
    let endsAt = dateValue(body.ends_at ?? body.end, { label: 'نهاية التأجير' });
    if (!endsAt) {
      const hours = body.hours != null ? Number(body.hours)
        : body.days != null ? Number(body.days) * 24 : null;
      if (!hours || !Number.isFinite(hours) || hours <= 0 || hours > 24 * 30) {
        bad('لازم ends_at أو hours/days (لحد 30 يوم)');
      }
      endsAt = new Date(startsAt.getTime() + hours * 3600 * 1000);
    }
    checkDateRange(startsAt, endsAt);
    const durationHours = (endsAt - startsAt) / 3600000;
    if (durationHours > 24 * 30) bad('مدة التأجير الحد الأقصى 30 يوم');
    if (startsAt.getTime() < Date.now() - 3600 * 1000) {
      bad('بداية التأجير لازم تكون في المستقبل');
    }
    if (startsAt.getTime() > Date.now() + 90 * 24 * 3600 * 1000) {
      bad('بداية التأجير متاحة لحد 90 يوم قدام بس');
    }
    const row = await insertRow(null, 'expansion_rentals', {
      renter_id: req.user.id,
      city: cleanText(body.city, { max: 60, required: true, label: 'المدينة' }),
      pickup_label: cleanText(body.pickup_label, { max: 220, label: 'مكان الاستلام' }),
      starts_at: startsAt, ends_at: endsAt,
      duration_hours: Number(durationHours.toFixed(2)),
      offer_cents: centsValue(body.offer_cents, { min: 1, required: true, label: 'عرضك بالقرش' }),
      payment_method: enumValue(body.payment_method, PAYMENT_METHODS, {
        fallback: 'cash', label: 'طريقة الدفع',
      }),
      payment_status: 'unpaid',
      status: 'open',
      notes: cleanText(body.notes, { max: 500, label: 'ملحوظات' }),
    });
    return res.status(201).json({ rental: rentalPayload(row, req.user) });
  }));
  route('get', '/rentals', ...auth, h(async (req, res) => {
    const { limit, offset } = pagination(req);
    const city = cleanText(req.query.city, { max: 60, label: 'المدينة' });
    const rows = await many(
      `/*expansion:rentals_open*/ SELECT * FROM expansion_rentals
       WHERE status = 'open' AND renter_id <> $1
         AND ($2::text IS NULL OR lower(city) = lower($2))
       ORDER BY starts_at ASC, id DESC LIMIT $3 OFFSET $4`,
      [req.user.id, city, limit, offset],
    );
    // قائمة التصفح من غير ملحوظات ولا بيانات صاحب الطلب.
    return res.json({ rentals: rows.map((r) => rentalPayload(r, null)), limit, offset });
  }));
  route('get', '/rentals/mine', ...auth, h(async (req, res) => {
    const rows = await many(
      `/*expansion:rentals_mine*/ SELECT * FROM expansion_rentals
       WHERE renter_id = $1 OR driver_id = $1 ORDER BY id DESC LIMIT 100`,
      [req.user.id],
    );
    const rentals = [];
    for (const row of rows) {
      const offers = Number(row.renter_id) === Number(req.user.id)
        ? await rentalOffers(row.id, req.user) : null;
      rentals.push(rentalPayload(row, req.user, { offers }));
    }
    return res.json({ rentals });
  }));
  async function rentalOffers(rentalId, viewer) {
    const rows = await many(
      `/*expansion:rental_offers_list*/
       SELECT o.*,
              split_part(trim(u.full_name), ' ', 1) AS driver_first_name,
              CASE WHEN position(' ' in trim(u.full_name)) > 0
                   THEN substr(split_part(trim(u.full_name), ' ', 2), 1, 1)
                   ELSE NULL END AS driver_last_initial
       FROM expansion_rental_offers o
       JOIN users u ON u.id = o.driver_id
       WHERE o.rental_id = $1
       ORDER BY o.price_cents ASC, o.id ASC`,
      [rentalId],
    );
    return rows.map((row) => rentalOfferPayload(row, viewer));
  }
  route('get', '/rentals/:id', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const rental = await mustExist('expansion_rentals', id, null, 'طلب التأجير');
    const isParty = Number(rental.renter_id) === Number(req.user.id)
      || Number(rental.driver_id) === Number(req.user.id)
      || req.user.role === 'admin';
    if (!isParty && rental.status !== 'open') fail(403, 'forbidden', 'طلب التأجير ده مش بتاعك');
    const offers = isParty ? await rentalOffers(id, req.user) : null;
    return res.json({
      rental: rentalPayload(rental, isParty ? req.user : null, { offers }),
    });
  }));
  route('get', '/rentals/:id/offers', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const rental = await mustExist('expansion_rentals', id, null, 'طلب التأجير');
    const isOwner = Number(rental.renter_id) === Number(req.user.id);
    if (!isOwner && req.user.role !== 'admin') {
      // السواق يشوف عرضه هو بس.
      const offers = (await rentalOffers(id, req.user)).filter((o) => o.is_mine);
      return res.json({ offers });
    }
    return res.json({ offers: await rentalOffers(id, req.user) });
  }));
  route('post', '/rentals/:id/offers', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const body = req.body || {};
    const price = centsValue(body.price_cents ?? body.offer_cents, {
      min: 1, required: true, label: 'سعر العرض بالقرش',
    });
    const message = cleanText(body.message, { max: 300, label: 'رسالة العرض' });
    const result = await tx(async (client) => {
      const driverUser = await requireDriver(req.user.id, client);
      const unconfirmed = driverConfirmationError(driverUser);
      if (unconfirmed) fail(403, 'driver_unconfirmed', unconfirmed);
      const rental = await mustExist('expansion_rentals', id, client, 'طلب التأجير', { lock: true });
      if (Number(rental.renter_id) === Number(req.user.id)) {
        fail(403, 'forbidden', 'مش هينفع تعرض على طلب التأجير بتاعك');
      }
      if (rental.status !== 'open') fail(409, 'invalid_status', 'طلب التأجير ده مش مفتوح للعروض');
      const existing = await one(
        `/*expansion:rental_offer_existing*/ SELECT * FROM expansion_rental_offers
         WHERE rental_id = $1 AND driver_id = $2 LIMIT 1`,
        [id, req.user.id],
        client,
      );
      if (existing) {
        if (existing.status !== 'pending' && existing.status !== 'withdrawn') {
          fail(409, 'invalid_status', 'عرضك على الطلب ده اتحسم خلاص');
        }
        const updated = await updateRow(client, 'expansion_rental_offers', existing.id, {
          price_cents: price, message, status: 'pending',
        });
        return { rental, offer: updated, created: false };
      }
      const offer = await insertRow(client, 'expansion_rental_offers', {
        rental_id: id, driver_id: req.user.id, price_cents: price, message,
        status: 'pending',
      });
      return { rental, offer, created: true };
    });
    await safeNotify(result.rental.renter_id, {
      type: 'rental_offer',
      message: `وصلك عرض تأجير جديد بقيمة ${egp(price)} جنيه`,
      dedupeKey: `expansion:rental:${id}:offer:${result.offer.id}:${price}`,
      extra: { rental_id: id, offer_id: result.offer.id },
    });
    return res.status(result.created ? 201 : 200).json({
      offer: rentalOfferPayload(result.offer, req.user),
    });
  }));
  route('post', '/rentals/:id/offers/:offerId/withdraw', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const offerId = reqId(req.params.offerId, 'العرض');
    const offer = await tx(async (client) => {
      const rental = await mustExist('expansion_rentals', id, client, 'طلب التأجير', { lock: true });
      const existing = await mustExist('expansion_rental_offers', offerId, client, 'العرض', { lock: true });
      if (Number(existing.rental_id) !== id) fail(404, 'not_found', 'العرض مش تابع للطلب ده');
      if (Number(existing.driver_id) !== Number(req.user.id)) {
        fail(403, 'forbidden', 'العرض ده مش بتاعك');
      }
      if (rental.status !== 'open' || existing.status !== 'pending') {
        fail(409, 'invalid_status', 'العرض ده مش هينفع يتسحب دلوقتي');
      }
      return updateRow(client, 'expansion_rental_offers', offerId, { status: 'withdrawn' });
    });
    return res.json({ offer: rentalOfferPayload(offer, req.user) });
  }));
  route('post', '/rentals/:id/offers/:offerId/accept', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const offerId = reqId(req.params.offerId, 'العرض');
    const result = await tx(async (client) => {
      const rental = await mustExist('expansion_rentals', id, client, 'طلب التأجير', { lock: true });
      if (Number(rental.renter_id) !== Number(req.user.id)) {
        fail(403, 'forbidden', 'قبول العرض لصاحب طلب التأجير بس');
      }
      if (rental.status !== 'open') fail(409, 'invalid_status', 'طلب التأجير ده اتحسم خلاص');
      const offer = await mustExist('expansion_rental_offers', offerId, client, 'العرض', { lock: true });
      if (Number(offer.rental_id) !== id) fail(404, 'not_found', 'العرض مش تابع للطلب ده');
      if (offer.status !== 'pending') fail(409, 'invalid_status', 'العرض ده مش متاح للقبول');
      const driver = await loadUser(offer.driver_id, client);
      if (!isDriverUser(driver)) fail(409, 'driver_unavailable', 'السواق ده مش متاح دلوقتي');
      const unconfirmed = driverConfirmationError(driver, { who: 'driver' });
      if (unconfirmed) fail(403, 'driver_unconfirmed', unconfirmed);
      const quote = expansionQuote({
        kind: 'rental', agreed_cents: Number(offer.price_cents),
        hours: Number(rental.duration_hours), commission_percent: pct(),
      });
      const patch = {
        status: 'accepted', driver_id: offer.driver_id, accepted_offer_id: offer.id,
        agreed_cents: quote.total_cents,
        commission_cents: quote.commission_cents,
        driver_earning_cents: quote.driver_earning_cents,
      };
      if (rental.payment_method === 'wallet') {
        // الخصم عند قبول العرض — بفشل الرصيد يفضل الطلب مفتوحًا.
        await debitWallet(client, rental.renter_id, quote.total_cents,
          'rental_debit', `حجز تأجير عربية بسواق رقم ${id} في ${rental.city}`);
        patch.payment_status = 'held';
        patch.wallet_held_cents = quote.total_cents;
      } else {
        patch.payment_status = 'cash_due';
      }
      await updateRow(client, 'expansion_rental_offers', offer.id, { status: 'accepted' });
      await query(
        `/*expansion:rental_offers_reject_others*/ UPDATE expansion_rental_offers
         SET status = 'rejected', updated_at = NOW()
         WHERE rental_id = $1 AND id <> $2 AND status = 'pending'`,
        [id, offer.id],
        client,
      );
      const updated = await updateRow(client, 'expansion_rentals', id, patch);
      return { rental: updated, offer };
    });
    await safeNotify(result.offer.driver_id, {
      type: 'rental_offer_accepted',
      message: `عرض التأجير بتاعك اتقبل في ${result.rental.city} بقيمة ${egp(result.rental.agreed_cents)} جنيه`,
      dedupeKey: `expansion:rental:${id}:accepted:driver:${result.offer.driver_id}`,
      extra: { rental_id: id },
    });
    return res.json({ rental: rentalPayload(result.rental, req.user) });
  }));
  route('post', '/rentals/:id/cancel', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const reason = cleanText((req.body || {}).reason, { max: 300, label: 'السبب' });
    const result = await tx(async (client) => {
      const rental = await mustExist('expansion_rentals', id, client, 'طلب التأجير', { lock: true });
      const isOwner = Number(rental.renter_id) === Number(req.user.id);
      const isDriver = rental.driver_id != null
        && Number(rental.driver_id) === Number(req.user.id);
      if (!isOwner && !isDriver && req.user.role !== 'admin') {
        fail(403, 'forbidden', 'إلغاء التأجير لصاحب الطلب أو السواق المسند بس');
      }
      if (!['open', 'accepted'].includes(rental.status)) {
        fail(409, 'invalid_status', 'طلب التأجير ده مش هينفع يتلغي دلوقتي');
      }
      if (rental.status === 'accepted'
        && new Date(rental.starts_at).getTime() <= Date.now()
        && req.user.role !== 'admin') {
        fail(409, 'already_started', 'التأجير بدأ خلاص، الإلغاء قبل البدء بس — تواصل مع الدعم');
      }
      let paymentStatus = rental.payment_status;
      if (rental.payment_method === 'wallet' && rental.payment_status === 'held'
        && Number(rental.wallet_held_cents) > 0) {
        await creditWallet(client, rental.renter_id, Number(rental.wallet_held_cents),
          'rental_credit', `رد مبلغ تأجير رقم ${id} بعد الإلغاء قبل البدء`);
        paymentStatus = 'refunded';
      }
      const updated = await updateRow(client, 'expansion_rentals', id, {
        status: 'cancelled', cancelled_by: req.user.id,
        cancel_reason: reason || 'cancelled',
        payment_status: paymentStatus, wallet_held_cents: 0,
      });
      return { rental: updated, other: isOwner ? rental.driver_id : rental.renter_id };
    });
    if (result.other) {
      await safeNotify(result.other, {
        type: 'rental_cancelled',
        message: `طلب التأجير رقم ${id} اتلغى قبل البدء`,
        dedupeKey: `expansion:rental:${id}:cancelled:user:${result.other}`,
        extra: { rental_id: id },
      });
    }
    return res.json({ rental: rentalPayload(result.rental, req.user) });
  }));
  route('post', '/rentals/:id/complete', ...auth, h(async (req, res) => {
    const id = reqId(req.params.id, 'طلب التأجير');
    const result = await tx(async (client) => {
      const rental = await mustExist('expansion_rentals', id, client, 'طلب التأجير', { lock: true });
      const isOwner = Number(rental.renter_id) === Number(req.user.id);
      const isDriver = rental.driver_id != null
        && Number(rental.driver_id) === Number(req.user.id);
      if (!isOwner && !isDriver && req.user.role !== 'admin') {
        fail(403, 'forbidden', 'إكمال التأجير لصاحب الطلب أو السواق المسند بس');
      }
      if (rental.status !== 'accepted') {
        fail(409, 'invalid_status', 'التأجير ده مش في حالة تسمح بالإكمال (يمكن اتسوى قبل كده)');
      }
      if (isDriver && !isOwner && req.user.role !== 'admin'
        && new Date(rental.starts_at).getTime() > Date.now()) {
        fail(409, 'not_started', 'التأجير لسه مبدأش، الإكمال بعد البدء أو بتأكيد صاحب الطلب');
      }
      const patch = {
        status: 'completed', settled_at: new Date(), wallet_held_cents: 0,
        payment_status: rental.payment_method === 'wallet' ? 'settled' : 'cash_collected',
      };
      if (rental.payment_method === 'wallet') {
        if (rental.payment_status !== 'held') {
          fail(409, 'invalid_status', 'مبلغ التأجير مش محجوز، التسوية مش هتتم مرتين');
        }
        // صاحب الطلب اتخصم عند قبول العرض؛ هنا تحويل صافي السواق بس.
        await creditWallet(client, rental.driver_id, Number(rental.driver_earning_cents),
          'rental_credit', `صافي تأجير عربية بسواق رقم ${id} بعد العمولة`);
      }
      const updated = await updateRow(client, 'expansion_rentals', id, patch);
      return { rental: updated, other: isOwner ? rental.driver_id : rental.renter_id };
    });
    if (result.other) {
      await safeNotify(result.other, {
        type: 'rental_completed',
        message: `التأجير رقم ${id} اكتمل واتسوى`,
        dedupeKey: `expansion:rental:${id}:completed:user:${result.other}`,
        extra: { rental_id: id },
      });
    }
    return res.json({ rental: rentalPayload(result.rental, req.user) });
  }));

  // ---------- Quick suggestions (بيانات المستخدم نفسه بس) ----------
  route('get', '/quick-suggestions', ...auth, h(async (req, res) => {
    await requireRider(req.user.id, null);
    const userId = req.user.id;
    const [lastRide, savedPlaces, frequent] = await Promise.all([
      one(
        `/*expansion:quick_last_ride*/ SELECT id, pickup_label, pickup_lat, pickup_lng,
                dest_label, dest_lat, dest_lng, status, created_at
         FROM rides WHERE rider_id = $1 AND status <> 'cancelled'
         ORDER BY id DESC LIMIT 1`,
        [userId],
      ),
      many(
        `/*expansion:quick_saved_places*/ SELECT id, name, label, lat, lng, updated_at
         FROM saved_places WHERE user_id = $1 ORDER BY id DESC LIMIT 20`,
        [userId],
      ),
      many(
        `/*expansion:quick_frequent*/ SELECT dest_label,
                AVG(dest_lat) AS dest_lat, AVG(dest_lng) AS dest_lng,
                COUNT(*)::int AS trips_count, MAX(created_at) AS last_used_at
         FROM rides
         WHERE rider_id = $1 AND status = 'completed' AND dest_label IS NOT NULL
         GROUP BY dest_label
         ORDER BY trips_count DESC, last_used_at DESC
         LIMIT 5`,
        [userId],
      ),
    ]);
    const homeNames = ['home', 'البيت', 'المنزل', 'بيتي'];
    const workNames = ['work', 'الشغل', 'العمل', 'شغلي'];
    const findSaved = (names) => savedPlaces.find(
      (p) => names.includes(String(p.name || '').trim().toLowerCase()),
    ) || null;
    const savedPayload = (place) => (place ? {
      id: place.id, name: place.name, label: place.label,
      lat: Number(place.lat), lng: Number(place.lng),
    } : null);
    const home = savedPayload(findSaved(homeNames));
    const work = savedPayload(findSaved(workNames));
    const suggestions = [];
    if (home) suggestions.push({ kind: 'home', ...home });
    if (work) suggestions.push({ kind: 'work', ...work });
    if (lastRide) {
      suggestions.push({
        kind: 'last_ride', ride_id: lastRide.id,
        label: lastRide.dest_label || null,
        lat: Number(lastRide.dest_lat), lng: Number(lastRide.dest_lng),
        pickup_label: lastRide.pickup_label || null,
        pickup_lat: Number(lastRide.pickup_lat), pickup_lng: Number(lastRide.pickup_lng),
        status: lastRide.status, created_at: iso(lastRide.created_at),
      });
    }
    for (const row of frequent) {
      suggestions.push({
        kind: 'frequent', label: row.dest_label,
        lat: Number(row.dest_lat), lng: Number(row.dest_lng),
        trips_count: Number(row.trips_count || 0),
        last_used_at: iso(row.last_used_at),
      });
    }
    return res.json({
      home, work,
      last_ride: lastRide ? {
        ride_id: lastRide.id,
        pickup_label: lastRide.pickup_label || null,
        pickup_lat: Number(lastRide.pickup_lat), pickup_lng: Number(lastRide.pickup_lng),
        dest_label: lastRide.dest_label || null,
        dest_lat: Number(lastRide.dest_lat), dest_lng: Number(lastRide.dest_lng),
        status: lastRide.status, created_at: iso(lastRide.created_at),
      } : null,
      frequent_destinations: frequent.map((row) => ({
        label: row.dest_label,
        lat: Number(row.dest_lat), lng: Number(row.dest_lng),
        trips_count: Number(row.trips_count || 0),
        last_used_at: iso(row.last_used_at),
      })),
      suggestions,
    });
  }));

  return router;
}

module.exports = {
  ensureExpansionSchema,
  createExpansionRouter,
  expansionQuote,
  driverIncomeEstimate,
  ExpansionError,
};
