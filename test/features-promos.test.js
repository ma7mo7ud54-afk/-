const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {
  createPromosRouter,
  createPromoHelpers,
  ensurePromosSchema,
  calculateCouponDiscountCents,
  dashboardPeriodBounds,
} = require('../src/features-promos');

// Fake DB بنفس أسلوب بقية المشروع: regex على SQL وحالة في الذاكرة.
// الـtx يعمل snapshot ويرجع بيه عند throw، محاكاةً لـrollback.
const FIXED_NOW = new Date('2026-12-30T12:00:00.000Z'); // 14:00 Africa/Cairo

function makeUser(overrides = {}) {
  return {
    id: 1,
    full_name: 'مستخدم',
    phone: '01012345678',
    email: 'user@example.com',
    role: 'rider',
    is_driver: false,
    is_active: true,
    wallet_balance_cents: 0,
    driver_verification_status: 'unverified',
    ...overrides,
  };
}

function makeRide(overrides = {}) {
  return {
    id: 101,
    rider_id: 1,
    driver_id: null,
    status: 'requested',
    price: 100,
    final_price: null,
    payment_method: 'cash',
    payment_status: 'pending',
    commission_cents: 0,
    driver_earning_cents: 0,
    loyalty_discount_cents: 0,
    coupon_id: null,
    coupon_code: null,
    coupon_discount_cents: 0,
    coupon_status: null,
    commission_offer_applied: false,
    commission_waived_cents: 0,
    created_at: '2026-12-30T10:00:00.000Z',
    completed_at: null,
    ...overrides,
  };
}

