const express = require('express');
const crypto = require('crypto');
const { normalizePhone } = require('./auth');

// ميزات الفلوس: تقسيم أجرة، إكرامية، نقاط ولاء، إحالة، وسحب يدوي.
// كل المبالغ الداخلية بالقرش (cents)، والمحفظة داخلية فقط — مفيش بوابة دفع.
// علامة المبالغ في wallet_transactions زي باقي المشروع: الخصم سالب والإضافة موجبة.

const PHONE_RE = /^01[0125][0-9]{8}$/;
const MAX_SPLIT_PARTICIPANTS = 5;
const TIP_MIN_CENTS = 100; // 1 جنيه
const TIP_MAX_CENTS = 50000; // 500 جنيه
const WITHDRAWAL_MIN_CENTS = 2000; // 20 جنيه
const WITHDRAWAL_MAX_CENTS = 2000000000; // سقف أمان لعمود INTEGER بالقرش
const REFERRAL_REWARD_PER_FRIEND_CENTS = 2000; // يطابق DEFAULT في referrals.reward_cents
const LOYALTY_REDEEM_RULE = {
  points: 100,
  egp: 10,
  egp_cents: 1000,
  max_percent_of_fare: 20,
  description: 'كل 100 نقطة = 10 جنيه، وبحد أقصى 20% من أجرة الرحلة',
};
const MANUAL_WITHDRAWAL_MESSAGE =
  'التحويل لمحفظة الموبايل بيتم يدويًا من الإدارة بعد المراجعة، مش تحويل فوري أو تلقائي.';

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function maskPhone(phone) {
  const value = String(phone || '');
  return value.length >= 7 ? `${value.slice(0, 4)}•••${value.slice(-3)}` : '•••';
}

function egp(cents) {
  return Number((Number(cents || 0) / 100).toFixed(2));
}

// مبلغ بالجنيه (يقبل كسور لحد قرش) -> قرش صحيح، أو null لو مش صالح.
function egpToCents(value) {
  if (typeof value === 'string') value = value.trim();
  if (value === '' || value == null || typeof value === 'boolean') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  const cents = Math.round(amount * 100);
  if (Math.abs(amount * 100 - cents) > 1e-6) return null;
  return cents;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}

function publicShare(share, currentUserId) {
  return {
    id: share.id,
    split_id: share.split_id,
    ride_id: share.ride_id,
    user_id: share.user_id,
    masked_phone: maskPhone(share.phone),
    amount_cents: Number(share.amount_cents),
    amount: egp(share.amount_cents),
    status: share.status,
    paid: share.status === 'paid',
    paid_at: share.paid_at || null,
    created_at: share.created_at || null,
    is_mine: share.user_id === currentUserId,
  };
}

function publicWithdrawal(row) {
  return { ...row, amount_cents: Number(row.amount_cents), amount: egp(row.amount_cents) };
}

function createMoneyRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier, commissionPercent }) {
  const router = express.Router();
  const runTx = typeof tx === 'function' ? tx : async (fn) => fn(null);
  const requireAdminMw = typeof requireAdmin === 'function'
    ? requireAdmin
    : (req, res, next) => (req.user?.role === 'admin'
      ? next()
      : res.status(403).json({ error: 'الصفحة دي للإدارة بس' }));

  // الإشعار لا يفشل عملية فلوس أبدًا، حتى لو notifier نفسه رمى خطأ.
  async function safeNotify(userId, payload) {
    try {
      if (notifier && typeof notifier.notifyUser === 'function') {
        await notifier.notifyUser(userId, payload);
      }
    } catch { /* الإشعار اختياري */ }
  }

  async function userMoney(userId, client) {
    return one(
      `SELECT id, phone, wallet_balance_cents,
              COALESCE(loyalty_points, 0) AS loyalty_points, referral_code
       FROM users WHERE id = $1`,
      [userId], client,
    );
  }

  // يولّد كود إحالة SIKKA-XXXXXX ويحفظه لو غائب، مع إعادة محاولة عند تصادم التفرد.
  async function ensureReferralCode(userId) {
    const user = await userMoney(userId);
    if (!user) return null;
    if (user.referral_code) return user;
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 12; attempt += 1) {
      let suffix = '';
      for (let i = 0; i < 6; i += 1) suffix += alphabet[crypto.randomInt(alphabet.length)];
      const code = `SIKKA-${suffix}`;
      try {
        const updated = await one(
          `UPDATE users SET referral_code = $1
           WHERE id = $2 AND (referral_code IS NULL OR referral_code = '')
           RETURNING referral_code`,
          [code, userId],
        );
        if (updated) return { ...user, referral_code: updated.referral_code };
        // سباق: طلب تاني حفظ كود في نفس الوقت، خد المحفوظ.
        const fresh = await userMoney(userId);
        if (fresh?.referral_code) return fresh;
      } catch (err) {
        if (err.code !== '23505') throw err;
        // الكود اتاخد من مستخدم تاني، جرّب غيره.
      }
    }
    throw new Error('تعذر توليد كود إحالة فريد');
  }

  async function referralStats(userId) {
    const stats = await one(
      `SELECT COUNT(*)::int AS invited_count,
              COUNT(*) FILTER (WHERE status = 'rewarded')::int AS rewarded_count,
              COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
              COALESCE(SUM(reward_cents) FILTER (WHERE status = 'rewarded'), 0)::int AS reward_cents,
              COALESCE(SUM(reward_cents) FILTER (WHERE status = 'pending'), 0)::int AS pending_reward_cents
       FROM referrals WHERE referrer_id = $1`,
      [userId],
    );
    return {
      invited_count: Number(stats?.invited_count || 0),
      rewarded_count: Number(stats?.rewarded_count || 0),
      pending_count: Number(stats?.pending_count || 0),
      // reward_cents هنا إجمالي المكافآت اللي اتصرفت فعلًا، مش قيمة المكافأة الواحدة.
      reward_cents: Number(stats?.reward_cents || 0),
      pending_reward_cents: Number(stats?.pending_reward_cents || 0),
      reward_per_referral_cents: REFERRAL_REWARD_PER_FRIEND_CENTS,
    };
  }

  function referralPayload(user, stats) {
    return {
      code: user.referral_code,
      referral_code: user.referral_code,
      link_path: `/?ref=${encodeURIComponent(user.referral_code)}`,
      ...stats,
    };
  }

  function loyaltyPayload(points) {
    const value = Number(points || 0);
    return {
      points: value,
      // 100 نقطة = 1000 قرش، فالنقطة بـ10 قروش.
      egp_value_cents: value * 10,
      egp_value: egp(value * 10),
      redeem_rule: LOYALTY_REDEEM_RULE,
    };
  }

  // ---------- نظرة عامة على الفلوس ----------
  router.get('/features/money/overview', requireAuth, async (req, res) => {
    const user = await ensureReferralCode(req.user.id);
    if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });
    const [stats, withdrawals, splitRows] = await Promise.all([
      referralStats(req.user.id),
      many(
        'SELECT * FROM withdrawal_requests WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
        [req.user.id, 20],
      ),
      many(
        `SELECT s.id, s.split_id, s.ride_id, s.user_id, s.phone, s.amount_cents,
                s.status AS share_status, s.paid_at, s.created_at,
                fs.created_by, fs.total_cents, fs.status AS split_status,
                r.status AS ride_status, r.rider_id
         FROM fare_split_shares s
         JOIN fare_splits fs ON fs.id = s.split_id
         JOIN rides r ON r.id = s.ride_id
         WHERE s.user_id = $1 OR fs.created_by = $1
         ORDER BY s.id DESC LIMIT 50`,
        [req.user.id],
      ),
    ]);
    const balanceCents = Number(user.wallet_balance_cents || 0);
    return res.json({
      wallet_balance_cents: balanceCents,
      wallet_balance: egp(balanceCents),
      commission_percent: Number(commissionPercent ?? 10),
      loyalty_points: Number(user.loyalty_points || 0),
      loyalty: loyaltyPayload(user.loyalty_points),
      referral: referralPayload(user, stats),
      withdrawals: withdrawals.map(publicWithdrawal),
      // حصصي المدعو ليها + حصص التقسيمات اللي أنا عملتها، بأرقام مقنّعة.
      splits: splitRows.map((row) => ({
        id: row.id,
        split_id: row.split_id,
        ride_id: row.ride_id,
        ride_status: row.ride_status,
        user_id: row.user_id,
        created_by: row.created_by,
        masked_phone: maskPhone(row.phone),
        amount_cents: Number(row.amount_cents),
        amount: egp(row.amount_cents),
        status: row.share_status,
        paid: row.share_status === 'paid',
        split_status: row.split_status,
        total_cents: Number(row.total_cents),
        paid_at: row.paid_at || null,
        created_at: row.created_at || null,
        is_mine: row.user_id === req.user.id,
        is_creator: row.created_by === req.user.id,
      })),
    });
  });

  // ---------- تقسيم الأجرة ----------
  router.post('/rides/:id/split', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });

    // صيغتان: phones لتقسيم متساوٍ بين الراكب والمدعوين، أو shares بمبالغ صريحة بالقرش.
    let requested;
    if (Array.isArray(req.body?.shares)) {
      requested = req.body.shares.map((share) => {
        let amountCents = null;
        if (Number.isInteger(share?.amount_cents)) amountCents = share.amount_cents;
        else if (share?.amount !== undefined) amountCents = egpToCents(share.amount);
        return { phone: normalizePhone(share?.phone), amount_cents: amountCents };
      });
      if (requested.some((share) => !Number.isInteger(share.amount_cents) || share.amount_cents <= 0)) {
        return res.status(400).json({ error: 'كل حصة لازم يكون مبلغها بالقرش أكبر من صفر' });
      }
    } else {
      const rawPhones = typeof req.body?.phones === 'string'
        ? req.body.phones.split(/[\s,،]+/).filter(Boolean)
        : req.body?.phones;
      if (!Array.isArray(rawPhones)) {
        return res.status(400).json({ error: 'ابعت phones أو shares لتقسيم الأجرة' });
      }
      requested = rawPhones.map((phone) => ({ phone: normalizePhone(phone), amount_cents: null }));
    }

    if (!requested.length) return res.status(400).json({ error: 'ادعُ شخص واحد على الأقل لتقسيم الأجرة' });
    if (requested.length > MAX_SPLIT_PARTICIPANTS) {
      return res.status(400).json({ error: `تقسيم الأجرة بحد أقصى ${MAX_SPLIT_PARTICIPANTS} مشاركين` });
    }
    if (requested.some((share) => !PHONE_RE.test(share.phone))) {
      return res.status(400).json({ error: 'فيه رقم موبايل مش مصري صحيح في المدعوين' });
    }
    const phones = requested.map((share) => share.phone);
    if (new Set(phones).size !== phones.length) {
      return res.status(400).json({ error: 'فيه رقم مكرر في المدعوين' });
    }
    const myPhone = normalizePhone(req.dbUser?.phone || '');
    if (myPhone && phones.includes(myPhone)) {
      return res.status(400).json({ error: 'مش هتقسم الأجرة مع نفسك' });
    }

    const result = await runTx(async (client) => {
      const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
      if (!ride) return { status: 404, error: 'الرحلة مش موجودة' };
      if (ride.rider_id !== req.user.id) {
        return { status: 403, error: 'تقسيم الأجرة لصاحب الرحلة بس' };
      }
      if (['cancelled', 'completed'].includes(ride.status)) {
        return { status: 409, error: 'تقسيم الأجرة متاح قبل ما الرحلة تخلص أو تتلغي' };
      }
      const existing = await one('SELECT * FROM fare_splits WHERE ride_id = $1', [ride.id], client);
      if (existing) {
        return { status: 409, error: 'تقسيم الأجرة اتعمل قبل كده للرحلة دي', split_id: existing.id };
      }

      const grossFareCents = Math.round(Number(ride.final_price ?? ride.price ?? 0) * 100);
      // التقسيم على الصافي بعد نقاط الولاء والكوبون المحجوز، حتى لا
      // يُحصّل من المشاركين أكثر مما يدفعه الراكب فعليًا.
      const fareCents = Math.max(0, grossFareCents
        - Number(ride.loyalty_discount_cents || 0)
        - Number(ride.coupon_discount_cents || 0)
        - Number(ride.subscription_discount_cents || 0));
      if (!Number.isFinite(grossFareCents) || grossFareCents <= 0 || fareCents <= 0) {
        return { status: 409, error: 'أجرة الرحلة الصافية مش محددة أو الخصومات غطتها كلها' };
      }
      let sharesInput = requested;
      if (requested[0].amount_cents == null) {
        // تقسيم متساوٍ على الراكب + المدعوين، والراكب يتحمل باقي القروش.
        const each = Math.floor(fareCents / (requested.length + 1));
        if (each <= 0) return { status: 409, error: 'أجرة الرحلة صغيرة على التقسيم' };
        sharesInput = requested.map((share) => ({ ...share, amount_cents: each }));
      }
      const totalCents = sharesInput.reduce((sum, share) => sum + share.amount_cents, 0);
      if (totalCents > fareCents) {
        return { status: 400, error: 'مجموع الحصص أكبر من أجرة الرحلة بعد خصم النقاط والكوبون' };
      }

      const invited = await many(
        'SELECT id, phone, is_active FROM users WHERE phone = ANY($1::text[])',
        [phones], client,
      );
      const byPhone = new Map(invited.map((user) => [user.phone, user]));
      const missing = phones.filter((phone) => !byPhone.has(phone) || byPhone.get(phone).is_active === false);
      if (missing.length) {
        return {
          status: 404,
          error: 'فيه مدعو مش مسجل في سكة أو حسابه متوقف، التقسيم للمستخدمين المسجلين بس',
          missing_masked_phones: missing.map(maskPhone),
        };
      }
      if (invited.some((user) => user.id === req.user.id)) {
        return { status: 400, error: 'مش هتقسم الأجرة مع نفسك' };
      }

      const split = await one(
        `INSERT INTO fare_splits (ride_id, created_by, total_cents, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'open', NOW(), NOW()) RETURNING *`,
        [ride.id, req.user.id, totalCents], client,
      );
      const shares = [];
      for (const input of sharesInput) {
        const invitee = byPhone.get(input.phone);
        const share = await one(
          `INSERT INTO fare_split_shares
             (split_id, ride_id, user_id, phone, amount_cents, status, token, created_at)
           VALUES ($1, $2, $3, $4, $5, 'invited', $6, NOW()) RETURNING *`,
          [split.id, ride.id, invitee.id, input.phone, input.amount_cents,
            crypto.randomBytes(24).toString('base64url')], client,
        );
        shares.push(share);
      }
      return { split, shares, fareCents, totalCents };
    });

    if (result.error) {
      const { status, ...body } = result;
      return res.status(status).json(body);
    }

    await Promise.all(result.shares.map((share) => safeNotify(share.user_id, {
      type: 'fare_split_invite',
      message: `اتدعيت لتقسيم أجرة رحلة رقم ${rideId}، حصتك ${egp(share.amount_cents)} جنيه من محفظتك الداخلية`,
      rideId,
      dedupeKey: `fare_split:${result.split.id}:user:${share.user_id}`,
      extra: { split_id: result.split.id, share_id: share.id, amount_cents: Number(share.amount_cents) },
    })));

    return res.status(201).json({
      ok: true,
      split: {
        id: result.split.id,
        ride_id: result.split.ride_id,
        created_by: result.split.created_by,
        total_cents: result.totalCents,
        status: result.split.status,
        created_at: result.split.created_at || null,
      },
      shares: result.shares.map((share) => publicShare(share, req.user.id)),
      fare_total_cents: result.fareCents,
      rider_share_cents: result.fareCents - result.totalCents,
      message: 'حصص المدعوين بتتدفع من محافظهم الداخلية بس',
    });
  });

  router.get('/rides/:id/split', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const ride = await one('SELECT * FROM rides WHERE id = $1', [rideId]);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const split = await one('SELECT * FROM fare_splits WHERE ride_id = $1', [ride.id]);
    if (!split) {
      if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'مش مسموح تشوف تقسيم الرحلة دي' });
      return res.json({ ride_id: ride.id, ride_status: ride.status, split: null, shares: [], my_share: null });
    }
    const shares = await many(
      'SELECT * FROM fare_split_shares WHERE split_id = $1 ORDER BY id ASC',
      [split.id],
    );
    const isParticipant = ride.rider_id === req.user.id
      || split.created_by === req.user.id
      || shares.some((share) => share.user_id === req.user.id);
    if (!isParticipant) return res.status(403).json({ error: 'مش مسموح تشوف تقسيم الرحلة دي' });

    const paidShares = shares.filter((share) => share.status === 'paid');
    const effectiveStatus = split.status === 'cancelled'
      ? 'cancelled'
      : (shares.length && paidShares.length === shares.length ? 'settled' : 'open');
    const publicShares = shares.map((share) => publicShare(share, req.user.id));
    return res.json({
      ride_id: ride.id,
      ride_status: ride.status,
      split: {
        id: split.id,
        ride_id: split.ride_id,
        created_by: split.created_by,
        total_cents: Number(split.total_cents),
        status: effectiveStatus,
        paid_total_cents: paidShares.reduce((sum, share) => sum + Number(share.amount_cents), 0),
        unpaid_total_cents: shares
          .filter((share) => share.status === 'invited')
          .reduce((sum, share) => sum + Number(share.amount_cents), 0),
        paid_count: paidShares.length,
        shares_count: shares.length,
        created_at: split.created_at || null,
        updated_at: split.updated_at || null,
      },
      shares: publicShares,
      my_share: publicShares.find((share) => share.is_mine) || null,
    });
  });

  // دفع حصة من محفظة صاحبها فقط، ذريًا ودون ازدواج.
  // ملحوظة للمنسق: هنا الخصم بس حسب المواصفة؛ تسوية الحصص المدفوعة ضد أجرة
  // الراكب عند إكمال الرحلة (أو ردها لو اتلغت بعد الدفع) مسؤولية إكمال الرحلة.
  router.post('/split-shares/:id/pay', requireAuth, async (req, res) => {
    const shareId = validId(req.params.id);
    if (!shareId) return res.status(404).json({ error: 'الحصة مش موجودة' });

    const result = await runTx(async (client) => {
      const share = await one(
        `SELECT s.*, fs.status AS split_status, fs.created_by,
                r.status AS ride_status, r.rider_id
         FROM fare_split_shares s
         JOIN fare_splits fs ON fs.id = s.split_id
         JOIN rides r ON r.id = s.ride_id
         WHERE s.id = $1 FOR UPDATE`,
        [shareId], client,
      );
      if (!share) return { status: 404, error: 'الحصة مش موجودة' };
      if (share.user_id !== req.user.id) return { status: 403, error: 'الحصة دي مش حصتك' };
      if (share.status === 'paid') {
        const user = await one('SELECT wallet_balance_cents FROM users WHERE id = $1', [req.user.id], client);
        return {
          share, alreadyPaid: true,
          walletBalanceCents: Number(user?.wallet_balance_cents || 0),
          splitStatus: share.split_status,
        };
      }
      if (share.ride_status === 'cancelled' || share.split_status === 'cancelled') {
        return { status: 409, error: 'الرحلة أو التقسيم اتلغى، مفيش خصم' };
      }
      if (share.status !== 'invited') {
        return { status: 409, error: 'الحصة دي مش متاحة للدفع' };
      }

      const amountCents = Number(share.amount_cents);
      const deducted = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents - $1
         WHERE id = $2 AND wallet_balance_cents >= $1
         RETURNING wallet_balance_cents`,
        [amountCents, req.user.id], client,
      );
      if (!deducted) return { status: 402, error: 'رصيد محفظتك مش كفاية لدفع حصتك' };
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'split_debit', $3, $4, $5)`,
        [req.user.id, share.ride_id, -amountCents, deducted.wallet_balance_cents,
          `دفع حصة تقسيم أجرة رحلة رقم ${share.ride_id}`], client,
      );
      const paid = await one(
        `UPDATE fare_split_shares SET status = 'paid', paid_at = NOW()
         WHERE id = $1 AND status = 'invited' RETURNING *`,
        [share.id], client,
      );
      if (!paid) throw new Error('حالة الحصة اتغيرت أثناء الدفع');

      const allShares = await many(
        'SELECT * FROM fare_split_shares WHERE split_id = $1 ORDER BY id ASC',
        [share.split_id], client,
      );
      const settled = allShares.length > 0 && allShares.every((item) => item.status === 'paid');
      if (settled) {
        await query(
          `UPDATE fare_splits SET status = 'settled', updated_at = NOW()
           WHERE id = $1 AND status = 'open'`,
          [share.split_id], client,
        );
      }
      return {
        share: paid, alreadyPaid: false,
        walletBalanceCents: Number(deducted.wallet_balance_cents),
        splitStatus: settled ? 'settled' : 'open',
        createdBy: share.created_by, rideId: share.ride_id, amountCents,
      };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    if (!result.alreadyPaid && result.createdBy && result.createdBy !== req.user.id) {
      await safeNotify(result.createdBy, {
        type: 'fare_split_paid',
        message: `اتدفعت حصة ${egp(result.amountCents)} جنيه من تقسيم أجرة رحلة رقم ${result.rideId}`,
        rideId: result.rideId,
        dedupeKey: `fare_split_share:${result.share.id}:paid:user:${result.createdBy}`,
        extra: { share_id: result.share.id, amount_cents: result.amountCents },
      });
    }
    return res.json({
      ok: true,
      already_paid: result.alreadyPaid,
      share: publicShare(result.share, req.user.id),
      split_status: result.splitStatus,
      wallet_balance_cents: result.walletBalanceCents,
      wallet_balance: egp(result.walletBalanceCents),
    });
  });

  // ---------- إكرامية السواق (مرة واحدة، كاملة للسواق دون عمولة) ----------
  router.post('/rides/:id/tip', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const amountCents = egpToCents(req.body?.amount);
    if (amountCents == null || amountCents < TIP_MIN_CENTS || amountCents > TIP_MAX_CENTS) {
      return res.status(400).json({ error: 'الإكرامية لازم تكون من 1 لـ500 جنيه' });
    }

    const result = await runTx(async (client) => {
      const ride = await one('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [rideId], client);
      if (!ride) return { status: 404, error: 'الرحلة مش موجودة' };
      if (ride.rider_id !== req.user.id) return { status: 403, error: 'الإكرامية لصاحب الرحلة بس' };
      if (ride.status !== 'completed') {
        return { status: 409, error: 'الإكرامية بعد ما الرحلة تخلص بس' };
      }
      if (!ride.driver_id) return { status: 409, error: 'الرحلة دي ملهاش سواق' };
      if (Number(ride.tip_cents || 0) > 0) {
        return { status: 409, error: 'دفعت إكرامية للرحلة دي قبل كده' };
      }
      // قفل المحفظتين بترتيب الـid لتجنب deadlock، والتحقق قبل أي كتابة.
      const locked = await many(
        'SELECT id, wallet_balance_cents FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
        [[ride.rider_id, ride.driver_id]], client,
      );
      const rider = locked.find((user) => user.id === ride.rider_id);
      const driver = locked.find((user) => user.id === ride.driver_id);
      if (!rider || !driver) return { status: 404, error: 'المستخدم مش موجود' };
      if (Number(rider.wallet_balance_cents) < amountCents) {
        return { status: 402, error: 'رصيد محفظتك مش كفاية للإكرامية' };
      }

      const riderAfter = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents - $1
         WHERE id = $2 AND wallet_balance_cents >= $1
         RETURNING wallet_balance_cents`,
        [amountCents, ride.rider_id], client,
      );
      if (!riderAfter) throw new Error('رصيد الراكب اتغير أثناء الإكرامية');
      const driverAfter = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
         WHERE id = $2 RETURNING wallet_balance_cents`,
        [amountCents, ride.driver_id], client,
      );
      if (!driverAfter) throw new Error('محفظة السواق مش موجودة');
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'tip_debit', $3, $4, $5)`,
        [ride.rider_id, ride.id, -amountCents, riderAfter.wallet_balance_cents,
          `إكرامية سواق رحلة رقم ${ride.id}`], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, $2, 'tip_credit', $3, $4, $5)`,
        [ride.driver_id, ride.id, amountCents, driverAfter.wallet_balance_cents,
          `إكرامية من راكب رحلة رقم ${ride.id}`], client,
      );
      const updatedRide = await one(
        `UPDATE rides SET tip_cents = $1
         WHERE id = $2 AND COALESCE(tip_cents, 0) = 0 AND status = 'completed'
         RETURNING *`,
        [amountCents, ride.id], client,
      );
      if (!updatedRide) throw new Error('حالة الرحلة اتغيرت أثناء الإكرامية');
      return {
        ride: updatedRide, driverId: ride.driver_id,
        walletBalanceCents: Number(riderAfter.wallet_balance_cents),
      };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    await safeNotify(result.driverId, {
      type: 'tip_received',
      message: `وصلك إكرامية ${egp(amountCents)} جنيه في محفظتك عن رحلة رقم ${rideId}، شكرًا لشغلك`,
      rideId,
      dedupeKey: `ride:${rideId}:tip_received:user:${result.driverId}`,
      extra: { amount_cents: amountCents },
    });
    return res.json({
      ok: true,
      ride_id: rideId,
      tip_cents: amountCents,
      amount_cents: amountCents,
      amount: egp(amountCents),
      wallet_balance_cents: result.walletBalanceCents,
      wallet_balance: egp(result.walletBalanceCents),
      message: 'الإكرامية وصلت للسواق كاملة في محفظته الداخلية',
    });
  });

  // ---------- نقاط الولاء (الاستبدال نفسه عند طلب الرحلة عند المنسق) ----------
  router.get('/features/loyalty', requireAuth, async (req, res) => {
    const user = await userMoney(req.user.id);
    if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });
    const transactions = await many(
      'SELECT * FROM loyalty_transactions WHERE user_id = $1 ORDER BY id DESC LIMIT 50',
      [req.user.id],
    );
    const loyalty = loyaltyPayload(user.loyalty_points);
    return res.json({
      ...loyalty,
      loyalty_points: loyalty.points,
      loyalty,
      transactions,
    });
  });

  // ---------- الإحالة (مكافأة أول رحلة عند المنسق وقت الإكمال) ----------
  router.get('/features/referral', requireAuth, async (req, res) => {
    const user = await ensureReferralCode(req.user.id);
    if (!user) return res.status(404).json({ error: 'المستخدم مش موجود' });
    const referral = referralPayload(user, await referralStats(req.user.id));
    return res.json({
      ...referral,
      referral,
      message: `شارك كودك، ولما صاحبك يخلص أول رحلة توصلك مكافأة ${egp(REFERRAL_REWARD_PER_FRIEND_CENTS)} جنيه في محفظتك`,
    });
  });

  // ---------- طلبات السحب (حجز فوري، والتحويل نفسه يدوي) ----------
  router.post('/features/withdrawals', requireAuth, async (req, res) => {
    const amountCents = egpToCents(req.body?.amount);
    if (amountCents == null || amountCents < WITHDRAWAL_MIN_CENTS || amountCents > WITHDRAWAL_MAX_CENTS) {
      return res.status(400).json({ error: 'الحد الأدنى للسحب 20 جنيه' });
    }
    const walletPhone = normalizePhone(req.body?.wallet_phone);
    if (!PHONE_RE.test(walletPhone)) {
      return res.status(400).json({ error: 'رقم محفظة الموبايل لازم يكون مصري صحيح' });
    }
    const walletProvider = cleanText(req.body?.wallet_provider, 40);
    if (!walletProvider) return res.status(400).json({ error: 'اختار نوع محفظة الموبايل' });

    const result = await runTx(async (client) => {
      const user = await one(
        'SELECT id, wallet_balance_cents FROM users WHERE id = $1 FOR UPDATE',
        [req.user.id], client,
      );
      if (!user) return { status: 404, error: 'المستخدم مش موجود' };
      if (Number(user.wallet_balance_cents) < amountCents) {
        return { status: 402, error: 'رصيد محفظتك مش كفاية لمبلغ السحب' };
      }
      const deducted = await one(
        `UPDATE users SET wallet_balance_cents = wallet_balance_cents - $1
         WHERE id = $2 AND wallet_balance_cents >= $1
         RETURNING wallet_balance_cents`,
        [amountCents, req.user.id], client,
      );
      if (!deducted) throw new Error('رصيد المحفظة اتغير أثناء السحب');
      const withdrawal = await one(
        `INSERT INTO withdrawal_requests
           (user_id, amount_cents, wallet_phone, wallet_provider, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'pending', NOW(), NOW()) RETURNING *`,
        [req.user.id, amountCents, walletPhone, walletProvider], client,
      );
      await query(
        `INSERT INTO wallet_transactions
           (user_id, ride_id, type, amount_cents, balance_after_cents, description)
         VALUES ($1, NULL, 'withdrawal_hold', $2, $3, $4)`,
        [req.user.id, -amountCents, deducted.wallet_balance_cents,
          `حجز مبلغ سحب يدوي رقم ${withdrawal.id}`], client,
      );
      return { withdrawal, walletBalanceCents: Number(deducted.wallet_balance_cents) };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    return res.status(201).json({
      ok: true,
      withdrawal: publicWithdrawal(result.withdrawal),
      wallet_balance_cents: result.walletBalanceCents,
      wallet_balance: egp(result.walletBalanceCents),
      manual_transfer: true,
      message: `اتحجز مبلغ السحب من محفظتك الداخلية وطلبك قيد المراجعة. ${MANUAL_WITHDRAWAL_MESSAGE}`,
    });
  });

  router.get('/features/withdrawals', requireAuth, async (req, res) => {
    const withdrawals = await many(
      'SELECT * FROM withdrawal_requests WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
      [req.user.id, 50],
    );
    return res.json({
      withdrawals: withdrawals.map(publicWithdrawal),
      manual_transfer: true,
      message: MANUAL_WITHDRAWAL_MESSAGE,
    });
  });

  // ---------- إدارة السحب ----------
  router.get('/admin/withdrawals', requireAuth, requireAdminMw, async (req, res) => {
    const status = req.query.status === undefined ? null : req.query.status;
    if (status !== null && !['pending', 'paid', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'حالة طلبات السحب مش صحيحة' });
    }
    const withdrawals = await many(
      `SELECT w.*, u.full_name, u.phone AS user_phone, u.email AS user_email
       FROM withdrawal_requests w
       JOIN users u ON u.id = w.user_id
       WHERE ($1::text IS NULL OR w.status = $1)
       ORDER BY CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END, w.id DESC
       LIMIT 100`,
      [status],
    );
    return res.json({
      withdrawals: withdrawals.map(publicWithdrawal),
      manual_transfer: true,
      message: `حوّل المبلغ لمحفظة موبايل المستخدم بنفسك الأول، وبعدين علّم الطلب مدفوع. ${MANUAL_WITHDRAWAL_MESSAGE}`,
    });
  });

  router.patch('/admin/withdrawals/:id', requireAuth, requireAdminMw, async (req, res) => {
    const withdrawalId = validId(req.params.id);
    if (!withdrawalId) return res.status(404).json({ error: 'طلب السحب مش موجود' });
    const status = req.body?.status;
    if (!['paid', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'حالة طلب السحب لازم تكون paid أو rejected' });
    }
    const rawNote = req.body?.note ?? req.body?.admin_note;
    const note = rawNote === undefined || rawNote === '' ? null : cleanText(rawNote, 500);
    if (rawNote && !note) return res.status(400).json({ error: 'ملحوظة الإدارة مش صحيحة' });

    const result = await runTx(async (client) => {
      const withdrawal = await one(
        'SELECT * FROM withdrawal_requests WHERE id = $1 FOR UPDATE',
        [withdrawalId], client,
      );
      if (!withdrawal) return { status: 404, error: 'طلب السحب مش موجود' };
      if (withdrawal.status !== 'pending') {
        if (withdrawal.status === status) return { withdrawal, alreadyProcessed: true };
        return {
          status: 409,
          error: `طلب السحب اتعالج قبل كده بحالة ${withdrawal.status} ومش هيتغير`,
          withdrawal,
        };
      }

      const updated = await one(
        `UPDATE withdrawal_requests
         SET status = $1, admin_note = COALESCE($2, admin_note),
             processed_at = NOW(), updated_at = NOW()
         WHERE id = $3 AND status = 'pending' RETURNING *`,
        [status, note, withdrawal.id], client,
      );
      if (!updated) throw new Error('حالة طلب السحب اتغيرت أثناء المعالجة');

      let walletBalanceCents = null;
      if (status === 'rejected') {
        // الرفض يرجّع المحجوز مرة واحدة بس، لأن الانتقال من pending محمي بالقفل والشرط.
        const credited = await one(
          `UPDATE users SET wallet_balance_cents = wallet_balance_cents + $1
           WHERE id = $2 RETURNING wallet_balance_cents`,
          [Number(withdrawal.amount_cents), withdrawal.user_id], client,
        );
        if (!credited) throw new Error('محفظة المستخدم مش موجودة');
        walletBalanceCents = Number(credited.wallet_balance_cents);
        await query(
          `INSERT INTO wallet_transactions
             (user_id, ride_id, type, amount_cents, balance_after_cents, description)
           VALUES ($1, NULL, 'withdrawal_refund', $2, $3, $4)`,
          [withdrawal.user_id, Number(withdrawal.amount_cents), walletBalanceCents,
            `رجوع مبلغ سحب مرفوض رقم ${withdrawal.id} للمحفظة`], client,
        );
      }
      // paid: المبلغ اتخصم أصلًا وقت الحجز، فمفيش خصم إضافي هنا.
      return { withdrawal: updated, alreadyProcessed: false, walletBalanceCents };
    });

    if (result.error) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.withdrawal ? { withdrawal: publicWithdrawal(result.withdrawal) } : {}),
      });
    }
    if (!result.alreadyProcessed) {
      await safeNotify(result.withdrawal.user_id, {
        type: status === 'paid' ? 'withdrawal_paid' : 'withdrawal_rejected',
        message: status === 'paid'
          ? `طلب سحبك رقم ${result.withdrawal.id} اتحوّل يدويًا لمحفظة موبايلك`
          : `طلب سحبك رقم ${result.withdrawal.id} اترفض والمبلغ رجع لمحفظتك الداخلية`,
        dedupeKey: `withdrawal:${result.withdrawal.id}:${status}:user:${result.withdrawal.user_id}`,
        extra: { withdrawal_id: result.withdrawal.id, amount_cents: Number(result.withdrawal.amount_cents) },
      });
    }
    return res.json({
      ok: true,
      already_processed: result.alreadyProcessed,
      withdrawal: publicWithdrawal(result.withdrawal),
      ...(result.walletBalanceCents == null
        ? {}
        : { wallet_balance_cents: result.walletBalanceCents }),
      manual_transfer: true,
      message: status === 'paid'
        ? 'اتسجل الطلب مدفوع بعد التحويل اليدوي لمحفظة موبايل المستخدم، ومفيش خصم إضافي من المحفظة الداخلية.'
        : 'اترفض الطلب والمبلغ المحجوز رجع لمحفظة المستخدم الداخلية.',
    });
  });

  return router;
}

module.exports = { createMoneyRouter };
