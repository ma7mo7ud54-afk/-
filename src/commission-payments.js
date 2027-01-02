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
  'InstaPay', 'تحويل بنكي / حساب بنكي', 'بطاقة بنكية عبر InstaPay',
];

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

function createCommissionRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier }) {
  const router = express.Router();
  const runTx = typeof tx === 'function' ? tx : async (fn) => fn(null);
  async function safeNotify(userId, body) {
    try { await notifier?.notifyUser?.(userId, body); } catch { /* اختياري */ }
  }
  async function dueFor(driverId, client) {
    const row = await one(
      `SELECT
         COALESCE((SELECT SUM(commission_cents) FROM rides
                   WHERE driver_id = $1 AND status = 'completed'
                     AND payment_method = 'cash'), 0)::bigint AS commission_cents,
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
           COALESCE((SELECT SUM(commission_cents) FROM rides
                     WHERE driver_id = $1 AND status = 'completed'
                       AND payment_method = 'cash'), 0)::bigint AS commission_cents,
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
      completed_rides: Number(row?.completed_rides || 0),
      destinations: DESTINATIONS,
      methods: TRANSFER_METHODS,
    };
  }

  router.get('/driver/commission', requireAuth, async (req, res) => {
    if (req.user.role !== 'driver' && !req.user.is_driver) {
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
    if (req.user.role !== 'driver' && !req.user.is_driver) {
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
    if (summary.due_cents <= 0) {
      return res.status(400).json({ error: 'مفيش قيمة مستحقة عليك للمنصة دلوقتي' });
    }
    if (amountCents > summary.due_cents) {
      return res.status(400).json({
        error: `المبلغ أكبر من المستحق عليك (${summary.due.toFixed(2)} جنيه)`,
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
      ? "(u.role = 'driver' OR u.is_driver = TRUE)" : "u.role = 'rider' AND u.is_driver = FALSE";
    const rows = await many(
      `SELECT u.id, u.full_name, u.phone, u.email, u.role, u.is_driver, u.is_active,
              u.verified, u.phone_verified, u.email_verified, u.created_at,
              u.vehicle_model, u.vehicle_color, u.plate_number, u.vehicle_confirmed_at,
              u.driver_verification_status, u.driver_admin_confirmed_at,
              u.driver_admin_confirmation_note,
              (SELECT COUNT(*)::int FROM rides r WHERE r.rider_id = u.id) AS rider_rides,
              (SELECT COUNT(*)::int FROM rides r
                WHERE r.driver_id = u.id AND r.status = 'completed') AS completed_driver_rides,
              COALESCE((SELECT SUM(commission_cents) FROM rides r
                WHERE r.driver_id = u.id AND r.status = 'completed'
                  AND r.payment_method = 'cash'), 0)::bigint AS commission_cents,
              COALESCE((SELECT SUM(amount_cents) FROM commission_payments p
                WHERE p.driver_id = u.id AND p.status = 'approved'), 0)::bigint AS commission_paid_cents
         FROM users u
        WHERE ${driverFilter}
          AND ($1 = '' OR u.full_name ILIKE '%' || $1 || '%'
               OR u.phone ILIKE '%' || $1 || '%'
               OR COALESCE(u.email, '') ILIKE '%' || $1 || '%')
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
      })),
    });
  });

  // تأكيد يدوي لحساب السائق بعد التواصل معاه على واتساب.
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
              driver_verification_status = CASE WHEN $1 THEN 'verified'
                                                ELSE driver_verification_status END
        WHERE id = $4 AND (role = 'driver' OR is_driver = TRUE)
        RETURNING id, full_name, phone, driver_admin_confirmed_at,
                  driver_admin_confirmation_note, driver_verification_status`,
      [req.body.confirmed, req.user.id, note, id],
    );
    if (!user) return res.status(404).json({ error: 'حساب السائق مش موجود' });
    if (req.body.confirmed) {
      await safeNotify(id, {
        type: 'driver_admin_confirmed',
        message: 'الإدارة أكدت حسابك كسائق يدويًا بعد التواصل معاك على واتساب ✅',
        dedupeKey: `driver_admin_confirmed:${id}:${user.driver_admin_confirmed_at}`,
      });
    }
    return res.json({ ok: true, account: user });
  });

  return router;
}

module.exports = {
  COMMISSION_PERCENT, DESTINATIONS, TRANSFER_METHODS,
  SCHEMA_SQL, ensureCommissionSchema, createCommissionRouter,
};
