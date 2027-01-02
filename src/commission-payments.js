'use strict';
const express = require('express');

const COMMISSION_PERCENT = 10;
const DESTINATIONS = [
  { id: 'e_money', label: 'e& money', phone: '01107440327' },
  { id: 'orange_cash', label: 'Orange Cash', phone: '01206180169' },
];
// الأساليب اللي يقدر السائق يحوّل منها لمحافظ المنصة.
const TRANSFER_METHODS = [
  'e& money', 'Orange Cash', 'Vodafone Cash', 'WE Pay',
  'InstaPay', 'Meeza', 'البنك الأهلي المصري', 'بنك مصر',
  'تحويل بنكي / حساب بنكي', 'بطاقة بنكية عبر InstaPay',
];
const OVERDUE_AFTER_MS = 48 * 60 * 60 * 1000;
const WARNING_OFFSETS_MS = [0, 3 * 60 * 60 * 1000, 6 * 60 * 60 * 1000];
const REOPEN_FINE_CENTS = 50 * 100;
const MAX_CLOSURES_BEFORE_PERMANENT_BAN = 3;
// تذكير ودي بالقيمة المستحقة 4 مرات في اليوم بتوقيت مصر، في مواعيد
// نهارية/مسائية معقولة من غير إزعاج ليلي. التذكير غير الإنذار: ما
// بيتحسبش في إنذارات الـ48 ساعة ولا يقفل الحساب.
const COMMISSION_REMINDER_TIME_ZONE = 'Africa/Cairo';
const COMMISSION_REMINDER_HOURS = [9, 13, 17, 21];
function egyptDateTimeParts(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: COMMISSION_REMINDER_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  return {
    dateKey: `${get('year')}-${String(get('month')).padStart(2, '0')}-${String(get('day')).padStart(2, '0')}`,
    hour: get('hour') % 24,
    minute: get('minute'),
  };
}
// آخر موعد تذكير عدّى النهاردة بتوقيت مصر، أو null قبل أول موعد (9 صباحًا).
// الجدولة بتشتغل كل 5 دقائق، ومفتاح عدم التكرار لكل موعد يمنع أي ازدواج
// لو السيرفر اشتغل أو الجدولة اتكررت في نفس الموعد.
function commissionReminderSlot(nowInput = new Date()) {
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  if (Number.isNaN(now.getTime())) return null;
  const { dateKey, hour, minute } = egyptDateTimeParts(now);
  const minutes = hour * 60 + minute;
  let slot = null;
  COMMISSION_REMINDER_HOURS.forEach((reminderHour, index) => {
    if (minutes >= reminderHour * 60) {
      slot = { dateKey, index: index + 1, hour: reminderHour };
    }
  });
  return slot;
}
// بعد الإنذار الثالث حساب السائق بيتقفل عن المنصة كلها: الرسالة اللي
// بتظهر له فيها زرارين بس، التواصل مع الإدارة والخروج من المنصة.
// نفس القفل في الإغلاق النهائي بعد تكرار تأخير الدفع 3 مرات.
const ACCOUNT_LOCK_STATUSES = ['closed', 'permanent'];
const ACCOUNT_LOCK_ALLOWED_PATHS = [
  'GET /api/auth/me',
  'GET /api/account/support',
  'POST /api/account/support',
];
function isAccountLockedStatus(status) {
  return ACCOUNT_LOCK_STATUSES.includes(status);
}
function accountLockPayload(row) {
  if (!row || !isAccountLockedStatus(row.status)) return null;
  const permanent = row.status === 'permanent';
  return {
    locked: true,
    status: row.status,
    permanent,
    warning_count: Number(row.warning_count || 0),
    closure_count: Number(row.closure_count || 0),
    fine_cents: Number(row.fine_cents || 0),
    fine: egp(row.fine_cents || 0),
    unpaid_at_closure_cents: Number(row.unpaid_at_closure_cents || 0),
    unpaid_at_closure: egp(row.unpaid_at_closure_cents || 0),
    closed_at: row.closed_at || null,
    permanent_banned_at: row.permanent_banned_at || null,
    message: permanent
      ? 'اتقفل حسابك نهائيًا بعد تكرار تأخير تحويل القيمة المستحقة 3 مرات، واتحظرت لوحة سيارتك وبياناتك من المنصة. مش هتقدر تستخدم أي حاجة في المنصة غير التواصل مع الإدارة أو الخروج منها.'
      : 'اتقفل حسابك بعد 3 إنذارات لعدم تحويل القيمة المستحقة خلال 48 ساعة. مش هتقدر تستخدم أي حاجة في المنصة غير التواصل مع الإدارة أو الخروج منها، والإدارة هتقولك تسوّي الغرامة والمستحق إزاي عشان الحساب يفتح تاني.',
    allowed_actions: ['contact_admin', 'logout'],
  };
}
function attachAccountLock(user, row) {
  if (!user) return user;
  const lock = accountLockPayload(row);
  user.commission_enforcement_status = row?.status || 'active';
  user.commission_warning_count = Number(row?.warning_count || 0);
  user.commission_closure_count = Number(row?.closure_count || 0);
  user.commission_fine_cents = Number(row?.fine_cents || 0);
  user.commission_unpaid_at_closure_cents = Number(row?.unpaid_at_closure_cents || 0);
  user.account_lock = lock;
  return user;
}
async function getAccountLock(one, user) {
  if (!user || user.role === 'admin' || user.role !== 'driver') {
    return attachAccountLock(user, null).account_lock;
  }
  let row = null;
  try {
    row = await one('SELECT * FROM commission_enforcement WHERE driver_id = $1', [user.id]);
  } catch (err) {
    if (!/commission_enforcement/.test(String(err.message))) throw err;
  }
  return attachAccountLock(user, row).account_lock;
}
function accountLockAllows(method, pathOnly) {
  return ACCOUNT_LOCK_ALLOWED_PATHS.includes(`${String(method || '').toUpperCase()} ${pathOnly}`);
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS commission_payments (
    id SERIAL PRIMARY KEY,
    driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    destination TEXT NOT NULL CHECK (destination IN ('e_money','orange_cash')),
    destination_phone TEXT NOT NULL,
    method TEXT NOT NULL,
    sender_phone TEXT NOT NULL,
    transaction_ref TEXT NOT NULL,
    proof_data_url TEXT NOT NULL CHECK (length(proof_data_url) <= 520000),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','approved','rejected')),
    admin_note TEXT,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS commission_payments_ref_unique
    ON commission_payments(transaction_ref);
  CREATE INDEX IF NOT EXISTS idx_commission_payments_driver
    ON commission_payments(driver_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_commission_payments_status
    ON commission_payments(status, id DESC);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_admin_confirmed_at TIMESTAMPTZ;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_admin_confirmed_by INTEGER
    REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_admin_confirmation_note TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_admin_rejected_at TIMESTAMPTZ;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_admin_rejected_by INTEGER
    REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_admin_rejection_reason TEXT;
  CREATE TABLE IF NOT EXISTS commission_enforcement (
    driver_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    cycle_key TEXT,
    oldest_unpaid_at TIMESTAMPTZ,
    warning_count INTEGER NOT NULL DEFAULT 0 CHECK (warning_count BETWEEN 0 AND 3),
    warning_1_at TIMESTAMPTZ,
    warning_2_at TIMESTAMPTZ,
    warning_3_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active','warning','closed','permanent')),
    closure_count INTEGER NOT NULL DEFAULT 0 CHECK (closure_count >= 0),
    fine_cents INTEGER NOT NULL DEFAULT 0 CHECK (fine_cents >= 0),
    unpaid_at_closure_cents INTEGER NOT NULL DEFAULT 0 CHECK (unpaid_at_closure_cents >= 0),
    closed_at TIMESTAMPTZ,
    permanent_banned_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS commission_driver_bans (
    id SERIAL PRIMARY KEY,
    driver_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    full_name TEXT,
    normalized_name TEXT,
    phone TEXT,
    email TEXT,
    plate_number TEXT,
    normalized_plate TEXT,
    national_id_last4 TEXT,
    license_last4 TEXT,
    vehicle_model TEXT,
    vehicle_color TEXT,
    reason TEXT NOT NULL DEFAULT 'commission_overdue_3_times',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_commission_bans_name ON commission_driver_bans(normalized_name);
  CREATE INDEX IF NOT EXISTS idx_commission_bans_plate ON commission_driver_bans(normalized_plate);
  CREATE INDEX IF NOT EXISTS idx_commission_bans_phone ON commission_driver_bans(phone);
  CREATE INDEX IF NOT EXISTS idx_commission_bans_email ON commission_driver_bans(lower(email));
`;

async function ensureCommissionSchema({ query }) {
  await query(SCHEMA_SQL);
  return true;
}

function egp(cents) { return Number((Number(cents || 0) / 100).toFixed(2)); }
function validId(v) { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; }
function normalizeDigits(v) {
  return String(v ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}
function normalizePhone(v) {
  let p = normalizeDigits(v).replace(/[\s-]/g, '');
  if (p.startsWith('+20')) p = '0' + p.slice(3);
  if (p.startsWith('20') && p.length === 12) p = '0' + p.slice(2);
  return p;
}
function normalizeIdentityName(v) {
  return normalizeDigits(v).toLowerCase()
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[إأآا]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
function normalizePlate(v) {
  return normalizeDigits(v).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
async function findCommissionBan(one, { fullName, phone, email, plateNumber } = {}) {
  const name = normalizeIdentityName(fullName);
  const plate = normalizePlate(plateNumber);
  const normalizedPhone = phone ? normalizePhone(phone) : '';
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!name && !plate && !normalizedPhone && !normalizedEmail) return null;
  try {
    return await one(
      `SELECT * FROM commission_driver_bans
        WHERE ($1 <> '' AND normalized_name = $1)
           OR ($2 <> '' AND normalized_plate = $2)
           OR ($3 <> '' AND phone = $3)
           OR ($4 <> '' AND lower(email) = $4)
        LIMIT 1`,
      [name, plate, normalizedPhone, normalizedEmail],
    );
  } catch (err) {
    if (/commission_driver_bans/.test(String(err.message))) return null;
    throw err;
  }
}
function enforcementPayload(row) {
  if (!row) return { status: 'active', warning_count: 0, closure_count: 0, fine_cents: 0, fine: 0 };
  return {
    status: row.status || 'active',
    warning_count: Number(row.warning_count || 0),
    closure_count: Number(row.closure_count || 0),
    fine_cents: Number(row.fine_cents || 0),
    fine: egp(row.fine_cents || 0),
    unpaid_at_closure_cents: Number(row.unpaid_at_closure_cents || 0),
    unpaid_at_closure: egp(row.unpaid_at_closure_cents || 0),
    oldest_unpaid_at: row.oldest_unpaid_at || null,
    warning_1_at: row.warning_1_at || null,
    warning_2_at: row.warning_2_at || null,
    warning_3_at: row.warning_3_at || null,
    closed_at: row.closed_at || null,
    permanent_banned_at: row.permanent_banned_at || null,
  };
}
function payload(row, { admin = false } = {}) {
  if (!row) return null;
  const dest = DESTINATIONS.find((d) => d.id === row.destination);
  return {
    id: row.id,
    driver_id: row.driver_id,
    amount_cents: Number(row.amount_cents),
    amount: egp(row.amount_cents),
    destination: row.destination,
    destination_label: dest ? dest.label : row.destination,
    destination_phone: row.destination_phone,
    method: row.method,
    sender_phone: row.sender_phone,
    transaction_ref: row.transaction_ref,
    has_proof: Boolean(row.proof_data_url || row.has_proof),
    status: row.status,
    admin_note: row.admin_note || null,
    reviewed_at: row.reviewed_at || null,
    created_at: row.created_at || null,
    ...(admin ? {
      driver_name: row.driver_name || null,
      driver_phone: row.driver_phone || null,
      driver_email: row.driver_email || null,
      vehicle_model: row.vehicle_model || null,
      vehicle_color: row.vehicle_color || null,
      plate_number: row.plate_number || null,
    } : {}),
  };
}

function createCommissionService({ query, one, many, tx, notifier }) {
  const runTx = typeof tx === 'function' ? tx : async (fn) => fn(null);
  async function safeNotify(userId, body) {
    try { return await notifier?.notifyUser?.(userId, body); } catch { return null; /* اختياري */ }
  }
  async function dueFor(driverId, client) {
    const row = await one(
      `SELECT
         (COALESCE((SELECT SUM(commission_cents) FROM rides
                    WHERE driver_id = $1 AND status = 'completed'
                      AND payment_method = 'cash'), 0)
           + COALESCE((SELECT SUM(cancel_commission_cents) FROM rides
                    WHERE driver_id = $1 AND status = 'cancelled'
                      AND cancel_review_status = 'commission_charged'), 0))::bigint AS commission_cents,
         COALESCE((SELECT SUM(commission_cents) FROM deliveries
                   WHERE driver_id = $1 AND status = 'delivered'
                     AND payment_method = 'cash'), 0)::bigint AS delivery_commission_cents,
         COALESCE((SELECT SUM(amount_cents) FROM commission_payments
                   WHERE driver_id = $1 AND status = 'approved'), 0)::bigint AS paid_cents,
         COALESCE((SELECT SUM(amount_cents) FROM commission_payments
                   WHERE driver_id = $1 AND status = 'pending'), 0)::bigint AS pending_cents,
         (SELECT COUNT(*)::int FROM rides
           WHERE driver_id = $1 AND status = 'completed') AS completed_rides`,
      [driverId], client,
    ).catch(async (err) => {
      // لو جدول الطرود مش موجود في بيئة اختبار قديمة، احسب الرحلات بس.
      if (!/deliveries/.test(String(err.message))) throw err;
      return one(
        `SELECT
           (COALESCE((SELECT SUM(commission_cents) FROM rides
                      WHERE driver_id = $1 AND status = 'completed'
                        AND payment_method = 'cash'), 0)
             + COALESCE((SELECT SUM(cancel_commission_cents) FROM rides
                      WHERE driver_id = $1 AND status = 'cancelled'
                        AND cancel_review_status = 'commission_charged'), 0))::bigint AS commission_cents,
           0::bigint AS delivery_commission_cents,
           COALESCE((SELECT SUM(amount_cents) FROM commission_payments
                     WHERE driver_id = $1 AND status = 'approved'), 0)::bigint AS paid_cents,
           COALESCE((SELECT SUM(amount_cents) FROM commission_payments
                     WHERE driver_id = $1 AND status = 'pending'), 0)::bigint AS pending_cents,
           (SELECT COUNT(*)::int FROM rides
             WHERE driver_id = $1 AND status = 'completed') AS completed_rides`,
        [driverId], client,
      );
    });
    const total = Number(row?.commission_cents || 0) + Number(row?.delivery_commission_cents || 0);
    const paid = Number(row?.paid_cents || 0);
    const pending = Number(row?.pending_cents || 0);
    const due = Math.max(0, total - paid);
    let events = [];
    try {
      events = await many(
        `SELECT kind, id, commission_cents, occurred_at FROM (
           SELECT 'ride' AS kind, id, commission_cents,
                  COALESCE(completed_at, created_at) AS occurred_at
             FROM rides WHERE driver_id = $1 AND status = 'completed'
              AND payment_method = 'cash' AND commission_cents > 0
           UNION ALL
           SELECT 'cancelled_ride' AS kind, id, cancel_commission_cents AS commission_cents,
                  COALESCE(cancel_reviewed_at, cancelled_at, created_at) AS occurred_at
             FROM rides WHERE driver_id = $1 AND status = 'cancelled'
              AND cancel_review_status = 'commission_charged' AND cancel_commission_cents > 0
           UNION ALL
           SELECT 'delivery' AS kind, id, commission_cents,
                  COALESCE(delivered_at, created_at) AS occurred_at
             FROM deliveries WHERE driver_id = $1 AND status = 'delivered'
              AND payment_method = 'cash' AND commission_cents > 0
         ) e ORDER BY occurred_at ASC, kind ASC, id ASC`,
        [driverId], client,
      );
    } catch (err) {
      if (!/deliveries/.test(String(err.message))) throw err;
      events = await many(
        `SELECT 'ride' AS kind, id, commission_cents,
                COALESCE(completed_at, created_at) AS occurred_at
           FROM rides WHERE driver_id = $1 AND status = 'completed'
            AND payment_method = 'cash' AND commission_cents > 0
           UNION ALL
           SELECT 'cancelled_ride' AS kind, id, cancel_commission_cents AS commission_cents,
                  COALESCE(cancel_reviewed_at, cancelled_at, created_at) AS occurred_at
             FROM rides WHERE driver_id = $1 AND status = 'cancelled'
              AND cancel_review_status = 'commission_charged' AND cancel_commission_cents > 0
          ORDER BY occurred_at ASC, id ASC`,
        [driverId], client,
      );
    }
    let allocation = Math.min(paid, total);
    let oldestUnpaid = null;
    for (const event of events) {
      const amount = Number(event.commission_cents || 0);
      if (allocation >= amount) { allocation -= amount; continue; }
      oldestUnpaid = event;
      break;
    }
    let enforcementRow = null;
    try {
      enforcementRow = await one(
        'SELECT * FROM commission_enforcement WHERE driver_id = $1', [driverId], client,
      );
    } catch (err) {
      if (!/commission_enforcement/.test(String(err.message))) throw err;
    }
    const enforcement = enforcementPayload(enforcementRow);
    const fineCents = ['closed', 'permanent'].includes(enforcement.status)
      ? enforcement.fine_cents : 0;
    const payableCents = due + fineCents;
    return {
      commission_percent: COMMISSION_PERCENT,
      total_commission_cents: total,
      total_commission: egp(total),
      paid_cents: paid,
      paid: egp(paid),
      pending_cents: pending,
      pending: egp(pending),
      due_cents: due,
      due: egp(due),
      fine_cents: fineCents,
      fine: egp(fineCents),
      payable_cents: payableCents,
      payable: egp(payableCents),
      oldest_unpaid_at: oldestUnpaid?.occurred_at || null,
      oldest_unpaid_key: oldestUnpaid ? `${oldestUnpaid.kind}:${oldestUnpaid.id}` : null,
      enforcement,
      completed_rides: Number(row?.completed_rides || 0),
      destinations: DESTINATIONS,
      methods: TRANSFER_METHODS,
    };
  }

  async function upsertEnforcement(driverId, fields, client) {
    const cols = Object.keys(fields);
    const values = cols.map((c) => fields[c]);
    const updates = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
    return one(
      `INSERT INTO commission_enforcement (driver_id, ${cols.join(', ')})
       VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})
       ON CONFLICT (driver_id) DO UPDATE SET ${updates}, updated_at = NOW()
       RETURNING *`,
      [driverId, ...values], client,
    );
  }

  async function reopenIfSettled(driverId) {
    const summary = await dueFor(driverId);
    if (summary.enforcement.status !== 'closed' || summary.payable_cents > 0) return false;
    await upsertEnforcement(driverId, {
      cycle_key: null, oldest_unpaid_at: null, warning_count: 0,
      warning_1_at: null, warning_2_at: null, warning_3_at: null,
      status: 'active', fine_cents: 0, unpaid_at_closure_cents: 0, closed_at: null,
    });
    await query('UPDATE users SET is_active = TRUE WHERE id = $1', [driverId]);
    await safeNotify(driverId, {
      type: 'commission_account_reopened',
      message: 'اتفتح حسابك تاني بعد دفع غرامة إعادة التشغيل والأموال غير المحولة واعتماد الإدارة ✅',
      dedupeKey: `commission_reopened:${driverId}:${Date.now()}`,
      awaitPush: true,
    });
    return true;
  }

  async function closeDriver(driver, summary, now) {
    const current = await one(
      'SELECT * FROM commission_enforcement WHERE driver_id = $1', [driver.id],
    );
    const closureCount = Number(current?.closure_count || 0) + 1;
    if (closureCount >= MAX_CLOSURES_BEFORE_PERMANENT_BAN) {
      await upsertEnforcement(driver.id, {
        status: 'permanent', closure_count: closureCount,
        fine_cents: REOPEN_FINE_CENTS,
        unpaid_at_closure_cents: summary.due_cents,
        closed_at: now, permanent_banned_at: now, warning_count: 3,
      });
      const verification = await one(
        'SELECT * FROM driver_verifications WHERE user_id = $1', [driver.id],
      ).catch(() => null);
      await query(
        `INSERT INTO commission_driver_bans
           (driver_id, full_name, normalized_name, phone, email, plate_number,
            normalized_plate, national_id_last4, license_last4, vehicle_model, vehicle_color)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (driver_id) DO UPDATE SET
           full_name = EXCLUDED.full_name, normalized_name = EXCLUDED.normalized_name,
           phone = EXCLUDED.phone, email = EXCLUDED.email,
           plate_number = EXCLUDED.plate_number,
           normalized_plate = EXCLUDED.normalized_plate,
           national_id_last4 = EXCLUDED.national_id_last4,
           license_last4 = EXCLUDED.license_last4,
           vehicle_model = EXCLUDED.vehicle_model,
           vehicle_color = EXCLUDED.vehicle_color`,
        [driver.id, driver.full_name, normalizeIdentityName(driver.full_name),
          normalizePhone(driver.phone), driver.email,
          verification?.vehicle_plate || driver.plate_number,
          normalizePlate(verification?.vehicle_plate || driver.plate_number),
          verification?.national_id_last4 || null,
          verification?.license_last4 || null,
          driver.vehicle_model, driver.vehicle_color],
      );
      await query(
        'UPDATE users SET is_active = FALSE, driver_online = FALSE WHERE id = $1',
        [driver.id],
      );
      await safeNotify(driver.id, {
        type: 'commission_permanent_ban',
        message: 'اتقفل حسابك نهائيًا واتحظرت لوحة سيارتك واسمك وبياناتك تمامًا من المنصة بسبب تكرار تأخير تحويل القيمة المستحقة 3 مرات. مش هتقدر تستخدم أي حاجة في المنصة غير التواصل مع الإدارة أو الخروج منها.',
        dedupeKey: `commission_permanent_ban:${driver.id}`,
        awaitPush: true,
      });
      return 'permanent';
    }
    await upsertEnforcement(driver.id, {
      status: 'closed', closure_count: closureCount,
      fine_cents: REOPEN_FINE_CENTS,
      unpaid_at_closure_cents: summary.due_cents,
      closed_at: now, warning_count: 3,
    });
    // الحساب مقفول عن المنصة كلها: التواصل مع الإدارة والخروج بس.
    await query('UPDATE users SET driver_online = FALSE WHERE id = $1', [driver.id]);
    await safeNotify(driver.id, {
      type: 'commission_account_closed',
      message: `اتقفل حسابك بعد الإنذار الثالث لعدم تحويل القيمة المستحقة. مش هتقدر تستخدم أي حاجة في المنصة غير التواصل مع الإدارة أو الخروج منها. لتشغيله سوّي مع الإدارة غرامة 50 جنيه + الأموال غير المحولة ${egp(summary.due_cents).toFixed(2)} جنيه، والإجمالي ${(egp(summary.due_cents) + 50).toFixed(2)} جنيه.`,
      dedupeKey: `commission_closed:${driver.id}:${closureCount}`,
      awaitPush: true,
    });
    return 'closed';
  }

  async function runCommissionEnforcement(nowInput = new Date()) {
    const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
    const drivers = await many(
      `SELECT id, full_name, phone, email, vehicle_model, vehicle_color, plate_number
         FROM users
        WHERE role <> 'admin' AND role = 'driver'`,
    );
    const result = { checked: drivers.length, warnings: 0, closed: 0, permanent: 0, reopened: 0 };
    for (const driver of drivers) {
      const summary = await dueFor(driver.id);
      const enf = summary.enforcement;
      if (enf.status === 'permanent') continue;
      if (summary.payable_cents <= 0) {
        if (enf.status === 'closed') {
          if (await reopenIfSettled(driver.id)) result.reopened += 1;
        } else if (enf.warning_count > 0 || enf.status === 'warning') {
          await upsertEnforcement(driver.id, {
            cycle_key: null, oldest_unpaid_at: null, warning_count: 0,
            warning_1_at: null, warning_2_at: null, warning_3_at: null,
            status: 'active', fine_cents: 0,
          });
        }
        continue;
      }
      if (enf.status === 'closed' || summary.due_cents <= 0 || !summary.oldest_unpaid_at) continue;
      const oldest = new Date(summary.oldest_unpaid_at);
      const ageMs = now.getTime() - oldest.getTime();
      const cycleKey = summary.oldest_unpaid_key;
      let warningCount = enf.warning_count;
      const currentRow = await one(
        'SELECT * FROM commission_enforcement WHERE driver_id = $1', [driver.id],
      );
      if (!currentRow || currentRow.cycle_key !== cycleKey) {
        warningCount = 0;
        await upsertEnforcement(driver.id, {
          cycle_key: cycleKey, oldest_unpaid_at: oldest, warning_count: 0,
          warning_1_at: null, warning_2_at: null, warning_3_at: null,
          status: 'active', fine_cents: 0,
        });
      }
      if (ageMs < OVERDUE_AFTER_MS) continue;
      // لو حوّل وبعت الإثبات ولسه قيد مراجعة الإدارة بمبلغ يغطي المستحق،
      // ما ننذرش ولا نغلق لحد ما الإدارة تراجع.
      if (summary.pending_cents >= summary.due_cents) continue;
      const overdueMs = ageMs - OVERDUE_AFTER_MS;
      const desired = WARNING_OFFSETS_MS.filter((offset) => overdueMs >= offset).length;
      for (let n = warningCount + 1; n <= desired; n += 1) {
        await safeNotify(driver.id, {
          type: 'commission_overdue_warning',
          message: `إنذار ${n} من 3: عدّى 48 ساعة على عمولة منصة مستحقة ${summary.due.toFixed(2)} جنيه من غير تحويل. حوّلها فورًا على أرقام المنصة؛ بعد الإنذار الثالث مباشرة هيتغلق حسابك، وتشغيله بغرامة 50 جنيه + الأموال غير المحولة. ولو تكرر الأمر 3 مرات هيتغلق حسابك نهائيًا وتتحظر لوحة سيارتك واسمك وبياناتك تمامًا من المنصة.`,
          dedupeKey: `commission_warning:${driver.id}:${cycleKey}:${n}`,
          awaitPush: true,
          extra: { warning_number: n, due_cents: summary.due_cents },
        });
        result.warnings += 1;
        const field = `warning_${n}_at`;
        await upsertEnforcement(driver.id, {
          cycle_key: cycleKey, oldest_unpaid_at: oldest,
          warning_count: n, [field]: now,
          status: n >= 3 ? 'warning' : 'warning',
        });
      }
      if (desired >= 3) {
        const closed = await closeDriver(driver, summary, now);
        if (closed === 'permanent') result.permanent += 1;
        else result.closed += 1;
      }
    }
    return result;
  }

  // الإدارة تفتح قفل مؤقت بعد ما السائق يتواصل معاها ويسوّي الغرامة
  // والمستحق بره شاشة القفل. التسوية بتتسجل تحويلًا معتمدًا بمبلغ
  // الإجمالي، وعدد مرات الإغلاق يفضل محفوظ عشان التكرار الثالث نهائي.
  async function reopenClosedDriverByAdmin(driverId, adminId, note) {
    const driver = await one(
      `SELECT id, full_name, phone FROM users
        WHERE id = $1 AND role <> 'admin' AND role = 'driver'`,
      [driverId],
    );
    if (!driver) return { status: 404, error: 'حساب السائق مش موجود' };
    const summary = await dueFor(driverId);
    if (summary.enforcement.status === 'permanent') {
      return { status: 403, error: 'الحساب مقفول نهائيًا ومحظور، ما ينفعش يفتح تاني' };
    }
    if (summary.enforcement.status !== 'closed') {
      return { status: 409, error: 'الحساب ده مش مقفول أصلًا' };
    }
    let payment = null;
    if (summary.payable_cents > 0) {
      payment = await one(
        `INSERT INTO commission_payments
           (driver_id, amount_cents, destination, destination_phone, method,
            sender_phone, transaction_ref, proof_data_url, status, admin_note,
            reviewed_by, reviewed_at)
         VALUES ($1,$2,'e_money',$3,'تسوية يدوية مع الإدارة',$4,$5,$6,
                 'approved',$7,$8,NOW())
         RETURNING *`,
        [driverId, summary.payable_cents, DESTINATIONS[0].phone,
          normalizePhone(driver.phone),
          `ADMIN-SETTLE-${driverId}-${Date.now()}`,
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
          note || 'تسوية الغرامة والقيمة المستحقة مع الإدارة وفتح الحساب',
          adminId],
      );
    }
    await upsertEnforcement(driverId, {
      cycle_key: null, oldest_unpaid_at: null, warning_count: 0,
      warning_1_at: null, warning_2_at: null, warning_3_at: null,
      status: 'active', fine_cents: 0, unpaid_at_closure_cents: 0,
      closed_at: null,
    });
    await query(
      'UPDATE users SET is_active = TRUE, driver_online = FALSE WHERE id = $1',
      [driverId],
    );
    await safeNotify(driverId, {
      type: 'commission_account_reopened',
      message: 'الإدارة سوّت معاك الغرامة والقيمة المستحقة وفتحت حسابك تاني ✅',
      dedupeKey: `commission_reopened:${driverId}:${Date.now()}`,
      awaitPush: true,
    });
    return { ok: true, payment: payment ? payload(payment, { admin: true }) : null };
  }

  // 4 تذكيرات يوميًا (9 صباحًا، 1 ظهرًا، 5 مساءً، 9 مساءً بتوقيت مصر)
  // للسائق اللي عليه قيمة مستحقة للمنصة. من غير إزعاج: مفيش تذكير لو
  // المستحق صفر، أو دفع واعتمد، أو بعت تحويلًا قيد المراجعة يغطي
  // المستحق كله، أو الحساب محظور نهائيًا. الإشعار بيتحفظ في المنصة
  // ويوصل Push حتى لو التطبيق مغلق لو السائق مفعّل الإشعارات.
  async function runCommissionDueReminders(nowInput = new Date()) {
    const slot = commissionReminderSlot(nowInput);
    if (!slot) return { checked: 0, reminded: 0, slot: null };
    const drivers = await many(
      `SELECT id, full_name FROM users
        WHERE role <> 'admin' AND role = 'driver'`,
    );
    let reminded = 0;
    for (const driver of drivers) {
      const summary = await dueFor(driver.id);
      if (summary.enforcement.status === 'permanent') continue;
      const remainingCents = summary.payable_cents - summary.pending_cents;
      if (summary.payable_cents <= 0 || remainingCents <= 0) continue;
      const pendingNote = summary.pending_cents > 0
        ? ` وفيه تحويل ${egp(summary.pending_cents).toFixed(2)} جنيه قيد مراجعة الإدارة، فالباقي المطلوب دلوقتي ${egp(remainingCents).toFixed(2)} جنيه.`
        : '';
      const fineNote = summary.fine_cents > 0
        ? ` منها غرامة إعادة تشغيل ${egp(summary.fine_cents).toFixed(2)} جنيه.`
        : '';
      const row = await safeNotify(driver.id, {
        type: 'commission_due_reminder',
        message: `تذكير (${slot.index} من 4 النهاردة): القيمة المستحقة عليك للمنصة ${summary.payable.toFixed(2)} جنيه.${fineNote}${pendingNote} حوّلها من المحفظة على e& money ‏01107440327 أو Orange Cash ‏01206180169 وابعت الرقم اللي حوّلت منه والرقم المرجعي وصورة التحويل. التذكير هيقف أول ما تدفع أو تبعت تحويل يغطي المستحق.`,
        dedupeKey: `commission_due_reminder:${driver.id}:${slot.dateKey}:${slot.hour}`,
        awaitPush: true,
        extra: {
          reminder_number: slot.index,
          reminder_hour_egypt: slot.hour,
          due_cents: summary.due_cents,
          payable_cents: summary.payable_cents,
          remaining_cents: remainingCents,
        },
      });
      if (row) reminded += 1;
    }
    return { checked: drivers.length, reminded, slot };
  }

  async function runDriverConfirmationReminders(nowInput = new Date()) {
    const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
    const drivers = await many(
      `SELECT id, full_name, phone, created_at
         FROM users
        WHERE role <> 'admin' AND role = 'driver'
          AND driver_admin_confirmed_at IS NULL
          AND driver_admin_rejected_at IS NULL
          AND created_at <= $1::timestamptz - INTERVAL '20 hours'`,
      [now.toISOString()],
    ).catch(() => []);
    if (!drivers.length) return { reminded: 0 };
    const admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE");
    let reminded = 0;
    for (const driver of drivers) {
      const deadline = new Date(driver.created_at).getTime() + 24 * 60 * 60 * 1000;
      const overdue = now.getTime() >= deadline;
      for (const admin of admins) {
        await safeNotify(admin.id, {
          type: overdue ? 'driver_confirmation_overdue' : 'driver_confirmation_due_soon',
          message: overdue
            ? `عدّت 24 ساعة وحساب السائق ${driver.full_name} (${driver.phone}) لسه ما اتأكدش من الإدارة. أكّده دلوقتي بعد التواصل معاه على واتساب.`
            : `حساب السائق ${driver.full_name} (${driver.phone}) لازم يتأكد من الإدارة خلال 24 ساعة من تسجيله، والمهلة قربت تخلص.`,
          dedupeKey: `driver_confirmation:${driver.id}:${overdue ? 'overdue' : 'soon'}:admin:${admin.id}`,
          awaitPush: true,
          extra: { driver_id: driver.id },
        });
        reminded += 1;
      }
    }
    return { reminded };
  }

  return {
    dueFor, safeNotify, reopenIfSettled, reopenClosedDriverByAdmin,
    runCommissionEnforcement, runCommissionDueReminders,
    runDriverConfirmationReminders,
  };
}

function createCommissionRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier, sendAccountEmail }) {
  const router = express.Router();
  const runTx = typeof tx === 'function' ? tx : async (fn) => fn(null);
  const service = createCommissionService({ query, one, many, tx, notifier });
  const { dueFor, safeNotify } = service;

  router.get('/driver/commission', requireAuth, async (req, res) => {
    if (req.user.role !== 'driver') {
      return res.status(403).json({ error: 'القسم ده للسائقين بس' });
    }
    const [summary, payments] = await Promise.all([
      dueFor(req.user.id),
      many(
        `SELECT id, driver_id, amount_cents, destination, destination_phone, method,
                sender_phone, transaction_ref, (proof_data_url IS NOT NULL) AS has_proof,
                status, admin_note, reviewed_at, created_at
           FROM commission_payments WHERE driver_id = $1 ORDER BY id DESC LIMIT 50`,
        [req.user.id],
      ),
    ]);
    return res.json({ ...summary, payments: payments.map((p) => payload(p)) });
  });

  router.post('/driver/commission/payments', requireAuth, async (req, res) => {
    if (req.user.role !== 'driver') {
      return res.status(403).json({ error: 'القسم ده للسائقين بس' });
    }
    const amount = Number(req.body?.amount);
    const amountCents = Math.round(amount * 100);
    if (!Number.isFinite(amount) || amountCents <= 0 || Math.abs(amount * 100 - amountCents) > 1e-6) {
      return res.status(400).json({ error: 'اكتب مبلغ التحويل بالجنيه' });
    }
    const destination = DESTINATIONS.find((d) => d.id === req.body?.destination);
    if (!destination) return res.status(400).json({ error: 'اختار محفظة المنصة اللي حوّلت عليها' });
    const method = String(req.body?.method || '').trim().slice(0, 80);
    if (!TRANSFER_METHODS.includes(method)) {
      return res.status(400).json({ error: 'اختار أسلوب التحويل من القائمة' });
    }
    const senderPhone = normalizePhone(req.body?.sender_phone);
    if (!/^01[0125][0-9]{8}$/.test(senderPhone)) {
      return res.status(400).json({ error: 'اكتب رقم الموبايل اللي حوّلت منه صح' });
    }
    const ref = normalizeDigits(req.body?.transaction_ref).replace(/\s+/g, '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/.test(ref)) {
      return res.status(400).json({ error: 'اكتب الرقم المرجعي للتحويل صح' });
    }
    const proof = String(req.body?.proof_data_url || '');
    if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(proof) || proof.length > 520000) {
      return res.status(400).json({ error: 'ارفع صورة التحويل (PNG أو JPG أو WebP صغيرة)' });
    }
    const summary = await dueFor(req.user.id);
    if (summary.enforcement.status === 'permanent') {
      return res.status(403).json({ error: 'حسابك مغلق نهائيًا ومحظور من المنصة' });
    }
    if (summary.payable_cents <= 0) {
      return res.status(400).json({ error: 'مفيش قيمة مستحقة عليك للمنصة دلوقتي' });
    }
    if (amountCents > summary.payable_cents) {
      return res.status(400).json({
        error: `المبلغ أكبر من المستحق عليك (${summary.payable.toFixed(2)} جنيه)`,
      });
    }
    let row;
    try {
      row = await one(
        `INSERT INTO commission_payments
           (driver_id, amount_cents, destination, destination_phone, method,
            sender_phone, transaction_ref, proof_data_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [req.user.id, amountCents, destination.id, destination.phone, method,
          senderPhone, ref, proof],
      );
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'الرقم المرجعي ده اتسجل قبل كده' });
      }
      throw err;
    }
    const admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE");
    await Promise.all(admins.map((a) => safeNotify(a.id, {
      type: 'commission_payment_pending',
      message: `تحويل عمولة جديد بمبلغ ${egp(amountCents).toFixed(2)} جنيه مستني مراجعة الإدارة`,
      dedupeKey: `commission_payment:${row.id}:admin:${a.id}`,
      extra: { commission_payment_id: row.id },
    })));
    return res.status(201).json({
      ok: true,
      payment: payload(row),
      message: 'اتبعت التحويل وهيتم مراجعته من الإدارة، والمستحق هيقل بعد الاعتماد.',
    });
  });

  router.get('/admin/commission-payments', requireAuth, requireAdmin, async (req, res) => {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status)
      ? req.query.status : null;
    const rows = await many(
      `SELECT p.id, p.driver_id, p.amount_cents, p.destination, p.destination_phone,
              p.method, p.sender_phone, p.transaction_ref,
              (p.proof_data_url IS NOT NULL) AS has_proof, p.status, p.admin_note,
              p.reviewed_at, p.created_at,
              u.full_name AS driver_name, u.phone AS driver_phone, u.email AS driver_email,
              u.vehicle_model, u.vehicle_color, u.plate_number
         FROM commission_payments p
         JOIN users u ON u.id = p.driver_id
        WHERE ($1::text IS NULL OR p.status = $1)
        ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.id DESC
        LIMIT 200`,
      [status],
    );
    return res.json({ payments: rows.map((p) => payload(p, { admin: true })) });
  });

  router.get('/admin/commission-payments/:id/proof', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'التحويل مش موجود' });
    const row = await one('SELECT id, proof_data_url FROM commission_payments WHERE id = $1', [id]);
    if (!row) return res.status(404).json({ error: 'التحويل مش موجود' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ id: row.id, proof_data_url: row.proof_data_url });
  });

  router.patch('/admin/commission-payments/:id', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    const status = req.body?.status;
    if (!id || !['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'بيانات مراجعة التحويل مش صحيحة' });
    }
    const note = req.body?.admin_note == null ? null
      : String(req.body.admin_note).trim().slice(0, 500) || null;
    const result = await runTx(async (client) => {
      const current = await one(
        'SELECT * FROM commission_payments WHERE id = $1 FOR UPDATE', [id], client,
      );
      if (!current) return { status: 404, error: 'التحويل مش موجود' };
      if (current.status !== 'pending') {
        if (current.status === status) return { payment: current, already: true };
        return { status: 409, error: 'التحويل اتراجع قبل كده ومش هيتغير' };
      }
      const updated = await one(
        `UPDATE commission_payments
            SET status = $1, admin_note = $2, reviewed_by = $3,
                reviewed_at = NOW(), updated_at = NOW()
          WHERE id = $4 RETURNING *`,
        [status, note, req.user.id, id], client,
      );
      return { payment: updated, already: false };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    if (!result.already) {
      await safeNotify(result.payment.driver_id, {
        type: status === 'approved' ? 'commission_payment_approved' : 'commission_payment_rejected',
        message: status === 'approved'
          ? `اتعتمد تحويل العمولة بمبلغ ${egp(result.payment.amount_cents).toFixed(2)} جنيه وقلّ المستحق عليك`
          : 'اترفض تحويل العمولة، راجع ملحوظة الإدارة أو تواصل معاها',
        dedupeKey: `commission_payment:${id}:${status}:driver`,
        extra: { commission_payment_id: id },
      });
      if (status === 'approved') await service.reopenIfSettled(result.payment.driver_id);
    }
    return res.json({
      ok: true, already_processed: Boolean(result.already),
      payment: payload(result.payment, { admin: true }),
    });
  });

  // حسابات الركاب والسائقين للإدارة.
  router.get('/admin/accounts', requireAuth, requireAdmin, async (req, res) => {
    const kind = req.query.kind === 'drivers' ? 'drivers' : 'riders';
    const q = String(req.query.q || '').trim().slice(0, 100);
    const driverFilter = kind === 'drivers'
      ? "u.role = 'driver'" : "u.role = 'rider'";
    const rows = await many(
      `SELECT u.id, u.full_name, u.phone, u.email, u.role, u.is_driver, u.is_active,
              u.verified, u.phone_verified, u.email_verified, u.created_at,
              u.avatar_data_url, u.city, u.emergency_contact_name,
              u.emergency_contact_phone, u.driver_types, u.driver_online,
              u.driver_terms_accepted_at,
              (u.plate_photo_data_url IS NOT NULL) AS has_plate_photo,
              u.vehicle_model, u.vehicle_color, u.plate_number, u.vehicle_confirmed_at,
              CASE WHEN u.role = 'driver'
                   THEN u.national_id ELSE NULL END AS national_id,
              u.driver_verification_status, u.driver_admin_confirmed_at,
              u.driver_admin_confirmation_note, u.driver_admin_rejected_at,
              u.driver_admin_rejection_reason,
              (u.driving_license_photo_data_url IS NOT NULL) AS has_driving_license_photo,
              COALESCE(u.cancellation_warning_count, 0) AS cancellation_warning_count,
              u.cancellation_permanent_banned_at,
              ce.status AS commission_enforcement_status,
              ce.warning_count AS commission_warning_count,
              ce.closure_count AS commission_closure_count,
              ce.fine_cents AS commission_fine_cents,
              ce.oldest_unpaid_at AS commission_oldest_unpaid_at,
              (SELECT COUNT(*)::int FROM rides r WHERE r.rider_id = u.id) AS rider_rides,
              (SELECT COUNT(*)::int FROM rides r
                WHERE r.driver_id = u.id AND r.status = 'completed') AS completed_driver_rides,
              (COALESCE((SELECT SUM(commission_cents) FROM rides r
                  WHERE r.driver_id = u.id AND r.status = 'completed'
                    AND r.payment_method = 'cash'), 0)
               + COALESCE((SELECT SUM(cancel_commission_cents) FROM rides r
                  WHERE r.driver_id = u.id AND r.status = 'cancelled'
                    AND r.cancel_review_status = 'commission_charged'), 0))::bigint AS commission_cents,
              COALESCE((SELECT SUM(amount_cents) FROM commission_payments p
                WHERE p.driver_id = u.id AND p.status = 'approved'), 0)::bigint AS commission_paid_cents
         FROM users u
         LEFT JOIN commission_enforcement ce ON ce.driver_id = u.id
        WHERE ${driverFilter}
          AND ($1 = '' OR u.full_name ILIKE '%' || $1 || '%'
               OR u.phone ILIKE '%' || $1 || '%'
               OR COALESCE(u.email, '') ILIKE '%' || $1 || '%'
               OR COALESCE(u.national_id, '') ILIKE '%' || $1 || '%')
        ORDER BY u.id DESC LIMIT 200`,
      [q],
    );
    return res.json({
      kind,
      accounts: rows.map((u) => ({
        ...u,
        commission_due_cents: Math.max(0,
          Number(u.commission_cents || 0) - Number(u.commission_paid_cents || 0)),
        commission_due: egp(Math.max(0,
          Number(u.commission_cents || 0) - Number(u.commission_paid_cents || 0))),
        whatsapp_url: `https://wa.me/2${normalizePhone(u.phone)}`,
        driver_confirmation_deadline: kind === 'drivers'
          ? new Date(new Date(u.created_at).getTime() + 24 * 60 * 60 * 1000).toISOString()
          : null,
        driver_confirmation_overdue: kind === 'drivers' && !u.driver_admin_confirmed_at && !u.driver_admin_rejected_at
          && Date.now() >= new Date(u.created_at).getTime() + 24 * 60 * 60 * 1000,
        cancellation_warning_limit: 6,
        commission_enforcement: {
          status: u.commission_enforcement_status || 'active',
          warning_count: Number(u.commission_warning_count || 0),
          closure_count: Number(u.commission_closure_count || 0),
          fine_cents: Number(u.commission_fine_cents || 0),
          fine: egp(u.commission_fine_cents || 0),
          oldest_unpaid_at: u.commission_oldest_unpaid_at || null,
        },
      })),
    });
  });

  // صورة رخصة القيادة للإدارة بس، وما تطلعش في قائمة الحسابات كلها.
  router.get('/admin/accounts/drivers/:id/driving-license-photo', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'حساب السائق مش موجود' });
    const user = await one(
      `SELECT id, full_name, driving_license_photo_data_url
         FROM users WHERE id = $1 AND role = 'driver'`,
      [id],
    );
    if (!user) return res.status(404).json({ error: 'حساب السائق مش موجود' });
    if (!user.driving_license_photo_data_url) {
      return res.status(404).json({ error: 'السائق لسه ما صوّرش رخصة القيادة' });
    }
    return res.json({
      driver_id: user.id,
      full_name: user.full_name,
      driving_license_photo_data_url: user.driving_license_photo_data_url,
    });
  });

  // فتح قفل حساب سائق بعد تواصله مع الإدارة وتسوية الغرامة والمستحق.
  router.patch('/admin/accounts/drivers/:id/reopen-commission-lock',
    requireAuth, requireAdmin, async (req, res) => {
      const id = validId(req.params.id);
      if (!id || req.body?.settled !== true) {
        return res.status(400).json({
          error: 'أكد إن السائق سوّى الغرامة والقيمة المستحقة مع الإدارة الأول',
        });
      }
      const note = req.body?.note == null ? null
        : String(req.body.note).trim().slice(0, 500) || null;
      const result = await service.reopenClosedDriverByAdmin(id, req.user.id, note);
      if (result.error) return res.status(result.status).json({ error: result.error });
      return res.json({
        ok: true, payment: result.payment,
        message: 'اتفتح حساب السائق بعد تسوية الغرامة والقيمة المستحقة',
      });
    });

  // تأكيد/رفض حساب السائق من الإدارة: من غير التأكيد ما يستقبلش طلبات.
  // التأكيد والرفض بيوصلوا للسائق إشعارًا على الموبايل (Push + إشعارات
  // المنصة) وإيميلًا باسم المنصة، والرفض لازم يكون بأسباب مكتوبة من الإدارة.
  async function notifyDriverConfirmation(user, decision, reason) {
    const confirmed = decision === 'confirmed';
    const message = confirmed
      ? 'تم تأكيد حسابك كسائق في منصة سكة ✅ دلوقتي تقدر تفعّل استقبال الطلبات وتبدأ الشغل.'
      : `تم رفض قبولك في المنصة للأسباب التالية: ${reason}. لو شايف إن فيه غلط، تواصل مع الإدارة من زر «التواصل مع الأدمن».`;
    await safeNotify(user.id, {
      type: confirmed ? 'driver_admin_confirmed' : 'driver_admin_rejected',
      message,
      dedupeKey: `driver_admin_${decision}:${user.id}:${user.decision_at}`,
    });
    let email = { sent: false, reason: 'not_configured' };
    if (typeof sendAccountEmail === 'function' && user.email) {
      try {
        email = await sendAccountEmail({
          to: user.email,
          subject: confirmed
            ? 'تم تأكيد حسابك كسائق في Sikka Safe Speed'
            : 'تم رفض قبولك في منصة Sikka Safe Speed',
          heading: confirmed ? 'تم تأكيد حسابك ✅' : 'تم رفض قبولك في المنصة',
          bodyLines: confirmed
            ? [`أهلًا ${user.full_name || ''}،`, 'تم تأكيد حسابك كسائق في منصة سكة.',
               'دلوقتي تقدر تفعّل استقبال الطلبات من الصفحة الرئيسية وتبدأ الشغل.']
            : [`أهلًا ${user.full_name || ''}،`, 'تم رفض قبولك في المنصة للأسباب التالية:',
               reason, 'لو شايف إن فيه غلط، تواصل مع الإدارة من زر «التواصل مع الأدمن» داخل المنصة.'],
        });
      } catch { email = { sent: false, reason: 'error' }; }
    }
    return email;
  }

  router.patch('/admin/accounts/drivers/:id/confirm', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    if (!id || typeof req.body?.confirmed !== 'boolean') {
      return res.status(400).json({ error: 'بيانات التأكيد مش صحيحة' });
    }
    const note = req.body?.note == null ? null
      : String(req.body.note).trim().slice(0, 500) || null;
    const user = await one(
      `UPDATE users
          SET driver_admin_confirmed_at = CASE WHEN $1 THEN NOW() ELSE NULL END,
              driver_admin_confirmed_by = CASE WHEN $1 THEN $2 ELSE NULL END,
              driver_admin_confirmation_note = CASE WHEN $1 THEN $3 ELSE NULL END,
              driver_admin_rejected_at = NULL,
              driver_admin_rejected_by = NULL,
              driver_admin_rejection_reason = NULL,
              driver_online = CASE WHEN $1 THEN driver_online ELSE FALSE END,
              driver_verification_status = CASE WHEN $1 THEN 'verified'
                                                ELSE driver_verification_status END
        WHERE id = $4 AND role = 'driver'
        RETURNING id, full_name, phone, email, driver_admin_confirmed_at,
                  driver_admin_confirmation_note, driver_verification_status,
                  driver_admin_confirmed_at AS decision_at`,
      [req.body.confirmed, req.user.id, note, id],
    );
    if (!user) return res.status(404).json({ error: 'حساب السائق مش موجود' });
    let email = null;
    if (req.body.confirmed) email = await notifyDriverConfirmation(user, 'confirmed');
    return res.json({ ok: true, account: user, email_sent: email ? email.sent : null });
  });

  router.patch('/admin/accounts/drivers/:id/reject', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    const reason = String(req.body?.reason || '').trim().slice(0, 1000);
    if (!id) return res.status(404).json({ error: 'حساب السائق مش موجود' });
    if (reason.length < 3) {
      return res.status(400).json({ error: 'اكتب أسباب الرفض الأول، هتوصل للسائق زي ما هي' });
    }
    const user = await one(
      `UPDATE users
          SET driver_admin_rejected_at = NOW(),
              driver_admin_rejected_by = $1,
              driver_admin_rejection_reason = $2,
              driver_admin_confirmed_at = NULL,
              driver_admin_confirmed_by = NULL,
              driver_admin_confirmation_note = NULL,
              driver_online = FALSE
        WHERE id = $3 AND role = 'driver'
        RETURNING id, full_name, phone, email, driver_admin_rejected_at,
                  driver_admin_rejection_reason,
                  driver_admin_rejected_at AS decision_at`,
      [req.user.id, reason, id],
    );
    if (!user) return res.status(404).json({ error: 'حساب السائق مش موجود' });
    const email = await notifyDriverConfirmation(user, 'rejected', reason);
    return res.json({ ok: true, account: user, email_sent: email.sent });
  });

  return router;
}