function makeCoupon(overrides = {}) {
  return {
    id: 1,
    code: 'SAVE20',
    title: null,
    description: null,
    discount_type: 'percent',
    discount_percent_bps: 2000,
    discount_amount_cents: null,
    max_discount_cents: null,
    min_fare_cents: 0,
    starts_at: null,
    ends_at: null,
    usage_limit_total: null,
    usage_limit_per_user: null,
    is_active: true,
    deleted_at: null,
    created_by: 3,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRedemption(overrides = {}) {
  return {
    id: 1,
    coupon_id: 1,
    user_id: 1,
    ride_id: 101,
    status: 'reserved',
    fare_cents: 10000,
    discount_cents: 1000,
    other_discount_cents: 0,
    coupon_code: 'SAVE20',
    discount_type: 'percent',
    discount_percent_bps: 2000,
    discount_amount_cents: null,
    max_discount_cents: null,
    min_fare_cents: 0,
    reserved_at: '2026-12-30T10:00:00.000Z',
    redeemed_at: null,
    released_at: null,
    release_reason: null,
    created_at: '2026-12-30T10:00:00.000Z',
    updated_at: '2026-12-30T10:00:00.000Z',
    ...overrides,
  };
}

async function startPromos(seed = {}) {
  const users = seed.users || [
    makeUser({ id: 1, full_name: 'راكب', email: 'rider@example.com' }),
    makeUser({ id: 2, full_name: 'راكب تاني', phone: '01112345678', email: 'rider2@example.com' }),
    makeUser({ id: 3, full_name: 'أدمن', phone: '01098765432', email: 'admin@example.com', role: 'admin' }),
    makeUser({
      id: 4, full_name: 'سواق', phone: '01512345678', email: 'driver@example.com',
      role: 'driver', is_driver: true, driver_verification_status: 'verified',
    }),
    makeUser({
      id: 5, full_name: 'سواق تاني', phone: '01212345678', email: 'driver2@example.com',
      role: 'driver', is_driver: true, driver_verification_status: 'pending',
    }),
  ];
  const rides = seed.rides || [];
  const coupons = seed.coupons || [];
  const redemptions = seed.redemptions || [];
  const settings = seed.settings || [{
    id: 1,
    new_driver_offer_enabled: false,
    new_driver_commission_free_rides: 0,
    updated_by: null,
    updated_at: '2026-12-01T00:00:00.000Z',
  }];
  const offerUses = seed.offerUses || [];
  const withdrawals = seed.withdrawals || [];
  const driverVerifications = seed.driverVerifications || [];
  const supportMessages = seed.supportMessages || [];
  const safetyAlerts = seed.safetyAlerts || [];
  const lostItems = seed.lostItems || [];
  const schemaCalls = [];
  let currentNow = new Date(FIXED_NOW);
  let seq = 1000;

  const state = {
    users, rides, coupons, redemptions, settings, offerUses,
    withdrawals, driverVerifications, supportMessages, safetyAlerts, lostItems,
  };
  const clone = (row) => (row ? { ...row } : null);
  const isoValue = (value) => (value instanceof Date ? value.toISOString() : value);
  const time = (value) => (value ? new Date(value).getTime() : null);
  const dup = () => {
    const err = new Error('duplicate');
    err.code = '23505';
    return err;
  };

  function couponCounts(couponId) {
    const rows = redemptions.filter((row) => row.coupon_id === couponId);
    return {
      reserved_count: rows.filter((row) => row.status === 'reserved').length,
      redeemed_count: rows.filter((row) => row.status === 'redeemed').length,
      released_count: rows.filter((row) => row.status === 'released').length,
      usage_count: rows.filter((row) => ['reserved', 'redeemed'].includes(row.status)).length,
    };
  }

  function offerAggregate() {
    const row = settings[0] || null;
    return {
      new_driver_offer_enabled: row?.new_driver_offer_enabled === true,
      new_driver_commission_free_rides: row?.new_driver_commission_free_rides || 0,
      updated_by: row?.updated_by ?? null,
      updated_at: row?.updated_at ?? null,
      consumed_rides: offerUses.length,
      drivers_used: new Set(offerUses.map((use) => use.driver_id)).size,
      waived_commission_cents: offerUses.reduce(
        (sum, use) => sum + Number(use.waived_commission_cents || 0), 0,
      ),
    };
  }

  function dashboardMoney(params) {
    const [todayStart, tomorrowStart, weekStart] = params.map((value) => time(value));
    const completed = rides.filter((ride) => ride.status === 'completed');
    const inPeriod = (ride, start) => {
      const completedAt = time(ride.completed_at);
      return completedAt !== null && completedAt >= start && completedAt < tomorrowStart;
    };
    const stats = (predicate) => {
      const rows = completed.filter(predicate);
      const sum = (fn) => rows.reduce((total, ride) => total + fn(ride), 0);
      return {
        completed_rides: rows.length,
        gross_fare_cents: sum((ride) => Number(ride.final_price ?? ride.price) * 100),
        commission_cents: sum((ride) => Number(ride.commission_cents || 0)),
        collected_commission_cents: sum((ride) => (
          ride.payment_method === 'wallet' && ride.payment_status === 'paid'
            ? Number(ride.commission_cents || 0) : 0
        )),
        cash_commission_due_cents: sum((ride) => (
          ride.payment_method === 'cash' && ride.payment_status === 'cash_due'
            ? Number(ride.commission_cents || 0) : 0
        )),
        driver_earnings_cents: sum((ride) => Number(ride.driver_earning_cents || 0)),
        loyalty_discount_cents: sum((ride) => Number(ride.loyalty_discount_cents || 0)),
        coupon_discount_cents: sum((ride) => {
          const redemption = redemptions.find((row) => row.ride_id === ride.id);
          return redemption?.status === 'redeemed'
            ? Number(redemption.discount_cents || 0) : 0;
        }),
        waived_commission_cents: sum((ride) => {
          const use = offerUses.find((row) => row.ride_id === ride.id);
          return Number(use?.waived_commission_cents || 0);
        }),
      };
    };
    const periods = {
      today: stats((ride) => inPeriod(ride, todayStart)),
      week: stats((ride) => inPeriod(ride, weekStart)),
      total: stats(() => true),
    };
    const out = {};
    for (const [prefix, values] of Object.entries(periods)) {
      for (const [key, value] of Object.entries(values)) out[`${prefix}_${key}`] = value;
    }
    return out;
  }

  async function one(sql, params = []) {
    // Dashboard aggregates first: their SQL mentions several tables.
    if (/AS today_completed_rides/.test(sql)) return dashboardMoney(params);
    if (/AS verified_drivers/.test(sql) && /FROM users/.test(sql)) {
      const drivers = users.filter((user) => user.role !== 'admin'
        && (user.role === 'driver' || user.is_driver));
      return {
        total: users.length,
        riders: users.filter((user) => user.role === 'rider').length,
        admins: users.filter((user) => user.role === 'admin').length,
        disabled: users.filter((user) => user.is_active === false).length,
        driver_enabled: users.filter((user) => user.is_driver).length,
        drivers: drivers.length,
        verified_drivers: drivers.filter(
          (user) => user.driver_verification_status === 'verified',
        ).length,
        drivers_pending_verification_status: drivers.filter(
          (user) => user.driver_verification_status === 'pending',
        ).length,
        unverified_drivers: drivers.filter(
          (user) => user.driver_verification_status === 'unverified',
        ).length,
        rejected_drivers: drivers.filter(
          (user) => user.driver_verification_status === 'rejected',
        ).length,
        wallet_balance_cents: users.reduce(
          (sum, user) => sum + Number(user.wallet_balance_cents || 0), 0,
        ),
      };
    }
    if (/AS pending_withdrawals/.test(sql)) {
      const pending = withdrawals.filter((row) => row.status === 'pending');
      return {
        pending_withdrawals: pending.length,
        pending_withdrawal_amount_cents: pending.reduce(
          (sum, row) => sum + Number(row.amount_cents || 0), 0,
        ),
        pending_driver_reviews: driverVerifications.filter(
          (row) => row.status === 'pending',
        ).length,
        open_support: supportMessages.filter((row) => row.status === 'open').length,
        in_progress_support: supportMessages.filter(
          (row) => row.status === 'in_progress',
        ).length,
        open_safety_alerts: safetyAlerts.filter((row) => row.status === 'open').length,
        acknowledged_safety_alerts: safetyAlerts.filter(
          (row) => row.status === 'acknowledged',
        ).length,
        open_lost_items: lostItems.filter((row) => row.status === 'open').length,
        found_lost_items: lostItems.filter((row) => row.status === 'found').length,
      };
    }
    if (/AS active_now/.test(sql)) {
      const nowMs = time(params[0]);
      const enriched = coupons.map((coupon) => ({
        coupon,
        counts: couponCounts(coupon.id),
        redeemedDiscount: redemptions
          .filter((row) => row.coupon_id === coupon.id && row.status === 'redeemed')
          .reduce((sum, row) => sum + Number(row.discount_cents || 0), 0),
      }));
      const timeValid = ({ coupon }) => !coupon.deleted_at && coupon.is_active
        && (!coupon.starts_at || time(coupon.starts_at) <= nowMs)
        && (!coupon.ends_at || time(coupon.ends_at) > nowMs);
      return {
        total: coupons.length,
        deleted: coupons.filter((coupon) => coupon.deleted_at).length,
        active_flag_count: coupons.filter(
          (coupon) => !coupon.deleted_at && coupon.is_active,
        ).length,
        active_now: enriched.filter(({ coupon, counts }) => timeValid({ coupon })
          && (coupon.usage_limit_total == null
            || counts.usage_count < coupon.usage_limit_total)).length,
        exhausted_count: enriched.filter(({ coupon, counts }) => timeValid({ coupon })
          && coupon.usage_limit_total != null
          && counts.usage_count >= coupon.usage_limit_total).length,
        reserved_usages: enriched.reduce((sum, row) => sum + row.counts.reserved_count, 0),
        redeemed_usages: enriched.reduce((sum, row) => sum + row.counts.redeemed_count, 0),
        released_usages: enriched.reduce((sum, row) => sum + row.counts.released_count, 0),
        usage_count: enriched.reduce((sum, row) => sum + row.counts.usage_count, 0),
        redeemed_discount_cents: enriched.reduce(
          (sum, row) => sum + row.redeemedDiscount, 0,
        ),
      };
    }
    if (/FROM promo_settings s/.test(sql)) return offerAggregate();

    if (/FROM promo_coupons c/.test(sql) && /WHERE c\.id = \$1/.test(sql)) {
      const coupon = coupons.find((row) => row.id === params[0]);
      return coupon ? { ...coupon, ...couponCounts(coupon.id) } : null;
    }
    if (/INSERT INTO promo_coupons/.test(sql)) {
      if (coupons.some((coupon) => coupon.code === params[0])) throw dup();
      const coupon = makeCoupon({
        id: ++seq,
        code: params[0],
        title: params[1],
        description: params[2],
        discount_type: params[3],
        discount_percent_bps: params[4],
        discount_amount_cents: params[5],
        max_discount_cents: params[6],
        min_fare_cents: params[7],
        starts_at: isoValue(params[8]),
        ends_at: isoValue(params[9]),
        usage_limit_total: params[10],
        usage_limit_per_user: params[11],
        is_active: params[12],
        created_by: params[13],
        created_at: isoValue(params[14]),
        updated_at: isoValue(params[14]),
      });
      coupons.push(coupon);
      return clone(coupon);
    }
    if (/UPDATE promo_coupons/.test(sql) && /SET code = \$1/.test(sql)) {
      const coupon = coupons.find((row) => row.id === params[15]);
      if (!coupon) return null;
      if (coupons.some((row) => row.id !== coupon.id && row.code === params[0])) throw dup();
      Object.assign(coupon, {
        code: params[0], title: params[1], description: params[2],
        discount_type: params[3], discount_percent_bps: params[4],
        discount_amount_cents: params[5], max_discount_cents: params[6],
        min_fare_cents: params[7], starts_at: isoValue(params[8]),
        ends_at: isoValue(params[9]), usage_limit_total: params[10],
        usage_limit_per_user: params[11], is_active: params[12],
        updated_at: isoValue(params[14]),
      });
      return clone(coupon);
    }
    if (/UPDATE promo_coupons/.test(sql) && /SET is_active = FALSE/.test(sql)) {
      const coupon = coupons.find((row) => row.id === params[1]);
      if (!coupon) return null;
      coupon.is_active = false;
      coupon.deleted_at = isoValue(params[0]);
      coupon.updated_at = isoValue(params[0]);
      return clone(coupon);
    }
    if (/UPDATE promo_coupons/.test(sql) && /SET is_active = \$1/.test(sql)) {
      const coupon = coupons.find((row) => row.id === params[2]);
      if (!coupon) return null;
      coupon.is_active = params[0];
      coupon.updated_at = isoValue(params[1]);
      return clone(coupon);
    }
    if (/FROM promo_coupons WHERE code = \$1/.test(sql)) {
      return clone(coupons.find((coupon) => coupon.code === params[0]) || null);
    }
    if (/FROM promo_coupons WHERE id = \$1/.test(sql)) {
      return clone(coupons.find((coupon) => coupon.id === params[0]) || null);
    }
    if (/FROM promo_coupon_redemptions/.test(sql)
      && /WHERE coupon_id = \$1/.test(sql)
      && /AS user_usage_count/.test(sql)) {
      const counts = couponCounts(params[0]);
      return {
        ...counts,
        user_usage_count: redemptions.filter((row) => row.coupon_id === params[0]
          && row.user_id === params[1]
          && ['reserved', 'redeemed'].includes(row.status)).length,
      };
    }

    if (/FROM rides WHERE id = \$1 FOR UPDATE/.test(sql)) {
      return clone(rides.find((ride) => ride.id === params[0]) || null);
    }
    if (/FROM promo_coupon_redemptions WHERE ride_id = \$1/.test(sql)) {
      return clone(redemptions.find((row) => row.ride_id === params[0]) || null);
    }
    if (/INSERT INTO promo_coupon_redemptions/.test(sql)) {
      if (redemptions.some((row) => row.ride_id === params[2])) throw dup();
      const redemption = makeRedemption({
        id: ++seq,
        coupon_id: params[0],
        user_id: params[1],
        ride_id: params[2],
        status: params[3],
        fare_cents: params[4],
        discount_cents: params[5],
        other_discount_cents: params[6],
        coupon_code: params[7],
        discount_type: params[8],
        discount_percent_bps: params[9],
        discount_amount_cents: params[10],
        max_discount_cents: params[11],
        min_fare_cents: params[12],
        reserved_at: isoValue(params[13]),
        created_at: isoValue(params[13]),
        updated_at: isoValue(params[13]),
      });
      redemptions.push(redemption);
      return clone(redemption);
    }
    if (/UPDATE promo_coupon_redemptions/.test(sql) && /status = 'redeemed'/.test(sql)) {
      const row = redemptions.find((item) => item.id === params[4] && item.status === 'reserved');
      if (!row) return null;
      Object.assign(row, {
        status: 'redeemed', fare_cents: params[0], discount_cents: params[1],
        other_discount_cents: params[2], redeemed_at: isoValue(params[3]),
        updated_at: currentNow.toISOString(),
      });
      return clone(row);
    }
    if (/UPDATE promo_coupon_redemptions/.test(sql) && /status = 'released'/.test(sql)) {
      const row = redemptions.find((item) => item.id === params[2] && item.status === 'reserved');
      if (!row) return null;
      Object.assign(row, {
        status: 'released', released_at: isoValue(params[0]),
        release_reason: params[1], updated_at: currentNow.toISOString(),
      });
      return clone(row);
    }
    if (/UPDATE promo_coupon_redemptions/.test(sql) && /SET fare_cents = \$1/.test(sql)) {
      const row = redemptions.find((item) => item.id === params[3] && item.status === 'reserved');
      if (!row) return null;
      Object.assign(row, {
        fare_cents: params[0], discount_cents: params[1],
        other_discount_cents: params[2], updated_at: currentNow.toISOString(),
      });
      return clone(row);
    }
    if (/UPDATE rides/.test(sql) && /SET coupon_id = \$1/.test(sql)) {
      const ride = rides.find((item) => item.id === params[4]);
      if (!ride) return null;
      Object.assign(ride, {
        coupon_id: params[0], coupon_code: params[1],
        coupon_discount_cents: params[2], coupon_status: params[3],
      });
      return { id: ride.id };
    }

    if (/INSERT INTO promo_settings/.test(sql)) {
      const row = {
        id: 1,
        new_driver_offer_enabled: params[0],
        new_driver_commission_free_rides: params[1],
        updated_by: params[2],
        updated_at: isoValue(params[3]),
      };
      if (settings[0]) Object.assign(settings[0], row);
      else settings.push(row);
      return clone(settings[0]);
    }
    if (/FROM promo_settings WHERE id = 1/.test(sql)) {
      return clone(settings[0] || null);
    }
    if (/FROM driver_commission_offer_uses WHERE ride_id = \$1/.test(sql)) {
      return clone(offerUses.find((use) => use.ride_id === params[0]) || null);
    }
    if (/INSERT INTO driver_commission_offer_uses/.test(sql)) {
      if (offerUses.some((use) => use.ride_id === params[1]
        || (use.driver_id === params[0] && use.ride_sequence === params[2]))) throw dup();
      const use = {
        id: ++seq,
        driver_id: params[0],
        ride_id: params[1],
        ride_sequence: params[2],
        base_commission_percent: params[3],
        gross_cents: params[4],
        waived_commission_cents: params[5],
        created_at: isoValue(params[6]),
      };
      offerUses.push(use);
      return clone(use);
    }
    if (/UPDATE rides/.test(sql) && /commission_offer_applied = TRUE/.test(sql)) {
      const ride = rides.find((item) => item.id === params[1]);
      if (!ride) return null;
      ride.commission_offer_applied = true;
      ride.commission_waived_cents = params[0];
      return { id: ride.id };
    }
    if (/SELECT id, role, is_driver, driver_verification_status FROM users/.test(sql)) {
      const user = users.find((item) => item.id === params[0]);
      return user ? {
        id: user.id, role: user.role, is_driver: user.is_driver,
        driver_verification_status: user.driver_verification_status,
      } : null;
    }
    if (/SELECT id, role, is_driver FROM users WHERE id = \$1 FOR UPDATE/.test(sql)) {
      const user = users.find((item) => item.id === params[0]);
      return user ? { id: user.id, role: user.role, is_driver: user.is_driver } : null;
    }
    if (/COUNT\(\*\)::int AS count FROM rides/.test(sql) && /id <> \$2/.test(sql)) {
      return {
        count: rides.filter((ride) => ride.driver_id === params[0]
          && ride.status === 'completed' && ride.id !== params[1]).length,
      };
    }
    if (/COUNT\(\*\)::int AS count FROM rides/.test(sql)) {
      return {
        count: rides.filter((ride) => ride.driver_id === params[0]
          && ride.status === 'completed').length,
      };
    }
    if (/FROM driver_commission_offer_uses WHERE driver_id = \$1/.test(sql)) {
      const rows = offerUses.filter((use) => use.driver_id === params[0]);
      return {
        count: rows.length,
        waived_commission_cents: rows.reduce(
          (sum, use) => sum + Number(use.waived_commission_cents || 0), 0,
        ),
      };
    }
    throw new Error(`Unexpected one() SQL: ${sql}`);
  }

  async function many(sql, params = []) {
    if (/FROM promo_coupons c/.test(sql) && /LIMIT \$4/.test(sql)) {
      const [includeDeleted, active, q, limit] = params;
      return coupons
        .filter((coupon) => includeDeleted || !coupon.deleted_at)
        .filter((coupon) => active === null || coupon.is_active === active)
        .filter((coupon) => !q
          || coupon.code.toLowerCase().includes(q.toLowerCase())
          || String(coupon.title || '').toLowerCase().includes(q.toLowerCase()))
        .sort((a, b) => b.id - a.id)
        .slice(0, limit)
        .map((coupon) => ({ ...coupon, ...couponCounts(coupon.id) }));
    }
    if (/AS today_count/.test(sql) && /FROM rides/.test(sql)) {
      const [todayStart, tomorrowStart] = params.map((value) => time(value));
      const statuses = [...new Set(rides.map((ride) => ride.status))].sort();
      return statuses.map((status) => ({
        status,
        total_count: rides.filter((ride) => ride.status === status).length,
        today_count: rides.filter((ride) => ride.status === status
          && time(ride.created_at) >= todayStart
          && time(ride.created_at) < tomorrowStart).length,
      }));
    }
    throw new Error(`Unexpected many() SQL: ${sql}`);
  }

  async function query(sql) {
    if (/CREATE TABLE IF NOT EXISTS promo_coupons/.test(sql)) {
      schemaCalls.push(sql);
      return { rows: [] };
    }
    throw new Error(`Unexpected query() SQL: ${sql}`);
  }

  async function tx(fn) {
    const snapshot = structuredClone(state);
    try {
      return await fn({ fakeClient: true });
    } catch (err) {
      for (const key of Object.keys(state)) {
        state[key].length = 0;
        state[key].push(...snapshot[key]);
      }
      throw err;
    }
  }

  const requireAuth = (req, res, next) => {
    const user = users.find((item) => item.id === Number(req.headers['x-user-id'] || 1));
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = { id: user.id, role: user.role };
    req.dbUser = user;
    return next();
  };
  const requireAdmin = (req, res, next) => (
    req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admin only' })
  );

  const deps = {
    query, one, many, tx, requireAuth, requireAdmin,
    commissionPercent: 15,
    now: () => currentNow,
    timeZone: 'Africa/Cairo',
  };
  const helpers = createPromoHelpers(deps);
  const app = express();
  app.use(express.json());
  app.use('/api', createPromosRouter(deps));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, { user = 1, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-user-id': String(user) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }

  return {
    ...state,
    state,
    schemaCalls,
    helpers,
    tx,
    query,
    one,
    many,
    call,
    setNow(value) { currentNow = new Date(value); },
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    }),
  };
}

test('schema is idempotent, Cairo periods are explicit, discount math caps fare', async (t) => {
  const ctx = await startPromos();
  t.after(ctx.close);

  assert.equal(await ensurePromosSchema({ query: ctx.query }), true);
  assert.equal(await ensurePromosSchema({ query: ctx.query }), true);
  assert.equal(ctx.schemaCalls.length, 2);
  const sql = ctx.schemaCalls[0];
  for (const fragment of [
    'CREATE TABLE IF NOT EXISTS promo_coupons',
    'CREATE TABLE IF NOT EXISTS promo_coupon_redemptions',
    'CREATE TABLE IF NOT EXISTS promo_settings',
    'CREATE TABLE IF NOT EXISTS driver_commission_offer_uses',
    'ALTER TABLE rides ADD COLUMN IF NOT EXISTS coupon_discount_cents',
    'ALTER TABLE rides ADD COLUMN IF NOT EXISTS commission_waived_cents',
    'ON CONFLICT (id) DO NOTHING',
    'CREATE INDEX IF NOT EXISTS idx_promo_redemptions_coupon_status',
  ]) assert.ok(sql.includes(fragment), fragment);

  const bounds = dashboardPeriodBounds(FIXED_NOW, 'Africa/Cairo');
  assert.equal(bounds.todayStart.toISOString(), '2026-12-29T22:00:00.000Z');
  assert.equal(bounds.tomorrowStart.toISOString(), '2026-12-30T22:00:00.000Z');
  assert.equal(bounds.weekStart.toISOString(), '2026-12-23T22:00:00.000Z');

  assert.equal(calculateCouponDiscountCents({
    discount_type: 'percent', discount_percent_bps: 2000, max_discount_cents: 1500,
  }, 10000), 1500);
  assert.equal(calculateCouponDiscountCents({
    discount_type: 'fixed', discount_amount_cents: 5000, max_discount_cents: null,
  }, 3000), 3000);
  assert.equal(calculateCouponDiscountCents({
    discount_type: 'percent', discount_percent_bps: 10000, max_discount_cents: null,
  }, 10000, 2500), 7500);
});

test('admin coupon CRUD, validation, deactivate and safe soft delete', async (t) => {
  const ctx = await startPromos();
  t.after(ctx.close);

  let r = await ctx.call('GET', '/api/admin/coupons', { user: 1 });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/admin/coupons', {
    user: 1,
    body: { code: 'NOPE20', discount_type: 'percent', discount_percent: 20 },
  });
  assert.equal(r.status, 403);

  r = await ctx.call('POST', '/api/admin/coupons', {
    user: 3,
    body: {
      code: ' save20 ',
      title: 'خصم 20%',
      discount_type: 'percent',
      discount_percent: 20,
      max_discount: 15,
      min_fare: 50,
      starts_at: '2026-12-01',
      ends_at: '2026-12-31',
      usage_limit_total: 100,
      usage_limit_per_user: 2,
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.coupon.code, 'SAVE20');
  assert.equal(r.data.coupon.discount_percent, 20);
  assert.equal(r.data.coupon.max_discount_cents, 1500);
  assert.equal(r.data.coupon.min_fare_cents, 5000);
  // تاريخ نهاية فقط شامل لليوم كله بتوقيت القاهرة، ويُخزن exclusive.
  assert.equal(r.data.coupon.ends_at, '2026-12-31T22:00:00.000Z');
  const saveId = r.data.coupon.id;

  r = await ctx.call('POST', '/api/admin/coupons', {
    user: 3,
    body: { code: 'save20', discount_type: 'fixed', discount_amount: 10 },
  });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'coupon_code_exists');

  for (const body of [
    { code: 'BAD!', discount_type: 'percent', discount_percent: 20 },
    { code: 'TOOMUCH', discount_type: 'percent', discount_percent: 101 },
    { code: 'NOFIXED', discount_type: 'fixed' },
    {
      code: 'BADDATE', discount_type: 'fixed', discount_amount: 10,
      starts_at: '2027-01-02', ends_at: '2027-01-01',
    },
    {
      code: 'BADLIMIT', discount_type: 'fixed', discount_amount: 10,
      usage_limit_total: 0,
    },
  ]) {
    r = await ctx.call('POST', '/api/admin/coupons', { user: 3, body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }

  r = await ctx.call('POST', '/api/admin/coupons', {
    user: 3,
    body: { code: 'FIXED10', discount_type: 'fixed', discount_amount_cents: 1000 },
  });
  assert.equal(r.status, 201);
  const fixedId = r.data.coupon.id;

  r = await ctx.call('GET', '/api/admin/coupons?q=save&active=1', { user: 3 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.coupons.map((coupon) => coupon.code), ['SAVE20']);

  r = await ctx.call('PATCH', `/api/admin/coupons/${saveId}`, {
    user: 3,
    body: { title: 'عرض نهاية السنة', max_discount_cents: 2000, usage_limit_total: 50 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.coupon.title, 'عرض نهاية السنة');
  assert.equal(r.data.coupon.max_discount_cents, 2000);
  assert.equal(r.data.coupon.usage_limit_total, 50);

  r = await ctx.call('PATCH', `/api/admin/coupons/${fixedId}`, {
    user: 3,
    body: { code: 'FIXED15', discount_amount: 15 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.coupon.code, 'FIXED15');
  assert.equal(r.data.coupon.discount_amount_cents, 1500);

  r = await ctx.call('POST', `/api/admin/coupons/${saveId}/deactivate`, { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.coupon.is_active, false);
  r = await ctx.call('POST', '/api/features/coupons/validate', {
    user: 1, body: { code: 'SAVE20', fare: 100 },
  });
  assert.equal(r.status, 422);
  assert.equal(r.data.code, 'coupon_inactive');

  r = await ctx.call('POST', `/api/admin/coupons/${saveId}/activate`, { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.coupon.is_active, true);

  r = await ctx.call('DELETE', `/api/admin/coupons/${saveId}`, { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.soft_delete, true);
  assert.equal(r.data.already_deleted, false);
  assert.ok(r.data.coupon.deleted_at);
  r = await ctx.call('GET', '/api/admin/coupons', { user: 3 });
  assert.equal(r.data.coupons.some((coupon) => coupon.code === 'SAVE20'), false);
  r = await ctx.call('GET', '/api/admin/coupons?include_deleted=1', { user: 3 });
  assert.equal(r.data.coupons.some((coupon) => coupon.code === 'SAVE20'), true);
  r = await ctx.call('DELETE', `/api/admin/coupons/${saveId}`, { user: 3 });
  assert.equal(r.data.already_deleted, true);
  r = await ctx.call('POST', `/api/admin/coupons/${saveId}/activate`, { user: 3 });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/admin/coupons', {
    user: 3,
    body: { code: 'SAVE20', discount_type: 'percent', discount_percent: 10 },
  });
  assert.equal(r.status, 409); // الكود المحذوف لا يُعاد استخدامه
});

test('coupon preview: percent/fixed caps, expiry, min fare and limits without consuming', async (t) => {
  const coupons = [
    makeCoupon({
      id: 1, code: 'PERCENT20', discount_percent_bps: 2000,
      max_discount_cents: 1500, min_fare_cents: 5000,
    }),
    makeCoupon({
      id: 2, code: 'FIXED50', discount_type: 'fixed',
      discount_percent_bps: null, discount_amount_cents: 5000,
    }),
    makeCoupon({ id: 3, code: 'EXPIRED', ends_at: '2026-12-29T00:00:00.000Z' }),
    makeCoupon({ id: 4, code: 'FUTURE', starts_at: '2027-01-01T00:00:00.000Z' }),
    makeCoupon({ id: 5, code: 'INACTIVE', is_active: false }),
    makeCoupon({
      id: 6, code: 'LIMITED', usage_limit_total: 1, usage_limit_per_user: 1,
    }),
    makeCoupon({
      id: 7, code: 'PERUSER', usage_limit_total: 10, usage_limit_per_user: 1,
    }),
  ];
  const redemptions = [
    makeRedemption({
      id: 1, coupon_id: 6, coupon_code: 'LIMITED', user_id: 2,
      ride_id: 900, status: 'redeemed', redeemed_at: '2026-12-29T10:00:00.000Z',
    }),
    makeRedemption({
      id: 2, coupon_id: 7, coupon_code: 'PERUSER', user_id: 1, ride_id: 901,
    }),
  ];
  const ctx = await startPromos({ coupons, redemptions });
  t.after(ctx.close);
  const before = ctx.redemptions.length;

  let r = await ctx.call('POST', '/api/features/coupons/preview', {
    user: 1, body: { code: 'percent20', fare_cents: 10000 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.valid, true);
  assert.equal(r.data.consumed, false);
  assert.equal(r.data.discount_cents, 1500); // 20% = 2000، والسقف 1500
  assert.equal(r.data.payable_cents, 8500);

  r = await ctx.call('POST', '/api/features/coupons/validate', {
    user: 1, body: { code: 'PERCENT20', fare: 40 },
  });
  assert.equal(r.status, 422);
  assert.equal(r.data.code, 'coupon_min_fare');

  r = await ctx.call('POST', '/api/features/coupons/validate', {
    user: 1, body: { code: 'FIXED50', fare_cents: 3000 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.discount_cents, 3000); // لا يتجاوز الأجرة
  assert.equal(r.data.payable_cents, 0);

  for (const [code, expectedCode, status] of [
    ['EXPIRED', 'coupon_expired', 422],
    ['FUTURE', 'coupon_not_started', 422],
    ['INACTIVE', 'coupon_inactive', 422],
    ['MISSING', 'coupon_not_found', 404],
    ['bad!', 'invalid_coupon_code', 400],
  ]) {
    r = await ctx.call('POST', '/api/features/coupons/validate', {
      user: 1, body: { code, fare: 100 },
    });
    assert.equal(r.status, status, code);
    assert.equal(r.data.code, expectedCode, code);
    assert.equal(r.data.valid, false);
    assert.equal(r.data.consumed, false);
  }

  r = await ctx.call('POST', '/api/features/coupons/validate', {
    user: 1, body: { code: 'LIMITED', fare: 100 },
  });
  assert.equal(r.status, 422);
  assert.equal(r.data.code, 'coupon_usage_limit_reached');

  r = await ctx.call('POST', '/api/features/coupons/validate', {
    user: 1, body: { code: 'PERUSER', fare: 100 },
  });
  assert.equal(r.status, 422);
  assert.equal(r.data.code, 'coupon_user_limit_reached');
  r = await ctx.call('POST', '/api/features/coupons/validate', {
    user: 2, body: { code: 'PERUSER', fare: 100 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.remaining_for_user, 1);

  assert.equal(ctx.redemptions.length, before);
});

test('reserve/redeem/release are idempotent, enforce limits and snapshot terms', async (t) => {
  const rides = [
    makeRide({ id: 101, rider_id: 1, price: 100, loyalty_discount_cents: 1000 }),
    makeRide({ id: 102, rider_id: 1, price: 100 }),
    makeRide({ id: 103, rider_id: 2, price: 100 }),
    makeRide({ id: 104, rider_id: 1, price: 100 }),
    makeRide({ id: 105, rider_id: 2, price: 100 }),
    makeRide({ id: 106, rider_id: 1, price: 100 }),
    makeRide({ id: 107, rider_id: 1, price: 100 }),
  ];
  const coupons = [
    makeCoupon({
      id: 1, code: 'ONEONLY', discount_percent_bps: 2000,
      max_discount_cents: 1500, min_fare_cents: 5000,
      usage_limit_total: 1, usage_limit_per_user: 1,
    }),
    makeCoupon({
      id: 2, code: 'PERSONAL', discount_type: 'fixed',
      discount_percent_bps: null, discount_amount_cents: 1000,
      usage_limit_total: 10, usage_limit_per_user: 1,
    }),
    makeCoupon({ id: 3, code: 'EXPIRED', ends_at: '2026-12-29T00:00:00.000Z' }),
  ];
  const ctx = await startPromos({ rides, coupons });
  t.after(ctx.close);

  const reserved = await ctx.tx((client) => ctx.helpers.reserveCoupon({
    client, userId: 1, rideId: 101, code: 'ONEONLY', fareCents: 10000,
  }));
  assert.equal(reserved.discount_cents, 1500);
  assert.equal(reserved.other_discount_cents, 1000); // خصم النقاط من الرحلة
  assert.equal(reserved.payable_cents, 7500);
  assert.equal(ctx.rides.find((ride) => ride.id === 101).coupon_status, 'reserved');
  assert.equal(ctx.rides.find((ride) => ride.id === 101).coupon_discount_cents, 1500);

  const duplicate = await ctx.tx((client) => ctx.helpers.reserveCoupon({
    client, userId: 1, rideId: 101, code: 'ONEONLY', fareCents: 10000,
  }));
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.redemption.id, reserved.redemption.id);
  assert.equal(ctx.redemptions.length, 1);

  await assert.rejects(
    ctx.tx((client) => ctx.helpers.reserveCoupon({
      client, userId: 1, rideId: 101, code: 'PERSONAL', fareCents: 10000,
    })),
    (err) => err.status === 409 && err.code === 'coupon_already_applied',
  );
  await assert.rejects(
    ctx.tx((client) => ctx.helpers.reserveCoupon({
      client, userId: 2, rideId: 103, code: 'ONEONLY', fareCents: 10000,
    })),
    (err) => err.status === 422 && err.code === 'coupon_usage_limit_reached',
  );

  const ride101 = ctx.rides.find((ride) => ride.id === 101);
  ride101.status = 'started';
  ride101.final_price = 80;
  const redeemed = await ctx.tx((client) => ctx.helpers.redeemCouponForRide({
    client, rideId: 101, finalFareCents: 8000,
  }));
  assert.equal(redeemed.discount_cents, 1500); // 20% من 8000=1600، والسقف 1500
  assert.equal(redeemed.payable_cents, 5500); // 8000 - نقاط1000 - كوبون1500
  const redeemedAgain = await ctx.tx((client) => ctx.helpers.redeemCouponForRide({
    client, rideId: 101, finalFareCents: 8000,
  }));
  assert.equal(redeemedAgain.idempotent, true);
  assert.equal(ctx.redemptions.filter((row) => row.ride_id === 101).length, 1);
  await assert.rejects(
    ctx.tx((client) => ctx.helpers.releaseCouponForRide({
      client, rideId: 101, reason: 'cancelled',
    })),
    (err) => err.status === 409 && err.code === 'coupon_already_redeemed',
  );

  await ctx.tx((client) => ctx.helpers.reserveCoupon({
    client, userId: 1, rideId: 102, code: 'PERSONAL', fareCents: 10000,
  }));
  await assert.rejects(
    ctx.tx((client) => ctx.helpers.reserveCoupon({
      client, userId: 1, rideId: 104, code: 'PERSONAL', fareCents: 10000,
    })),
    (err) => err.status === 422 && err.code === 'coupon_user_limit_reached',
  );

  const released = await ctx.tx((client) => ctx.helpers.releaseCouponForRide({
    client, rideId: 102, reason: 'ride_cancelled',
  }));
  assert.equal(released.released, true);
  assert.equal(ctx.rides.find((ride) => ride.id === 102).coupon_discount_cents, 0);
  const releasedAgain = await ctx.tx((client) => ctx.helpers.releaseCouponForRide({
    client, rideId: 102, reason: 'ride_cancelled',
  }));
  assert.equal(releasedAgain.idempotent, true);

  // بعد التحرير يرجع الحد متاحًا لنفس المستخدم على رحلة جديدة.
  await ctx.tx((client) => ctx.helpers.reserveCoupon({
    client, userId: 1, rideId: 104, code: 'PERSONAL', fareCents: 10000,
  }));
  await ctx.tx((client) => ctx.helpers.releaseCouponForRide({
    client, rideId: 104, reason: 'ride_cancelled',
  }));
  const personal = await ctx.tx((client) => ctx.helpers.reserveCoupon({
    client, userId: 2, rideId: 105, code: 'PERSONAL', fareCents: 10000,
  }));
  assert.equal(personal.discount_cents, 1000);

  // تعديل شروط الكوبون بعد الحجز لا يغيّر الحجز القائم.
  let r = await ctx.call('PATCH', '/api/admin/coupons/2', {
    user: 3, body: { discount_amount_cents: 2000 },
  });
  assert.equal(r.status, 200);
  const ride105 = ctx.rides.find((ride) => ride.id === 105);
  ride105.status = 'accepted';
  ride105.final_price = 100;
  const personalRedeemed = await ctx.tx((client) => ctx.helpers.redeemCouponForRide({
    client, rideId: 105, finalFareCents: 10000,
  }));
  assert.equal(personalRedeemed.discount_cents, 1000);

  await assert.rejects(
    ctx.tx((client) => ctx.helpers.reserveCoupon({
      client, userId: 1, rideId: 106, code: 'EXPIRED', fareCents: 10000,
    })),
    (err) => err.status === 422 && err.code === 'coupon_expired',
  );
  assert.equal(ctx.redemptions.some((row) => row.ride_id === 106), false);

  await ctx.tx((client) => ctx.helpers.reserveCoupon({
    client, userId: 1, rideId: 107, code: 'PERSONAL', fareCents: 10000,
  }));
  ctx.rides.find((ride) => ride.id === 107).status = 'cancelled';
  await assert.rejects(
    ctx.tx((client) => ctx.helpers.redeemCouponForRide({
      client, rideId: 107, finalFareCents: 10000,
    })),
    (err) => err.status === 409 && err.code === 'coupon_redeem_ride_status',
  );
  const cancelledRelease = await ctx.tx((client) => ctx.helpers.releaseCouponForRide({
    client, rideId: 107, reason: 'ride_cancelled',
  }));
  assert.equal(cancelledRelease.released, true);

  ctx.rides.find((ride) => ride.id === 106).status = 'cancelled';
  await assert.rejects(
    ctx.tx((client) => ctx.helpers.reserveCoupon({
      client, userId: 1, rideId: 106, code: 'PERSONAL', fareCents: 10000,
    })),
    (err) => err.status === 409 && err.code === 'coupon_reserve_ride_status',
  );
});

test('new-driver offer consumes once at completion, not on cancellation', async (t) => {
  const rides = [
    makeRide({
      id: 201, driver_id: 4, status: 'completed', price: 50, final_price: 50,
      completed_at: '2026-12-29T10:00:00.000Z',
    }),
    makeRide({ id: 202, driver_id: 4, status: 'accepted', price: 100, final_price: 100 }),
    makeRide({ id: 203, driver_id: 4, status: 'accepted', price: 100, final_price: 100 }),
    makeRide({ id: 204, driver_id: 5, status: 'accepted', price: 100, final_price: 100 }),
    makeRide({ id: 205, driver_id: 4, status: 'cancelled', price: 100, final_price: 100 }),
    makeRide({
      id: 206, driver_id: 5, status: 'completed', price: 50, final_price: 50,
      completed_at: '2026-12-28T10:00:00.000Z',
    }),
    makeRide({
      id: 207, driver_id: 5, status: 'completed', price: 50, final_price: 50,
      completed_at: '2026-12-29T10:00:00.000Z',
    }),
    makeRide({ id: 208, driver_id: 4, status: 'accepted', price: 100, final_price: 100 }),
  ];
  const ctx = await startPromos({ rides });
  t.after(ctx.close);

  let r = await ctx.call('PATCH', '/api/admin/driver-offer', {
    user: 4, body: { free_commission_rides: 2 },
  });
  assert.equal(r.status, 403);
  r = await ctx.call('PATCH', '/api/admin/driver-offer', {
    user: 3, body: { free_commission_rides: -1 },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('PATCH', '/api/admin/driver-offer', {
    user: 3, body: { enabled: true, free_commission_rides: 0 },
  });
  assert.equal(r.status, 400);

  r = await ctx.call('PATCH', '/api/admin/driver-offer', {
    user: 3, body: { free_commission_rides: 2 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.driver_offer.enabled, true);
  assert.equal(r.data.driver_offer.free_commission_rides, 2);

  r = await ctx.call('GET', '/api/features/driver-commission-offer', { user: 4 });
  assert.equal(r.status, 200);
  assert.equal(r.data.driver_offer.completed_rides, 1);
  assert.equal(r.data.driver_offer.remaining_free_rides, 1);
  assert.equal(r.data.driver_offer.eligible_for_next_completed_ride, true);
  r = await ctx.call('GET', '/api/features/driver-commission-offer', { user: 5 });
  assert.equal(r.data.driver_offer.completed_rides, 2);
  assert.equal(r.data.driver_offer.remaining_free_rides, 0);
  r = await ctx.call('GET', '/api/features/driver-commission-offer', { user: 1 });
  assert.equal(r.status, 403);

  await assert.rejects(
    ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
      client, driverId: 4, rideId: 205, fareCents: 10000, baseCommissionPercent: 15,
    })),
    (err) => err.status === 409 && err.code === 'commission_offer_ride_status',
  );
  assert.equal(ctx.offerUses.length, 0);

  const applied = await ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
    client, driverId: 4, rideId: 202, fareCents: 10000, baseCommissionPercent: 15,
  }));
  assert.equal(applied.applies, true);
  assert.equal(applied.ride_sequence, 2);
  assert.equal(applied.base_commission_cents, 1500);
  assert.equal(applied.commission_percent, 0);
  assert.equal(applied.commission_cents, 0);
  assert.equal(applied.driver_earning_cents, 10000);
  assert.equal(applied.waived_commission_cents, 1500);
  assert.equal(applied.remaining_free_rides_after, 0);
  assert.equal(ctx.rides.find((ride) => ride.id === 202).commission_offer_applied, true);

  const duplicate = await ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
    client, driverId: 4, rideId: 202, fareCents: 10000, baseCommissionPercent: 15,
  }));
  assert.equal(duplicate.idempotent, true);
  assert.equal(ctx.offerUses.length, 1);

  // المنسق يحدّث الرحلة لمكتملة في نفس Transaction الإكمال.
  const ride202 = ctx.rides.find((ride) => ride.id === 202);
  ride202.status = 'completed';
  ride202.completed_at = FIXED_NOW.toISOString();

  const exhausted = await ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
    client, driverId: 4, rideId: 203, fareCents: 10000, baseCommissionPercent: 15,
  }));
  assert.equal(exhausted.applies, false);
  assert.equal(exhausted.reason, 'free_rides_exhausted');
  assert.equal(exhausted.commission_cents, 1500); // commissionSplit كما هو
  assert.equal(exhausted.driver_earning_cents, 8500);

  const otherDriver = await ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
    client, driverId: 5, rideId: 204, fareCents: 10000, baseCommissionPercent: 15,
  }));
  assert.equal(otherDriver.applies, false);
  assert.equal(otherDriver.commission_cents, 1500);

  // رفع N لاحقًا يمدد تعريف "أول N رحلات مكتملة" ولا يعيد استهلاك رحلة.
  r = await ctx.call('PATCH', '/api/admin/driver-offer', {
    user: 3, body: { enabled: true, free_commission_rides: 3 },
  });
  assert.equal(r.status, 200);
  const third = await ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
    client, driverId: 4, rideId: 203, fareCents: 10000, baseCommissionPercent: 15,
  }));
  assert.equal(third.applies, true);
  assert.equal(third.ride_sequence, 3);
  const ride203 = ctx.rides.find((ride) => ride.id === 203);
  ride203.status = 'completed';
  ride203.completed_at = FIXED_NOW.toISOString();

  r = await ctx.call('PATCH', '/api/admin/driver-offer', {
    user: 3, body: { enabled: false },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.driver_offer.free_commission_rides, 3);
  assert.equal(r.data.driver_offer.consumed_rides, 2);
  assert.equal(r.data.driver_offer.waived_commission_cents, 3000);

  const disabled = await ctx.tx((client) => ctx.helpers.consumeDriverCommissionOffer({
    client, driverId: 4, rideId: 208, fareCents: 10000, baseCommissionPercent: 15,
  }));
  assert.equal(disabled.applies, false);
  assert.equal(disabled.reason, 'offer_disabled');
  assert.equal(disabled.commission_cents, 1500);
});

