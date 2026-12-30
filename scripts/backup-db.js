#!/usr/bin/env node
'use strict';

/**
 * نسخة احتياطية من PostgreSQL بـ pg_dump (صيغة custom قابلة للاستعادة بـ pg_restore).
 *
 * الاستخدام:
 *   DATABASE_URL='postgresql://...' node scripts/backup-db.js [مجلد-النسخ] [--dry-run]
 *   BACKUP_DIR=/path/to/backups   node scripts/backup-db.js
 *
 * قواعد أمان:
 * - DATABASE_URL يُقرأ من البيئة فقط ولا يُطبع أبدًا، ولا يمر كوسيط سطر أوامر
 *   (حتى لا يظهر في قائمة العمليات)؛ يمر لابن pg_dump عبر متغيرات PG* في البيئة.
 * - السكربت لا يحذف أي شيء أبدًا: لا نسخ قديمة ولا ملفات جزئية. تنظيف النسخ
 *   القديمة قرار يدوي/مجدول منفصل بعد التأكد من وجود نسخة سليمة خارج الاستضافة.
 * - manifest JSON بجوار النسخة بلا أسرار (لا رابط ولا مستخدم ولا مضيف).
 * - يفشل بوضوح إن غاب pg_dump أو DATABASE_URL أو خرج ملف فارغ.
 *
 * ملحوظة Neon: استخدم رابط الاتصال المباشر (direct) للنسخ الاحتياطي إن توفر،
 * لا رابط الـ pooler؛ pg_dump مع PgBouncer بوضع transaction قد يفشل أو يبطؤ.
 * ويلزم pg_dump بنفس إصدار السيرفر الرئيسي أو أحدث.
 */

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const options = { dir: null, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dir') {
      i += 1;
      if (!argv[i]) throw new Error('الخيار --dir يحتاج مسار مجلد بعده');
      options.dir = argv[i];
    } else if (arg.startsWith('--dir=')) {
      options.dir = arg.slice('--dir='.length);
      if (!options.dir) throw new Error('الخيار --dir= يحتاج مسار مجلد');
    } else if (arg.startsWith('-')) {
      throw new Error(`خيار غير معروف: ${arg} (جرّب --help)`);
    } else if (options.dir) {
      throw new Error('مجلد نسخ واحد فقط: مرّر مسارًا واحدًا أو --dir');
    } else {
      options.dir = arg;
    }
  }
  return options;
}

function usage() {
  return [
    'الاستخدام: node scripts/backup-db.js [مجلد-النسخ] [--dry-run]',
    '',
    '  DATABASE_URL  مطلوب في البيئة فقط (لا يُطبع أبدًا).',
    '  BACKUP_DIR    مجلد النسخ إن لم يمرر كوسيط (الافتراضي ./backups).',
    '  --dry-run     يتحقق من الإعداد وpg_dump دون إنشاء أي ملف.',
    '',
    'السكربت لا يحذف أي نسخ قديمة. احفظ النسخ مشفرة خارج الاستضافة،',
    'واختبر الاستعادة دوريًا على قاعدة تجريبية (راجع docs/launch-free.md).',
  ].join('\n');
}

// يحوّل DATABASE_URL إلى متغيرات PG* لبيئة ابن pg_dump، دون طباعة أي جزء منه.
function buildPgEnv(databaseUrl, baseEnv = process.env) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL غير صالح كرابط؛ راجعه في بيئة التشغيل (لن يُطبع هنا)');
  }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    throw new Error('DATABASE_URL يجب أن يكون رابط PostgreSQL (postgres:// أو postgresql://)');
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!parsed.hostname || !database) {
    throw new Error('DATABASE_URL ناقص: يلزم مضيف واسم قاعدة بيانات');
  }
  const env = {
    ...baseEnv,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGDATABASE: database,
    PGCONNECT_TIMEOUT: '15',
  };
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  const sslmode = parsed.searchParams.get('sslmode');
  if (sslmode) env.PGSSLMODE = sslmode;
  // لا نمرر DATABASE_URL نفسه لابن pg_dump؛ متغيرات PG* تكفي.
  delete env.DATABASE_URL;
  return env;
}

