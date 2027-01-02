'use strict';
// إلغاء المشوار بأسباب + منع التحايل على عمولة المنصة:
// العميل أو السائق يقدر يلغي لسبب حقيقي (عطل عربية، ظرف طارئ...)،
// لكن الإلغاء بعد ما السائق يقبل/يوصل بيتسجل بمين لغى وإمتى وبُعد
// السائق عن نقطة الانطلاق، وبيتحسب له درجة اشتباه. الإلغاء المشبوه
// (بعد الوصول، أو السائق جنب العميل، أو نفس الطرفين بيكرروا الإلغاء،
// أو كلام في الشات عن الاتفاق بره المنصة) بيروح لمراجعة الإدارة،
// والطرف التاني بيوصله سؤال: ركبت فعلًا ولا لأ؟ لو ركب ودفع كاش
// بره المنصة، العمولة بتتفرض على السائق وتدخل في مستحقاته.

const RIDER_CANCEL_REASONS = {
  changed_mind: 'غيّرت رأيي / مش محتاج المشوار',
  driver_late: 'الكابتن اتأخر عليّا',
  wrong_pickup: 'نقطة الانطلاق غلط',
  emergency: 'ظرف طارئ',
  price: 'السعر مش مناسب',
  other: 'سبب تاني',
};
const DRIVER_CANCEL_REASONS = {
  vehicle_breakdown: 'عطل في العربية',
  emergency: 'ظرف طارئ',
  rider_unreachable: 'العميل مش بيرد / مش موجود',
  unsafe_pickup: 'نقطة الانطلاق مش آمنة أو مش واضحة',
  road_closed: 'الطريق مقفول / زحمة شديدة',
  other: 'سبب تاني',
};
const CANCEL_REASON_LABELS = { ...RIDER_CANCEL_REASONS, ...DRIVER_CANCEL_REASONS };

// كلمات في شات الرحلة تدل على اتفاق بره المنصة عشان العمولة ما تتدفعش.
// بنطبّع الأرقام العربية والهمزات والتطويل قبل الفحص عشان التحايل
// بالإملاء أو بفصل أرقام الموبايل ما يعديش.
function normalizeChatText(value) {
  return String(value || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ـ/g, '')
    .toLowerCase();
}

const OFF_PLATFORM_PATTERNS = [
  /(بره|برا|خارج)\s*(المنصه|التطبيق|الابليكيشن|الابلكيشن)/,
  /(الغ[يي]|نلغي|الغاء|كنسل|cancel)\s*(المشوار|الرحله|الطلب|الرحلة)?/,
  /(من\s*غير|بدون|بلاش|مش\s*هندفع|متدفعش|ما\s*تدفعش)\s*(عموله|المنصه|التطبيق)?/,
  /واتساب|واتس|whatsapp|wa\.me|تليجرام|telegram|t\.me/i,
  /(كلمني|اتصل\s*بيا|رن\s*عليا)\s*(على|بره|برا|خاص)?/,
  /(رقمي|موبايلي|تلفوني|تليفوني)\s*(هو)?\s*0?1/,
  /(?:\+?20[\s().-]*)?01[0125](?:[\s().-]*\d){8}/,
  /(نتقابل|قابلني|هستناك)\s*(بره|برا)(\s|$)/,
];

function reasonsFor(role) {
  return role === 'driver' ? DRIVER_CANCEL_REASONS : RIDER_CANCEL_REASONS;
}

// السبب إلزامي أول ما يبقى فيه سائق مرتبط بالمشوار (accepted/arrived)،
// واختياري قبل ما حد يقبل (requested). «سبب تاني» لازم معاه توضيح.
function validateCancelInput({ role, status, reason, note } = {}) {
  const reasons = reasonsFor(role);
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  if (note !== undefined && note !== null && typeof note !== 'string') {
    return { error: 'توضيح الإلغاء لازم يكون نص' };
  }
  if (!reason) {
    if (status === 'requested') return { reason: 'changed_mind', note: cleanNote || null };
    return { error: 'اختار سبب الإلغاء الأول عشان الطرف التاني والإدارة يعرفوا حصل إيه' };
  }
  if (!Object.hasOwn(reasons, reason)) {
    return { error: 'سبب الإلغاء مش صحيح، اختار سبب من القائمة' };
  }
  if (reason === 'other' && cleanNote.length < 3) {
    return { error: 'اكتب توضيح بسيط لسبب الإلغاء' };
  }
  // الأسباب اللي ممكن تتقال للتحايل لازم لها شرح قابل للمراجعة،
  // مش اختيار من القائمة وخلاص.
  if (['vehicle_breakdown', 'emergency'].includes(reason) && cleanNote.length < 5) {
    return { error: 'اكتب توضيح بسيط للإدارة: إيه اللي حصل بالظبط؟' };
  }
  return { reason, note: cleanNote || null };
}

