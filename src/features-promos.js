const express = require('express');
const { commissionSplit } = require('./ride-rules');

// ===== الكوبونات/العروض ولوحة أدمن موسعة =====
// المنسق يركّب الـrouter على /api، ويستدعي ensurePromosSchema({ query })
// بعد initDb() لأن الجداول الجديدة تشير إلى users/rides.
//
// دورة حياة الكوبون المقصودة:
//   1) preview قبل إنشاء الرحلة: حساب فقط، لا يستهلك أي استخدام.
//   2) reserve داخل Transaction إنشاء الرحلة وبعد INSERT rides مباشرة:
//      الحجز يُحسب ضمن حد الاستخدام الإجمالي وحد كل مستخدم حتى لا
//      تتجاوز طلبات متزامنة الحد، لكنه ليس استهلاكًا نهائيًا بعد.
//   3) reprice عند قبول السائق/قبول عرض سعر إذا تغير final_price،
//      حتى يعرف فحص رصيد المحفظة الخصم الصحيح قبل الإكمال.
//   4) release داخل Transaction إلغاء الرحلة: يحرر الحد لاستخدام لاحق.
//   5) redeem داخل Transaction إكمال الرحلة قبل حساب الصافي المستحق:
//      يتحول الحجز لاستهلاك نهائي مرة واحدة، ويُعاد حساب الخصم على
//      الأجرة النهائية من لقطة شروط الكوبون وقت الحجز. لا نعيد فحص
//      الانتهاء/الحد الأدنى/الحدود عند redeem؛ الحجز ثبّت الأهلية،
//      لكن الخصم لا يتجاوز الأجرة النهائية بعد خصم النقاط.
//
// عرض السائق الجديد: أول N رحلة مكتملة في عمر حساب السائق بلا عمولة،
// حيث N وإتاحة العرض من promo_settings ويضبطهما الأدمن. الاستهلاك عند
// إكمال الرحلة فقط، لا عند القبول؛ فالرحلة المقبولة ثم الملغاة لا تحرق
// رحلة مجانية. إذا فعّل الأدمن العرض بعد أن أكمل السائق بعض الرحلات،
// تُحسب تلك الرحلات ضمن أول N؛ ومن أكمل N أو أكثر قبل التفعيل لا يحصل
// على رحلات إضافية. هذا تعريف "أول N رحلات مكتملة"، وليس cohort تسجيل.
//
// كل المبالغ الداخلية بالقرش. خصم الكوبون، مثل خصم نقاط الولاء الحالي،
// خصم ممول من المنصة: العميل يدفع الأجرة النهائية ناقص النقاط والكوبون،
// بينما عمولة/صافي السائق يُحسبان من الأجرة النهائية الإجمالية ما لم
// ينطبق عرض بلا عمولة. لذلك لا نغيّر commissionSplit نفسه.

const DEFAULT_TIME_ZONE = 'Africa/Cairo';
const COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
const RIDE_STATUSES = ['requested', 'accepted', 'arrived', 'started', 'completed', 'cancelled'];
const MAX_MONEY_CENTS = 2_000_000_000;
const MAX_FREE_COMMISSION_RIDES = 1000;

class PromoError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'PromoError';
    this.status = status;
    this.code = code;
  }
}

function promoError(status, code, message) {
  return new PromoError(status, code, message);
}

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function egp(cents) {
  return Number((Number(cents || 0) / 100).toFixed(2));
}

// مبلغ بالجنيه (يقبل كسورًا حتى قرش واحد) -> قرش صحيح، أو null.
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

function cleanOptionalText(value, max) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return null;
  return text.length <= max ? text : undefined;
}

function normalizeCouponCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const code = String(value).trim().toUpperCase();
  return COUPON_CODE_RE.test(code) ? code : null;
}

function resolveNow(value) {
  const raw = typeof value === 'function' ? value() : value;
  if (raw === undefined || raw === null) return new Date();
  const date = raw instanceof Date ? new Date(raw.getTime()) : new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw promoError(400, 'invalid_now', 'وقت العملية مش صحيح');
  }
  return date;
}