function timestampName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return `sikka-backup-${stamp}.dump`;
}

function pgDumpVersion() {
  const result = spawnSync('pg_dump', ['--version'], { encoding: 'utf8' });
  if (result.error && result.error.code === 'ENOENT') return null;
  if (result.error) throw new Error(`تعذر تشغيل pg_dump: ${result.error.message}`);
  return String(result.stdout || '').trim() || null;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(usage());
    return 0;
  }

  const databaseUrl = String(env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL غير مضبوط في البيئة؛ ضعه في بيئة التشغيل فقط ولا تكتبه في الكود أو Git');
  }
  const pgEnv = buildPgEnv(databaseUrl, env);
  const backupDir = path.resolve(options.dir || env.BACKUP_DIR || 'backups');
  const fileName = timestampName();
  const filePath = path.join(backupDir, fileName);

  const version = pgDumpVersion();
  if (!version) {
    throw new Error(
      'pg_dump غير موجود على هذا الجهاز. ثبّت أدوات عميل PostgreSQL '
      + '(نفس الإصدار الرئيسي للسيرفر أو أحدث) ثم أعد المحاولة؛ '
      + 'النسخة لم تُنشأ.',
    );
  }

  if (options.dryRun) {
    console.log('فحص جاف (dry-run): لن يُنشأ أي ملف.');
    console.log(`- DATABASE_URL: موجود في البيئة (لا يُطبع)`);
    console.log(`- pg_dump: ${version}`);
    console.log(`- مجلد النسخ: ${backupDir}`);
    console.log(`- اسم الملف المتوقع: ${fileName}`);
    console.log('- الحذف: لا يحذف السكربت أي نسخ قديمة أبدًا.');
    return 0;
  }

  fs.mkdirSync(backupDir, { recursive: true });
  if (fs.existsSync(filePath)) {
    throw new Error(`الملف موجود بالفعل ولن يُستبدل: ${filePath} (انتظر ثانية وأعد المحاولة)`);
  }

  const result = spawnSync('pg_dump', [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    '--no-password',
    '--file', filePath,
  ], { env: pgEnv, encoding: 'utf8' });

  if (result.error) {
    throw new Error(`تعذر تشغيل pg_dump: ${result.error.message}`);
  }
  if (result.status !== 0) {
    // stderr من pg_dump قد يذكر مضيفًا/مستخدمًا؛ لا نطبعه حتى لا يتسرب أي جزء من الرابط.
    throw new Error(
      `فشل pg_dump (رمز الخروج ${result.status}). تحقق من DATABASE_URL والشبكة وsslmode `
      + 'وإصدار pg_dump. إن وُجد ملف جزئي في مجلد النسخ فلا تثق به واحذفه يدويًا؛ '
      + 'السكربت لا يحذف شيئًا بنفسه.',
    );
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`خرج ملف نسخة فارغ (${filePath})؛ لا تعتبره نسخة صالحة وراجع إعداد القاعدة.`);
  }

  const sha256 = await sha256File(filePath);
  const manifest = {
    createdAt: new Date().toISOString(),
    file: fileName,
    sizeBytes: stat.size,
    sha256,
    format: 'pg_dump custom',
    tool: version,
    restoreHint: 'pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" <file>',
    note: 'No secrets in this manifest. Encrypt the dump and store it outside the hosting provider.',
  };
  const manifestPath = `${filePath}.manifest.json`;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });

  console.log(`تمت النسخة الاحتياطية: ${filePath}`);
  console.log(`الحجم: ${stat.size} بايت — sha256: ${sha256}`);
  console.log(`البيان: ${manifestPath}`);
  console.log('الخطوة التالية: شفّر النسخة وانقلها خارج الاستضافة، واختبر الاستعادة دوريًا.');
  return 0;
}

if (require.main === module) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(`خطأ: ${err.message}`);
      process.exitCode = 1;
    });
}

module.exports = { parseArgs, buildPgEnv, timestampName, usage };
