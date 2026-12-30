// قواعد نقية قابلة للاختبار: سعر مقترح، سعر العميل، اختيارات، محطات،
// نقاط ولاء، عمولة وصافي السواق. لا surge: السعر المتفق عليه يثبت عند القبول.
const PREFERENCE_FEES_EGP = { ac: 5, large_luggage: 10, pet: 10, wheelchair: 0, quiet: 0 };
const PREFERENCE_LABELS = {
  ac: 'عربية مكيفة', large_luggage: 'شنط كبيرة', pet: 'حيوان أليف',
  wheelchair: 'كرسي متحرك/مساعدة', quiet: 'رحلة هادية',
};
const STOP_FEE_EGP = 5;
const LOYALTY_POINTS_PER_EGP_VALUE = 10; // 100 نقطة = 10 جنيه
const LOYALTY_MAX_FARE_PERCENT = 20;
const REFERRAL_REWARD_CENTS = 2000; // 20 جنيه لكل طرف

function fareForKm(km) { return Math.max(15, Math.round(km * 8 + 10)); }

function normalizePreferences(value) {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of list) {
    const key = String(item || '').trim();
    if (!Object.hasOwn(PREFERENCE_FEES_EGP, key)) return null;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

function preferencesFeeEgp(preferences) {
  return (preferences || []).reduce((sum, key) => sum + (PREFERENCE_FEES_EGP[key] || 0), 0);
}

function suggestedPriceEgp({ routeKm, stops = [], preferences = [] }) {
  return fareForKm(routeKm) + stops.length * STOP_FEE_EGP + preferencesFeeEgp(preferences);
}

// سعر العميل: بين 50% و200% من المقترح، حد أدنى 15 جنيه، رقم صحيح.
function riderFareBounds(suggested) {
  return { min: Math.max(15, Math.ceil(suggested * 0.5)), max: Math.max(suggested * 2, suggested + 50) };
}
function validRiderFare(value, suggested) {
  if (value === undefined || value === null || value === '') return { fare: suggested, custom: false };
  const fare = Number(value);
  const { min, max } = riderFareBounds(suggested);
  if (!Number.isInteger(fare) || fare < min || fare > max) {
    return { error: `سعرك لازم يكون رقم صحيح بين ${min} و ${max} جنيه (المقترح ${suggested})` };
  }
  return { fare, custom: fare !== suggested };
}

function normalizeStops(value, validCoords) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 3) return null;
  const stops = [];
  for (const stop of value) {
    const lat = Number(stop?.lat); const lng = Number(stop?.lng);
    if (!validCoords({ lat, lng })) return null;
    const label = typeof stop?.label === 'string' && stop.label.trim()
      ? stop.label.trim().slice(0, 220) : 'محطة في الطريق';
    stops.push({ lat, lng, label });
  }
  return stops;
}

// استبدال نقاط: كل 10 نقاط = 1 جنيه، بحد أقصى 20% من الأجرة، وبما يملكه.
function loyaltyRedemption(pointsToRedeem, balancePoints, fareEgp) {
  if (pointsToRedeem === undefined || pointsToRedeem === null || pointsToRedeem === '' || Number(pointsToRedeem) === 0) {
    return { points: 0, discountCents: 0 };
  }
  const points = Number(pointsToRedeem);
  if (!Number.isInteger(points) || points < 0) return { error: 'نقاط الاستبدال مش صحيحة' };
  if (points % LOYALTY_POINTS_PER_EGP_VALUE !== 0) {
    return { error: `استبدل النقاط بمضاعفات ${LOYALTY_POINTS_PER_EGP_VALUE} (كل ${LOYALTY_POINTS_PER_EGP_VALUE} نقاط بجنيه)` };
  }
  if (points > balancePoints) return { error: 'نقاطك مش كفاية للاستبدال ده' };
  const maxDiscountCents = Math.floor(fareEgp * 100 * LOYALTY_MAX_FARE_PERCENT / 100);
  const discountCents = (points / LOYALTY_POINTS_PER_EGP_VALUE) * 100;
  if (discountCents > maxDiscountCents) {
    return { error: `أقصى خصم نقاط للرحلة دي ${Math.floor(maxDiscountCents / 100)} جنيه (${LOYALTY_MAX_FARE_PERCENT}% من الأجرة)` };
  }
  return { points, discountCents };
}

// نقاط الكسب: نقطة عن كل 10 جنيه من قيمة رحلة مكتملة مدفوعة.
function loyaltyEarnPoints(finalPriceEgp) {
  return Math.max(0, Math.floor(Number(finalPriceEgp || 0) / 10));
}

function commissionSplit(finalPriceEgp, commissionPercent) {
  const grossCents = Math.round(Number(finalPriceEgp) * 100);
  const commissionCents = Math.round(grossCents * commissionPercent / 100);
  return { grossCents, commissionCents, driverEarningCents: grossCents - commissionCents };
}

module.exports = {
  PREFERENCE_FEES_EGP, PREFERENCE_LABELS, STOP_FEE_EGP,
  LOYALTY_POINTS_PER_EGP_VALUE, LOYALTY_MAX_FARE_PERCENT, REFERRAL_REWARD_CENTS,
  fareForKm, normalizePreferences, preferencesFeeEgp, suggestedPriceEgp,
  riderFareBounds, validRiderFare, normalizeStops,
  loyaltyRedemption, loyaltyEarnPoints, commissionSplit,
};