function iso(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function validTimeZone(value) {
  const timeZone = value || DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
    return timeZone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

function zonedParts(date, timeZone, withTime = false) {
  const options = {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  };
  if (withTime) {
    Object.assign(options, {
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', options)
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour || 0,
    minute: parts.minute || 0,
    second: parts.second || 0,
  };
}

function timeZoneOffsetMs(date, timeZone) {
  const parts = zonedParts(date, timeZone, true);
  const asUtc = Date.UTC(
    parts.year, parts.month - 1, parts.day,
    parts.hour, parts.minute, parts.second,
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedDateTimeToUtc(parts, timeZone) {
  const guess = Date.UTC(
    parts.year, parts.month - 1, parts.day,
    parts.hour || 0, parts.minute || 0, parts.second || 0,
  );
  const firstOffset = timeZoneOffsetMs(new Date(guess), timeZone);
  const firstUtc = guess - firstOffset;
  const refinedOffset = timeZoneOffsetMs(new Date(firstUtc), timeZone);
  return new Date(guess - refinedOffset);
}

function addCalendarDays(parts, days) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

// حدود لوحة الأدمن: اليوم يوم تقويمي في Africa/Cairo، والأسبوع آخر
// 7 أيام تقويمية شاملة اليوم الحالي. النهايات exclusive.
function dashboardPeriodBounds(nowValue, timeZoneValue = DEFAULT_TIME_ZONE) {
  const now = resolveNow(nowValue);
  const timeZone = validTimeZone(timeZoneValue);
  const todayParts = zonedParts(now, timeZone);
  const todayStart = zonedDateTimeToUtc(todayParts, timeZone);
  const tomorrowStart = zonedDateTimeToUtc(addCalendarDays(todayParts, 1), timeZone);
  const weekStart = zonedDateTimeToUtc(addCalendarDays(todayParts, -6), timeZone);
  return { now, timeZone, todayStart, tomorrowStart, weekStart };
}

function parseDateInput(value, { timeZone = DEFAULT_TIME_ZONE, endOfDay = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : new Date(value.getTime());
  }
  if (typeof value === 'number') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const parts = {
      year: Number(dateOnly[1]), month: Number(dateOnly[2]), day: Number(dateOnly[3]),
    };
    const check = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    if (check.getUTCFullYear() !== parts.year
      || check.getUTCMonth() + 1 !== parts.month
      || check.getUTCDate() !== parts.day) return undefined;
    // تاريخ نهاية فقط يعني اليوم كله شاملًا؛ نخزن بداية اليوم التالي
    // لأن ends_at في كل الفحوصات حد exclusive.
    return zonedDateTimeToUtc(
      endOfDay ? addCalendarDays(parts, 1) : parts,
      validTimeZone(timeZone),
    );
  }
  const naive = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/.exec(text);
  if (naive) {
    const parts = {
      year: Number(naive[1]), month: Number(naive[2]), day: Number(naive[3]),
      hour: Number(naive[4]), minute: Number(naive[5]), second: Number(naive[6] || 0),
    };
    const check = new Date(Date.UTC(
      parts.year, parts.month - 1, parts.day,
      parts.hour, parts.minute, parts.second,
    ));
    if (check.getUTCFullYear() !== parts.year
      || check.getUTCMonth() + 1 !== parts.month
      || check.getUTCDate() !== parts.day
      || check.getUTCHours() !== parts.hour
      || check.getUTCMinutes() !== parts.minute
      || check.getUTCSeconds() !== parts.second) return undefined;
    return zonedDateTimeToUtc({
      year: Number(naive[1]), month: Number(naive[2]), day: Number(naive[3]),
      hour: Number(naive[4]), minute: Number(naive[5]), second: Number(naive[6] || 0),
    }, validTimeZone(timeZone));
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function pickField(body, names) {
  for (const name of names) {
    if (body && Object.hasOwn(body, name) && body[name] !== undefined) {
      return { present: true, value: body[name], name };
    }
  }
  return { present: false, value: undefined, name: null };
}

function readMoneyField(body, centsNames, egpNames) {
  const centsField = pickField(body, centsNames);
  const egpField = pickField(body, egpNames);
  if (!centsField.present && !egpField.present) return { present: false, value: undefined };
  let cents = null;
  if (centsField.present) {
    if (centsField.value === null || centsField.value === '') cents = null;
    else {
      cents = integerValue(centsField.value);
      if (cents === null) return { present: true, invalid: true };
    }
  }
  if (egpField.present) {
    let fromEgp = null;
    if (egpField.value !== null && egpField.value !== '') {
      fromEgp = egpToCents(egpField.value);
      if (fromEgp === null) return { present: true, invalid: true };
    }
    if (centsField.present && cents !== fromEgp) return { present: true, invalid: true };
    cents = fromEgp;
  }
  return { present: true, value: cents };
}

function readIntegerField(body, names) {
  const values = [];
  for (const name of names) {
    if (!body || !Object.hasOwn(body, name) || body[name] === undefined) continue;
    const raw = body[name];
    if (raw === null || raw === '') values.push(null);
    else {
      const value = integerValue(raw);
      if (value === null) return { present: true, invalid: true };
      values.push(value);
    }
  }
  if (!values.length) return { present: false, value: undefined };
  if (values.some((value) => value !== values[0])) return { present: true, invalid: true };
  return { present: true, value: values[0] };
}

function readDateField(body, names, options) {
  const values = [];
  for (const name of names) {
    if (!body || !Object.hasOwn(body, name) || body[name] === undefined) continue;
    const value = parseDateInput(body[name], options);
    if (value === undefined) return { present: true, invalid: true };
    values.push(value);
  }
  if (!values.length) return { present: false, value: undefined };
  const stamps = values.map((value) => (value ? value.getTime() : null));
  if (stamps.some((stamp) => stamp !== stamps[0])) return { present: true, invalid: true };
  return { present: true, value: values[0] };
}

function readPercentBps(body) {
  const bpsField = readIntegerField(body, ['discount_percent_bps', 'percent_bps']);
  if (bpsField.invalid) return bpsField;
  const percentField = pickField(body, ['discount_percent', 'percent']);
  if (!bpsField.present && !percentField.present) return { present: false, value: undefined };
  let bps = bpsField.present ? bpsField.value : null;
  if (percentField.present) {
    if (percentField.value === null || percentField.value === '') {
      if (bpsField.present && bps !== null) return { present: true, invalid: true };
      bps = null;
    } else {
      const percent = Number(percentField.value);
      if (!Number.isFinite(percent)) return { present: true, invalid: true };
      const converted = Math.round(percent * 100);
      if (Math.abs(percent * 100 - converted) > 1e-6) {
        return { present: true, invalid: true };
      }
      if (bpsField.present && bps !== converted) return { present: true, invalid: true };
      bps = converted;
    }
  }
  return { present: true, value: bps };
}

function normalizeCouponInput(body, { existing = null, timeZone = DEFAULT_TIME_ZONE } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw promoError(400, 'invalid_coupon', 'بيانات الكوبون مش صحيحة');
  }
  const invalid = (message) => { throw promoError(400, 'invalid_coupon', message); };

  const codeField = pickField(body, ['code', 'coupon_code']);
  const code = codeField.present
    ? normalizeCouponCode(codeField.value)
    : (existing?.code || null);
  if (!code) invalid('كود الكوبون لازم يكون 3 لـ 32 حرف/رقم إنجليزي أو شرطة أو underscore');

  const titleField = pickField(body, ['title', 'name']);
  const title = titleField.present
    ? cleanOptionalText(titleField.value, 120)
    : (existing?.title || null);
  if (title === undefined) invalid('عنوان الكوبون مش صحيح');
  const descriptionField = pickField(body, ['description']);
  const description = descriptionField.present
    ? cleanOptionalText(descriptionField.value, 500)
    : (existing?.description || null);
  if (description === undefined) invalid('وصف الكوبون مش صحيح');

  const typeField = pickField(body, ['discount_type', 'type']);
  const discountType = typeField.present ? String(typeField.value || '').trim() : existing?.discount_type;
  if (!['percent', 'fixed'].includes(discountType)) {
    invalid('نوع الخصم لازم يكون percent أو fixed');
  }

  const percentField = readPercentBps(body);
  const amountField = readMoneyField(
    body,
    ['discount_amount_cents', 'amount_cents'],
    ['discount_amount_egp', 'discount_amount', 'amount_egp'],
  );
  if (percentField.invalid) invalid('نسبة الخصم لازم تكون رقمًا حتى منزلتين عشريتين');
  if (amountField.invalid) invalid('قيمة الخصم الثابت مش صحيحة');
  if (discountType === 'percent' && amountField.present && amountField.value !== null) {
    invalid('كوبون النسبة لا يأخذ قيمة خصم ثابتة');
  }
  if (discountType === 'fixed' && percentField.present && percentField.value !== null) {
    invalid('الكوبون الثابت لا يأخذ نسبة خصم');
  }

  let discountPercentBps = null;
  let discountAmountCents = null;
  if (discountType === 'percent') {
    discountPercentBps = percentField.present
      ? percentField.value
      : (existing?.discount_type === 'percent'
        ? Number(existing.discount_percent_bps)
        : null);
    if (!Number.isInteger(discountPercentBps)
      || discountPercentBps <= 0 || discountPercentBps > 10000) {
      invalid('نسبة الخصم لازم تكون أكبر من صفر وحتى 100%');
    }
  } else {
    discountAmountCents = amountField.present
      ? amountField.value
      : (existing?.discount_type === 'fixed'
        ? Number(existing.discount_amount_cents)
        : null);
    if (!Number.isInteger(discountAmountCents)
      || discountAmountCents <= 0 || discountAmountCents > MAX_MONEY_CENTS) {
      invalid('قيمة الخصم الثابت لازم تكون أكبر من صفر');
    }
  }

  const maxField = readMoneyField(
    body,
    ['max_discount_cents'],
    ['max_discount_egp', 'max_discount'],
  );
  if (maxField.invalid) invalid('الحد الأقصى للخصم مش صحيح');
  const maxDiscountCents = maxField.present
    ? maxField.value
    : (existing?.max_discount_cents == null ? null : Number(existing.max_discount_cents));
  if (maxDiscountCents !== null
    && (!Number.isInteger(maxDiscountCents)
      || maxDiscountCents <= 0 || maxDiscountCents > MAX_MONEY_CENTS)) {
    invalid('الحد الأقصى للخصم لازم يكون أكبر من صفر أو null بلا حد');
  }

  const minField = readMoneyField(
    body,
    ['min_fare_cents'],
    ['min_fare_egp', 'min_fare'],
  );
  if (minField.invalid) invalid('الحد الأدنى للأجرة مش صحيح');
  const minFareCents = minField.present
    ? (minField.value ?? 0)
    : Number(existing?.min_fare_cents || 0);
  if (!Number.isInteger(minFareCents)
    || minFareCents < 0 || minFareCents > MAX_MONEY_CENTS) {
    invalid('الحد الأدنى للأجرة مش صحيح');
  }

  const startsField = readDateField(
    body, ['starts_at', 'valid_from', 'from'], { timeZone },
  );
  const endsField = readDateField(
    body, ['ends_at', 'valid_until', 'expires_at', 'to'],
    { timeZone, endOfDay: true },
  );
  if (startsField.invalid || endsField.invalid) invalid('تواريخ صلاحية الكوبون مش صحيحة');
  const startsAt = startsField.present
    ? startsField.value
    : (existing?.starts_at ? new Date(existing.starts_at) : null);
  const endsAt = endsField.present
    ? endsField.value
    : (existing?.ends_at ? new Date(existing.ends_at) : null);
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    invalid('نهاية صلاحية الكوبون لازم تكون بعد بدايتها');
  }

  const totalLimitField = readIntegerField(
    body, ['usage_limit_total', 'total_usage_limit', 'max_uses'],
  );
  const perUserLimitField = readIntegerField(
    body, ['usage_limit_per_user', 'per_user_limit', 'max_uses_per_user'],
  );
  if (totalLimitField.invalid || perUserLimitField.invalid) {
    invalid('حدود استخدام الكوبون لازم تكون أرقامًا صحيحة أو null بلا حد');
  }
  const usageLimitTotal = totalLimitField.present
    ? totalLimitField.value
    : (existing?.usage_limit_total == null ? null : Number(existing.usage_limit_total));
  const usageLimitPerUser = perUserLimitField.present
    ? perUserLimitField.value
    : (existing?.usage_limit_per_user == null ? null : Number(existing.usage_limit_per_user));
  for (const limit of [usageLimitTotal, usageLimitPerUser]) {
    if (limit !== null && (!Number.isInteger(limit) || limit <= 0 || limit > 1_000_000_000)) {
      invalid('حد الاستخدام لازم يكون أكبر من صفر أو null بلا حد');
    }
  }

  const activeField = pickField(body, ['is_active', 'active']);
  let isActive = existing ? existing.is_active !== false : true;
  if (activeField.present) {
    if (typeof activeField.value !== 'boolean') invalid('حالة تفعيل الكوبون لازم تكون boolean');
    isActive = activeField.value;
  }

  return {
    code,
    title,
    description,
    discount_type: discountType,
    discount_percent_bps: discountPercentBps,
    discount_amount_cents: discountAmountCents,
    max_discount_cents: maxDiscountCents,
    min_fare_cents: minFareCents,
    starts_at: startsAt,
    ends_at: endsAt,
    usage_limit_total: usageLimitTotal,
    usage_limit_per_user: usageLimitPerUser,
    is_active: isActive,
  };
}

function calculateCouponDiscountCents(terms, fareCents, otherDiscountCents = 0) {
  const fare = Number(fareCents);
  const other = Number(otherDiscountCents || 0);
  if (!Number.isInteger(fare) || fare < 0 || !Number.isInteger(other) || other < 0) {
    throw promoError(400, 'invalid_fare', 'الأجرة أو الخصم الآخر مش صحيح');
  }
  let raw;
  if (terms.discount_type === 'percent') {
    raw = Math.round(fare * Number(terms.discount_percent_bps || 0) / 10000);
  } else if (terms.discount_type === 'fixed') {
    raw = Number(terms.discount_amount_cents || 0);
  } else {
    throw promoError(400, 'invalid_coupon', 'نوع خصم الكوبون مش صحيح');
  }
  if (terms.max_discount_cents != null) raw = Math.min(raw, Number(terms.max_discount_cents));
  return Math.max(0, Math.min(raw, fare - other));
}

function couponPayload(row) {
  if (!row) return null;
  const reserved = Number(row.reserved_count || 0);
  const redeemed = Number(row.redeemed_count || 0);
  const released = Number(row.released_count || 0);
  const usageCount = row.usage_count == null ? reserved + redeemed : Number(row.usage_count);
  const usageLimitTotal = row.usage_limit_total == null ? null : Number(row.usage_limit_total);
  return {
    id: Number(row.id),
    code: row.code,
    title: row.title || null,
    description: row.description || null,
    discount_type: row.discount_type,
    discount_percent: row.discount_percent_bps == null
      ? null : Number(row.discount_percent_bps) / 100,
    discount_percent_bps: row.discount_percent_bps == null
      ? null : Number(row.discount_percent_bps),
    discount_amount_cents: row.discount_amount_cents == null
      ? null : Number(row.discount_amount_cents),
    discount_amount: row.discount_amount_cents == null
      ? null : egp(row.discount_amount_cents),
    max_discount_cents: row.max_discount_cents == null
      ? null : Number(row.max_discount_cents),
    max_discount: row.max_discount_cents == null ? null : egp(row.max_discount_cents),
    min_fare_cents: Number(row.min_fare_cents || 0),
    min_fare: egp(row.min_fare_cents || 0),
    starts_at: iso(row.starts_at),
    ends_at: iso(row.ends_at),
    usage_limit_total: usageLimitTotal,
    usage_limit_per_user: row.usage_limit_per_user == null
      ? null : Number(row.usage_limit_per_user),
    is_active: row.is_active !== false,
    deleted_at: iso(row.deleted_at),
    created_by: row.created_by == null ? null : Number(row.created_by),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    reserved_count: reserved,
    redeemed_count: redeemed,
    released_count: released,
    usage_count: usageCount,
    remaining_total: usageLimitTotal == null
      ? null : Math.max(0, usageLimitTotal - usageCount),
  };
}

function publicCouponSummary(row) {
  const coupon = couponPayload(row);
  if (!coupon) return null;
  return {
    id: coupon.id,
    code: coupon.code,
    title: coupon.title,
    description: coupon.description,
    discount_type: coupon.discount_type,
    discount_percent: coupon.discount_percent,
    discount_amount_cents: coupon.discount_amount_cents,
    discount_amount: coupon.discount_amount,
    max_discount_cents: coupon.max_discount_cents,
    max_discount: coupon.max_discount,
    min_fare_cents: coupon.min_fare_cents,
    min_fare: coupon.min_fare,
    starts_at: coupon.starts_at,
    ends_at: coupon.ends_at,
  };
}

function redemptionPayload(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    coupon_id: Number(row.coupon_id),
    user_id: Number(row.user_id),
    ride_id: Number(row.ride_id),
    status: row.status,
    coupon_code: row.coupon_code,
    discount_type: row.discount_type,
    discount_percent: row.discount_percent_bps == null
      ? null : Number(row.discount_percent_bps) / 100,
    discount_percent_bps: row.discount_percent_bps == null
      ? null : Number(row.discount_percent_bps),
    discount_amount_cents: row.discount_amount_cents == null
      ? null : Number(row.discount_amount_cents),
    max_discount_cents: row.max_discount_cents == null
      ? null : Number(row.max_discount_cents),
    min_fare_cents: Number(row.min_fare_cents || 0),
    fare_cents: Number(row.fare_cents || 0),
    fare: egp(row.fare_cents || 0),
    other_discount_cents: Number(row.other_discount_cents || 0),
    discount_cents: Number(row.discount_cents || 0),
    discount: egp(row.discount_cents || 0),
    payable_cents: Math.max(
      0,
      Number(row.fare_cents || 0)
        - Number(row.other_discount_cents || 0)
        - Number(row.discount_cents || 0),
    ),
    reserved_at: iso(row.reserved_at),
    redeemed_at: iso(row.redeemed_at),
    released_at: iso(row.released_at),
    release_reason: row.release_reason || null,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function settingsPayload(row) {
  return {
    id: 1,
    new_driver_offer_enabled: row?.new_driver_offer_enabled === true,
    enabled: row?.new_driver_offer_enabled === true,
    new_driver_commission_free_rides: Number(row?.new_driver_commission_free_rides || 0),
    free_commission_rides: Number(row?.new_driver_commission_free_rides || 0),
    updated_by: row?.updated_by == null ? null : Number(row.updated_by),
    updated_at: iso(row?.updated_at),
    rule: 'أول N رحلة مكتملة للسائق بلا عمولة؛ الاستهلاك عند الإكمال فقط، والرحلة الملغاة لا تستهلك العرض.',
  };
}

const PROMOS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS promo_coupons (
    id SERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE CHECK (code = upper(code)),
    title TEXT,
    description TEXT,
    discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_percent_bps INTEGER CHECK (
      discount_percent_bps IS NULL OR discount_percent_bps BETWEEN 1 AND 10000
    ),
    discount_amount_cents INTEGER CHECK (
      discount_amount_cents IS NULL OR discount_amount_cents > 0
    ),
    max_discount_cents INTEGER CHECK (
      max_discount_cents IS NULL OR max_discount_cents > 0
    ),
    min_fare_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_fare_cents >= 0),
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    usage_limit_total INTEGER CHECK (
      usage_limit_total IS NULL OR usage_limit_total > 0
    ),
    usage_limit_per_user INTEGER CHECK (
      usage_limit_per_user IS NULL OR usage_limit_per_user > 0
    ),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    deleted_at TIMESTAMPTZ,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
      (discount_type = 'percent' AND discount_percent_bps IS NOT NULL
        AND discount_amount_cents IS NULL)
      OR
      (discount_type = 'fixed' AND discount_amount_cents IS NOT NULL
        AND discount_percent_bps IS NULL)
    ),
    CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
  );

  CREATE TABLE IF NOT EXISTS promo_coupon_redemptions (
    id SERIAL PRIMARY KEY,
    coupon_id INTEGER NOT NULL REFERENCES promo_coupons(id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    ride_id INTEGER NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'reserved'
      CHECK (status IN ('reserved', 'redeemed', 'released')),
    fare_cents INTEGER NOT NULL CHECK (fare_cents >= 0),
    discount_cents INTEGER NOT NULL CHECK (discount_cents >= 0),
    other_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (other_discount_cents >= 0),
    coupon_code TEXT NOT NULL,
    discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_percent_bps INTEGER,
    discount_amount_cents INTEGER,
    max_discount_cents INTEGER,
    min_fare_cents INTEGER NOT NULL DEFAULT 0,
    reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    redeemed_at TIMESTAMPTZ,
    released_at TIMESTAMPTZ,
    release_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (discount_cents + other_discount_cents <= fare_cents)
  );

  CREATE TABLE IF NOT EXISTS promo_settings (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    new_driver_offer_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    new_driver_commission_free_rides INTEGER NOT NULL DEFAULT 0
      CHECK (new_driver_commission_free_rides BETWEEN 0 AND 1000),
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS driver_commission_offer_uses (
    id SERIAL PRIMARY KEY,
    driver_id INTEGER NOT NULL REFERENCES users(id),
    ride_id INTEGER NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
    ride_sequence INTEGER NOT NULL CHECK (ride_sequence > 0),
    base_commission_percent NUMERIC(6,2) NOT NULL
      CHECK (base_commission_percent >= 0 AND base_commission_percent <= 100),
    gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
    waived_commission_cents INTEGER NOT NULL CHECK (waived_commission_cents >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (driver_id, ride_sequence)
  );

  -- أعمدة إضافية لو جدول اتعمل جزئيًا في محاولة سابقة؛ كلها idempotent.
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS title TEXT;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS description TEXT;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS discount_percent_bps INTEGER;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS discount_amount_cents INTEGER;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS max_discount_cents INTEGER;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS min_fare_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS usage_limit_total INTEGER;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS usage_limit_per_user INTEGER;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE promo_coupons ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS other_discount_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS coupon_code TEXT;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS discount_type TEXT;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS discount_percent_bps INTEGER;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS discount_amount_cents INTEGER;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS max_discount_cents INTEGER;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS min_fare_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS redeemed_at TIMESTAMPTZ;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS release_reason TEXT;
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE promo_coupon_redemptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

  ALTER TABLE promo_settings ADD COLUMN IF NOT EXISTS new_driver_offer_enabled BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE promo_settings ADD COLUMN IF NOT EXISTS new_driver_commission_free_rides INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE promo_settings ADD COLUMN IF NOT EXISTS updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE promo_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

  ALTER TABLE driver_commission_offer_uses ADD COLUMN IF NOT EXISTS ride_sequence INTEGER;
  ALTER TABLE driver_commission_offer_uses ADD COLUMN IF NOT EXISTS base_commission_percent NUMERIC(6,2);
  ALTER TABLE driver_commission_offer_uses ADD COLUMN IF NOT EXISTS gross_cents INTEGER;
  ALTER TABLE driver_commission_offer_uses ADD COLUMN IF NOT EXISTS waived_commission_cents INTEGER;
  ALTER TABLE driver_commission_offer_uses ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

  -- لقطة سريعة على الرحلة لعرضها وحساب الصافي؛ مصدر الحقيقة التفصيلي
  -- يظل promo_coupon_redemptions / driver_commission_offer_uses.
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS coupon_id INTEGER
    REFERENCES promo_coupons(id) ON DELETE SET NULL;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS coupon_code TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS coupon_discount_cents INTEGER NOT NULL DEFAULT 0
    CHECK (coupon_discount_cents >= 0);
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS coupon_status TEXT
    CHECK (coupon_status IS NULL OR coupon_status IN ('reserved', 'redeemed', 'released'));
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS commission_offer_applied BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS commission_waived_cents INTEGER NOT NULL DEFAULT 0
    CHECK (commission_waived_cents >= 0);

  INSERT INTO promo_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

  CREATE INDEX IF NOT EXISTS idx_promo_coupons_active
    ON promo_coupons(is_active, starts_at, ends_at) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_promo_redemptions_coupon_status
    ON promo_coupon_redemptions(coupon_id, status);
  CREATE INDEX IF NOT EXISTS idx_promo_redemptions_user_coupon_status
    ON promo_coupon_redemptions(user_id, coupon_id, status);
  CREATE INDEX IF NOT EXISTS idx_driver_offer_uses_driver
    ON driver_commission_offer_uses(driver_id, ride_sequence);
  CREATE INDEX IF NOT EXISTS idx_rides_created_at ON rides(created_at);
  CREATE INDEX IF NOT EXISTS idx_rides_completed_at ON rides(completed_at)
    WHERE status = 'completed';
  CREATE INDEX IF NOT EXISTS idx_driver_verifications_status
    ON driver_verifications(status, id DESC);
  CREATE INDEX IF NOT EXISTS idx_lost_item_reports_status
    ON lost_item_reports(status, id DESC);
`;

async function ensurePromosSchema(deps = {}) {
  const query = typeof deps === 'function' ? deps : deps.query;
  if (typeof query !== 'function') {
    throw new Error('ensurePromosSchema يحتاج { query }');
  }
  await query(PROMOS_SCHEMA_SQL);
  return true;
}

function normalizeFareCents(args = {}, fallbackCents = null) {
  const centsField = pickField(args, ['fareCents', 'fare_cents', 'finalFareCents', 'final_fare_cents']);
  const egpField = pickField(args, ['fareEgp', 'fare_egp', 'finalFareEgp', 'final_fare_egp', 'fare', 'price']);
  let fareCents = null;
  if (centsField.present) {
    fareCents = integerValue(centsField.value);
    if (fareCents === null) throw promoError(400, 'invalid_fare', 'الأجرة بالقرش مش صحيحة');
  }
  if (egpField.present) {
    const fromEgp = egpToCents(egpField.value);
    if (fromEgp === null) throw promoError(400, 'invalid_fare', 'الأجرة مش صحيحة');
    if (fareCents !== null && fareCents !== fromEgp) {
      throw promoError(400, 'invalid_fare', 'الأجرة بالقرش والجنيه مش متطابقة');
    }
    fareCents = fromEgp;
  }
  if (fareCents === null) fareCents = fallbackCents;
  if (!Number.isInteger(fareCents) || fareCents <= 0 || fareCents > MAX_MONEY_CENTS) {
    throw promoError(400, 'invalid_fare', 'الأجرة لازم تكون أكبر من صفر');
  }
  return fareCents;
}

function normalizeOtherDiscountCents(args = {}, fallback = 0) {
  const field = pickField(args, ['otherDiscountCents', 'other_discount_cents']);
  const value = field.present ? integerValue(field.value) : Number(fallback || 0);
  if (!Number.isInteger(value) || value < 0 || value > MAX_MONEY_CENTS) {
    throw promoError(400, 'invalid_discount', 'الخصم الآخر مش صحيح');
  }
  return value;
}

function createPromoHelpers({
  query,
  one,
  many,
  tx,
  commissionPercent = 15,
  now = Date.now,
  timeZone = DEFAULT_TIME_ZONE,
} = {}) {
  if (typeof one !== 'function') throw new Error('createPromoHelpers يحتاج one');
  void query;
  void many;
  const zone = validTimeZone(timeZone);
  const defaultCommissionPercent = Number(commissionPercent ?? 15);

  async function withClient(client, fn) {
    if (client) return fn(client);
    if (typeof tx === 'function') return tx(fn);
    return fn(undefined);
  }

  async function couponByCode(code, client, forUpdate = false) {
    return one(
      `SELECT * FROM promo_coupons WHERE code = $1${forUpdate ? ' FOR UPDATE' : ''}`,
      [code],
      client,
    );
  }

  async function usageCounts(couponId, userId, client) {
    const row = await one(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('reserved', 'redeemed'))::int AS usage_count,
         COUNT(*) FILTER (WHERE status = 'reserved')::int AS reserved_count,
         COUNT(*) FILTER (WHERE status = 'redeemed')::int AS redeemed_count,
         COUNT(*) FILTER (WHERE status = 'released')::int AS released_count,
         COUNT(*) FILTER (
           WHERE user_id = $2 AND status IN ('reserved', 'redeemed')
         )::int AS user_usage_count
       FROM promo_coupon_redemptions
       WHERE coupon_id = $1`,
      [couponId, userId || null],
      client,
    );
    return {
      usage_count: Number(row?.usage_count || 0),
      reserved_count: Number(row?.reserved_count || 0),
      redeemed_count: Number(row?.redeemed_count || 0),
      released_count: Number(row?.released_count || 0),
      user_usage_count: Number(row?.user_usage_count || 0),
    };
  }

  function assertCouponUsable(coupon, fareCents, counts, at) {
    if (!coupon) throw promoError(404, 'coupon_not_found', 'الكوبون ده مش موجود');
    if (coupon.deleted_at || coupon.is_active === false) {
      throw promoError(422, 'coupon_inactive', 'الكوبون ده مش متاح حاليًا');
    }
    if (coupon.starts_at && new Date(coupon.starts_at).getTime() > at.getTime()) {
      throw promoError(422, 'coupon_not_started', 'الكوبون ده لسه ما بدأش');
    }
    if (coupon.ends_at && new Date(coupon.ends_at).getTime() <= at.getTime()) {
      throw promoError(422, 'coupon_expired', 'الكوبون ده انتهت صلاحيته');
    }
    if (fareCents < Number(coupon.min_fare_cents || 0)) {
      throw promoError(
        422,
        'coupon_min_fare',
        `الكوبون ده محتاج أجرة ${egp(coupon.min_fare_cents)} جنيه على الأقل`,
      );
    }
    if (coupon.usage_limit_total != null
      && counts.usage_count >= Number(coupon.usage_limit_total)) {
      throw promoError(422, 'coupon_usage_limit_reached', 'الكوبون ده وصل لحد الاستخدام الإجمالي');
    }
    if (coupon.usage_limit_per_user != null
      && counts.user_usage_count >= Number(coupon.usage_limit_per_user)) {
      throw promoError(422, 'coupon_user_limit_reached', 'استخدمت الكوبون ده الحد المسموح ليك');
    }
  }

  function calculationPayload(coupon, fareCents, otherDiscountCents, counts) {
    const discountCents = calculateCouponDiscountCents(
      coupon, fareCents, otherDiscountCents,
    );
    if (discountCents <= 0) {
      throw promoError(422, 'coupon_discount_zero', 'الكوبون مش هيدي خصم على الأجرة دي');
    }
    return {
      coupon: publicCouponSummary(coupon),
      fare_cents: fareCents,
      fare: egp(fareCents),
      other_discount_cents: otherDiscountCents,
      discount_cents: discountCents,
      discount: egp(discountCents),
      payable_cents: Math.max(0, fareCents - otherDiscountCents - discountCents),
      payable: egp(Math.max(0, fareCents - otherDiscountCents - discountCents)),
      usage_count: counts.usage_count,
      user_usage_count: counts.user_usage_count,
      remaining_total: coupon.usage_limit_total == null
        ? null : Math.max(0, Number(coupon.usage_limit_total) - counts.usage_count),
      remaining_for_user: coupon.usage_limit_per_user == null
        ? null : Math.max(0, Number(coupon.usage_limit_per_user) - counts.user_usage_count),
    };
  }

  async function previewCouponInternal(args, client) {
    const userId = validId(args.userId ?? args.user_id);
    if (!userId) throw promoError(400, 'invalid_user', 'المستخدم مش صحيح');
    const code = normalizeCouponCode(args.code ?? args.coupon_code);
    if (!code) throw promoError(400, 'invalid_coupon_code', 'كود الكوبون مش صحيح');
    const fareCents = normalizeFareCents(args);
    const otherDiscountCents = normalizeOtherDiscountCents(args, 0);
    const at = resolveNow(args.now ?? now);
    const coupon = await couponByCode(code, client, false);
    if (!coupon) throw promoError(404, 'coupon_not_found', 'الكوبون ده مش موجود');
    const counts = await usageCounts(coupon.id, userId, client);
    assertCouponUsable(coupon, fareCents, counts, at);
    return {
      valid: true,
      consumed: false,
      ...calculationPayload(coupon, fareCents, otherDiscountCents, counts),
    };
  }

  async function previewCoupon(args = {}) {
    return previewCouponInternal(args, args.client);
  }

  async function rideForUpdate(rideId, client) {
    return one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
  }

  async function redemptionForRide(rideId, client, forUpdate = true) {
    return one(
      `SELECT * FROM promo_coupon_redemptions WHERE ride_id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
      [rideId],
      client,
    );
  }

  async function updateRideCouponSnapshot(redemption, client) {
    await one(
      `UPDATE rides
       SET coupon_id = $1, coupon_code = $2, coupon_discount_cents = $3,
           coupon_status = $4
       WHERE id = $5
       RETURNING id`,
      [
        redemption.coupon_id,
        redemption.coupon_code,
        redemption.status === 'released' ? 0 : redemption.discount_cents,
        redemption.status,
        redemption.ride_id,
      ],
      client,
    );
  }

  async function repriceExistingReservation(redemption, ride, args, client) {
    const fareCents = normalizeFareCents(
      args,
      Math.round(Number(ride.final_price ?? ride.price) * 100),
    );
    const otherDiscountCents = normalizeOtherDiscountCents(
      args, ride.loyalty_discount_cents || 0,
    );
    const discountCents = calculateCouponDiscountCents(
      redemption, fareCents, otherDiscountCents,
    );
    if (discountCents <= 0) {
      throw promoError(422, 'coupon_discount_zero', 'الكوبون مش هيدي خصم على الأجرة النهائية دي');
    }
    const updated = await one(
      `UPDATE promo_coupon_redemptions
       SET fare_cents = $1, discount_cents = $2, other_discount_cents = $3,
           updated_at = NOW()
       WHERE id = $4 AND status = 'reserved'
       RETURNING *`,
      [fareCents, discountCents, otherDiscountCents, redemption.id],
      client,
    );
    if (!updated) throw promoError(409, 'coupon_not_reserved', 'حجز الكوبون مش متاح للتعديل');
    await updateRideCouponSnapshot(updated, client);
    return updated;
  }

  async function reserveCouponInternal(args, client) {
    const userId = validId(args.userId ?? args.user_id);
    const rideId = validId(args.rideId ?? args.ride_id);
    if (!userId) throw promoError(400, 'invalid_user', 'المستخدم مش صحيح');
    if (!rideId) throw promoError(400, 'invalid_ride', 'الرحلة مش صحيحة');
    const code = normalizeCouponCode(args.code ?? args.coupon_code);
    if (!code) throw promoError(400, 'invalid_coupon_code', 'كود الكوبون مش صحيح');
    const at = resolveNow(args.now ?? now);

    const ride = await rideForUpdate(rideId, client);
    if (!ride) throw promoError(404, 'ride_not_found', 'الرحلة مش موجودة');
    if (Number(ride.rider_id) !== userId) {
      throw promoError(403, 'coupon_ride_owner_mismatch', 'الكوبون لازم يتحجز لصاحب الرحلة');
    }

    const existing = await redemptionForRide(rideId, client, true);
    if (existing) {
      if (Number(existing.user_id) !== userId || existing.coupon_code !== code) {
        throw promoError(409, 'coupon_already_applied', 'الرحلة دي عليها كوبون تاني بالفعل');
      }
      if (existing.status === 'redeemed') {
        throw promoError(409, 'coupon_already_redeemed', 'كوبون الرحلة دي اتستخدم بالفعل');
      }
      if (existing.status === 'released') {
        throw promoError(409, 'coupon_released_for_ride', 'كوبون الرحلة دي اتحرر ومش ممكن حجزه تاني لنفس الرحلة');
      }
      if (!['requested', 'accepted', 'arrived', 'started'].includes(ride.status)) {
        throw promoError(409, 'coupon_reserve_ride_status', 'حجز الكوبون مش متاح لحالة الرحلة دي');
      }
      // Retry آمن لنفس الحجز. لو الأجرة اتغيرت نعيد التسعير من اللقطة.
      const requestedFare = args.fareCents ?? args.fare_cents
        ?? args.finalFareCents ?? args.final_fare_cents;
      const requestedEgpFare = args.fareEgp ?? args.fare_egp ?? args.fare ?? args.price;
      let redemption = existing;
      if (requestedFare !== undefined || requestedEgpFare !== undefined) {
        const fareCents = normalizeFareCents(args);
        const otherDiscountCents = normalizeOtherDiscountCents(
          args, ride.loyalty_discount_cents || 0,
        );
        if (fareCents !== Number(existing.fare_cents)
          || otherDiscountCents !== Number(existing.other_discount_cents)) {
          redemption = await repriceExistingReservation(existing, ride, args, client);
        }
      }
      const payload = redemptionPayload(redemption);
      return {
        applied: true,
        reserved: true,
        idempotent: true,
        redemption: payload,
        coupon: { id: payload.coupon_id, code: payload.coupon_code },
        fare_cents: payload.fare_cents,
        other_discount_cents: payload.other_discount_cents,
        discount_cents: payload.discount_cents,
        discount: payload.discount,
        payable_cents: payload.payable_cents,
        payable: egp(payload.payable_cents),
      };
    }

    if (ride.status !== 'requested') {
      throw promoError(409, 'coupon_reserve_ride_status', 'الكوبون يتحجز عند إنشاء الرحلة وهي لسه مطلوبة');
    }

    // قفل صف الكوبون يسرّي كل الحجوزات لنفس الكوبون، وبعده عدّ
    // reserved+redeemed، فلا تتجاوز طلبات متزامنة الحد الإجمالي/الفردي.
    const coupon = await couponByCode(code, client, true);
    if (!coupon) throw promoError(404, 'coupon_not_found', 'الكوبون ده مش موجود');
    const fareCents = normalizeFareCents(args, Math.round(Number(ride.price) * 100));
    const otherDiscountCents = normalizeOtherDiscountCents(
      args, ride.loyalty_discount_cents || 0,
    );
    const counts = await usageCounts(coupon.id, userId, client);
    assertCouponUsable(coupon, fareCents, counts, at);
    const calculated = calculationPayload(coupon, fareCents, otherDiscountCents, counts);

    let redemption;
    try {
      redemption = await one(
        `INSERT INTO promo_coupon_redemptions
           (coupon_id, user_id, ride_id, status, fare_cents, discount_cents,
            other_discount_cents, coupon_code, discount_type,
            discount_percent_bps, discount_amount_cents, max_discount_cents,
            min_fare_cents, reserved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          coupon.id, userId, rideId, 'reserved', fareCents,
          calculated.discount_cents, otherDiscountCents, coupon.code,
          coupon.discount_type, coupon.discount_percent_bps,
          coupon.discount_amount_cents, coupon.max_discount_cents,
          coupon.min_fare_cents || 0, at,
        ],
        client,
      );
    } catch (err) {
      if (err.code === '23505') {
        throw promoError(409, 'coupon_already_applied', 'الرحلة دي عليها كوبون بالفعل');
      }
      throw err;
    }
    await updateRideCouponSnapshot(redemption, client);
    const payload = redemptionPayload(redemption);
    return {
      applied: true,
      reserved: true,
      idempotent: false,
      redemption: payload,
      coupon: calculated.coupon,
      fare_cents: fareCents,
      fare: egp(fareCents),
      other_discount_cents: otherDiscountCents,
      discount_cents: payload.discount_cents,
      discount: payload.discount,
      payable_cents: payload.payable_cents,
      payable: egp(payload.payable_cents),
    };
  }

  async function reserveCoupon(args = {}) {
    return withClient(args.client, (client) => reserveCouponInternal(args, client));
  }

  async function repriceCouponReservationInternal(args, client) {
    const rideId = validId(args.rideId ?? args.ride_id);
    if (!rideId) throw promoError(400, 'invalid_ride', 'الرحلة مش صحيحة');
    const ride = await rideForUpdate(rideId, client);
    if (!ride) throw promoError(404, 'ride_not_found', 'الرحلة مش موجودة');
    const redemption = await redemptionForRide(rideId, client, true);
    if (!redemption) {
      const fareCents = normalizeFareCents(
        args, Math.round(Number(ride.final_price ?? ride.price) * 100),
      );
      const otherDiscountCents = normalizeOtherDiscountCents(
        args, ride.loyalty_discount_cents || 0,
      );
      return {
        applied: false,
        reserved: false,
        fare_cents: fareCents,
        other_discount_cents: otherDiscountCents,
        discount_cents: 0,
        discount: 0,
        payable_cents: Math.max(0, fareCents - otherDiscountCents),
        payable: egp(Math.max(0, fareCents - otherDiscountCents)),
      };
    }
    if (redemption.status === 'released') {
      throw promoError(409, 'coupon_released_for_ride', 'كوبون الرحلة دي اتحرر بالفعل');
    }
    if (redemption.status === 'reserved'
      && !['requested', 'accepted', 'arrived', 'started'].includes(ride.status)) {
      throw promoError(409, 'coupon_reprice_ride_status', 'إعادة تسعير الكوبون مش متاحة لحالة الرحلة دي');
    }
    const updated = redemption.status === 'redeemed'
      ? redemption
      : await repriceExistingReservation(redemption, ride, args, client);
    const payload = redemptionPayload(updated);
    return {
      applied: true,
      reserved: updated.status === 'reserved',
      redeemed: updated.status === 'redeemed',
      idempotent: updated.status === 'redeemed',
      redemption: payload,
      fare_cents: payload.fare_cents,
      other_discount_cents: payload.other_discount_cents,
      discount_cents: payload.discount_cents,
      discount: payload.discount,
      payable_cents: payload.payable_cents,
      payable: egp(payload.payable_cents),
    };
  }

  async function repriceCouponReservation(args = {}) {
    return withClient(
      args.client,
      (client) => repriceCouponReservationInternal(args, client),
    );
  }

  async function redeemCouponInternal(args, client) {
    const rideId = validId(args.rideId ?? args.ride_id);
    if (!rideId) throw promoError(400, 'invalid_ride', 'الرحلة مش صحيحة');
    const at = resolveNow(args.now ?? now);
    const ride = await rideForUpdate(rideId, client);
    if (!ride) throw promoError(404, 'ride_not_found', 'الرحلة مش موجودة');
    const fareCents = normalizeFareCents(
      args, Math.round(Number(ride.final_price ?? ride.price) * 100),
    );
    const otherDiscountCents = normalizeOtherDiscountCents(
      args, ride.loyalty_discount_cents || 0,
    );
    const redemption = await redemptionForRide(rideId, client, true);
    if (!redemption) {
      return {
        applied: false,
        redeemed: false,
        idempotent: false,
        redemption: null,
        fare_cents: fareCents,
        fare: egp(fareCents),
        other_discount_cents: otherDiscountCents,
        discount_cents: 0,
        discount: 0,
        payable_cents: Math.max(0, fareCents - otherDiscountCents),
        payable: egp(Math.max(0, fareCents - otherDiscountCents)),
      };
    }
    if (redemption.status === 'released') {
      throw promoError(409, 'coupon_released_for_ride', 'كوبون الرحلة دي اتحرر ومش ممكن استخدامه');
    }
    if (redemption.status === 'redeemed') {
      const payload = redemptionPayload(redemption);
      return {
        applied: true,
        redeemed: true,
        idempotent: true,
        redemption: payload,
        fare_cents: payload.fare_cents,
        fare: payload.fare,
        other_discount_cents: payload.other_discount_cents,
        discount_cents: payload.discount_cents,
        discount: payload.discount,
        payable_cents: payload.payable_cents,
        payable: egp(payload.payable_cents),
      };
    }

    if (!['accepted', 'arrived', 'started'].includes(ride.status)) {
      throw promoError(
        409,
        'coupon_redeem_ride_status',
        'الكوبون يُستهلك داخل Transaction إكمال رحلة مقبولة/جارية وقبل تغيير حالتها لمكتملة',
      );
    }

    // الأهلية ثُبتت وقت الحجز؛ هنا نعيد حساب المبلغ فقط على الأجرة
    // النهائية ولقطة الشروط، مع سقف الأجرة بعد خصم النقاط.
    const discountCents = calculateCouponDiscountCents(
      redemption, fareCents, otherDiscountCents,
    );
    if (discountCents <= 0) {
      throw promoError(422, 'coupon_discount_zero', 'الكوبون مش هيدي خصم على الأجرة النهائية دي');
    }
    const updated = await one(
      `UPDATE promo_coupon_redemptions
       SET status = 'redeemed', fare_cents = $1, discount_cents = $2,
           other_discount_cents = $3, redeemed_at = $4, updated_at = NOW()
       WHERE id = $5 AND status = 'reserved'
       RETURNING *`,
      [fareCents, discountCents, otherDiscountCents, at, redemption.id],
      client,
    );
    if (!updated) throw promoError(409, 'coupon_not_reserved', 'حجز الكوبون مش متاح للاستخدام');
    await updateRideCouponSnapshot(updated, client);
    const payload = redemptionPayload(updated);
    return {
      applied: true,
      redeemed: true,
      idempotent: false,
      redemption: payload,
      fare_cents: fareCents,
      fare: egp(fareCents),
      other_discount_cents: otherDiscountCents,
      discount_cents: payload.discount_cents,
      discount: payload.discount,
      payable_cents: payload.payable_cents,
      payable: egp(payload.payable_cents),
    };
  }

  async function redeemCouponForRide(args = {}) {
    return withClient(args.client, (client) => redeemCouponInternal(args, client));
  }

  async function releaseCouponInternal(args, client) {
    const rideId = validId(args.rideId ?? args.ride_id);
    if (!rideId) throw promoError(400, 'invalid_ride', 'الرحلة مش صحيحة');
    const at = resolveNow(args.now ?? now);
    const reason = cleanOptionalText(args.reason, 200);
    if (reason === undefined) throw promoError(400, 'invalid_reason', 'سبب تحرير الكوبون مش صحيح');
    const ride = await rideForUpdate(rideId, client);
    if (!ride) throw promoError(404, 'ride_not_found', 'الرحلة مش موجودة');
    const redemption = await redemptionForRide(rideId, client, true);
    if (!redemption) {
      return {
        applied: false, released: false, idempotent: false,
        redemption: null, discount_cents: 0,
      };
    }
    if (redemption.status === 'redeemed') {
      throw promoError(409, 'coupon_already_redeemed', 'كوبون الرحلة دي اتستخدم ومش ممكن تحريره');
    }
    if (redemption.status === 'released') {
      return {
        applied: true,
        released: true,
        idempotent: true,
        redemption: redemptionPayload(redemption),
        discount_cents: 0,
      };
    }
    if (!['requested', 'accepted', 'arrived', 'cancelled'].includes(ride.status)) {
      throw promoError(409, 'coupon_release_ride_status', 'تحرير الكوبون مش متاح بعد بدء أو إكمال الرحلة');
    }
    const updated = await one(
      `UPDATE promo_coupon_redemptions
       SET status = 'released', released_at = $1, release_reason = $2,
           updated_at = NOW()
       WHERE id = $3 AND status = 'reserved'
       RETURNING *`,
      [at, reason, redemption.id],
      client,
    );
    if (!updated) throw promoError(409, 'coupon_not_reserved', 'حجز الكوبون مش متاح للتحرير');
    await updateRideCouponSnapshot(updated, client);
    return {
      applied: true,
      released: true,
      idempotent: false,
      redemption: redemptionPayload(updated),
      discount_cents: 0,
    };
  }

  async function releaseCouponForRide(args = {}) {
    return withClient(args.client, (client) => releaseCouponInternal(args, client));
  }

  function baseCommission(args, fareCents) {
    const percent = Number(
      args.baseCommissionPercent ?? args.base_commission_percent
      ?? args.commissionPercent ?? args.commission_percent
      ?? defaultCommissionPercent,
    );
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw promoError(400, 'invalid_commission_percent', 'نسبة العمولة مش صحيحة');
    }
    const split = commissionSplit(fareCents / 100, percent);
    return {
      base_commission_percent: percent,
      gross_cents: split.grossCents,
      base_commission_cents: split.commissionCents,
      base_driver_earning_cents: split.driverEarningCents,
    };
  }

  async function driverOfferState(driverId, client, { forUpdate = false } = {}) {
    const settings = await one(
      `SELECT * FROM promo_settings WHERE id = 1${forUpdate ? ' FOR UPDATE' : ''}`,
      [],
      client,
    );
    const completed = await one(
      `SELECT COUNT(*)::int AS count FROM rides
       WHERE driver_id = $1 AND status = 'completed'`,
      [driverId],
      client,
    );
    const used = await one(
      `SELECT COUNT(*)::int AS count,
              COALESCE(SUM(waived_commission_cents), 0)::bigint AS waived_commission_cents
       FROM driver_commission_offer_uses WHERE driver_id = $1`,
      [driverId],
      client,
    );
    const payload = settingsPayload(settings);
    const completedRides = Number(completed?.count || 0);
    const total = payload.new_driver_commission_free_rides;
    const remaining = payload.new_driver_offer_enabled
      ? Math.max(0, total - completedRides)
      : 0;
    return {
      settings: payload,
      enabled: payload.new_driver_offer_enabled,
      free_commission_rides: total,
      completed_rides: completedRides,
      next_ride_sequence: completedRides + 1,
      consumed_rides: Number(used?.count || 0),
      waived_commission_cents: Number(used?.waived_commission_cents || 0),
      remaining_free_rides: remaining,
      eligible_for_next_completed_ride: remaining > 0,
      rule: payload.rule,
    };
  }

  async function previewDriverCommissionOffer(args = {}) {
    const driverId = validId(args.driverId ?? args.driver_id ?? args.userId ?? args.user_id);
    if (!driverId) throw promoError(400, 'invalid_driver', 'السائق مش صحيح');
    const user = await one(
      'SELECT id, role, is_driver, driver_verification_status FROM users WHERE id = $1',
      [driverId],
      args.client,
    );
    if (!user) throw promoError(404, 'driver_not_found', 'السائق مش موجود');
    if (!(user.role === 'driver' || user.is_driver === true)) {
      throw promoError(403, 'not_a_driver', 'عرض السائقين الجدد للسائقين بس');
    }
    const state = await driverOfferState(driverId, args.client);
    return {
      driver_id: driverId,
      driver_verification_status: user.driver_verification_status || 'unverified',
      ...state,
      consumed: false,
      note: 'المعاينة لا تحجز رحلة مجانية؛ أول رحلة تكتمل فعليًا هي التي تستهلكها.',
    };
  }

  async function consumeDriverCommissionOfferInternal(args, client) {
    const driverId = validId(args.driverId ?? args.driver_id);
    const rideId = validId(args.rideId ?? args.ride_id);
    if (!driverId) throw promoError(400, 'invalid_driver', 'السائق مش صحيح');
    if (!rideId) throw promoError(400, 'invalid_ride', 'الرحلة مش صحيحة');
    const fareCents = normalizeFareCents(args);
    const base = baseCommission(args, fareCents);
    const at = resolveNow(args.now ?? now);

    const ride = await rideForUpdate(rideId, client);
    if (!ride) throw promoError(404, 'ride_not_found', 'الرحلة مش موجودة');
    if (Number(ride.driver_id) !== driverId) {
      throw promoError(403, 'commission_offer_driver_mismatch', 'عرض العمولة لازم يكون لسائق الرحلة');
    }

    const existing = await one(
      'SELECT * FROM driver_commission_offer_uses WHERE ride_id = $1 FOR UPDATE',
      [rideId],
      client,
    );
    if (existing) {
      if (Number(existing.driver_id) !== driverId) {
        throw promoError(409, 'commission_offer_already_used', 'عرض العمولة للرحلة دي اتستهلك لسائق تاني');
      }
      return {
        applies: true,
        consumed: true,
        idempotent: true,
        reason: 'already_consumed_for_ride',
        ride_id: rideId,
        driver_id: driverId,
        ride_sequence: Number(existing.ride_sequence),
        ...base,
        gross_cents: Number(existing.gross_cents),
        commission_percent: 0,
        commission_cents: 0,
        driver_earning_cents: Number(existing.gross_cents),
        waived_commission_cents: Number(existing.waived_commission_cents),
        use_id: Number(existing.id),
      };
    }

    if (!['accepted', 'arrived', 'started'].includes(ride.status)) {
      throw promoError(
        409,
        'commission_offer_ride_status',
        'عرض بلا عمولة يستهلك داخل Transaction إكمال رحلة مقبولة/جارية وقبل تغيير حالتها لمكتملة',
      );
    }

    const noOffer = (reason, state = null) => ({
      applies: false,
      consumed: false,
      idempotent: false,
      reason,
      ride_id: rideId,
      driver_id: driverId,
      ...base,
      commission_percent: base.base_commission_percent,
      commission_cents: base.base_commission_cents,
      driver_earning_cents: base.base_driver_earning_cents,
      waived_commission_cents: 0,
      free_commission_rides: state?.free_commission_rides ?? null,
      completed_rides_before: state?.completed_rides ?? null,
      remaining_free_rides: state?.remaining_free_rides ?? null,
    });

    if (base.base_commission_cents <= 0) return noOffer('base_commission_zero');

    // قفل الإعدادات ثم صف السائق يسرّي إكمال رحلات نفس السائق؛ وبذلك
    // لا تستهلك رحلتان متزامنتان نفس الرقم التسلسلي أو تتجاوزا N.
    const settings = await one(
      'SELECT * FROM promo_settings WHERE id = 1 FOR UPDATE',
      [],
      client,
    );
    const settingsInfo = settingsPayload(settings);
    if (!settingsInfo.new_driver_offer_enabled) return noOffer('offer_disabled');
    if (settingsInfo.new_driver_commission_free_rides <= 0) {
      return noOffer('no_free_rides_configured');
    }

    const driver = await one(
      'SELECT id, role, is_driver FROM users WHERE id = $1 FOR UPDATE',
      [driverId],
      client,
    );
    if (!driver || !(driver.role === 'driver' || driver.is_driver === true)) {
      throw promoError(403, 'not_a_driver', 'عرض السائقين الجدد للسائقين بس');
    }

    const prior = await one(
      `SELECT COUNT(*)::int AS count FROM rides
       WHERE driver_id = $1 AND status = 'completed' AND id <> $2`,
      [driverId, rideId],
      client,
    );
    const completedBefore = Number(prior?.count || 0);
    const total = settingsInfo.new_driver_commission_free_rides;
    const state = {
      free_commission_rides: total,
      completed_rides: completedBefore,
      remaining_free_rides: Math.max(0, total - completedBefore),
    };
    if (completedBefore >= total) return noOffer('free_rides_exhausted', state);

    const rideSequence = completedBefore + 1;
    let use;
    try {
      use = await one(
        `INSERT INTO driver_commission_offer_uses
           (driver_id, ride_id, ride_sequence, base_commission_percent,
            gross_cents, waived_commission_cents, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [
          driverId, rideId, rideSequence, base.base_commission_percent,
          base.gross_cents, base.base_commission_cents, at,
        ],
        client,
      );
    } catch (err) {
      if (err.code === '23505') {
        throw promoError(409, 'commission_offer_already_used', 'عرض العمولة اتستهلك للرحلة أو الرقم التسلسلي ده بالفعل');
      }
      throw err;
    }
    await one(
      `UPDATE rides
       SET commission_offer_applied = TRUE, commission_waived_cents = $1
       WHERE id = $2
       RETURNING id`,
      [base.base_commission_cents, rideId],
      client,
    );
    return {
      applies: true,
      consumed: true,
      idempotent: false,
      reason: 'new_driver_free_commission',
      ride_id: rideId,
      driver_id: driverId,
      ride_sequence: rideSequence,
      ...base,
      commission_percent: 0,
      commission_cents: 0,
      driver_earning_cents: base.gross_cents,
      waived_commission_cents: base.base_commission_cents,
      free_commission_rides: total,
      completed_rides_before: completedBefore,
      remaining_free_rides_after: Math.max(0, total - rideSequence),
      use_id: Number(use.id),
    };
  }

  async function consumeDriverCommissionOffer(args = {}) {
    return withClient(
      args.client,
      (client) => consumeDriverCommissionOfferInternal(args, client),
    );
  }

  return {
    previewCoupon,
    validateCoupon: previewCoupon,
    reserveCoupon,
    repriceCouponReservation,
    redeemCouponForRide,
    redeemCoupon: redeemCouponForRide,
    releaseCouponForRide,
    releaseCoupon: releaseCouponForRide,
    previewDriverCommissionOffer,
    consumeDriverCommissionOffer,
    applyDriverCommissionOffer: consumeDriverCommissionOffer,
    usageCounts,
    timeZone: zone,
  };
}

function numericRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row || {})) {
    out[key] = value == null ? 0 : Number(value);
  }
  return out;
}

async function buildAdminDashboard({
  one,
  many,
  now = Date.now,
  timeZone = DEFAULT_TIME_ZONE,
  commissionPercent = 15,
} = {}) {
  if (typeof one !== 'function' || typeof many !== 'function') {
    throw new Error('buildAdminDashboard يحتاج one وmany');
  }
  const bounds = dashboardPeriodBounds(now, timeZone);
  const { todayStart, tomorrowStart, weekStart } = bounds;

  // مصدر العمولة المحققة هو rides.commission_cents عند الإكمال.
  // wallet_transactions لا تحتوي نوع commission، والفرق بين ride_debit
  // وride_credit يتأثر بخصم النقاط/الكوبون وحصص التقسيم، فلا يصلح
  // مصدرًا مباشرًا للعمولة.
  const [moneyRow, statusRows, usersRow, queuesRow, couponsRow, offerRow] =
    await Promise.all([
      one(
        `SELECT
           COUNT(*) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           )::int AS today_completed_rides,
           COUNT(*) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           )::int AS week_completed_rides,
           COUNT(*)::int AS total_completed_rides,

           COALESCE(SUM(COALESCE(r.final_price, r.price)::bigint * 100) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           ), 0)::bigint AS today_gross_fare_cents,
           COALESCE(SUM(COALESCE(r.final_price, r.price)::bigint * 100) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           ), 0)::bigint AS week_gross_fare_cents,
           COALESCE(SUM(COALESCE(r.final_price, r.price)::bigint * 100), 0)::bigint
             AS total_gross_fare_cents,

           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           ), 0)::bigint AS today_commission_cents,
           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           ), 0)::bigint AS week_commission_cents,
           COALESCE(SUM(r.commission_cents), 0)::bigint AS total_commission_cents,

           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
               AND r.payment_method = 'wallet' AND r.payment_status = 'paid'
           ), 0)::bigint AS today_collected_commission_cents,
           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
               AND r.payment_method = 'wallet' AND r.payment_status = 'paid'
           ), 0)::bigint AS week_collected_commission_cents,
           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.payment_method = 'wallet' AND r.payment_status = 'paid'
           ), 0)::bigint AS total_collected_commission_cents,

           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
               AND r.payment_method = 'cash' AND r.payment_status = 'cash_due'
           ), 0)::bigint AS today_cash_commission_due_cents,
           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
               AND r.payment_method = 'cash' AND r.payment_status = 'cash_due'
           ), 0)::bigint AS week_cash_commission_due_cents,
           COALESCE(SUM(r.commission_cents) FILTER (
             WHERE r.payment_method = 'cash' AND r.payment_status = 'cash_due'
           ), 0)::bigint AS total_cash_commission_due_cents,

           COALESCE(SUM(r.driver_earning_cents) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           ), 0)::bigint AS today_driver_earnings_cents,
           COALESCE(SUM(r.driver_earning_cents) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           ), 0)::bigint AS week_driver_earnings_cents,
           COALESCE(SUM(r.driver_earning_cents), 0)::bigint
             AS total_driver_earnings_cents,

           COALESCE(SUM(COALESCE(r.loyalty_discount_cents, 0)) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           ), 0)::bigint AS today_loyalty_discount_cents,
           COALESCE(SUM(COALESCE(r.loyalty_discount_cents, 0)) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           ), 0)::bigint AS week_loyalty_discount_cents,
           COALESCE(SUM(COALESCE(r.loyalty_discount_cents, 0)), 0)::bigint
             AS total_loyalty_discount_cents,

           COALESCE(SUM(CASE WHEN red.status = 'redeemed'
             THEN red.discount_cents ELSE 0 END) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           ), 0)::bigint AS today_coupon_discount_cents,
           COALESCE(SUM(CASE WHEN red.status = 'redeemed'
             THEN red.discount_cents ELSE 0 END) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           ), 0)::bigint AS week_coupon_discount_cents,
           COALESCE(SUM(CASE WHEN red.status = 'redeemed'
             THEN red.discount_cents ELSE 0 END), 0)::bigint
             AS total_coupon_discount_cents,

           COALESCE(SUM(COALESCE(offer_use.waived_commission_cents, 0)) FILTER (
             WHERE r.completed_at >= $1 AND r.completed_at < $2
           ), 0)::bigint AS today_waived_commission_cents,
           COALESCE(SUM(COALESCE(offer_use.waived_commission_cents, 0)) FILTER (
             WHERE r.completed_at >= $3 AND r.completed_at < $2
           ), 0)::bigint AS week_waived_commission_cents,
           COALESCE(SUM(COALESCE(offer_use.waived_commission_cents, 0)), 0)::bigint
             AS total_waived_commission_cents
         FROM rides r
         LEFT JOIN promo_coupon_redemptions red ON red.ride_id = r.id
         LEFT JOIN driver_commission_offer_uses offer_use ON offer_use.ride_id = r.id
         WHERE r.status = 'completed'`,
        [todayStart, tomorrowStart, weekStart],
      ),
      many(
        `SELECT status,
                COUNT(*)::int AS total_count,
                COUNT(*) FILTER (
                  WHERE created_at >= $1 AND created_at < $2
                )::int AS today_count
         FROM rides
         GROUP BY status
         ORDER BY status`,
        [todayStart, tomorrowStart],
      ),
      one(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE role = 'rider')::int AS riders,
           COUNT(*) FILTER (WHERE role = 'admin')::int AS admins,
           COUNT(*) FILTER (WHERE is_active = FALSE)::int AS disabled,
           COUNT(*) FILTER (WHERE is_driver = TRUE)::int AS driver_enabled,
           COUNT(*) FILTER (
             WHERE role <> 'admin' AND (role = 'driver' OR is_driver = TRUE)
           )::int AS drivers,
           COUNT(*) FILTER (
             WHERE role <> 'admin' AND (role = 'driver' OR is_driver = TRUE)
               AND driver_verification_status = 'verified'
           )::int AS verified_drivers,
           COUNT(*) FILTER (
             WHERE role <> 'admin' AND (role = 'driver' OR is_driver = TRUE)
               AND driver_verification_status = 'pending'
           )::int AS drivers_pending_verification_status,
           COUNT(*) FILTER (
             WHERE role <> 'admin' AND (role = 'driver' OR is_driver = TRUE)
               AND driver_verification_status = 'unverified'
           )::int AS unverified_drivers,
           COUNT(*) FILTER (
             WHERE role <> 'admin' AND (role = 'driver' OR is_driver = TRUE)
               AND driver_verification_status = 'rejected'
           )::int AS rejected_drivers,
           COALESCE(SUM(wallet_balance_cents), 0)::bigint AS wallet_balance_cents
         FROM users`,
      ),
      one(
        `SELECT
           (SELECT COUNT(*)::int FROM withdrawal_requests
             WHERE status = 'pending') AS pending_withdrawals,
           (SELECT COALESCE(SUM(amount_cents), 0)::bigint FROM withdrawal_requests
             WHERE status = 'pending') AS pending_withdrawal_amount_cents,
           (SELECT COUNT(*)::int FROM driver_verifications
             WHERE status = 'pending') AS pending_driver_reviews,
           (SELECT COUNT(*)::int FROM support_messages
             WHERE status = 'open') AS open_support,
           (SELECT COUNT(*)::int FROM support_messages
             WHERE status = 'in_progress') AS in_progress_support,
           (SELECT COUNT(*)::int FROM safety_alerts
             WHERE status = 'open') AS open_safety_alerts,
           (SELECT COUNT(*)::int FROM safety_alerts
             WHERE status = 'acknowledged') AS acknowledged_safety_alerts,
           (SELECT COUNT(*)::int FROM lost_item_reports
             WHERE status = 'open') AS open_lost_items,
           (SELECT COUNT(*)::int FROM lost_item_reports
             WHERE status = 'found') AS found_lost_items`,
      ),
      one(
        `WITH usage AS (
           SELECT coupon_id,
                  COUNT(*) FILTER (
                    WHERE status IN ('reserved', 'redeemed')
                  )::int AS usage_count,
                  COUNT(*) FILTER (WHERE status = 'reserved')::int AS reserved_count,
                  COUNT(*) FILTER (WHERE status = 'redeemed')::int AS redeemed_count,
                  COUNT(*) FILTER (WHERE status = 'released')::int AS released_count,
                  COALESCE(SUM(discount_cents) FILTER (
                    WHERE status = 'redeemed'
                  ), 0)::bigint AS redeemed_discount_cents
           FROM promo_coupon_redemptions
           GROUP BY coupon_id
         ), enriched AS (
           SELECT c.*,
                  COALESCE(u.usage_count, 0) AS usage_count,
                  COALESCE(u.reserved_count, 0) AS reserved_count,
                  COALESCE(u.redeemed_count, 0) AS redeemed_count,
                  COALESCE(u.released_count, 0) AS released_count,
                  COALESCE(u.redeemed_discount_cents, 0) AS redeemed_discount_cents
           FROM promo_coupons c
           LEFT JOIN usage u ON u.coupon_id = c.id
         )
         SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted,
           COUNT(*) FILTER (
             WHERE deleted_at IS NULL AND is_active = TRUE
           )::int AS active_flag_count,
           COUNT(*) FILTER (
             WHERE deleted_at IS NULL AND is_active = TRUE
               AND (starts_at IS NULL OR starts_at <= $1)
               AND (ends_at IS NULL OR ends_at > $1)
               AND (usage_limit_total IS NULL OR usage_count < usage_limit_total)
           )::int AS active_now,
           COUNT(*) FILTER (
             WHERE deleted_at IS NULL AND is_active = TRUE
               AND (starts_at IS NULL OR starts_at <= $1)
               AND (ends_at IS NULL OR ends_at > $1)
               AND usage_limit_total IS NOT NULL
               AND usage_count >= usage_limit_total
           )::int AS exhausted_count,
           COALESCE(SUM(reserved_count), 0)::int AS reserved_usages,
           COALESCE(SUM(redeemed_count), 0)::int AS redeemed_usages,
           COALESCE(SUM(released_count), 0)::int AS released_usages,
           COALESCE(SUM(usage_count), 0)::int AS usage_count,
           COALESCE(SUM(redeemed_discount_cents), 0)::bigint
             AS redeemed_discount_cents
         FROM enriched`,
        [bounds.now],
      ),
      one(
        `SELECT s.new_driver_offer_enabled,
                s.new_driver_commission_free_rides,
                s.updated_by,
                s.updated_at,
                COUNT(u.id)::int AS consumed_rides,
                COUNT(DISTINCT u.driver_id)::int AS drivers_used,
                COALESCE(SUM(u.waived_commission_cents), 0)::bigint
                  AS waived_commission_cents
         FROM promo_settings s
         LEFT JOIN driver_commission_offer_uses u ON TRUE
         WHERE s.id = 1
         GROUP BY s.id, s.new_driver_offer_enabled,
                  s.new_driver_commission_free_rides, s.updated_by, s.updated_at`,
      ),
    ]);

  const money = numericRow(moneyRow);
  function moneyPeriod(prefix) {
    const commission = money[`${prefix}_commission_cents`] || 0;
    const collected = money[`${prefix}_collected_commission_cents`] || 0;
    const cashDue = money[`${prefix}_cash_commission_due_cents`] || 0;
    const couponDiscount = money[`${prefix}_coupon_discount_cents`] || 0;
    const loyaltyDiscount = money[`${prefix}_loyalty_discount_cents`] || 0;
    return {
      completed_rides: money[`${prefix}_completed_rides`] || 0,
      gross_fare_cents: money[`${prefix}_gross_fare_cents`] || 0,
      gross_fare: egp(money[`${prefix}_gross_fare_cents`] || 0),
      commission_cents: commission,
      commission: egp(commission),
      collected_commission_cents: collected,
      collected_commission: egp(collected),
      cash_commission_due_cents: cashDue,
      cash_commission_due: egp(cashDue),
      unclassified_commission_cents: commission - collected - cashDue,
      driver_earnings_cents: money[`${prefix}_driver_earnings_cents`] || 0,
      driver_earnings: egp(money[`${prefix}_driver_earnings_cents`] || 0),
      loyalty_discount_cents: loyaltyDiscount,
      coupon_discount_cents: couponDiscount,
      coupon_discount: egp(couponDiscount),
      waived_commission_cents: money[`${prefix}_waived_commission_cents`] || 0,
      net_commission_after_coupon_cents: commission - couponDiscount,
      net_commission_after_coupon_and_loyalty_cents:
        commission - couponDiscount - loyaltyDiscount,
    };
  }

  const todayByStatus = Object.fromEntries(RIDE_STATUSES.map((status) => [status, 0]));
  const totalByStatus = Object.fromEntries(RIDE_STATUSES.map((status) => [status, 0]));
  for (const row of statusRows || []) {
    if (!Object.hasOwn(totalByStatus, row.status)) continue;
    todayByStatus[row.status] = Number(row.today_count || 0);
    totalByStatus[row.status] = Number(row.total_count || 0);
  }
  const sumValues = (object) => Object.values(object).reduce((sum, value) => sum + value, 0);

  const users = numericRow(usersRow);
  const queues = numericRow(queuesRow);
  const coupons = numericRow(couponsRow);
  const offerSettings = settingsPayload(offerRow);

  return {
    generated_at: bounds.now.toISOString(),
    timezone: bounds.timeZone,
    commission_percent: Number(commissionPercent ?? 15),
    periods: {
      today: {
        start_at: todayStart.toISOString(),
        end_at_exclusive: tomorrowStart.toISOString(),
        definition: 'اليوم التقويمي الحالي في Africa/Cairo',
      },
      week: {
        start_at: weekStart.toISOString(),
        end_at_exclusive: tomorrowStart.toISOString(),
        definition: 'آخر 7 أيام تقويمية شاملة اليوم الحالي في Africa/Cairo',
      },
    },
    money: {
      today: moneyPeriod('today'),
      week: moneyPeriod('week'),
      total: moneyPeriod('total'),
    },
    rides: {
      today: {
        total: sumValues(todayByStatus),
        by_status: todayByStatus,
        completed_in_period: money.today_completed_rides || 0,
      },
      total: {
        total: sumValues(totalByStatus),
        by_status: totalByStatus,
        completed_in_period: money.total_completed_rides || 0,
      },
      waiting_now: totalByStatus.requested,
      active_now: totalByStatus.accepted + totalByStatus.arrived + totalByStatus.started,
    },
    users: {
      ...users,
      wallet_balance: egp(users.wallet_balance_cents || 0),
      pending_driver_reviews: queues.pending_driver_reviews || 0,
    },
    queues: {
      ...queues,
      pending_withdrawal_amount: egp(queues.pending_withdrawal_amount_cents || 0),
      unresolved_support:
        (queues.open_support || 0) + (queues.in_progress_support || 0),
      unresolved_safety_alerts:
        (queues.open_safety_alerts || 0) + (queues.acknowledged_safety_alerts || 0),
      unresolved_lost_items:
        (queues.open_lost_items || 0) + (queues.found_lost_items || 0),
    },
    coupons: {
      ...coupons,
      active_coupons: coupons.active_now || 0,
      redeemed_discount: egp(coupons.redeemed_discount_cents || 0),
    },
    driver_offer: {
      ...offerSettings,
      consumed_rides: Number(offerRow?.consumed_rides || 0),
      drivers_used: Number(offerRow?.drivers_used || 0),
      waived_commission_cents: Number(offerRow?.waived_commission_cents || 0),
      waived_commission: egp(offerRow?.waived_commission_cents || 0),
    },
    definitions: {
      money_periods:
        'أرقام المال لرحلات status=completed فقط، وتُنسب لليوم/الأسبوع بـ rides.completed_at. الإجمالي يشمل كل الرحلات المكتملة حتى لو completed_at فارغ في بيانات قديمة.',
      commission:
        'commission_cents هو SUM(rides.commission_cents) للرحلات المكتملة. لا يُستنتج من wallet_transactions لأنها لا تحتوي حركة عمولة مستقلة، والفرق بين خصم العميل وإضافة السائق يتأثر بالنقاط والكوبونات وحصص التقسيم.',
      collected_commission:
        'عمولة رحلات مكتملة payment_method=wallet وpayment_status=paid؛ أي محتجزة داخل تسوية المحفظة الداخلية، وليست بالضرورة نقدًا في حساب بنكي.',
      cash_commission_due:
        'عمولة رحلات مكتملة payment_method=cash وpayment_status=cash_due؛ مبلغ مستحق على السائق للمنصة حسب حالة الدفع الحالية.',
      gross_fare:
        'SUM(COALESCE(final_price, price) * 100) للرحلات المكتملة، قبل خصم الكوبون/النقاط.',
      coupon_and_loyalty_net:
        'net_commission_after_coupon يطرح خصم الكوبونات redeemed المرتبطة برحلات مكتملة في الفترة من العمولة، ونسخة and_loyalty تطرح أيضًا loyalty_discount_cents. هذه ليست أرباحًا محاسبية صافية لأن مصروفات التشغيل غير موجودة في قاعدة البيانات.',
      waived_commission:
        'waived_commission_cents عمولة متنازل عنها بعرض السائق الجديد؛ commission_cents لتلك الرحلات صفر أصلًا، فلا تُطرح مرة أخرى من العمولة.',
      rides_today:
        'rides.today.by_status رحلات أُنشئت اليوم بـ rides.created_at حسب حالتها الحالية الآن، بينما money.today.completed_rides رحلات اكتملت اليوم بـ completed_at؛ لذلك قد يختلف العددان.',
      users_and_drivers:
        'drivers هم role=driver أو is_driver=true مع استبعاد admin. verified_drivers من users.driver_verification_status=verified، وpending_driver_reviews من driver_verifications.status=pending (طابور المراجعة الفعلي).',
      queues:
        'السحب المعلقة withdrawal_requests.status=pending. الدعم المفتوح support_messages.status=open، والأمان المفتوح safety_alerts.status=open، والمفقودات المفتوحة lost_item_reports.status=open؛ وحقول unresolved تضيف in_progress/acknowledged/found على الترتيب.',
      coupons:
        'active_now كوبونات غير محذوفة ومفعلة وداخل فترة الصلاحية الآن ولم تصل لحد الاستخدام الإجمالي. usage_count هو reserved+redeemed، وreleased لا يُحسب ضمن الحدود.',
      driver_offer:
        'consumed_rides عدد صفوف driver_commission_offer_uses، وwaived_commission_cents مجموع العمولة المتنازل عنها فيها.',
    },
  };
}

