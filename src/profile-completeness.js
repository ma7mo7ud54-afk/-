'use strict';
/* اكتمال البيانات المطلوبة قبل أي طلب أو قبول:
   - الراكب: الاسم، الصورة الشخصية، المدينة، جهة الطوارئ (اسم ورقم).
   - السائق: بيانات الراكب نفسها + الرقم القومي الكامل (14 رقم) + صورة رخصة القيادة +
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

// صورة مضغوطة حقيقية (لوحة/رخصة): data URL مع فحص بصمة الملف.
const MAX_DRIVER_PHOTO_BYTES = 380 * 1024;
function validCompressedPhoto(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  let buffer;
  try { buffer = Buffer.from(match[2], 'base64'); } catch { return null; }
  if (!buffer.length || buffer.length > MAX_DRIVER_PHOTO_BYTES) return null;
  const kind = match[1];
  const magicOk =
    (kind === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (kind === 'png' && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (kind === 'webp' && buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP');
  return magicOk ? value : null;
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
  return Boolean(user && (user.role === 'driver'));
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
    if (!clean(user.driving_license_photo_data_url)) missing.push('صورة رخصة القيادة');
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

// تأكيد الإدارة لحساب السائق: من غيره ما يستقبلش أي طلبات.
// pending: لسه قيد المراجعة (الرد خلال 24 ساعة). rejected: الإدارة رفضت
// وكتبت الأسباب. confirmed: يقدر يستقبل طلبات.
function driverAdminConfirmationStatus(user) {
  if (!user || user.role !== 'driver') return null;
  if (user.driver_admin_confirmed_at) return 'confirmed';
  if (user.driver_admin_rejected_at) return 'rejected';
  return 'pending';
}

function driverConfirmationError(user, { who = 'self' } = {}) {
  const status = driverAdminConfirmationStatus(user);
  if (!status || status === 'confirmed') return null;
  if (who === 'driver') {
    return status === 'rejected'
      ? 'السائق ده الإدارة رفضت قبوله في المنصة، فمش هينفع قبول الطلب معاه.'
      : 'السائق ده حسابه لسه قيد مراجعة الإدارة ولسه ما اتأكدش، فمش هينفع قبول الطلب معاه دلوقتي.';
  }
  if (status === 'rejected') {
    const reason = clean(user.driver_admin_rejection_reason);
    return `تم رفض قبولك في المنصة${reason ? ` للأسباب التالية: ${reason}` : ''}. لو شايف إن فيه غلط، تواصل مع الإدارة من زر «التواصل مع الأدمن».`;
  }
  return 'حسابك قيد المراجعة، سيتم الرد عليك خلال 24 ساعة. مش هتقدر تستقبل طلبات إلا بعد تأكيد الإدارة لحسابك.';
}

module.exports = {
  driverAdminConfirmationStatus,
  driverConfirmationError,
  normalizeNationalId,
  validNationalId,
  validCompressedPhoto,
  missingProfileData,
  profileComplete,
  incompleteProfileError,
  isDriverUser,
  parseDriverTypes,
};