function haversineKm(aLat, aLng, bLat, bLng) {
  const vals = [aLat, aLng, bLat, bLng].map(Number);
  if (vals.some((v) => !Number.isFinite(v))) return null;
  const [lat1, lng1, lat2, lng2] = vals;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function chatSuggestsOffPlatform(messages) {
  return (messages || []).some((m) => {
    const body = typeof m === 'string' ? m : m?.body;
    return typeof body === 'string'
      && OFF_PLATFORM_PATTERNS.some((re) => re.test(normalizeChatText(body)));
  });
}

// درجة اشتباه من 0 لـ100. مش عقوبة لوحدها: >=40 يعني مراجعة إدارة،
// والعمولة ما تتفرضش غير باعتراف الطرف التاني إنه ركب أو بقرار الإدارة.
function assessCancellation({
  statusAtCancel,
  driverDistanceToPickupKm = null,
  minutesSinceAccepted = null,
  pairPriorCancels30d = 0,
  driverPriorSuspiciousCancels30d = 0,
  chatOffPlatform = false,
  trackingAgeSeconds = null,
  trackingAccuracyM = null,
  hasTracking = null,
} = {}) {
  if (!['accepted', 'arrived'].includes(statusAtCancel)) {
    return {
      score: 0, level: 'none', flags: [], needsReview: false,
      automaticCommission: false,
    };
  }
  let score = 0;
  const flags = [];
  if (statusAtCancel === 'arrived') {
    score += 40;
    flags.push('cancelled_after_arrival');
  }
  if (driverDistanceToPickupKm !== null && driverDistanceToPickupKm <= 0.3) {
    score += 30;
    flags.push('driver_near_pickup');
  } else if (driverDistanceToPickupKm !== null && driverDistanceToPickupKm <= 1) {
    score += 15;
    flags.push('driver_close_to_pickup');
  }
  if (minutesSinceAccepted !== null && minutesSinceAccepted <= 2) {
    score += 10;
    flags.push('cancelled_right_after_accept');
  }
  if (pairPriorCancels30d >= 2) {
    score += 40;
    flags.push('same_pair_repeated_cancels');
  } else if (pairPriorCancels30d === 1) {
    score += 25;
    flags.push('same_pair_cancelled_before');
  }
  if (driverPriorSuspiciousCancels30d >= 4) {
    score += 35;
    flags.push('driver_many_suspicious_cancels');
  } else if (driverPriorSuspiciousCancels30d >= 2) {
    score += 20;
    flags.push('driver_repeated_suspicious_cancels');
  }
  if (chatOffPlatform) {
    score += 40;
    flags.push('chat_off_platform');
  }
  // قطع التتبع قبل الإلغاء علامة مستقلة: السائق المفروض بيبعت كل
  // 5 ثواني، فغياب الموقع أو قدمه بيخلي «كنت بعيد» غير قابلة للإثبات.
  const trackingKnown = hasTracking !== null
    ? hasTracking === true
    : driverDistanceToPickupKm !== null;
  if (!trackingKnown) {
    score += 25;
    flags.push('tracking_missing_before_cancel');
  } else if (trackingAgeSeconds !== null && trackingAgeSeconds > 120) {
    score += 25;
    flags.push('tracking_stale_before_cancel');
  } else if (trackingAgeSeconds !== null && trackingAgeSeconds > 60) {
    score += 15;
    flags.push('tracking_stale_before_cancel');
  }
  if (trackingAccuracyM !== null && trackingAccuracyM > 500) {
    score += 10;
    flags.push('tracking_poor_accuracy');
  }
  score = Math.min(100, score);
  const level = score >= 70 ? 'high' : score >= 40 ? 'suspicious' : score > 0 ? 'low' : 'none';
  // عمولة تلقائية قابلة للإعفاء من الإدارة عند دليل قوي: الوصول
  // المعلن، أو موقع حديث دقيق جنب العميل. كده الإلغاء الشكلي بعد
  // المقابلة ما يوفرش العمولة حتى لو الطرفين سكتوا.
  const freshAccurateNearPickup = driverDistanceToPickupKm !== null
    && driverDistanceToPickupKm <= 0.3
    && (trackingAgeSeconds === null || trackingAgeSeconds <= 60)
    && (trackingAccuracyM === null || trackingAccuracyM <= 100);
  const automaticCommission = statusAtCancel === 'arrived' || freshAccurateNearPickup;
  return {
    score, level, flags,
    needsReview: score >= 40 || automaticCommission,
    automaticCommission,
  };
}

const FLAG_LABELS = {
  cancelled_after_arrival: 'الإلغاء حصل بعد ما الكابتن وصل',
  driver_near_pickup: 'الكابتن كان جنب نقطة الانطلاق (أقل من 300م)',
  driver_close_to_pickup: 'الكابتن كان قريب من نقطة الانطلاق (أقل من 1كم)',
  cancelled_right_after_accept: 'الإلغاء حصل بعد القبول بدقيقتين أو أقل',
  same_pair_repeated_cancels: 'نفس العميل والكابتن لغوا مشاوير مقبولة قبل كده أكتر من مرة',
  same_pair_cancelled_before: 'نفس العميل والكابتن لغوا مشوار مقبول قبل كده',
  driver_many_suspicious_cancels: 'الكابتن عنده إلغاءات مشبوهة كتير آخر 30 يوم',
  driver_repeated_suspicious_cancels: 'الكابتن عنده إلغاءات مشبوهة متكررة آخر 30 يوم',
  chat_off_platform: 'كلام في شات الرحلة عن الاتفاق بره المنصة',
  other_party_rode_anyway: 'الطرف التاني أكد إنه ركب ودفع بره المنصة',
  tracking_missing_before_cancel: 'مفيش موقع تتبع للسائق قبل الإلغاء',
  tracking_stale_before_cancel: 'تتبع السائق وقف أو قدم قبل الإلغاء',
  tracking_poor_accuracy: 'دقة موقع السائق كانت ضعيفة قبل الإلغاء',
  automatic_commission_hold: 'عمولة اتفرضت تلقائيًا بعد الوصول/القرب من العميل وبانتظار إعفاء الإدارة لو الإلغاء حقيقي',
};

const CANCELLATION_SCHEMA_SQL = `
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancelled_by_role TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_note TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_status TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_driver_distance_m INTEGER;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_suspicion_score INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_suspicion_flags JSONB NOT NULL DEFAULT '[]'::jsonb;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_review_status TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_commission_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_reviewed_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_review_note TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_other_response TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_other_responded_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_other_note TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_location_age_seconds INTEGER;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_location_accuracy_m INTEGER;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS cancel_commission_auto BOOLEAN NOT NULL DEFAULT FALSE;
  CREATE INDEX IF NOT EXISTS idx_rides_cancel_review
    ON rides(cancel_review_status, cancelled_at DESC)
    WHERE status = 'cancelled';
  CREATE INDEX IF NOT EXISTS idx_rides_pair_cancelled
    ON rides(rider_id, driver_id, cancelled_at DESC)
    WHERE status = 'cancelled';
`;

async function ensureCancellationSchema({ query }) {
  await query(CANCELLATION_SCHEMA_SQL);
  return true;
}

module.exports = {
  RIDER_CANCEL_REASONS,
  DRIVER_CANCEL_REASONS,
  CANCEL_REASON_LABELS,
  FLAG_LABELS,
  validateCancelInput,
  normalizeChatText,
  haversineKm,
  chatSuggestsOffPlatform,
  assessCancellation,
  ensureCancellationSchema,
};