function createPromosRouter({
  query,
  one,
  many,
  tx,
  requireAuth,
  requireAdmin,
  commissionPercent = 15,
  now = Date.now,
  timeZone = DEFAULT_TIME_ZONE,
} = {}) {
  if (typeof one !== 'function' || typeof many !== 'function') {
    throw new Error('createPromosRouter يحتاج one وmany');
  }
  const router = express.Router();
  const zone = validTimeZone(timeZone);
  const helpers = createPromoHelpers({
    query, one, many, tx, commissionPercent, now, timeZone: zone,
  });
  const requireAuthMw = typeof requireAuth === 'function'
    ? requireAuth
    : (req, res, next) => (req.user
      ? next()
      : res.status(401).json({ error: 'لازم تسجل دخولك الأول' }));
  const requireAdminMw = typeof requireAdmin === 'function'
    ? requireAdmin
    : (req, res, next) => (req.user?.role === 'admin'
      ? next()
      : res.status(403).json({ error: 'الصفحة دي للإدارة بس' }));

  async function withTx(fn) {
    if (typeof tx === 'function') return tx(fn);
    return fn(undefined);
  }

  function route(fn) {
    return async (req, res, next) => {
      try {
        return await fn(req, res, next);
      } catch (err) {
        if (err instanceof PromoError) {
          return res.status(err.status).json({ error: err.message, code: err.code });
        }
        return next(err);
      }
    };
  }

  async function couponWithCountsById(id, client) {
    return one(
      `SELECT c.*,
              COUNT(r.id) FILTER (WHERE r.status = 'reserved')::int AS reserved_count,
              COUNT(r.id) FILTER (WHERE r.status = 'redeemed')::int AS redeemed_count,
              COUNT(r.id) FILTER (WHERE r.status = 'released')::int AS released_count,
              COUNT(r.id) FILTER (
                WHERE r.status IN ('reserved', 'redeemed')
              )::int AS usage_count
       FROM promo_coupons c
       LEFT JOIN promo_coupon_redemptions r ON r.coupon_id = c.id
       WHERE c.id = $1
       GROUP BY c.id`,
      [id],
      client,
    );
  }

  function couponParams(value, adminId, at) {
    return [
      value.code, value.title, value.description, value.discount_type,
      value.discount_percent_bps, value.discount_amount_cents,
      value.max_discount_cents, value.min_fare_cents, value.starts_at,
      value.ends_at, value.usage_limit_total, value.usage_limit_per_user,
      value.is_active, adminId, at,
    ];
  }

  // ---------- معاينة العميل: لا استهلاك ----------
  async function validateCouponHandler(req, res) {
    try {
      const result = await helpers.previewCoupon({
        userId: req.user.id,
        code: req.body?.code ?? req.body?.coupon_code,
        fare_cents: req.body?.fare_cents,
        fare_egp: req.body?.fare_egp,
        fare: req.body?.fare,
        price: req.body?.price,
        other_discount_cents: req.body?.other_discount_cents,
      });
      return res.json({
        ...result,
        discount_egp: result.discount,
        final_fare_egp: result.payable,
        final_fare: result.payable,
      });
    } catch (err) {
      if (err instanceof PromoError) {
        return res.status(err.status).json({
          valid: false, consumed: false, error: err.message, code: err.code,
        });
      }
      throw err;
    }
  }
  router.post('/features/coupons/validate', requireAuthMw, route(validateCouponHandler));
  router.post('/features/coupons/preview', requireAuthMw, route(validateCouponHandler));
  router.post('/coupons/preview', requireAuthMw, route(validateCouponHandler));
  router.post('/coupons/validate', requireAuthMw, route(validateCouponHandler));

  // ---------- إدارة الكوبونات ----------
  router.get('/admin/coupons', requireAuthMw, requireAdminMw, route(async (req, res) => {
    const includeDeleted = ['1', 'true'].includes(String(req.query.include_deleted || ''));
    let active = null;
    if (req.query.active !== undefined) {
      if (['1', 'true'].includes(String(req.query.active))) active = true;
      else if (['0', 'false'].includes(String(req.query.active))) active = false;
      else throw promoError(400, 'invalid_filter', 'فلتر التفعيل مش صحيح');
    }
    const q = String(req.query.q || '').trim().slice(0, 100);
    const requestedLimit = integerValue(req.query.limit);
    const limit = requestedLimit == null
      ? 100 : Math.min(200, Math.max(1, requestedLimit));
    const rows = await many(
      `SELECT c.*,
              COUNT(r.id) FILTER (WHERE r.status = 'reserved')::int AS reserved_count,
              COUNT(r.id) FILTER (WHERE r.status = 'redeemed')::int AS redeemed_count,
              COUNT(r.id) FILTER (WHERE r.status = 'released')::int AS released_count,
              COUNT(r.id) FILTER (
                WHERE r.status IN ('reserved', 'redeemed')
              )::int AS usage_count
       FROM promo_coupons c
       LEFT JOIN promo_coupon_redemptions r ON r.coupon_id = c.id
       WHERE ($1::boolean OR c.deleted_at IS NULL)
         AND ($2::boolean IS NULL OR c.is_active = $2)
         AND ($3 = '' OR c.code ILIKE '%' || $3 || '%'
              OR COALESCE(c.title, '') ILIKE '%' || $3 || '%')
       GROUP BY c.id
       ORDER BY c.id DESC
       LIMIT $4`,
      [includeDeleted, active, q, limit],
    );
    return res.json({ coupons: rows.map(couponPayload) });
  }));

  router.post('/admin/coupons', requireAuthMw, requireAdminMw, route(async (req, res) => {
    const value = normalizeCouponInput(req.body, { timeZone: zone });
    const at = resolveNow(now);
    let coupon;
    try {
      coupon = await one(
        `INSERT INTO promo_coupons
           (code, title, description, discount_type, discount_percent_bps,
            discount_amount_cents, max_discount_cents, min_fare_cents,
            starts_at, ends_at, usage_limit_total, usage_limit_per_user,
            is_active, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
         RETURNING *`,
        couponParams(value, req.user.id, at),
      );
    } catch (err) {
      if (err.code === '23505') {
        throw promoError(409, 'coupon_code_exists', 'كود الكوبون ده موجود بالفعل');
      }
      throw err;
    }
    return res.status(201).json({ coupon: couponPayload(coupon) });
  }));

  router.get('/admin/coupons/:id', requireAuthMw, requireAdminMw, route(async (req, res) => {
    const id = validId(req.params.id);
    if (!id) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
    const coupon = await couponWithCountsById(id);
    if (!coupon) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
    return res.json({ coupon: couponPayload(coupon) });
  }));

  router.patch('/admin/coupons/:id', requireAuthMw, requireAdminMw, route(async (req, res) => {
    const id = validId(req.params.id);
    if (!id) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
    const at = resolveNow(now);
    const updated = await withTx(async (client) => {
      const existing = await one(
        'SELECT * FROM promo_coupons WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!existing) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
      if (existing.deleted_at) {
        throw promoError(409, 'coupon_deleted', 'الكوبون المحذوف مش ممكن تعديله');
      }
      const value = normalizeCouponInput(req.body, { existing, timeZone: zone });
      if (value.code !== existing.code) {
        const counts = await helpers.usageCounts(id, null, client);
        const anyUsage = counts.reserved_count + counts.redeemed_count + counts.released_count;
        if (anyUsage > 0) {
          throw promoError(409, 'coupon_code_immutable_after_use', 'مش ممكن تغيير كود كوبون اتحجز أو اتستخدم قبل كده');
        }
      }
      // تعديل الشروط لا يغيّر حجوزات قائمة لأن كل حجز يحتفظ بلقطة شروطه.
      return one(
        `UPDATE promo_coupons
         SET code = $1, title = $2, description = $3, discount_type = $4,
             discount_percent_bps = $5, discount_amount_cents = $6,
             max_discount_cents = $7, min_fare_cents = $8, starts_at = $9,
             ends_at = $10, usage_limit_total = $11,
             usage_limit_per_user = $12, is_active = $13, updated_at = $15
         WHERE id = $16
         RETURNING *`,
        [...couponParams(value, existing.created_by, at), id],
        client,
      );
    });
    const withCounts = await couponWithCountsById(updated.id);
    return res.json({ coupon: couponPayload(withCounts || updated) });
  }));

  async function setCouponActive(req, res, active) {
    const id = validId(req.params.id);
    if (!id) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
    const at = resolveNow(now);
    const updated = await withTx(async (client) => {
      const existing = await one(
        'SELECT * FROM promo_coupons WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!existing) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
      if (existing.deleted_at && active) {
        throw promoError(409, 'coupon_deleted', 'الكوبون المحذوف مش ممكن تفعيله');
      }
      return one(
        `UPDATE promo_coupons
         SET is_active = $1, updated_at = $2
         WHERE id = $3
         RETURNING *`,
        [active, at, id],
        client,
      );
    });
    const withCounts = await couponWithCountsById(updated.id);
    return res.json({ coupon: couponPayload(withCounts || updated) });
  }

  router.post(
    '/admin/coupons/:id/activate',
    requireAuthMw, requireAdminMw,
    route((req, res) => setCouponActive(req, res, true)),
  );
  router.post(
    '/admin/coupons/:id/deactivate',
    requireAuthMw, requireAdminMw,
    route((req, res) => setCouponActive(req, res, false)),
  );

  router.delete('/admin/coupons/:id', requireAuthMw, requireAdminMw, route(async (req, res) => {
    const id = validId(req.params.id);
    if (!id) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
    const at = resolveNow(now);
    const result = await withTx(async (client) => {
      const existing = await one(
        'SELECT * FROM promo_coupons WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!existing) throw promoError(404, 'coupon_not_found', 'الكوبون مش موجود');
      const counts = await helpers.usageCounts(id, null, client);
      if (existing.deleted_at) {
        return { coupon: existing, alreadyDeleted: true, counts };
      }
      // حذف آمن: soft delete فقط. التاريخ والحجوزات القائمة تبقى،
      // والحجز القائم يُحترم عند الإكمال أو يتحرر عند الإلغاء، لكن
      // لا حجوزات/معاينات جديدة بعد الحذف. الكود يظل محجوزًا ولا يُعاد.
      const coupon = await one(
        `UPDATE promo_coupons
         SET is_active = FALSE, deleted_at = $1, updated_at = $1
         WHERE id = $2
         RETURNING *`,
        [at, id],
        client,
      );
      return { coupon, alreadyDeleted: false, counts };
    });
    const withCounts = await couponWithCountsById(result.coupon.id);
    return res.json({
      ok: true,
      deleted: true,
      already_deleted: result.alreadyDeleted,
      soft_delete: true,
      reserved_honored_count: result.counts.reserved_count,
      coupon: couponPayload(withCounts || result.coupon),
    });
  }));

  // ---------- عرض السائقين الجدد ----------
  async function driverOfferAdminPayload(client) {
    const row = await one(
      `SELECT s.new_driver_offer_enabled,
              s.new_driver_commission_free_rides,
              s.updated_by,
              s.updated_at,
              COUNT(u.id)::int AS consumed_rides,
              COUNT(DISTINCT u.driver_id)::int AS drivers_used,
              COALESCE(SUM(u.waived_commission_cents), 0)::bigint
                AS waived_commission_cents
       FROM promo_settings s
       LEFT JOIN driver_commission_offer_uses u ON TRUE
       WHERE s.id = 1
       GROUP BY s.id, s.new_driver_offer_enabled,
                s.new_driver_commission_free_rides, s.updated_by, s.updated_at`,
      [],
      client,
    );
    return {
      ...settingsPayload(row),
      consumed_rides: Number(row?.consumed_rides || 0),
      drivers_used: Number(row?.drivers_used || 0),
      waived_commission_cents: Number(row?.waived_commission_cents || 0),
      waived_commission: egp(row?.waived_commission_cents || 0),
    };
  }

  router.get('/admin/driver-offer', requireAuthMw, requireAdminMw, route(async (req, res) => {
    return res.json({ driver_offer: await driverOfferAdminPayload() });
  }));

  router.patch('/admin/driver-offer', requireAuthMw, requireAdminMw, route(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw promoError(400, 'invalid_driver_offer', 'بيانات عرض السائقين مش صحيحة');
    }
    const countField = readIntegerField(req.body, [
      'new_driver_commission_free_rides',
      'free_commission_rides',
      'commission_free_rides',
      'free_rides',
    ]);
    if (countField.invalid) {
      throw promoError(400, 'invalid_driver_offer', 'عدد الرحلات بلا عمولة لازم يكون رقمًا صحيحًا');
    }
    const enabledField = pickField(req.body, [
      'new_driver_offer_enabled', 'enabled', 'is_active', 'active',
    ]);
    if (enabledField.present && typeof enabledField.value !== 'boolean') {
      throw promoError(400, 'invalid_driver_offer', 'حالة تفعيل العرض لازم تكون boolean');
    }
    if (!countField.present && !enabledField.present) {
      throw promoError(400, 'invalid_driver_offer', 'ابعت عدد الرحلات بلا عمولة أو حالة التفعيل');
    }
    const at = resolveNow(now);
    const payload = await withTx(async (client) => {
      const existing = await one(
        'SELECT * FROM promo_settings WHERE id = 1 FOR UPDATE',
        [],
        client,
      );
      const current = settingsPayload(existing);
      const count = countField.present
        ? countField.value
        : current.new_driver_commission_free_rides;
      if (!Number.isInteger(count) || count < 0 || count > MAX_FREE_COMMISSION_RIDES) {
        throw promoError(
          400,
          'invalid_driver_offer',
          `عدد الرحلات بلا عمولة لازم يكون بين صفر و${MAX_FREE_COMMISSION_RIDES}`,
        );
      }
      let enabled = enabledField.present
        ? enabledField.value
        : current.new_driver_offer_enabled;
      if (!enabledField.present && countField.present) enabled = count > 0;
      if (enabled && count <= 0) {
        throw promoError(400, 'invalid_driver_offer', 'تفعيل العرض محتاج عدد رحلات أكبر من صفر');
      }
      await one(
        `INSERT INTO promo_settings
           (id, new_driver_offer_enabled, new_driver_commission_free_rides,
            updated_by, updated_at)
         VALUES (1,$1,$2,$3,$4)
         ON CONFLICT (id) DO UPDATE
           SET new_driver_offer_enabled = EXCLUDED.new_driver_offer_enabled,
               new_driver_commission_free_rides =
                 EXCLUDED.new_driver_commission_free_rides,
               updated_by = EXCLUDED.updated_by,
               updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [enabled, count, req.user.id, at],
        client,
      );
      return driverOfferAdminPayload(client);
    });
    return res.json({ driver_offer: payload });
  }));

  router.get(
    '/features/driver-commission-offer',
    requireAuthMw,
    route(async (req, res) => {
      const result = await helpers.previewDriverCommissionOffer({
        driverId: req.user.id,
      });
      return res.json({ driver_offer: result });
    }),
  );

  // ---------- لوحة الأدمن الموسعة ----------
  router.get('/admin/dashboard', requireAuthMw, requireAdminMw, route(async (req, res) => {
    const dashboard = await buildAdminDashboard({
      one, many, now, timeZone: zone, commissionPercent,
    });
    return res.json(dashboard);
  }));

  // للمنسق: helpers مربوطة بنفس DB dependencies، من غير إعادة تمريرها.
  router.promoHelpers = helpers;
  router.ensurePromosSchema = () => ensurePromosSchema({ query });
  return router;
}

function standaloneHelper(name) {
  return (deps = {}) => createPromoHelpers(deps)[name](deps);
}

module.exports = {
  createPromosRouter,
  createPromoHelpers,
  ensurePromosSchema,
  PROMOS_SCHEMA_SQL,
  PromoError,
  calculateCouponDiscountCents,
  normalizeCouponCode,
  dashboardPeriodBounds,
  buildAdminDashboard,
  previewCoupon: standaloneHelper('previewCoupon'),
  validateCoupon: standaloneHelper('previewCoupon'),
  reserveCoupon: standaloneHelper('reserveCoupon'),
  repriceCouponReservation: standaloneHelper('repriceCouponReservation'),
  redeemCouponForRide: standaloneHelper('redeemCouponForRide'),
  releaseCouponForRide: standaloneHelper('releaseCouponForRide'),
  previewDriverCommissionOffer: standaloneHelper('previewDriverCommissionOffer'),
  consumeDriverCommissionOffer: standaloneHelper('consumeDriverCommissionOffer'),
};
