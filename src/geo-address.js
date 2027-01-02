'use strict';

// العنوان الحقيقي للمكان بدل الأوصاف العامة اللي ما تقولش العميل كان فين
// ولا رايح فين («موقعي الحالي» / «وجهة محددة من الخريطة»). أي نقطة
// تتحدد من الخريطة أو GPS تتحول لاسم شارع/حي/مدينة بالترجمة العكسية،
// ولو خدمة العناوين وقعت يتحفظ العنوان بالإحداثيات عشان المكان يفضل
// معروفًا وقابلًا للتتبع لو حصلت مشكلة.

const GENERIC_PLACE_LABELS = new Set([
  'موقعي الحالي',
  'وجهة محددة من الخريطة',
  'نقطة التقاط محددة من الخريطة',
  'نقطة الالتقاط',
  'نقطة الانطلاق',
  'الانطلاق',
  'الوجهة',
  'محطة في الطريق',
  'جاري تحديد اسم المكان...',
  'جاري تحديد مكانك...',
]);

function normalizeLabel(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

function isGenericPlaceLabel(value) {
  const label = normalizeLabel(value);
  if (!label) return true;
  if (GENERIC_PLACE_LABELS.has(label)) return true;
  // «نقطة الانطلاق — أسيوط» وأشباهها وصف عام حتى لو فيه اسم مدينة.
  return /^(نقطة الانطلاق|نقطة الالتقاط|الوجهة|الانطلاق)\s*[—\-–:]/.test(label);
}

function coordinateLabel(point) {
  const lat = Number(point?.lat);
  const lng = Number(point?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return 'مكان على الخريطة';
  return `إحداثيات ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function cleanPart(value) {
  return normalizeLabel(value).replace(/[,،]+$/g, '');
}

// تنسيق عنوان Nominatim العكسي: اسم المكان/الشارع ثم الحي ثم المدينة
// ثم المحافظة، من غير تكرار ومن غير «مصر» والرمز البريدي.
function formatReverseAddress(row) {
  if (!row || typeof row !== 'object') return null;
  const address = row.address && typeof row.address === 'object' ? row.address : {};
  const road = cleanPart(address.road || address.pedestrian || address.footway
    || address.path || address.cycleway || address.residential);
  const house = cleanPart(address.house_number);
  const street = road ? (house ? `${house} ${road}` : road) : '';
  const name = cleanPart(row.name);
  const parts = [
    name && name !== road ? name : '',
    street,
    cleanPart(address.neighbourhood || address.suburb || address.quarter
      || address.city_district || address.district),
    cleanPart(address.city || address.town || address.village
      || address.municipality || address.county),
    cleanPart(address.state),
  ];
  const seen = new Set();
  const unique = [];
  for (const part of parts) {
    if (!part) continue;
    const key = part.toLocaleLowerCase('ar-EG');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(part);
  }
  if (unique.length) return unique.join('، ').slice(0, 220);
  const display = cleanPart(row.display_name);
  if (!display) return null;
  const fallback = display.split(/[,،]/).map(cleanPart)
    .filter((part) => part && part !== 'مصر' && !/^\d{4,}$/.test(part));
  return fallback.length ? fallback.slice(0, 5).join('، ').slice(0, 220) : null;
}

function createReverseGeocoder({ baseUrl, fetchJson, cacheTtlMs = 24 * 60 * 60 * 1000 } = {}) {
  const cache = new Map();
  const inFlight = new Map();

  async function reverse(point) {
    const lat = Number(point?.lat);
    const lng = Number(point?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < cacheTtlMs) return cached.label;
    if (inFlight.has(key)) return inFlight.get(key);
    const promise = (async () => {
      try {
        const params = new URLSearchParams({
          format: 'jsonv2', lat: String(lat), lon: String(lng),
          zoom: '18', addressdetails: '1', 'accept-language': 'ar',
        });
        const row = await fetchJson(`${baseUrl}/reverse?${params}`);
        const label = formatReverseAddress(row);
        // النجاح بس يتخزن طويلًا؛ الفشل يتعاد المحاولة في الطلب الجاي.
        if (label) cache.set(key, { at: Date.now(), label });
        return label;
      } catch {
        return null;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, promise);
    return promise;
  }

  // اسم حقيقي دايمًا: العنوان المكتوب لو مش عام، وإلا ترجمة عكسية،
  // وإلا إحداثيات النقطة نفسها.
  async function resolveLabel(label, point) {
    const clean = normalizeLabel(label).slice(0, 220);
    if (clean && !isGenericPlaceLabel(clean)) return clean;
    return (await reverse(point)) || coordinateLabel(point);
  }

  return { reverse, resolveLabel };
}

module.exports = {
  GENERIC_PLACE_LABELS,
  isGenericPlaceLabel,
  coordinateLabel,
  formatReverseAddress,
  createReverseGeocoder,
};
