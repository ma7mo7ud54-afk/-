'use strict';
/* اكتمال البيانات المطلوبة قبل أي طلب أو قبول:
   - الراكب: الاسم، الصورة الشخصية، المدينة، جهة الطوارئ (اسم ورقم).
   - السائق: بيانات الراكب نفسها + الرقم القومي الكامل (14 رقم) +
     طريقة الكسب + بيانات العربية (الموديل واللون ورقم اللوحة) +
     صورة اللوحة + تأكيد بيانات العربية.
   دي نفس قائمة «ناقص» اللي بتظهر في كارت البيانات في الصفحة الرئيسية،
   والسيرفر هو المرجع: لا طلب مشوار/طرد ولا قبول ولا عرض سعر قبل ما
   الطرفين يملوا كل بياناتهم المطلوبة. */

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// الرقم القومي المصري الكامل: 14 رقم، يبدأ بـ2 (مواليد 1900) أو 3
// (مواليد 2000)، وبعده تاريخ ميلاد صحيح وكود محافظة معروف. بيقبل
// الأرقام العربية والمسافات وبيخزن أرقام إنجليزية بس.
const GOVERNORATE_CODES = new Set([
  '01', '02', '03', '04', '11', '12', '13', '14', '15', '16', '17',
  '18', '19', '21', '22', '23', '24', '25', '26', '27', '28', '29',
  '31', '32', '33', '34', '35', '88',
]);
function normalizeNationalId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\s-]/g, '')
    .trim();
}
function validNationalId(value) {
  const id = normalizeNationalId(value);
  if (!/^[23]\d{13}$/.test(id)) return null;
  const year = (id[0] === '2' ? 1900 : 2000) + Number(id.slice(1, 3));
  const month = Number(id.slice(3, 5));
  const day = Number(id.slice(5, 7));
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (birth.getUTCFullYear() !== year || birth.getUTCMonth() !== month - 1 ||
      birth.getUTCDate() !== day || birth.getTime() > Date.now()) return null;
  if (!GOVERNORATE_CODES.has(id.slice(7, 9))) return null;
  return id;
}

function parseDriverTypes(value) {
  let list = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  return list.filter((item) => item === 'city' || item === 'intercity');
}

function isDriverUser(user) {
  return Boolean(user && (user.role === 'driver' || user.is_driver === true));
}

// asDriver: افرض بيانات السائق حتى لو الحساب راكب بيشتغل سواق.
// asRider: بيانات الراكب بس (طلب المشوار)، من غير بيانات العربية.
function missingProfileData(user, { asDriver = false, asRider = false } = {}) {
  if (!user) return ['الحساب'];
  const missing = [];
  if (!clean(user.full_name)) missing.push('الاسم بالكامل');
  if (!clean(user.avatar_data_url)) missing.push('الصورة الشخصية');
  if (!clean(user.city)) missing.push('المدينة');
  if (!clean(user.emergency_contact_name) || !clean(user.emergency_contact_phone)) {
    missing.push('جهة الطوارئ (الاسم والرقم)');
  }
  const driver = asRider ? false : (asDriver || isDriverUser(user));
  if (driver) {
    if (!validNationalId(user.national_id)) missing.push('الرقم القومي الكامل (14 رقم)');
    if (!parseDriverTypes(user.driver_types).length) missing.push('طريقة الكسب');
    if (!clean(user.vehicle_model) || !clean(user.vehicle_color) || !clean(user.plate_number)) {
      missing.push('بيانات العربية (الموديل واللون ورقم اللوحة)');
    }
    if (!clean(user.plate_photo_data_url)) missing.push('صورة اللوحة');
    if (!user.vehicle_confirmed_at) missing.push('تأكيد بيانات العربية');
  }
  return missing;
}

function profileComplete(user, options) {
  return missingProfileData(user, options).length === 0;
}

// رسالة عربية واضحة بالناقص، و«مين» الناقص: بياناتك ولا الطرف التاني.
function incompleteProfileError(user, { who = 'self', ...options } = {}) {
  const missing = missingProfileData(user, options);
  if (!missing.length) return null;
  const list = missing.join('، ');
  if (who === 'rider') {
    return `الراكب لسه ما ملاش كل بياناته المطلوبة (ناقص: ${list})، فمش هينفع قبول الطلب لحد ما يكملها من الصفحة الرئيسية.`;
  }
  if (who === 'driver') {
    return `السائق لسه ما ملاش كل بياناته المطلوبة (ناقص: ${list})، فمش هينفع قبول الطلب لحد ما يكملها من الصفحة الرئيسية.`;
  }
  if (who === 'sender') {
    return `المرسل لسه ما ملاش كل بياناته المطلوبة (ناقص: ${list})، فمش هينفع قبول الطلب لحد ما يكملها من الصفحة الرئيسية.`;
  }
  return `كمّل كل بياناتك المطلوبة الأول من كارت البيانات في الصفحة الرئيسية (ناقص: ${list})، وبعدها تقدر تطلب أو تقبل.`;
}

module.exports = {
  normalizeNationalId,
  validNationalId,
  missingProfileData,
  profileComplete,
  incompleteProfileError,
  isDriverUser,
  parseDriverTypes,
};
