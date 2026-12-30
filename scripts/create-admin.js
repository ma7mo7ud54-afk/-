require('dotenv').config();
const bcrypt = require('bcryptjs');
const { initDb, one, pool } = require('../src/db');

async function main() {
  const phone = process.env.ADMIN_PHONE;
  const password = process.env.ADMIN_PASSWORD;
  const fullName = process.env.ADMIN_NAME || 'مدير سكة';
  const email = process.env.ADMIN_EMAIL || null;

  if (!/^01[0125][0-9]{8}$/.test(phone || '')) {
    throw new Error('عيّن ADMIN_PHONE برقم موبايل مصري صحيح');
  }
  if (!password || password.length < 12) {
    throw new Error('عيّن ADMIN_PASSWORD بكلمة سر 12 حرفًا على الأقل');
  }

  await initDb();
  const hash = await bcrypt.hash(password, 12);
  try {
    const user = await one(
      `INSERT INTO users
         (full_name, phone, email, password_hash, role, verified, phone_verified, email_verified, is_active)
       VALUES ($1, $2, $3, $4, 'admin', TRUE, TRUE, TRUE, TRUE)
       ON CONFLICT (phone) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         email = COALESCE(EXCLUDED.email, users.email),
         password_hash = EXCLUDED.password_hash,
         role = 'admin',
         verified = TRUE,
         phone_verified = TRUE,
         email_verified = TRUE,
         is_active = TRUE
       RETURNING id, (xmax = 0) AS inserted`,
      [fullName, phone, email, hash],
    );
    console.log(user.inserted
      ? `تم إنشاء حساب admin للرقم ${phone}.`
      : `تمت ترقية الحساب ${phone} إلى admin وتحديث كلمة السر.`);
  } catch (err) {
    if (err.code === '23505') {
      throw new Error('الإيميل مستخدم في حساب آخر؛ غيّر ADMIN_EMAIL أو احذفه من الأمر');
    }
    throw err;
  }
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