function startCommissionEnforcementScheduler(deps, { intervalMs = 5 * 60 * 1000 } = {}) {
  const service = createCommissionService(deps);
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      await service.runCommissionEnforcement();
      await service.runCommissionDueReminders();
      await service.runDriverConfirmationReminders();
    } catch (err) {
      console.error('Commission enforcement failed:', err.message);
    } finally { running = false; }
  }
  const initial = setTimeout(run, 1000);
  if (typeof initial.unref === 'function') initial.unref();
  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return { run, stop: () => { clearTimeout(initial); clearInterval(timer); } };
}

module.exports = {
  COMMISSION_PERCENT, DESTINATIONS, TRANSFER_METHODS,
  OVERDUE_AFTER_MS, WARNING_OFFSETS_MS, REOPEN_FINE_CENTS,
  MAX_CLOSURES_BEFORE_PERMANENT_BAN,
  COMMISSION_REMINDER_TIME_ZONE, COMMISSION_REMINDER_HOURS,
  commissionReminderSlot,
  ACCOUNT_LOCK_STATUSES, ACCOUNT_LOCK_ALLOWED_PATHS,
  isAccountLockedStatus, accountLockPayload, attachAccountLock,
  getAccountLock, accountLockAllows,
  normalizeIdentityName, normalizePlate, findCommissionBan,
  SCHEMA_SQL, ensureCommissionSchema, createCommissionService,
  createCommissionRouter, startCommissionEnforcementScheduler,
};
