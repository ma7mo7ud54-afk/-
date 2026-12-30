// الحسابات القديمة المفعّلة (verified=true) تظل قادرة على الدخول؛ الترحيل
// في db.js يملأ phone_verified/email_verified من verified. الحساب الجديد
// لا يصبح verified إلا بعد تأكيد واتساب والإيميل معًا.
function verificationState(user) {
  if (!user) return { verified: false, phone_verified: false, email_verified: false };
  const legacy = user.verified === true;
  const phoneVerified = user.phone_verified ?? legacy;
  const emailVerified = user.email_verified ?? legacy;
  return {
    verified: legacy || (phoneVerified === true && emailVerified === true),
    phone_verified: phoneVerified === true,
    email_verified: emailVerified === true,
  };
}

module.exports = { verificationState };
