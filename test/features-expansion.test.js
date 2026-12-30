const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {
  ensureExpansionSchema,
  createExpansionRouter,
  expansionQuote,
  driverIncomeEstimate,
  ExpansionError,
} = require('../src/features-expansion');

// Fake DB بنفس أسلوب باقي اختبارات المشروع: dispatch على علامات
// /*expansion:...*/ في الـ SQL، و tx بيعمل snapshot ويرجع بيه عند throw
// زي rollback الحقيقي، عشان اختبارات الفلوس تثبت عدم الازدواج فعلًا.
async function startExpansion() {
  const nowIso = () => new Date().toISOString();
  let state = {
    seq: {},
    users: [
      { id: 1, full_name: 'محمود بدري', phone: '01012345678', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 100000 },
      { id: 2, full_name: 'أحمد سامي', phone: '01112345678', role: 'driver', is_driver: true, is_active: true, wallet_balance_cents: 5000 },
      { id: 3, full_name: 'أدمن سكة', phone: '01212345678', role: 'admin', is_driver: false, is_active: true, wallet_balance_cents: 0 },
      { id: 4, full_name: 'سارة علي', phone: '01512345678', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 1000 },
      { id: 5, full_name: 'غريب تمامًا', phone: '01098765432', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 100000 },
      { id: 6, full_name: 'كريم ناصر', phone: '01198765432', role: 'rider', is_driver: true, is_active: true, wallet_balance_cents: 0 },
    ],
    rides: [
      { id: 10, rider_id: 1, driver_id: 2, status: 'completed', price: 60, pickup_label: 'البيت', pickup_lat: 30.1, pickup_lng: 31.3, dest_label: 'الجامعة', dest_lat: 30.2, dest_lng: 31.4, created_at: nowIso(), completed_at: nowIso() },
      { id: 11, rider_id: 1, driver_id: 2, status: 'completed', price: 60, pickup_label: 'البيت', pickup_lat: 30.1, pickup_lng: 31.3, dest_label: 'الجامعة', dest_lat: 30.2, dest_lng: 31.4, created_at: nowIso(), completed_at: nowIso() },
      { id: 12, rider_id: 5, driver_id: 2, status: 'completed', price: 90, pickup_label: 'مكان سري', pickup_lat: 29.9, pickup_lng: 31.1, dest_label: 'وجهة سرية', dest_lat: 29.8, dest_lng: 31.0, created_at: nowIso(), completed_at: nowIso() },
      { id: 13, rider_id: 1, driver_id: null, status: 'requested', price: 150, pickup_label: 'البيت', pickup_lat: 30.1, pickup_lng: 31.3, dest_label: 'المطار', dest_lat: 30.12, dest_lng: 31.4, created_at: nowIso(), completed_at: null },
    ],
    saved_places: [
      { id: 1, user_id: 1, name: 'home', label: 'بيتي في عين شمس', lat: 30.13, lng: 31.32, updated_at: nowIso() },
      { id: 2, user_id: 1, name: 'work', label: 'الشغل', lat: 30.05, lng: 31.25, updated_at: nowIso() },
      { id: 3, user_id: 5, name: 'home', label: 'بيت الغريب السري', lat: 29.0, lng: 31.0, updated_at: nowIso() },
    ],
    wallet_transactions: [],
    expansion_welcome_offers: [],
    expansion_contests: [],
    expansion_city_pages: [
      { id: 1, slug: 'cairo', city_name: 'القاهرة', title: 'سكة في القاهرة', description: 'سجّل اهتمامك', service_status: 'interest', is_active: true, sort_order: 10 },
    ],
    expansion_city_interest: [],
    expansion_ads: [],
    expansion_shops: [],
    expansion_shop_products: [],
    expansion_shop_orders: [],
    expansion_payables: [],
    expansion_recurring_templates: [],
    expansion_recurring_occurrences: [],
    expansion_rentals: [],
    expansion_rental_offers: [],
  };
  const notifications = [];
  const clone = (v) => (v == null ? v : structuredClone(v));
  const time = (v) => (v ? new Date(v).getTime() : null);
  const inWindow = (row) => {
    const now = Date.now();
    return (!row.starts_at || time(row.starts_at) <= now)
      && (!row.ends_at || time(row.ends_at) > now);
  };
  const dup = () => { const err = new Error('duplicate'); err.code = '23505'; return err; };

  function insert(table, sql, params) {
    const cols = sql.match(new RegExp(`INSERT INTO ${table} \\(([^)]+)\\)`))[1]
      .split(',').map((c) => c.trim());
    const row = {};
    cols.forEach((col, i) => { row[col] = clone(params[i]); });
    state.seq[table] = (state.seq[table] || 100) + 1;
    row.id = state.seq[table];
    row.created_at = row.created_at || nowIso();
    if (table.startsWith('expansion_')) row.updated_at = row.updated_at || nowIso();
    if (table === 'expansion_ads') { row.impressions = 0; row.clicks = 0; }
    if (table === 'expansion_contests') {
      row.awarded_user_id = row.awarded_user_id ?? null;
      row.awarded_at = row.awarded_at ?? null;
    }
    const rows = state[table];
    if (table === 'expansion_welcome_offers' && row.code
      && rows.some((r) => r.code === row.code)) throw dup();
    if (table === 'expansion_city_interest' && row.phone
      && rows.some((r) => r.phone === row.phone
        && r.city.toLowerCase() === row.city.toLowerCase())) throw dup();
    if (table === 'expansion_recurring_occurrences'
      && rows.some((r) => r.template_id === row.template_id
        && time(r.scheduled_for) === time(row.scheduled_for))) throw dup();
    if (table === 'expansion_rental_offers'
      && rows.some((r) => r.rental_id === row.rental_id && r.driver_id === row.driver_id)) throw dup();
    if (table === 'expansion_payables'
      && rows.some((r) => r.kind === row.kind && r.ref_id === row.ref_id)) throw dup();
    rows.push(clone(row));
    return [clone(row)];
  }
  function update(table, sql, params) {
    const setPart = sql.split(/\bSET\b/i)[1].split(/\bWHERE\b/i)[0];
    const assignments = [...setPart.matchAll(/([a-z_]+) = \$(\d+)/g)];
    const idMatch = sql.match(/WHERE id = \$(\d+)/);
    const id = params[Number(idMatch[1]) - 1];
    const row = state[table].find((r) => r.id === id);
    if (!row) return [];
    for (const [, col, idx] of assignments) row[col] = clone(params[Number(idx) - 1]);
    row.updated_at = nowIso();
    return [clone(row)];
  }

  async function dispatch(sql, params = []) {
    const marker = (sql.match(/\/\*expansion:([a-z_:]+)\*\//) || [])[1];
    if (!marker) throw new Error(`Fake DB: SQL من غير علامة: ${sql.slice(0, 80)}`);
    if (marker.startsWith('insert:')) return insert(marker.slice(7), sql, params);
    if (marker.startsWith('update:')) return update(marker.slice(7), sql, params);
    if (marker.startsWith('select:')) {
      const row = state[marker.slice(7)].find((r) => r.id === params[0]);
      return row ? [clone(row)] : [];
    }
    switch (marker) {
      case 'wallet_debit': {
        const user = state.users.find((u) => u.id === params[1]);
        if (!user || user.wallet_balance_cents < params[0]) return [];
        user.wallet_balance_cents -= params[0];
        return [{ wallet_balance_cents: user.wallet_balance_cents }];
      }
      case 'wallet_credit': {
        const user = state.users.find((u) => u.id === params[1]);
        if (!user) return [];
        user.wallet_balance_cents += params[0];
        return [{ wallet_balance_cents: user.wallet_balance_cents }];
      }
      case 'public_welcome':
        return state.expansion_welcome_offers
          .filter((r) => r.is_active !== false && inWindow(r)
            && (!params[0] || r.audience === params[0]))
          .sort((a, b) => b.id - a.id).slice(0, 20).map(clone);
      case 'public_contests':
        return state.expansion_contests
          .filter((r) => r.is_active !== false && (!r.ends_at || time(r.ends_at) > Date.now()))
          .slice(0, 10).map(clone);
      case 'contest_leaderboard': {
        const [starts, ends, metric] = params;
        const counts = new Map();
        for (const ride of state.rides) {
          if (ride.status !== 'completed') continue;
          const userId = metric === 'rider_rides' ? ride.rider_id : ride.driver_id;
          if (!userId) continue;
          const when = time(ride.completed_at || ride.created_at);
          if (starts && when < time(starts)) continue;
          if (ends && when >= time(ends)) continue;
          counts.set(userId, (counts.get(userId) || 0) + 1);
        }
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 10)
          .map(([userId, count]) => {
            const parts = state.users.find((u) => u.id === userId).full_name.trim().split(/\s+/);
            return {
              first_name: parts[0],
              last_initial: parts[1] ? parts[1].charAt(0) : null,
              rides_count: count,
            };
          });
      }
      case 'public_ads':
        return state.expansion_ads
          .filter((r) => r.status === 'approved' && inWindow(r)
            && (!params[0] || r.placement === params[0]))
          .sort((a, b) => b.id - a.id).slice(0, 20).map(clone);
      case 'public_shops':
        return state.expansion_shops
          .filter((r) => r.is_approved !== false && r.is_active !== false
            && (!params[0] || r.category === params[0])
            && (!params[1] || (r.city || '').toLowerCase() === params[1].toLowerCase()))
          .sort((a, b) => Number(a.is_demo) - Number(b.is_demo) || b.id - a.id)
          .slice(0, params[2]).map(clone);
      case 'products_for_shops':
        return state.expansion_shop_products
          .filter((r) => params[0].includes(r.shop_id)
            && (!params[1] || r.is_active !== false))
          .sort((a, b) => a.shop_id - b.shop_id || a.sort_order - b.sort_order || a.id - b.id)
          .map(clone);
      case 'city_pages':
        return state.expansion_city_pages.filter((r) => r.is_active !== false)
          .sort((a, b) => a.sort_order - b.sort_order).map(clone);
      case 'city_interest_existing': {
        const row = state.expansion_city_interest.find(
          (r) => r.phone === params[0] && r.city.toLowerCase() === params[1].toLowerCase(),
        );
        return row ? [{ id: row.id }] : [];
      }
      case 'admin_city_interest':
        return state.expansion_city_interest
          .filter((r) => !params[0] || r.city.toLowerCase() === params[0].toLowerCase())
          .sort((a, b) => b.id - a.id).slice(params[2], params[2] + params[1]).map(clone);
      case 'admin_welcome':
        return [...state.expansion_welcome_offers].sort((a, b) => b.id - a.id).map(clone);
      case 'admin_contests':
        return [...state.expansion_contests].sort((a, b) => b.id - a.id).map(clone);
      case 'ads_mine':
        return state.expansion_ads.filter((r) => r.user_id === params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'admin_ads':
        return state.expansion_ads.filter((r) => !params[0] || r.status === params[0])
          .sort((a, b) => b.id - a.id).slice(params[2], params[2] + params[1]).map(clone);
      case 'ad_counter': {
        const column = /SET impressions/.test(sql) ? 'impressions' : 'clicks';
        const ad = state.expansion_ads.find((r) => r.id === params[0]);
        if (!ad || ad.status !== 'approved' || !inWindow(ad)) return [];
        ad[column] = Number(ad[column] || 0) + 1;
        return [{ id: ad.id, impressions: ad.impressions, clicks: ad.clicks }];
      }
      case 'admin_shops':
        return [...state.expansion_shops].sort((a, b) => b.id - a.id).map(clone);
      case 'admin_payables':
        return state.expansion_payables.filter((r) => !params[0] || r.status === params[0])
          .sort((a, b) => b.id - a.id).slice(params[2], params[2] + params[1]).map(clone);
      case 'shops_by_ids':
        return state.expansion_shops.filter((r) => params[0].includes(r.id)).map(clone);
      case 'products_by_ids':
        return state.expansion_shop_products
          .filter((r) => params[0].includes(r.id) && r.shop_id === params[1]
            && r.is_active !== false)
          .map(clone);
      case 'shop_orders_mine':
        return state.expansion_shop_orders.filter((r) => r.customer_id === params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'shop_orders_incoming':
        return state.expansion_shop_orders.filter((order) => {
          if (params[1]) return true;
          const shop = state.expansion_shops.find((s) => s.id === order.shop_id);
          return shop && shop.owner_user_id === params[0];
        }).sort((a, b) => b.id - a.id).map(clone);
      case 'shop_orders_available':
        return state.expansion_shop_orders
          .filter((r) => r.status === 'driver_requested' && r.customer_id !== params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'recurring_mine':
        return state.expansion_recurring_templates.filter((r) => r.user_id === params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'recurring_occurrence_existing': {
        const row = state.expansion_recurring_occurrences.find(
          (r) => r.template_id === params[0] && time(r.scheduled_for) === time(params[1]),
        );
        return row ? [clone(row)] : [];
      }
      case 'rentals_open':
        return state.expansion_rentals
          .filter((r) => r.status === 'open' && r.renter_id !== params[0]
            && (!params[1] || r.city.toLowerCase() === params[1].toLowerCase()))
          .sort((a, b) => time(a.starts_at) - time(b.starts_at))
          .slice(params[3], params[3] + params[2]).map(clone);
      case 'rentals_mine':
        return state.expansion_rentals
          .filter((r) => r.renter_id === params[0] || r.driver_id === params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'rental_offers_list':
        return state.expansion_rental_offers.filter((r) => r.rental_id === params[0])
          .sort((a, b) => a.price_cents - b.price_cents)
          .map((offer) => {
            const parts = state.users.find((u) => u.id === offer.driver_id)
              .full_name.trim().split(/\s+/);
            return {
              ...clone(offer),
              driver_first_name: parts[0],
              driver_last_initial: parts[1] ? parts[1].charAt(0) : null,
            };
          });
      case 'rental_offer_existing': {
        const row = state.expansion_rental_offers.find(
          (r) => r.rental_id === params[0] && r.driver_id === params[1],
        );
        return row ? [clone(row)] : [];
      }
      case 'rental_offers_reject_others':
        for (const offer of state.expansion_rental_offers) {
          if (offer.rental_id === params[0] && offer.id !== params[1]
            && offer.status === 'pending') offer.status = 'rejected';
        }
        return [];
      case 'quick_last_ride': {
        const rows = state.rides.filter((r) => r.rider_id === params[0]
          && r.status !== 'cancelled').sort((a, b) => b.id - a.id);
        return rows.length ? [clone(rows[0])] : [];
      }
      case 'quick_saved_places':
        return state.saved_places.filter((r) => r.user_id === params[0]).map(clone);
      case 'quick_frequent': {
        const groups = new Map();
        for (const ride of state.rides) {
          if (ride.rider_id !== params[0] || ride.status !== 'completed'
            || !ride.dest_label) continue;
          const group = groups.get(ride.dest_label)
            || { dest_label: ride.dest_label, lat: 0, lng: 0, trips_count: 0, last_used_at: ride.created_at };
          group.lat += ride.dest_lat; group.lng += ride.dest_lng;
          group.trips_count += 1;
          if (time(ride.created_at) > time(group.last_used_at)) group.last_used_at = ride.created_at;
          groups.set(ride.dest_label, group);
        }
        return [...groups.values()]
          .sort((a, b) => b.trips_count - a.trips_count).slice(0, 5)
          .map((g) => ({
            dest_label: g.dest_label,
            dest_lat: g.lat / g.trips_count, dest_lng: g.lng / g.trips_count,
            trips_count: g.trips_count, last_used_at: g.last_used_at,
          }));
      }
      default:
        throw new Error(`Fake DB: علامة مش معروفة ${marker}`);
    }
  }

  const query = async (sql, params) => ({ rows: await dispatch(sql, params) });
  const one = async (sql, params) => (await dispatch(sql, params))[0] || null;
  const many = async (sql, params) => dispatch(sql, params);
  async function tx(callback) {
    const snapshot = structuredClone(state);
    try {
      return await callback({ fakeClient: true });
    } catch (err) {
      state = snapshot;
      throw err;
    }
  }
  const requireAuth = (req, res, next) => {
    const id = Number(req.headers['x-user-id']);
    if (!id) return res.status(401).json({ error: 'لازم تسجل دخولك الأول' });
    req.user = { id, role: req.headers['x-role'] || 'rider' };
    return next();
  };
  const requireAdmin = (req, res, next) => (req.user.role === 'admin'
    ? next() : res.status(403).json({ error: 'الصفحة دي للإدارة بس' }));
  const notifier = {
    notifyUser: async (userId, payload) => { notifications.push({ userId, ...payload }); },
    notifyDrivers: async (payload) => { notifications.push({ drivers: true, ...payload }); },
  };

  const app = express();
  app.use(express.json());
  app.use(createExpansionRouter({
    query, one, many, tx, requireAuth, requireAdmin, notifier, commissionPercent: 15,
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function req(method, path, { user, role, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(user ? { 'x-user-id': String(user), 'x-role': role || 'rider' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }
  const balance = (userId) => state.users.find((u) => u.id === userId).wallet_balance_cents;
  const walletTx = (type, userId) => state.wallet_transactions
    .filter((t) => t.type === type && (userId === undefined || t.user_id === userId));
  return {
    req, balance, walletTx, notifications,
    get state() { return state; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
const ADMIN = { user: 3, role: 'admin' };

test('expansionQuote: محل/إعلان/تأجير/رحلة بالقرش وعمولة صحيحة', () => {
  const shop = expansionQuote({
    kind: 'shop',
    items: [{ price_cents: 5000, qty: 2 }, { price_cents: 3000, qty: 1 }],
    delivery_fee_cents: 2000, commission_percent: 15,
  });
  assert.equal(shop.items_total_cents, 13000);
  assert.equal(shop.total_cents, 15000);
  assert.equal(shop.commission_cents, 300);
  assert.equal(shop.driver_earning_cents, 1700);
  assert.equal(shop.shop_amount_cents, 13000);

  const ad = expansionQuote({ kind: 'ad', days: 7, daily_budget_cents: 1000 });
  assert.equal(ad.budget_cents, 7000);
  assert.equal(expansionQuote({ kind: 'ad', days: 7, budget_cents: 10000 }).daily_budget_cents, 1429);

  const rental = expansionQuote({ kind: 'rental', offer_cents: 18000, hours: 4, commission_percent: 15 });
  assert.equal(rental.commission_cents, 2700);
  assert.equal(rental.driver_earning_cents, 15300);
  assert.equal(expansionQuote({ kind: 'rental', hourly_rate_cents: 5000, days: 1 }).total_cents, 120000);

  const ride = expansionQuote({ kind: 'ride', distance_km: 10, commission_percent: 15 });
  assert.equal(ride.fare_egp, 90); // fareForKm الحالي: 10*8+10
  assert.equal(ride.driver_earning_cents, 7650);

  for (const badInput of [
    { kind: 'shop', items: [] },
    { kind: 'ad', days: 0, budget_cents: 1000 },
    { kind: 'rental' },
    { kind: 'ride', distance_km: -1 },
    { kind: 'unknown' },
    { kind: 'shop', items: [{ price_cents: 10.5, qty: 1 }] },
  ]) {
    assert.throws(() => expansionQuote(badInput), ExpansionError);
  }
});

test('driverIncomeEstimate: حساب يومي/أسبوعي/شهري وتحقق', () => {
  const estimate = driverIncomeEstimate({
    hours_per_day: 8, days_per_week: 6, trips_per_hour: 1.5,
    avg_fare_cents: 6000, commission_percent: 15, expenses_daily_cents: 10000,
  });
  assert.equal(estimate.trips_per_day, 12);
  assert.equal(estimate.gross_daily_cents, 72000);
  assert.equal(estimate.commission_daily_cents, 10800);
  assert.equal(estimate.net_daily_cents, 51200);
  assert.equal(estimate.net_weekly_cents, 307200);
  assert.equal(estimate.net_monthly_cents, Math.round(307200 * 52 / 12));
  assert.match(estimate.disclaimer, /مش دخل مضمون/);
  assert.throws(() => driverIncomeEstimate({ hours_per_day: 20 }), ExpansionError);
  assert.throws(() => driverIncomeEstimate({ avg_fare_cents: -5 }), ExpansionError);
});

test('ensureExpansionSchema: ترحيلات idempotent وقيد محفظة v4 شامل القديم والجديد', async () => {
  let captured = '';
  const ok = await ensureExpansionSchema({
    query: async (sql) => { captured = sql; },
  });
  assert.equal(ok, true);
  assert.match(captured, /wallet_transactions_type_check_v4/);
  for (const type of [
    'test_topup', 'ride_debit', 'ride_credit', 'adjustment', 'tip_debit',
    'tip_credit', 'split_debit', 'referral_bonus', 'withdrawal_hold',
    'withdrawal_refund', 'family_debit', 'subscription_debit', 'manual_topup',
    'delivery_debit', 'delivery_credit', 'company_debit',
    'contest_prize', 'ad_debit', 'ad_refund', 'shop_debit', 'shop_credit',
    'rental_debit', 'rental_credit',
  ]) {
    assert.ok(captured.includes(`'${type}'`), `نوع المحفظة ${type} ناقص من v4`);
  }
  for (const table of [
    'expansion_welcome_offers', 'expansion_contests', 'expansion_city_pages',
    'expansion_city_interest', 'expansion_ads', 'expansion_shops',
    'expansion_shop_products', 'expansion_shop_orders', 'expansion_payables',
    'expansion_recurring_templates', 'expansion_recurring_occurrences',
    'expansion_rentals', 'expansion_rental_offers',
  ]) {
    assert.ok(
      captured.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      `جدول ${table} مش idempotent`,
    );
  }
  assert.match(captured, /ON CONFLICT \(slug\) DO NOTHING/);
  await assert.rejects(() => ensureExpansionSchema({}), /يحتاج \{ query \}/);
});

test('public + عروض ترحيبية + مسابقة وleaderboard مختصر + صرف جائزة مرة واحدة', async () => {
  const ctx = await startExpansion();
  try {
    const offer = await ctx.req('POST', '/api/expansion/admin/welcome-offers', {
      ...ADMIN,
      body: {
        title: 'أهلًا بيك في سكة', audience: 'rider',
        discount_cents: 2000, bonus_cents: 0, code: 'WELCOME20',
      },
    });
    assert.equal(offer.status, 201);
    assert.equal(offer.data.welcome_offer.code, 'welcome20');
    const badOffer = await ctx.req('POST', '/api/expansion/admin/welcome-offers', {
      ...ADMIN, body: { title: 'فاضي', audience: 'rider' },
    });
    assert.equal(badOffer.status, 400);
    const notAdmin = await ctx.req('POST', '/api/expansion/admin/welcome-offers', {
      user: 1, body: { title: 'x', audience: 'rider', bonus_cents: 100 },
    });
    assert.equal(notAdmin.status, 403);

    const contest = await ctx.req('POST', '/api/expansion/admin/contests', {
      ...ADMIN,
      body: {
        title: 'أكتر سواق نشط', prize_cents: 5000, metric: 'driver_rides',
        starts_at: new Date(Date.now() - 86400000).toISOString(),
        ends_at: new Date(Date.now() + 86400000).toISOString(),
      },
    });
    assert.equal(contest.status, 201);
    const contestId = contest.data.contest.id;

    const pub = await ctx.req('GET', '/api/expansion/public');
    assert.equal(pub.status, 200);
    assert.equal(pub.data.welcome_offers.length, 1);
    assert.equal(pub.data.contests.length, 1);
    assert.deepEqual(pub.data.contests[0].leaderboard[0], {
      rank: 1, display_name: 'أحمد س.', rides_count: 3,
    });
    assert.ok(!JSON.stringify(pub.data).includes('أحمد سامي'), 'الاسم الكامل اتسرب في العلن');
    assert.ok(!JSON.stringify(pub.data).includes('01112345678'), 'الموبايل اتسرب في العلن');
    assert.equal(pub.data.city_pages[0].slug, 'cairo');
    assert.equal(pub.data.city_pages[0].path, '/cities/cairo');

    const before = ctx.balance(2);
    const award = await ctx.req('POST', `/api/expansion/admin/contests/${contestId}/award`, {
      ...ADMIN, body: { user_id: 2 },
    });
    assert.equal(award.status, 200);
    assert.equal(award.data.contest.awarded, true);
    assert.equal(ctx.balance(2), before + 5000);
    assert.equal(ctx.walletTx('contest_prize', 2).length, 1);
    assert.equal(ctx.walletTx('contest_prize', 2)[0].amount_cents, 5000);

    const awardAgain = await ctx.req('POST', `/api/expansion/admin/contest/${contestId}/award`, {
      ...ADMIN, body: { user_id: 1 },
    });
    assert.equal(awardAgain.status, 409);
    assert.equal(ctx.balance(2), before + 5000, 'الجائزة اتصرفت مرتين');
    assert.equal(ctx.walletTx('contest_prize').length, 1);
  } finally { await ctx.close(); }
});

test('city-interest: تحقق، موبايل اختياري، منع تكرار، وقائمة أدمن', async () => {
  const ctx = await startExpansion();
  try {
    const badPhone = await ctx.req('POST', '/api/expansion/city-interest', {
      body: { city: 'المنصورة', phone: '12345' },
    });
    assert.equal(badPhone.status, 400);
    const noCity = await ctx.req('POST', '/api/expansion/city-interest', { body: {} });
    assert.equal(noCity.status, 400);

    const first = await ctx.req('POST', '/api/expansion/city-interest', {
      body: { city: 'المنصورة', district: 'حي الجامعة', phone: '+201012345678', name: 'زائر' },
    });
    assert.equal(first.status, 201);
    assert.equal(first.data.duplicate, false);
    const duplicate = await ctx.req('POST', '/api/expansion/city-interest', {
      body: { city: 'المنصورة', phone: '01012345678' },
    });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.data.duplicate, true);
    const noPhone = await ctx.req('POST', '/api/expansion/city-interest', {
      body: { city: 'طنطا' },
    });
    assert.equal(noPhone.status, 201);
    assert.equal(ctx.state.expansion_city_interest.length, 2);

    const list = await ctx.req('GET', '/api/expansion/admin/city-interest?city=المنصورة', ADMIN);
    assert.equal(list.status, 200);
    assert.equal(list.data.city_interest.length, 1);
    assert.equal(list.data.city_interest[0].phone, '01012345678');
    const forbidden = await ctx.req('GET', '/api/expansion/admin/city-interest', { user: 1 });
    assert.equal(forbidden.status, 403);
  } finally { await ctx.close(); }
});

test('ads: خصم محفظة عند الإنشاء، رد عند الرفض/الإلغاء، اعتماد من غير خصم تاني، عدّادات', async () => {
  const ctx = await startExpansion();
  try {
    const startBalance = ctx.balance(1);
    const created = await ctx.req('POST', '/api/expansion/ads', {
      user: 1,
      body: {
        business: 'محل النور', title: 'خصم الافتتاح', body: 'تعالى شوف',
        link: 'https://example.com', placement: 'home', days: 7,
        budget_cents: 10000, payment_method: 'wallet',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.ad.payment_status, 'held');
    assert.equal(ctx.balance(1), startBalance - 10000);
    assert.equal(ctx.walletTx('ad_debit', 1).length, 1);

    const rejected = await ctx.req('POST', `/api/expansion/admin/ads/${created.data.ad.id}/reject`, {
      ...ADMIN, body: { reason: 'محتوى ناقص' },
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.ad.payment_status, 'refunded');
    assert.equal(ctx.balance(1), startBalance, 'المبلغ مرجعش بعد الرفض');
    assert.equal(ctx.walletTx('ad_refund', 1).length, 1);
    const rejectAgain = await ctx.req('POST', `/api/expansion/admin/ads/${created.data.ad.id}/reject`, ADMIN);
    assert.equal(rejectAgain.status, 409);
    assert.equal(ctx.balance(1), startBalance);

    const second = await ctx.req('POST', '/api/expansion/ads', {
      user: 1,
      body: {
        business_name: 'محل النور', title: 'عرض الأسبوع', placement: 'drawer',
        days: 3, budget_cents: 6000, payment_method: 'wallet',
      },
    });
    assert.equal(ctx.balance(1), startBalance - 6000);
    const approved = await ctx.req('POST', `/api/expansion/admin/ads/${second.data.ad.id}/approve`, ADMIN);
    assert.equal(approved.status, 200);
    assert.equal(approved.data.ad.payment_status, 'paid');
    assert.equal(ctx.balance(1), startBalance - 6000, 'الاعتماد خصم مرة تانية');
    const approveAgain = await ctx.req('POST', `/api/expansion/admin/ads/${second.data.ad.id}/approve`, ADMIN);
    assert.equal(approveAgain.status, 409);

    const pubAds = await ctx.req('GET', '/api/expansion/ads?placement=drawer');
    assert.equal(pubAds.data.ads.length, 1);
    assert.equal(pubAds.data.ads[0].is_ad, true);
    assert.equal(pubAds.data.ads[0].label, 'إعلان');
    assert.equal(pubAds.data.ads[0].budget_cents, undefined, 'الميزانية اتسربت في العلن');

    const impression = await ctx.req('POST', `/api/expansion/ads/${second.data.ad.id}/impression`);
    assert.equal(impression.data.impressions, 1);
    const click = await ctx.req('POST', `/api/expansion/ads/${second.data.ad.id}/click`);
    assert.equal(click.data.clicks, 1);
    const mine = await ctx.req('GET', '/api/expansion/ads/mine', { user: 1 });
    assert.equal(mine.data.ads.find((a) => a.id === second.data.ad.id).impressions, 1);

    // يدوي: لا حركة محفظة، والاعتماد تأكيد استلام.
    const manualBefore = ctx.balance(5);
    const manual = await ctx.req('POST', '/api/expansion/ads', {
      user: 5,
      body: {
        business_name: 'ورشة', title: 'صيانة', days: 5,
        budget_cents: 8000, payment_method: 'manual',
      },
    });
    assert.equal(manual.data.ad.payment_status, 'manual_pending');
    assert.equal(ctx.balance(5), manualBefore);
    const manualApproved = await ctx.req('POST', `/api/expansion/admin/ads/${manual.data.ad.id}/approve`, ADMIN);
    assert.equal(manualApproved.data.ad.payment_status, 'manual_confirmed');
    assert.equal(ctx.balance(5), manualBefore);

    // إلغاء المعلن قبل الاعتماد يرد المبلغ.
    const third = await ctx.req('POST', '/api/expansion/ads', {
      user: 1,
      body: {
        business_name: 'محل', title: 'إعلان هيتلغي', days: 2,
        budget_cents: 4000, payment_method: 'wallet',
      },
    });
    assert.equal(ctx.balance(1), startBalance - 10000);
    const strangerCancel = await ctx.req('POST', `/api/expansion/ads/${third.data.ad.id}/cancel`, { user: 5 });
    assert.equal(strangerCancel.status, 403);
    const cancelled = await ctx.req('POST', `/api/expansion/ads/${third.data.ad.id}/cancel`, { user: 1 });
    assert.equal(cancelled.data.ad.payment_status, 'refunded');
    assert.equal(ctx.balance(1), startBalance - 6000);

    const badLink = await ctx.req('POST', '/api/expansion/ads', {
      user: 1,
      body: {
        business_name: 'محل', title: 'رابط وحش', link_url: 'javascript:alert(1)',
        days: 2, budget_cents: 4000, payment_method: 'manual',
      },
    });
    assert.equal(badLink.status, 400);
    const tooCheap = await ctx.req('POST', '/api/expansion/ads', {
      user: 1,
      body: { business_name: 'محل', title: 'رخيص', days: 2, budget_cents: 100, payment_method: 'manual' },
    });
    assert.equal(tooCheap.status, 400);
  } finally { await ctx.close(); }
});

async function makeShop(ctx, { owner = 4, deliveryFee = 2000, demo = false } = {}) {
  const shop = await ctx.req('POST', '/api/expansion/admin/shops', {
    ...ADMIN,
    body: {
      name: 'مطعم الشام', category: 'food', city: 'القاهرة',
      owner_user_id: owner, delivery_fee_cents: deliveryFee, is_demo: demo,
    },
  });
  assert.equal(shop.status, 201);
  const product = await ctx.req('POST', `/api/expansion/admin/shops/${shop.data.shop.id}/products`, {
    ...ADMIN, body: { name: 'شاورما', price_cents: 5000, unit: 'ساندويتش' },
  });
  assert.equal(product.status, 201);
  return { shop: shop.data.shop, product: product.data.product };
}

test('shop order بالمحفظة: خصم عند قبول المحل وتسوية عند التسليم مرة واحدة', async () => {
  const ctx = await startExpansion();
  try {
    const { shop, product } = await makeShop(ctx);
    const pub = await ctx.req('GET', '/api/expansion/shops?category=food');
    assert.equal(pub.data.shops.length, 1);
    assert.equal(pub.data.shops[0].products[0].price_cents, 5000);
    assert.equal(pub.data.shops[0].owner_user_id, undefined, 'صاحب المحل اتسرب في العلن');

    const customerBefore = ctx.balance(1);
    const order = await ctx.req('POST', '/api/expansion/shop-orders', {
      user: 1,
      body: {
        shop_id: shop.id, items: [{ product_id: product.id, qty: 2 }],
        address_label: 'عين شمس، شارع أحمد عصمت', payment_method: 'wallet',
      },
    });
    assert.equal(order.status, 201);
    assert.equal(order.data.shop_order.status, 'pending_shop');
    assert.equal(order.data.shop_order.total_cents, 12000); // 10000 منتجات + 2000 توصيل
    assert.equal(ctx.balance(1), customerBefore, 'اتخصم قبل قبول المحل');
    const orderId = order.data.shop_order.id;

    const strangerAccept = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/shop-accept`, { user: 5 });
    assert.equal(strangerAccept.status, 403);
    const accepted = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/shop-accept`, { user: 4 });
    assert.equal(accepted.data.shop_order.status, 'accepted_shop');
    assert.equal(accepted.data.shop_order.payment_status, 'held');
    assert.equal(ctx.balance(1), customerBefore - 12000);
    assert.equal(ctx.walletTx('shop_debit', 1).length, 1);
    const acceptAgain = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/shop-accept`, { user: 4 });
    assert.equal(acceptAgain.status, 409);
    assert.equal(ctx.balance(1), customerBefore - 12000, 'الخصم اتكرر');

    const requested = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/request-driver`, { user: 4 });
    assert.equal(requested.data.shop_order.status, 'driver_requested');
    const available = await ctx.req('GET', '/api/expansion/shop-orders/available', { user: 2, role: 'driver' });
    assert.equal(available.data.shop_orders.length, 1);
    assert.equal(available.data.shop_orders[0].customer_id, undefined, 'بيانات العميل اتسربت للسواق قبل القبول');
    assert.equal(available.data.shop_orders[0].address_label, null, 'عنوان العميل اتسرب قبل قبول السواق');

    const driverBefore = ctx.balance(2);
    const ownerBefore = ctx.balance(4);
    const driverAccept = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/driver-accept`, { user: 2, role: 'driver' });
    assert.equal(driverAccept.data.shop_order.status, 'accepted_driver');
    const picked = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/picked-up`, { user: 2, role: 'driver' });
    assert.equal(picked.data.shop_order.status, 'picked_up');
    const cancelLate = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/cancel`, { user: 1 });
    assert.equal(cancelLate.status, 409, 'الإلغاء بعد الاستلام من المحل اتقبل');

    const delivered = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/delivered`, { user: 2, role: 'driver' });
    assert.equal(delivered.data.shop_order.status, 'delivered');
    assert.equal(delivered.data.shop_order.payment_status, 'settled');
    assert.equal(ctx.balance(1), customerBefore - 12000, 'العميل اتخصم تاني عند التسليم');
    assert.equal(ctx.balance(2), driverBefore + 1700, 'السواق مخدش التوصيل ناقص العمولة');
    assert.equal(ctx.balance(4), ownerBefore + 10000, 'المحل مخدش قيمة المنتجات');
    assert.equal(ctx.walletTx('shop_credit', 2).length, 1);
    assert.equal(ctx.walletTx('shop_credit', 4).length, 1);
    assert.equal(ctx.state.expansion_payables.length, 0);

    const deliverAgain = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/delivered`, { user: 2, role: 'driver' });
    assert.equal(deliverAgain.status, 409);
    assert.equal(ctx.balance(2), driverBefore + 1700, 'التسوية اتكررت');
    assert.equal(ctx.balance(4), ownerBefore + 10000);
  } finally { await ctx.close(); }
});

test('shop order: إلغاء قبل الاستلام يرد، رصيد ناقص يوقف القبول، وكاش بلا حركة محفظة + payable', async () => {
  const ctx = await startExpansion();
  try {
    const { shop, product } = await makeShop(ctx);
    // إلغاء بعد قبول المحل (قبل pickup) = رد كامل.
    const before = ctx.balance(1);
    const order = await ctx.req('POST', '/api/expansion/shop-orders', {
      user: 1,
      body: { shop_id: shop.id, items: [{ product_id: product.id, qty: 1 }], payment_method: 'wallet' },
    });
    const orderId = order.data.shop_order.id;
    await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/shop-accept`, { user: 4 });
    assert.equal(ctx.balance(1), before - 7000);
    const cancelled = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/cancel`, { user: 1 });
    assert.equal(cancelled.data.shop_order.status, 'cancelled');
    assert.equal(cancelled.data.shop_order.payment_status, 'refunded');
    assert.equal(ctx.balance(1), before, 'الرد متمش بعد الإلغاء');
    const cancelAgain = await ctx.req('POST', `/api/expansion/shop-orders/${orderId}/cancel`, { user: 1 });
    assert.equal(cancelAgain.status, 409);
    assert.equal(ctx.balance(1), before);

    // رصيد العميل مش كفاية: القبول يفشل والطلب يفضل معلقًا من غير خصم.
    const poorOrder = await ctx.req('POST', '/api/expansion/shop-orders', {
      user: 4, // رصيده 1000 قرش بس
      body: { shop_id: shop.id, items: [{ product_id: product.id, qty: 1 }], payment_method: 'wallet' },
    });
    const poorAccept = await ctx.req(
      'POST', `/api/expansion/shop-orders/${poorOrder.data.shop_order.id}/shop-accept`, ADMIN,
    );
    assert.equal(poorAccept.status, 402);
    const poorDetail = await ctx.req('GET', `/api/expansion/shop-orders/${poorOrder.data.shop_order.id}`, { user: 4 });
    assert.equal(poorDetail.data.shop_order.status, 'pending_shop');
    assert.equal(ctx.balance(4), 1000);

    // منتج من محل تاني = رفض.
    const other = await makeShop(ctx, { owner: null, deliveryFee: 1000 });
    const wrongProduct = await ctx.req('POST', '/api/expansion/shop-orders', {
      user: 1,
      body: { shop_id: shop.id, items: [{ product_id: other.product.id, qty: 1 }], payment_method: 'cash' },
    });
    assert.equal(wrongProduct.status, 400);

    // كاش لمحل بلا صاحب: لا حركة محفظة لأي طرف، وقيمة المنتجات payable.
    const balances = [1, 2, 4, 6].map((id) => ctx.balance(id));
    const cashOrder = await ctx.req('POST', '/api/expansion/shop-orders', {
      user: 1,
      body: { shop_id: other.shop.id, items: [{ product_id: other.product.id, qty: 1 }], payment_method: 'cash' },
    });
    const cashId = cashOrder.data.shop_order.id;
    assert.equal(cashOrder.data.shop_order.total_cents, 6000);
    await ctx.req('POST', `/api/expansion/shop-orders/${cashId}/shop-accept`, ADMIN);
    await ctx.req('POST', `/api/expansion/shop-orders/${cashId}/request-driver`, ADMIN);
    await ctx.req('POST', `/api/expansion/shop-orders/${cashId}/driver-accept`, { user: 6 });
    await ctx.req('POST', `/api/expansion/shop-orders/${cashId}/picked-up`, { user: 6 });
    const delivered = await ctx.req('POST', `/api/expansion/shop-orders/${cashId}/delivered`, { user: 6 });
    assert.equal(delivered.data.shop_order.payment_status, 'cash_collected');
    assert.deepEqual([1, 2, 4, 6].map((id) => ctx.balance(id)), balances,
      'طلب الكاش حرّك محفظة');
    assert.equal(ctx.state.expansion_payables.length, 1);
    assert.equal(ctx.state.expansion_payables[0].amount_cents, 5000);
    assert.equal(ctx.state.expansion_payables[0].beneficiary_user_id, null);
    const payables = await ctx.req('GET', '/api/expansion/admin/payables?status=pending', ADMIN);
    assert.equal(payables.data.payables.length, 1);
    const paid = await ctx.req('PATCH', `/api/expansion/admin/payables/${payables.data.payables[0].id}`, {
      ...ADMIN, body: { status: 'paid' },
    });
    assert.equal(paid.data.payable.status, 'paid');
  } finally { await ctx.close(); }
});

test('recurring: CRUD بملكية وmaterialize ينشئ رحلة مجدولة حقيقية من غير ازدواج', async () => {
  const ctx = await startExpansion();
  try {
    const created = await ctx.req('POST', '/api/expansion/recurring', {
      user: 1,
      body: {
        kind: 'university', pickup_label: 'البيت', pickup_lat: 30.13, pickup_lng: 31.32,
        dest_label: 'جامعة عين شمس', dest_lat: 30.07, dest_lng: 31.28,
        weekdays: [0, 1, 2, 3, 4], time_local: '07:30', payment_method: 'cash',
      },
    });
    assert.equal(created.status, 201);
    assert.ok(created.data.recurring.price_estimate_cents >= 1500);
    assert.ok(created.data.recurring.next_run_at, 'مفيش موعد جاي محسوب');
    const templateId = created.data.recurring.id;

    const badKind = await ctx.req('POST', '/api/expansion/recurring', {
      user: 1,
      body: {
        kind: 'gym', pickup_label: 'أ', pickup_lat: 30, pickup_lng: 31,
        dest_label: 'ب', dest_lat: 30.1, dest_lng: 31.1,
        weekdays: [1], time_local: '08:00',
      },
    });
    assert.equal(badKind.status, 400);
    const strangerPatch = await ctx.req('PATCH', `/api/expansion/recurring/${templateId}`, {
      user: 5, body: { time_local: '09:00' },
    });
    assert.equal(strangerPatch.status, 403);

    const scheduledFor = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    const ridesBefore = ctx.state.rides.length;
    const materialized = await ctx.req('POST', `/api/expansion/recurring/${templateId}/materialize`, {
      user: 1, body: { scheduled_for: scheduledFor },
    });
    assert.equal(materialized.status, 201);
    assert.equal(materialized.data.duplicate, false);
    assert.equal(materialized.data.ride.status, 'requested');
    assert.equal(materialized.data.ride.scheduled_for, scheduledFor);
    assert.equal(ctx.state.rides.length, ridesBefore + 1);
    const rideRow = ctx.state.rides.find((r) => r.id === materialized.data.ride.id);
    assert.equal(rideRow.rider_id, 1);
    assert.equal(rideRow.dest_label, 'جامعة عين شمس');
    assert.ok(rideRow.price >= 15);

    const again = await ctx.req('POST', `/api/expansion/recurring/${templateId}/materialize`, {
      user: 1, body: { scheduled_for: scheduledFor },
    });
    assert.equal(again.status, 200);
    assert.equal(again.data.duplicate, true);
    assert.equal(again.data.occurrence.ride_id, materialized.data.ride.id);
    assert.equal(ctx.state.rides.length, ridesBefore + 1, 'اتعملت رحلة مكررة');

    const auto = await ctx.req('POST', `/api/expansion/recurring/${templateId}/materialize`, { user: 1 });
    assert.equal(auto.status, 201);
    assert.ok(new Date(auto.data.occurrence.scheduled_for).getTime() > Date.now());

    const deleted = await ctx.req('DELETE', `/api/expansion/recurring/${templateId}`, { user: 1 });
    assert.equal(deleted.data.recurring.is_active, false);
    const afterDelete = await ctx.req('POST', `/api/expansion/recurring/${templateId}/materialize`, { user: 1 });
    assert.equal(afterDelete.status, 409);
  } finally { await ctx.close(); }
});

test('rentals: عروض، خصم عند قبول العرض، تسوية مرة واحدة، إلغاء قبل البدء يرد، وكاش', async () => {
  const ctx = await startExpansion();
  try {
    const startsAt = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const created = await ctx.req('POST', '/api/expansion/rentals', {
      user: 1,
      body: {
        city: 'القاهرة', starts_at: startsAt, hours: 4,
        offer_cents: 20000, payment_method: 'wallet', notes: 'مشاوير عائلية',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.rental.duration_hours, 4);
    const rentalId = created.data.rental.id;

    const browse = await ctx.req('GET', '/api/expansion/rentals', { user: 2, role: 'driver' });
    assert.equal(browse.data.rentals.length, 1);
    assert.equal(browse.data.rentals[0].notes, undefined, 'ملحوظات صاحب الطلب اتسربت في القائمة');
    assert.equal(browse.data.rentals[0].renter_id, undefined);

    const offerA = await ctx.req('POST', `/api/expansion/rentals/${rentalId}/offers`, {
      user: 2, role: 'driver', body: { price_cents: 18000, message: 'متاح' },
    });
    assert.equal(offerA.status, 201);
    const offerB = await ctx.req('POST', `/api/expansion/rentals/${rentalId}/offers`, {
      user: 6, body: { price_cents: 19000 },
    });
    assert.equal(offerB.status, 201);
    const riderOffer = await ctx.req('POST', `/api/expansion/rentals/${rentalId}/offers`, {
      user: 5, body: { price_cents: 1000 },
    });
    assert.equal(riderOffer.status, 403, 'غير السواق قدر يعرض');

    const renterBefore = ctx.balance(1);
    const driverBefore = ctx.balance(2);
    const accepted = await ctx.req(
      'POST', `/api/expansion/rentals/${rentalId}/offers/${offerA.data.offer.id}/accept`, { user: 1 },
    );
    assert.equal(accepted.data.rental.status, 'accepted');
    assert.equal(accepted.data.rental.agreed_cents, 18000);
    assert.equal(accepted.data.rental.payment_status, 'held');
    assert.equal(ctx.balance(1), renterBefore - 18000);
    assert.equal(ctx.walletTx('rental_debit', 1).length, 1);
    const offers = await ctx.req('GET', `/api/expansion/rentals/${rentalId}/offers`, { user: 1 });
    assert.equal(offers.data.offers.find((o) => o.id === offerB.data.offer.id).status, 'rejected');
    assert.equal(offers.data.offers[0].driver_display_name, 'أحمد س.');

    const earlyDriverComplete = await ctx.req('POST', `/api/expansion/rentals/${rentalId}/complete`, {
      user: 2, role: 'driver',
    });
    assert.equal(earlyDriverComplete.status, 409, 'السواق كمّل قبل البدء');
    const completed = await ctx.req('POST', `/api/expansion/rentals/${rentalId}/complete`, { user: 1 });
    assert.equal(completed.data.rental.status, 'completed');
    assert.equal(completed.data.rental.payment_status, 'settled');
    assert.equal(ctx.balance(2), driverBefore + 15300, 'السواق مخدش الصافي بعد العمولة');
    assert.equal(ctx.balance(1), renterBefore - 18000, 'صاحب الطلب اتخصم تاني');
    const completeAgain = await ctx.req('POST', `/api/expansion/rentals/${rentalId}/complete`, { user: 1 });
    assert.equal(completeAgain.status, 409);
    assert.equal(ctx.balance(2), driverBefore + 15300, 'التسوية اتكررت');

    // إلغاء السواق قبل البدء يرد المحجوز كاملًا.
    const second = await ctx.req('POST', '/api/expansion/rentals', {
      user: 1,
      body: {
        city: 'الجيزة', starts_at: startsAt, days: 1,
        offer_cents: 30000, payment_method: 'wallet',
      },
    });
    const secondOffer = await ctx.req('POST', `/api/expansion/rentals/${second.data.rental.id}/offers`, {
      user: 2, role: 'driver', body: { price_cents: 28000 },
    });
    const beforeSecond = ctx.balance(1);
    await ctx.req(
      'POST',
      `/api/expansion/rentals/${second.data.rental.id}/offers/${secondOffer.data.offer.id}/accept`,
      { user: 1 },
    );
    assert.equal(ctx.balance(1), beforeSecond - 28000);
    const cancelled = await ctx.req('POST', `/api/expansion/rentals/${second.data.rental.id}/cancel`, {
      user: 2, role: 'driver', body: { reason: 'ظرف طارئ' },
    });
    assert.equal(cancelled.data.rental.status, 'cancelled');
    assert.equal(cancelled.data.rental.payment_status, 'refunded');
    assert.equal(ctx.balance(1), beforeSecond, 'المحجوز مرجعش بعد الإلغاء');

    // كاش: لا حركة محفظة في القبول ولا الإكمال.
    const cash = await ctx.req('POST', '/api/expansion/rentals', {
      user: 5,
      body: {
        city: 'القاهرة', starts_at: startsAt, hours: 2,
        offer_cents: 10000, payment_method: 'cash',
      },
    });
    const cashOffer = await ctx.req('POST', `/api/expansion/rentals/${cash.data.rental.id}/offers`, {
      user: 6, body: { price_cents: 9000 },
    });
    const cashBalances = [ctx.balance(5), ctx.balance(6)];
    await ctx.req(
      'POST', `/api/expansion/rentals/${cash.data.rental.id}/offers/${cashOffer.data.offer.id}/accept`,
      { user: 5 },
    );
    const cashDone = await ctx.req('POST', `/api/expansion/rentals/${cash.data.rental.id}/complete`, { user: 5 });
    assert.equal(cashDone.data.rental.payment_status, 'cash_collected');
    assert.equal(cashDone.data.rental.commission_cents, 1350);
    assert.deepEqual([ctx.balance(5), ctx.balance(6)], cashBalances);

    const badRental = await ctx.req('POST', '/api/expansion/rentals', {
      user: 1, body: { city: 'القاهرة', starts_at: startsAt, offer_cents: 1000 },
    });
    assert.equal(badRental.status, 400);
  } finally { await ctx.close(); }
});

test('quick-suggestions من بيانات المستخدم بس + estimate/quote endpoints + تركيب مزدوج', async () => {
  const ctx = await startExpansion();
  try {
    const quick = await ctx.req('GET', '/api/expansion/quick-suggestions', { user: 1 });
    assert.equal(quick.status, 200);
    assert.equal(quick.data.home.label, 'بيتي في عين شمس');
    assert.equal(quick.data.work.label, 'الشغل');
    assert.equal(quick.data.last_ride.dest_label, 'المطار');
    assert.equal(quick.data.frequent_destinations[0].label, 'الجامعة');
    assert.equal(quick.data.frequent_destinations[0].trips_count, 2);
    assert.ok(!JSON.stringify(quick.data).includes('سري'), 'بيانات مستخدم تاني اتسربت');
    assert.ok(quick.data.suggestions.some((s) => s.kind === 'home'));
    assert.ok(quick.data.suggestions.some((s) => s.kind === 'frequent'));

    const unauth = await ctx.req('GET', '/api/expansion/quick-suggestions');
    assert.equal(unauth.status, 401);

    const estimate = await ctx.req(
      'GET',
      '/api/expansion/driver-estimate?hours_per_day=8&days_per_week=6&trips_per_hour=1.5&avg_fare_cents=6000',
    );
    assert.equal(estimate.data.estimate.net_daily_cents, 61200);
    assert.equal(estimate.data.estimate.assumptions.commission_percent, 15);

    const quote = await ctx.req('POST', '/api/expansion/quote', {
      body: {
        kind: 'shop', items: [{ price_cents: 5000, qty: 2 }],
        delivery_fee_cents: 2000,
      },
    });
    assert.equal(quote.data.quote.total_cents, 12000);
    assert.equal(quote.data.quote.driver_earning_cents, 1700);

    // التركيب على الجذر أو /api الاتنين شغالين.
    const alias = await ctx.req('GET', '/expansion/public');
    assert.equal(alias.status, 200);
  } finally { await ctx.close(); }
});