test('admin dashboard aggregates money, rides, users, queues, coupons and offer', async (t) => {
  const users = [
    makeUser({ id: 1, wallet_balance_cents: 1000 }),
    makeUser({ id: 2, phone: '01112345678', wallet_balance_cents: 2000 }),
    makeUser({ id: 3, phone: '01098765432', role: 'admin' }),
    makeUser({
      id: 4, phone: '01512345678', role: 'driver', is_driver: true,
      driver_verification_status: 'verified', wallet_balance_cents: 3000,
    }),
    makeUser({
      id: 5, phone: '01212345678', role: 'driver', is_driver: true,
      driver_verification_status: 'pending', wallet_balance_cents: 4000,
    }),
    makeUser({
      id: 6, phone: '01055555555', role: 'driver', is_driver: true,
      driver_verification_status: 'unverified', is_active: false,
    }),
    makeUser({
      id: 7, phone: '01155555555', role: 'rider', is_driver: true,
      driver_verification_status: 'verified', wallet_balance_cents: 5000,
    }),
  ];
  const rides = [
    makeRide({
      id: 1, status: 'completed', price: 100, final_price: 100,
      payment_method: 'wallet', payment_status: 'paid',
      commission_cents: 1500, driver_earning_cents: 8500,
      loyalty_discount_cents: 500,
      created_at: '2026-12-30T08:00:00.000Z',
      completed_at: '2026-12-30T09:00:00.000Z',
    }),
    makeRide({
      id: 2, status: 'completed', price: 50, final_price: 50,
      payment_method: 'cash', payment_status: 'cash_due',
      commission_cents: 750, driver_earning_cents: 4250,
      created_at: '2026-12-26T08:00:00.000Z',
      completed_at: '2026-12-27T09:00:00.000Z',
    }),
    makeRide({
      id: 3, status: 'completed', price: 200, final_price: 200,
      payment_method: 'wallet', payment_status: 'paid',
      commission_cents: 3000, driver_earning_cents: 17000,
      created_at: '2026-12-20T08:00:00.000Z',
      completed_at: '2026-12-20T09:00:00.000Z',
    }),
    makeRide({ id: 4, status: 'requested', created_at: '2026-12-30T10:00:00.000Z' }),
    makeRide({ id: 5, status: 'accepted', created_at: '2026-12-30T10:30:00.000Z' }),
    makeRide({ id: 6, status: 'cancelled', created_at: '2026-12-29T10:00:00.000Z' }),
    makeRide({ id: 7, status: 'started', created_at: '2026-12-20T10:00:00.000Z' }),
    makeRide({
      id: 8, status: 'completed', price: 20, final_price: 20,
      payment_method: 'cash', payment_status: 'cash_due',
      commission_cents: 0, driver_earning_cents: 2000,
      commission_offer_applied: true, commission_waived_cents: 300,
      created_at: '2026-12-30T10:45:00.000Z',
      completed_at: '2026-12-30T11:30:00.000Z',
    }),
  ];
  const coupons = [
    makeCoupon({ id: 1, code: 'ACTIVE' }),
    makeCoupon({
      id: 2, code: 'SECOND', discount_type: 'fixed',
      discount_percent_bps: null, discount_amount_cents: 500,
    }),
    makeCoupon({ id: 3, code: 'EXHAUSTED', usage_limit_total: 1 }),
    makeCoupon({ id: 4, code: 'EXPIRED', ends_at: '2026-12-29T00:00:00.000Z' }),
    makeCoupon({ id: 5, code: 'INACTIVE', is_active: false }),
    makeCoupon({
      id: 6, code: 'DELETED', is_active: false,
      deleted_at: '2026-12-29T00:00:00.000Z',
    }),
    makeCoupon({ id: 7, code: 'FUTURE', starts_at: '2027-01-01T00:00:00.000Z' }),
  ];
  const redemptions = [
    makeRedemption({
      id: 1, coupon_id: 1, coupon_code: 'ACTIVE', ride_id: 1,
      status: 'redeemed', discount_cents: 1000,
      redeemed_at: '2026-12-30T09:00:00.000Z',
    }),
    makeRedemption({
      id: 2, coupon_id: 1, coupon_code: 'ACTIVE', ride_id: 4,
      status: 'reserved', discount_cents: 500,
    }),
    makeRedemption({
      id: 3, coupon_id: 2, coupon_code: 'SECOND', ride_id: 2,
      status: 'redeemed', discount_type: 'fixed',
      discount_percent_bps: null, discount_amount_cents: 500,
      discount_cents: 500, redeemed_at: '2026-12-27T09:00:00.000Z',
    }),
    makeRedemption({
      id: 4, coupon_id: 3, coupon_code: 'EXHAUSTED', ride_id: 3,
      status: 'redeemed', discount_cents: 1000,
      redeemed_at: '2026-12-20T09:00:00.000Z',
    }),
    makeRedemption({
      id: 5, coupon_id: 1, coupon_code: 'ACTIVE', ride_id: 6,
      status: 'released', discount_cents: 700,
      released_at: '2026-12-29T11:00:00.000Z',
    }),
  ];
  const ctx = await startPromos({
    users,
    rides,
    coupons,
    redemptions,
    settings: [{
      id: 1,
      new_driver_offer_enabled: true,
      new_driver_commission_free_rides: 5,
      updated_by: 3,
      updated_at: '2026-12-01T00:00:00.000Z',
    }],
    offerUses: [{
      id: 1, driver_id: 4, ride_id: 8, ride_sequence: 1,
      base_commission_percent: 15, gross_cents: 2000,
      waived_commission_cents: 300, created_at: '2026-12-30T11:30:00.000Z',
    }],
    withdrawals: [
      { id: 1, status: 'pending', amount_cents: 3000 },
      { id: 2, status: 'pending', amount_cents: 2000 },
      { id: 3, status: 'paid', amount_cents: 9000 },
    ],
    driverVerifications: [
      { id: 1, user_id: 5, status: 'pending' },
      { id: 2, user_id: 6, status: 'pending' },
      { id: 3, user_id: 4, status: 'verified' },
    ],
    supportMessages: [
      { id: 1, status: 'open' }, { id: 2, status: 'open' },
      { id: 3, status: 'in_progress' }, { id: 4, status: 'resolved' },
    ],
    safetyAlerts: [
      { id: 1, status: 'open' }, { id: 2, status: 'acknowledged' },
      { id: 3, status: 'resolved' },
    ],
    lostItems: [
      { id: 1, status: 'open' }, { id: 2, status: 'open' },
      { id: 3, status: 'found' }, { id: 4, status: 'closed' },
    ],
  });
  t.after(ctx.close);

  let r = await ctx.call('GET', '/api/admin/dashboard', { user: 1 });
  assert.equal(r.status, 403);

  r = await ctx.call('GET', '/api/admin/dashboard', { user: 3 });
  assert.equal(r.status, 200);
  const d = r.data;
  assert.equal(d.timezone, 'Africa/Cairo');
  assert.equal(d.periods.today.start_at, '2026-12-29T22:00:00.000Z');
  assert.equal(d.periods.week.start_at, '2026-12-23T22:00:00.000Z');

  assert.deepEqual(
    {
      completed: d.money.today.completed_rides,
      gross: d.money.today.gross_fare_cents,
      commission: d.money.today.commission_cents,
      collected: d.money.today.collected_commission_cents,
      cashDue: d.money.today.cash_commission_due_cents,
      driver: d.money.today.driver_earnings_cents,
      coupon: d.money.today.coupon_discount_cents,
      loyalty: d.money.today.loyalty_discount_cents,
      waived: d.money.today.waived_commission_cents,
      netCoupon: d.money.today.net_commission_after_coupon_cents,
      netBoth: d.money.today.net_commission_after_coupon_and_loyalty_cents,
    },
    {
      completed: 2, gross: 12000, commission: 1500, collected: 1500,
      cashDue: 0, driver: 10500, coupon: 1000, loyalty: 500,
      waived: 300, netCoupon: 500, netBoth: 0,
    },
  );
  assert.equal(d.money.week.completed_rides, 3);
  assert.equal(d.money.week.gross_fare_cents, 17000);
  assert.equal(d.money.week.commission_cents, 2250);
  assert.equal(d.money.week.collected_commission_cents, 1500);
  assert.equal(d.money.week.cash_commission_due_cents, 750);
  assert.equal(d.money.week.coupon_discount_cents, 1500);
  assert.equal(d.money.week.net_commission_after_coupon_cents, 750);

  assert.equal(d.money.total.completed_rides, 4);
  assert.equal(d.money.total.gross_fare_cents, 37000);
  assert.equal(d.money.total.commission_cents, 5250);
  assert.equal(d.money.total.collected_commission_cents, 4500);
  assert.equal(d.money.total.cash_commission_due_cents, 750);
  assert.equal(d.money.total.coupon_discount_cents, 2500);
  assert.equal(d.money.total.net_commission_after_coupon_cents, 2750);

  assert.equal(d.rides.today.total, 4);
  assert.deepEqual(d.rides.today.by_status, {
    requested: 1, accepted: 1, arrived: 0,
    started: 0, completed: 2, cancelled: 0,
  });
  assert.equal(d.rides.total.total, 8);
  assert.deepEqual(d.rides.total.by_status, {
    requested: 1, accepted: 1, arrived: 0,
    started: 1, completed: 4, cancelled: 1,
  });
  assert.equal(d.rides.waiting_now, 1);
  assert.equal(d.rides.active_now, 2);

  assert.equal(d.users.total, 7);
  assert.equal(d.users.riders, 3);
  assert.equal(d.users.admins, 1);
  assert.equal(d.users.drivers, 4);
  assert.equal(d.users.driver_enabled, 4);
  assert.equal(d.users.verified_drivers, 2);
  assert.equal(d.users.drivers_pending_verification_status, 1);
  assert.equal(d.users.pending_driver_reviews, 2);
  assert.equal(d.users.disabled, 1);
  assert.equal(d.users.wallet_balance_cents, 15000);

  assert.equal(d.queues.pending_withdrawals, 2);
  assert.equal(d.queues.pending_withdrawal_amount_cents, 5000);
  assert.equal(d.queues.open_support, 2);
  assert.equal(d.queues.unresolved_support, 3);
  assert.equal(d.queues.open_safety_alerts, 1);
  assert.equal(d.queues.unresolved_safety_alerts, 2);
  assert.equal(d.queues.open_lost_items, 2);
  assert.equal(d.queues.unresolved_lost_items, 3);

  assert.equal(d.coupons.total, 7);
  assert.equal(d.coupons.deleted, 1);
  assert.equal(d.coupons.active_flag_count, 5);
  assert.equal(d.coupons.active_now, 2);
  assert.equal(d.coupons.active_coupons, 2);
  assert.equal(d.coupons.exhausted_count, 1);
  assert.equal(d.coupons.reserved_usages, 1);
  assert.equal(d.coupons.redeemed_usages, 3);
  assert.equal(d.coupons.released_usages, 1);
  assert.equal(d.coupons.usage_count, 4);
  assert.equal(d.coupons.redeemed_discount_cents, 2500);

  assert.equal(d.driver_offer.enabled, true);
  assert.equal(d.driver_offer.free_commission_rides, 5);
  assert.equal(d.driver_offer.consumed_rides, 1);
  assert.equal(d.driver_offer.drivers_used, 1);
  assert.equal(d.driver_offer.waived_commission_cents, 300);

  assert.match(d.definitions.commission, /wallet_transactions/);
  assert.match(d.definitions.money_periods, /completed_at/);
  assert.match(d.definitions.rides_today, /created_at/);
  assert.match(d.definitions.coupons, /reserved\+redeemed/);
});
