const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createMoneyRouter } = require('../src/features-money');

// Fake DB بنفس أسلوب test/account.test.js: regex على SQL.
// الـ tx هنا بيعمل snapshot ويرجع بيه عند أي throw، زي rollback الحقيقي.
async function startMoney() {
  const users = [
    { id: 1, full_name: 'راكب', phone: '01012345678', email: 'rider@example.com', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 10000, loyalty_points: 250, referral_code: null },
    { id: 2, full_name: 'صاحب', phone: '01112345678', email: 'friend@example.com', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 3000, loyalty_points: 0, referral_code: 'SIKKA-FRIEND' },
    { id: 3, full_name: 'صاحب تاني', phone: '01212345678', email: 'friend2@example.com', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 500, loyalty_points: 0, referral_code: null },
    { id: 4, full_name: 'سواق', phone: '01512345678', email: 'driver@example.com', role: 'driver', is_driver: true, is_active: true, wallet_balance_cents: 5000, loyalty_points: 0, referral_code: null },
    { id: 5, full_name: 'أدمن', phone: '01098765432', email: 'admin@example.com', role: 'admin', is_driver: false, is_active: true, wallet_balance_cents: 0, loyalty_points: 0, referral_code: null },
    { id: 6, full_name: 'غريب', phone: '01198765432', email: 'other@example.com', role: 'rider', is_driver: false, is_active: true, wallet_balance_cents: 10000, loyalty_points: 0, referral_code: null },
  ];
  const rides = [
    { id: 10, rider_id: 1, driver_id: 4, status: 'accepted', price: 60, final_price: 60, payment_method: 'wallet', tip_cents: 0 },
    { id: 11, rider_id: 1, driver_id: 4, status: 'completed', price: 50, final_price: 50, payment_method: 'wallet', tip_cents: 0 },
    { id: 12, rider_id: 1, driver_id: 4, status: 'cancelled', price: 40, final_price: 40, payment_method: 'cash', tip_cents: 0 },
    { id: 13, rider_id: 1, driver_id: 4, status: 'started', price: 90, final_price: null, payment_method: 'cash', tip_cents: 0, loyalty_discount_cents: 1000, coupon_discount_cents: 2000 },
    { id: 15, rider_id: 3, driver_id: 4, status: 'completed', price: 50, final_price: 50, payment_method: 'cash', tip_cents: 0 },
  ];
  const splits = [];
  const shares = [];
  const walletTx = [];
  const loyaltyTx = [
    { id: 1, user_id: 1, ride_id: 11, type: 'earn', points: 50, balance_after: 250, description: 'نقاط رحلة', created_at: new Date().toISOString() },
  ];
  const referrals = [
    { id: 1, referrer_id: 1, referred_id: 2, code: 'SIKKA-OLD001', status: 'rewarded', reward_cents: 2000, ride_id: 11, rewarded_at: new Date().toISOString() },
    { id: 2, referrer_id: 1, referred_id: 3, code: 'SIKKA-OLD001', status: 'pending', reward_cents: 2000, ride_id: null, rewarded_at: null },
  ];
  const withdrawals = [];
  const notifications = [];
  let seq = 100;
  const now = () => new Date().toISOString();
  const dup = () => { const err = new Error('duplicate'); err.code = '23505'; return err; };

  async function one(sql, params = []) {
    if (/COALESCE\(loyalty_points, 0\) AS loyalty_points/.test(sql)) {
      const user = users.find((u) => u.id === params[0]);
      return user ? {
        id: user.id, phone: user.phone, wallet_balance_cents: user.wallet_balance_cents,
        loyalty_points: user.loyalty_points || 0, referral_code: user.referral_code,
      } : null;
    }
    if (/UPDATE users SET referral_code/.test(sql)) {
      if (users.some((u) => u.id !== params[1] && u.referral_code === params[0])) throw dup();
      const user = users.find((u) => u.id === params[1]);
      if (!user || user.referral_code) return null;
      user.referral_code = params[0];
      return { referral_code: user.referral_code };
    }
    if (/FROM referrals WHERE referrer_id/.test(sql)) {
      const mine = referrals.filter((r) => r.referrer_id === params[0]);
      return {
        invited_count: mine.length,
        rewarded_count: mine.filter((r) => r.status === 'rewarded').length,
        pending_count: mine.filter((r) => r.status === 'pending').length,
        reward_cents: mine.filter((r) => r.status === 'rewarded').reduce((a, r) => a + r.reward_cents, 0),
        pending_reward_cents: mine.filter((r) => r.status === 'pending').reduce((a, r) => a + r.reward_cents, 0),
      };
    }
    if (/SELECT \* FROM rides WHERE id = \$1 FOR UPDATE/.test(sql)
      || sql === 'SELECT * FROM rides WHERE id = $1') {
      return rides.find((r) => r.id === params[0]) || null;
    }
    if (/SELECT \* FROM fare_splits WHERE ride_id/.test(sql)) {
      return splits.find((s) => s.ride_id === params[0]) || null;
    }
    if (/INSERT INTO fare_splits/.test(sql)) {
      if (splits.some((s) => s.ride_id === params[0])) throw dup();
      const split = { id: ++seq, ride_id: params[0], created_by: params[1], total_cents: params[2], status: 'open', created_at: now(), updated_at: now() };
      splits.push(split); return split;
    }
    if (/INSERT INTO fare_split_shares/.test(sql)) {
      if (shares.some((s) => (s.split_id === params[0] && s.user_id === params[2]) || s.token === params[5])) throw dup();
      const share = { id: ++seq, split_id: params[0], ride_id: params[1], user_id: params[2], phone: params[3], amount_cents: params[4], status: 'invited', token: params[5], paid_at: null, created_at: now() };
      shares.push(share); return share;
    }
    if (/FROM fare_split_shares s/.test(sql) && /FOR UPDATE/.test(sql)) {
      const share = shares.find((s) => s.id === params[0]);
      if (!share) return null;
      const split = splits.find((s) => s.id === share.split_id);
      const ride = rides.find((r) => r.id === share.ride_id);
      return { ...share, split_status: split.status, created_by: split.created_by, ride_status: ride.status, rider_id: ride.rider_id };
    }
    if (/SELECT wallet_balance_cents FROM users/.test(sql)) {
      const user = users.find((u) => u.id === params[0]);
      return user ? { wallet_balance_cents: user.wallet_balance_cents } : null;
    }
    if (/SELECT id, wallet_balance_cents FROM users WHERE id = \$1 FOR UPDATE/.test(sql)) {
      const user = users.find((u) => u.id === params[0]);
      return user ? { id: user.id, wallet_balance_cents: user.wallet_balance_cents } : null;
    }
    if (/wallet_balance_cents = wallet_balance_cents - \$1/.test(sql)) {
      const user = users.find((u) => u.id === params[1]);
      if (!user || user.wallet_balance_cents < params[0]) return null;
      user.wallet_balance_cents -= params[0];
      return { wallet_balance_cents: user.wallet_balance_cents };
    }
    if (/wallet_balance_cents = wallet_balance_cents \+ \$1/.test(sql)) {
      const user = users.find((u) => u.id === params[1]);
      if (!user) return null;
      user.wallet_balance_cents += params[0];
      return { wallet_balance_cents: user.wallet_balance_cents };
    }
    if (/UPDATE fare_split_shares SET status = 'paid'/.test(sql)) {
      const share = shares.find((s) => s.id === params[0] && s.status === 'invited');
      if (!share) return null;
      share.status = 'paid'; share.paid_at = now();
      return share;
    }
    if (/UPDATE rides SET tip_cents/.test(sql)) {
      const ride = rides.find((r) => r.id === params[1] && !r.tip_cents && r.status === 'completed');
      if (!ride) return null;
      ride.tip_cents = params[0];
      return ride;
    }
    if (/INSERT INTO withdrawal_requests/.test(sql)) {
      const withdrawal = { id: ++seq, user_id: params[0], amount_cents: params[1], wallet_phone: params[2], wallet_provider: params[3], status: 'pending', admin_note: null, created_at: now(), updated_at: now(), processed_at: null };
      withdrawals.push(withdrawal); return withdrawal;
    }
    if (/SELECT \* FROM withdrawal_requests WHERE id = \$1 FOR UPDATE/.test(sql)) {
      return withdrawals.find((w) => w.id === params[0]) || null;
    }
    if (/UPDATE withdrawal_requests/.test(sql) && /SET status = \$1/.test(sql)) {
      const withdrawal = withdrawals.find((w) => w.id === params[2] && w.status === 'pending');
      if (!withdrawal) return null;
      withdrawal.status = params[0];
      if (params[1]) withdrawal.admin_note = params[1];
      withdrawal.processed_at = now(); withdrawal.updated_at = now();
      return withdrawal;
    }
    throw new Error(`Unexpected one() SQL: ${sql}`);
  }

  async function many(sql, params = []) {
    if (/FROM users WHERE phone = ANY/.test(sql)) {
      return users.filter((u) => params[0].includes(u.phone))
        .map((u) => ({ id: u.id, phone: u.phone, is_active: u.is_active }));
    }
    if (/FROM users WHERE id = ANY/.test(sql)) {
      return users.filter((u) => params[0].includes(u.id))
        .sort((a, b) => a.id - b.id)
        .map((u) => ({ id: u.id, wallet_balance_cents: u.wallet_balance_cents }));
    }
    if (/FROM fare_split_shares s/.test(sql) && /fs\.created_by = \$1/.test(sql)) {
      return shares
        .map((s) => {
          const split = splits.find((x) => x.id === s.split_id);
          const ride = rides.find((x) => x.id === s.ride_id);
          return {
            id: s.id, split_id: s.split_id, ride_id: s.ride_id, user_id: s.user_id,
            phone: s.phone, amount_cents: s.amount_cents, share_status: s.status,
            paid_at: s.paid_at, created_at: s.created_at, created_by: split.created_by,
            total_cents: split.total_cents, split_status: split.status,
            ride_status: ride.status, rider_id: ride.rider_id,
          };
        })
        .filter((row) => row.user_id === params[0] || row.created_by === params[0])
        .sort((a, b) => b.id - a.id);
    }
    if (/FROM fare_split_shares WHERE split_id/.test(sql)) {
      return shares.filter((s) => s.split_id === params[0]).sort((a, b) => a.id - b.id);
    }
    if (/FROM loyalty_transactions/.test(sql)) {
      return loyaltyTx.filter((t) => t.user_id === params[0]);
    }
    if (/FROM withdrawal_requests w/.test(sql)) {
      return withdrawals
        .filter((w) => !params[0] || w.status === params[0])
        .sort((a, b) => ((a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)) || b.id - a.id)
        .map((w) => {
          const user = users.find((u) => u.id === w.user_id);
          return { ...w, full_name: user.full_name, user_phone: user.phone, user_email: user.email };
        });
    }
    if (/FROM withdrawal_requests WHERE user_id/.test(sql)) {
      return withdrawals.filter((w) => w.user_id === params[0])
        .sort((a, b) => b.id - a.id).slice(0, params[1]);
    }
    throw new Error(`Unexpected many() SQL: ${sql}`);
  }

  async function query(sql, params = []) {
    if (/INSERT INTO wallet_transactions/.test(sql)) {
      const type = sql.match(/'(split_debit|tip_debit|tip_credit|withdrawal_hold|withdrawal_refund)'/)[1];
      const isWithdrawal = type.startsWith('withdrawal_');
      const item = {
        id: ++seq,
        user_id: params[0],
        ride_id: isWithdrawal ? null : params[1],
        type,
        amount_cents: isWithdrawal ? params[1] : params[2],
        balance_after_cents: isWithdrawal ? params[2] : params[3],
        description: isWithdrawal ? params[3] : params[4],
        created_at: now(),
      };
      // القيد الفريد (user_id, ride_id, type) — وNULL في Postgres مش بيتصادم.
      if (item.ride_id != null && walletTx.some((t) =>
        t.user_id === item.user_id && t.ride_id === item.ride_id && t.type === item.type)) throw dup();
      walletTx.push(item);
      return { rows: [] };
    }
    if (/UPDATE fare_splits SET status = 'settled'/.test(sql)) {
      const split = splits.find((s) => s.id === params[0] && s.status === 'open');
      if (split) { split.status = 'settled'; split.updated_at = now(); }
      return { rows: [] };
    }
    throw new Error(`Unexpected query() SQL: ${sql}`);
  }

  const state = { users, rides, splits, shares, walletTx, loyaltyTx, referrals, withdrawals };
  async function tx(fn) {
    const snapshot = structuredClone(state);
    try {
      return await fn(null);
    } catch (err) {
      for (const key of Object.keys(state)) {
        state[key].length = 0;
        state[key].push(...snapshot[key]);
      }
      throw err;
    }
  }

  const requireAuth = (req, res, next) => {
    const user = users.find((u) => u.id === Number(req.headers['x-user-id'] || 1));
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = { id: user.id, role: user.role };
    req.dbUser = user;
    next();
  };
  const requireAdmin = (req, res, next) =>
    req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admin only' });
  const notifier = {
    notifyUser: async (userId, payload) => { notifications.push({ userId, ...payload }); },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createMoneyRouter({
    query, one, many, tx, requireAuth, requireAdmin, notifier, commissionPercent: 15,
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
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
  const balance = (id) => users.find((u) => u.id === id).wallet_balance_cents;
  return {
    users, rides, splits, shares, walletTx, withdrawals, notifications,
    call, balance, close: () => server.close(),
  };
}

test('fare split: validation, equal shares, pay once, insufficient balance, settled', async (t) => {
  const ctx = await startMoney();
  t.after(ctx.close);

  // تحقق: النفس بصيغة +20، تكرار بعد التطبيع، غير مسجل، رحلة مكتملة، مش صاحب الرحلة، أكتر من 5
  let r = await ctx.call('POST', '/api/rides/10/split', { body: { phones: ['+201012345678'] } });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/rides/10/split', { body: { phones: ['01112345678', '+201112345678'] } });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/rides/10/split', { body: { phones: ['01055555555'] } });
  assert.equal(r.status, 404);
  assert.equal(JSON.stringify(r.data).includes('01055555555'), false);
  r = await ctx.call('POST', '/api/rides/11/split', { body: { phones: ['01112345678'] } });
  assert.equal(r.status, 409); // مكتملة
  r = await ctx.call('POST', '/api/rides/10/split', { user: 2, body: { phones: ['01212345678'] } });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/rides/10/split', {
    body: { phones: ['01112345678', '01212345678', '01512345678', '01098765432', '01198765432', '01055555555'] },
  });
  assert.equal(r.status, 400); // حد 5 مشاركين
  assert.equal(ctx.splits.length, 0);

  // أجرة 60 جنيه على الراكب + اتنين مدعوين = 20 جنيه لكل واحد
  r = await ctx.call('POST', '/api/rides/10/split', { body: { phones: ['01112345678', '+201212345678'] } });
  assert.equal(r.status, 201);
  assert.equal(r.data.fare_total_cents, 6000);
  assert.equal(r.data.split.total_cents, 4000);
  assert.equal(r.data.rider_share_cents, 2000);
  assert.deepEqual(r.data.shares.map((s) => s.amount_cents), [2000, 2000]);
  assert.equal(JSON.stringify(r.data).includes('01112345678'), false); // أرقام مقنّعة
  assert.equal(ctx.shares.every((s) => s.token && s.status === 'invited'), true);
  assert.equal(ctx.notifications.filter((n) => n.type === 'fare_split_invite').length, 2);

  // تقسيم تاني لنفس الرحلة مرفوض
  r = await ctx.call('POST', '/api/rides/10/split', { body: { phones: ['01112345678'] } });
  assert.equal(r.status, 409);

  const [share2, share3] = ctx.shares;
  // مش صاحب الحصة
  r = await ctx.call('POST', `/api/split-shares/${share2.id}/pay`, { user: 3 });
  assert.equal(r.status, 403);
  // رصيد ناقص: صاحب تاني معاه 5 جنيه وحصته 20
  r = await ctx.call('POST', `/api/split-shares/${share3.id}/pay`, { user: 3 });
  assert.equal(r.status, 402);
  assert.equal(ctx.balance(3), 500);
  assert.equal(ctx.shares.find((s) => s.id === share3.id).status, 'invited');
  assert.equal(ctx.walletTx.length, 0);

  // دفع ناجح ثم إعادة دفع دون خصم تاني
  r = await ctx.call('POST', `/api/split-shares/${share2.id}/pay`, { user: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.already_paid, false);
  assert.equal(r.data.split_status, 'open');
  assert.equal(ctx.balance(2), 1000);
  r = await ctx.call('POST', `/api/split-shares/${share2.id}/pay`, { user: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.already_paid, true);
  assert.equal(ctx.balance(2), 1000); // مفيش خصم مكرر
  assert.equal(ctx.walletTx.filter((x) => x.type === 'split_debit').length, 1);
  assert.equal(ctx.walletTx[0].amount_cents, -2000);
  assert.equal(ctx.walletTx[0].balance_after_cents, 1000);
  assert.equal(ctx.walletTx[0].ride_id, 10);

  // عرض التقسيم للمشارك بأرقام مقنّعة، وللغريب ممنوع
  r = await ctx.call('GET', '/api/rides/10/split', { user: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.split.paid_total_cents, 2000);
  assert.equal(r.data.split.unpaid_total_cents, 2000);
  assert.equal(r.data.my_share.paid, true);
  assert.equal(JSON.stringify(r.data).includes('01212345678'), false);
  r = await ctx.call('GET', '/api/rides/10/split', { user: 6 });
  assert.equal(r.status, 403);

  // بعد شحن رصيد صاحب تاني ودفعه، التقسيم يبقى settled
  ctx.users.find((u) => u.id === 3).wallet_balance_cents = 5000;
  r = await ctx.call('POST', `/api/split-shares/${share3.id}/pay`, { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.split_status, 'settled');
  assert.equal(ctx.splits[0].status, 'settled');
  assert.equal(ctx.balance(3), 3000);

  // نظرة عامة المدعو فيها حصته
  r = await ctx.call('GET', '/api/features/money/overview', { user: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.wallet_balance_cents, 1000);
  assert.equal(r.data.splits.length, 1);
  assert.equal(r.data.splits[0].is_mine, true);
  assert.equal(r.data.splits[0].paid, true);
});

test('explicit shares: sum capped by fare, cancelled ride never deducts', async (t) => {
  const ctx = await startMoney();
  t.after(ctx.close);

  // رحلة 13 أجرتها 90 جنيه، وبعد نقاط 10 وكوبون 20 الصافي 60 فقط.
  let r = await ctx.call('POST', '/api/rides/13/split', {
    body: { shares: [{ phone: '01112345678', amount_cents: 4000 }, { phone: '01212345678', amount_cents: 3000 }] },
  });
  assert.equal(r.status, 400); // المجموع 70 > الصافي 60
  assert.equal(ctx.splits.length, 0);

  r = await ctx.call('POST', '/api/rides/13/split', {
    body: { shares: [{ phone: '01112345678', amount_cents: 1000 }] },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.split.total_cents, 1000);
  assert.equal(r.data.rider_share_cents, 5000);

  // الرحلة اتلغت قبل الدفع: لا خصم أبدًا
  ctx.rides.find((ride) => ride.id === 13).status = 'cancelled';
  const share = ctx.shares[0];
  r = await ctx.call('POST', `/api/split-shares/${share.id}/pay`, { user: 2 });
  assert.equal(r.status, 409);
  assert.equal(ctx.balance(2), 3000);
  assert.equal(ctx.walletTx.length, 0);
  assert.equal(ctx.shares[0].status, 'invited');
});

test('tip: completed ride only, once, full amount to driver, insufficient balance safe', async (t) => {
  const ctx = await startMoney();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/rides/10/tip', { body: { amount: 10 } });
  assert.equal(r.status, 409); // لسه مخلصتش
  r = await ctx.call('POST', '/api/rides/11/tip', { body: { amount: 0 } });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/rides/11/tip', { body: { amount: 501 } });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/rides/11/tip', { user: 2, body: { amount: 10 } });
  assert.equal(r.status, 403); // مش صاحب الرحلة

  // رصيد ناقص: راكب رحلة 15 معاه 5 جنيه وعايز يدي 10
  r = await ctx.call('POST', '/api/rides/15/tip', { user: 3, body: { amount: 10 } });
  assert.equal(r.status, 402);
  assert.equal(ctx.balance(3), 500);
  assert.equal(ctx.balance(4), 5000);
  assert.equal(ctx.rides.find((ride) => ride.id === 15).tip_cents, 0);
  assert.equal(ctx.walletTx.length, 0);

  r = await ctx.call('POST', '/api/rides/11/tip', { body: { amount: 15 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.tip_cents, 1500);
  assert.equal(ctx.balance(1), 8500);
  assert.equal(ctx.balance(4), 6500); // كاملة للسواق دون عمولة
  assert.equal(ctx.rides.find((ride) => ride.id === 11).tip_cents, 1500);
  assert.deepEqual(
    ctx.walletTx.map((x) => [x.type, x.user_id, x.amount_cents, x.balance_after_cents]),
    [['tip_debit', 1, -1500, 8500], ['tip_credit', 4, 1500, 6500]],
  );
  assert.equal(ctx.notifications.some((n) => n.userId === 4 && n.type === 'tip_received'), true);

  // مرة واحدة بس
  r = await ctx.call('POST', '/api/rides/11/tip', { body: { amount: 5 } });
  assert.equal(r.status, 409);
  assert.equal(ctx.balance(1), 8500);
  assert.equal(ctx.balance(4), 6500);
  assert.equal(ctx.walletTx.length, 2);
});

test('withdrawal: hold once, rejection refunds once, paid never deducts twice', async (t) => {
  const ctx = await startMoney();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/features/withdrawals', {
    user: 4, body: { amount: 10, wallet_phone: '01512345678', wallet_provider: 'vodafone_cash' },
  });
  assert.equal(r.status, 400); // أقل من الحد الأدنى 20
  r = await ctx.call('POST', '/api/features/withdrawals', {
    user: 4, body: { amount: 100, wallet_phone: '01512345678', wallet_provider: 'vodafone_cash' },
  });
  assert.equal(r.status, 402); // أكتر من الرصيد 50
  r = await ctx.call('POST', '/api/features/withdrawals', {
    user: 4, body: { amount: 30, wallet_phone: '123', wallet_provider: 'vodafone_cash' },
  });
  assert.equal(r.status, 400);
  assert.equal(ctx.balance(4), 5000);
  assert.equal(ctx.withdrawals.length, 0);

  // حجز فوري: 50 - 30 = 20، والتحويل نفسه يدوي
  r = await ctx.call('POST', '/api/features/withdrawals', {
    user: 4, body: { amount: 30, wallet_phone: '+201512345678', wallet_provider: 'vodafone_cash' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.withdrawal.status, 'pending');
  assert.equal(r.data.withdrawal.wallet_phone, '01512345678');
  assert.equal(r.data.manual_transfer, true);
  assert.match(r.data.message, /يدوي/);
  assert.equal(ctx.balance(4), 2000);
  const firstId = r.data.withdrawal.id;
  assert.deepEqual(
    ctx.walletTx.map((x) => [x.type, x.ride_id, x.amount_cents, x.balance_after_cents]),
    [['withdrawal_hold', null, -3000, 2000]],
  );

  // الإدارة بس
  r = await ctx.call('GET', '/api/admin/withdrawals', { user: 4 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', '/api/admin/withdrawals', { user: 5 });
  assert.equal(r.status, 200);
  assert.equal(r.data.withdrawals.length, 1);
  assert.equal(r.data.withdrawals[0].full_name, 'سواق');
  assert.equal(r.data.manual_transfer, true);

  // رفض: المبلغ يرجع مرة واحدة بس
  r = await ctx.call('PATCH', `/api/admin/withdrawals/${firstId}`, {
    user: 5, body: { status: 'rejected', note: 'رقم المحفظة غلط' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.withdrawal.status, 'rejected');
  assert.equal(r.data.withdrawal.admin_note, 'رقم المحفظة غلط');
  assert.equal(ctx.balance(4), 5000);
  r = await ctx.call('PATCH', `/api/admin/withdrawals/${firstId}`, {
    user: 5, body: { status: 'rejected' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.already_processed, true);
  assert.equal(ctx.balance(4), 5000); // مفيش رجوع تاني
  assert.equal(ctx.walletTx.filter((x) => x.type === 'withdrawal_refund').length, 1);
  r = await ctx.call('PATCH', `/api/admin/withdrawals/${firstId}`, {
    user: 5, body: { status: 'paid' },
  });
  assert.equal(r.status, 409); // المرفوض مبيتحولش لمدفوع
  assert.equal(ctx.balance(4), 5000);

  // طلب تاني يتدفع يدويًا: الخصم حصل وقت الحجز بس
  r = await ctx.call('POST', '/api/features/withdrawals', {
    user: 4, body: { amount: 20, wallet_phone: '01512345678', wallet_provider: 'orange_cash' },
  });
  assert.equal(r.status, 201);
  const secondId = r.data.withdrawal.id;
  assert.equal(ctx.balance(4), 3000);
  r = await ctx.call('PATCH', `/api/admin/withdrawals/${secondId}`, {
    user: 5, body: { status: 'paid', note: 'اتحول يدويًا' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.manual_transfer, true);
  assert.match(r.data.message, /يدوي/);
  assert.equal(ctx.balance(4), 3000); // مفيش خصم إضافي
  r = await ctx.call('PATCH', `/api/admin/withdrawals/${secondId}`, {
    user: 5, body: { status: 'paid' },
  });
  assert.equal(r.data.already_processed, true);
  assert.equal(ctx.balance(4), 3000);
  r = await ctx.call('PATCH', `/api/admin/withdrawals/${secondId}`, {
    user: 5, body: { status: 'rejected' },
  });
  assert.equal(r.status, 409);
  assert.equal(ctx.balance(4), 3000);
  assert.equal(ctx.walletTx.filter((x) => x.type === 'withdrawal_hold').length, 2);
  assert.equal(ctx.walletTx.filter((x) => x.type === 'withdrawal_refund').length, 1);

  // طلباتي أنا بس
  r = await ctx.call('GET', '/api/features/withdrawals', { user: 4 });
  assert.equal(r.data.withdrawals.length, 2);
  r = await ctx.call('GET', '/api/features/withdrawals', { user: 1 });
  assert.equal(r.data.withdrawals.length, 0);
});

test('referral code is generated once and persisted; loyalty and overview shapes', async (t) => {
  const ctx = await startMoney();
  t.after(ctx.close);

  let r = await ctx.call('GET', '/api/features/referral');
  assert.equal(r.status, 200);
  assert.match(r.data.code, /^SIKKA-[A-Z0-9]{6}$/);
  assert.equal(ctx.users[0].referral_code, r.data.code); // اتحفظ
  assert.equal(r.data.link_path, `/?ref=${r.data.code}`);
  assert.equal(r.data.invited_count, 2);
  assert.equal(r.data.rewarded_count, 1);
  assert.equal(r.data.pending_count, 1);
  assert.equal(r.data.reward_cents, 2000); // إجمالي اللي اتصرف
  assert.equal(r.data.reward_per_referral_cents, 2000);
  const code = r.data.code;

  r = await ctx.call('GET', '/api/features/referral');
  assert.equal(r.data.code, code); // نفس الكود، مبيتولدش من جديد

  r = await ctx.call('GET', '/api/features/loyalty');
  assert.equal(r.status, 200);
  assert.equal(r.data.points, 250);
  assert.equal(r.data.egp_value_cents, 2500); // 100 نقطة = 10 جنيه
  assert.equal(r.data.redeem_rule.points, 100);
  assert.equal(r.data.redeem_rule.egp, 10);
  assert.equal(r.data.redeem_rule.max_percent_of_fare, 20);
  assert.equal(r.data.transactions.length, 1);

  r = await ctx.call('GET', '/api/features/money/overview');
  assert.equal(r.status, 200);
  assert.equal(r.data.wallet_balance_cents, 10000);
  assert.equal(r.data.loyalty_points, 250);
  assert.equal(r.data.loyalty.egp_value_cents, 2500);
  assert.equal(r.data.referral.code, code);
  assert.equal(r.data.referral.invited_count, 2);
  assert.deepEqual(r.data.withdrawals, []);
  assert.deepEqual(r.data.splits, []);
});
