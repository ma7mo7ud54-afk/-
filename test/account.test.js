const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createAccountRouter, maskPhone, maskEmail } = require('../src/account');
const { createNotifier } = require('../src/notifications');

function makeUser(overrides = {}) {
  return {
    id: 1, full_name: 'محمود بدري', phone: '01012345678', email: 'mahmoud@example.com',
    password_hash: bcrypt.hashSync('old-password', 4), role: 'rider', is_driver: false,
    verified: true, phone_verified: true, email_verified: true, is_active: true,
    vehicle_model: null, vehicle_color: null, plate_number: null,
    emergency_contact_name: null, emergency_contact_phone: null,
    wallet_balance_cents: 5000, ...overrides,
  };
}

function publicUser(u) {
  return {
    id: u.id, full_name: u.full_name, phone: u.phone, email: u.email, role: u.role,
    is_driver: u.is_driver === true || u.role === 'driver',
    vehicle_model: u.vehicle_model, vehicle_color: u.vehicle_color, plate_number: u.plate_number,
    emergency_contact_name: u.emergency_contact_name,
    emergency_contact_phone: u.emergency_contact_phone,
    wallet_balance_cents: u.wallet_balance_cents,
  };
}

async function startAccount() {
  const users = [
    makeUser(),
    makeUser({ id: 2, full_name: 'سواق', phone: '01112345678', email: 'driver@example.com', role: 'driver', is_driver: true }),
    makeUser({ id: 3, full_name: 'أدمن', phone: '01212345678', email: 'admin@example.com', role: 'admin' }),
  ];
  const rides = [
    { id: 10, rider_id: 1, driver_id: 2, status: 'completed', price: 50, final_price: 50, rating: 5, payment_method: 'cash', pickup_label: 'أ', dest_label: 'ب', created_at: new Date().toISOString() },
    { id: 11, rider_id: 1, driver_id: 2, status: 'started', price: 70, final_price: 70, rating: null, payment_method: 'wallet', pickup_label: 'ج', dest_label: 'د', pickup_lat: 27, pickup_lng: 31, dest_lat: 27.1, dest_lng: 31.1, driver_lat: 27.01, driver_lng: 31.01, location_at: new Date().toISOString(), created_at: new Date().toISOString() },
    { id: 12, rider_id: 2, driver_id: 1, status: 'completed', price: 40, final_price: 40, rating: 4, payment_method: 'cash', pickup_label: 'هـ', dest_label: 'و', created_at: new Date().toISOString() },
  ];
  const places = [];
  const notifications = [];
  const support = [];
  const shares = [];
  let seq = 100;

  async function one(sql, params = []) {
    if (/FROM rides WHERE rider_id = \$1 OR driver_id/.test(sql)) {
      const mine = rides.filter((r) => r.rider_id === params[0] || r.driver_id === params[0]);
      const rated = mine.filter((r) => r.driver_id === params[0] && r.rating);
      return {
        rider_trips: mine.filter((r) => r.rider_id === params[0] && r.status === 'completed').length,
        driver_trips: mine.filter((r) => r.driver_id === params[0] && r.status === 'completed').length,
        ratings_count: rated.length,
        rating_avg: rated.length ? rated.reduce((a, r) => a + r.rating, 0) / rated.length : null,
      };
    }
    if (/COUNT\(\*\)::int AS count FROM notifications/.test(sql)) {
      return { count: notifications.filter((n) => n.user_id === params[0] && !n.read_at).length };
    }
    if (/COUNT\(\*\)::int AS count FROM support_messages/.test(sql)) {
      return { count: support.filter((m) => m.user_id === params[0]).length };
    }
    if (/INSERT INTO saved_places/.test(sql)) {
      if (places.some((p) => p.user_id === params[0] && p.name.toLowerCase() === params[1].toLowerCase())) {
        const err = new Error('duplicate'); err.code = '23505'; throw err;
      }
      const place = { id: ++seq, user_id: params[0], name: params[1], label: params[2], lat: params[3], lng: params[4] };
      places.push(place); return place;
    }
    if (/DELETE FROM saved_places/.test(sql)) {
      const index = places.findIndex((p) => p.id === params[0] && p.user_id === params[1]);
      return index >= 0 ? { id: places.splice(index, 1)[0].id } : null;
    }
    if (/UPDATE notifications SET read_at = COALESCE/.test(sql)) {
      const item = notifications.find((n) => n.id === params[0] && n.user_id === params[1]);
      if (!item) return null;
      item.read_at = item.read_at || new Date().toISOString();
      return item;
    }
    if (/UPDATE users SET emergency_contact_name/.test(sql)) {
      const user = users.find((u) => u.id === params[2]);
      user.emergency_contact_name = params[0]; user.emergency_contact_phone = params[1];
      return user;
    }
    if (/SELECT \* FROM rides WHERE id = \$1/.test(sql)) {
      return rides.find((r) => r.id === params[0]) || null;
    }
    if (/INSERT INTO ride_shares/.test(sql)) {
      const share = { id: ++seq, ride_id: params[0], user_id: params[1], token: params[2], expires_at: new Date(Date.now() + 3600e3).toISOString(), revoked_at: null };
      shares.push(share); return share;
    }
    if (/FROM ride_shares/.test(sql)) {
      return shares.find((s) => s.token === params[0] && !s.revoked_at) || null;
    }
    if (/FROM rides r/.test(sql) && /WHERE r\.id = \$1/.test(sql)) {
      const ride = rides.find((r) => r.id === params[0]);
      if (!ride) return null;
      const driver = users.find((u) => u.id === ride.driver_id);
      const rider = users.find((u) => u.id === ride.rider_id);
      return { ...ride, driver_name: driver?.full_name, vehicle_model: driver?.vehicle_model, vehicle_color: driver?.vehicle_color, plate_number: driver?.plate_number, rider_name: rider?.full_name };
    }
    if (/UPDATE users SET full_name|UPDATE users SET .*vehicle|UPDATE users SET .* = \$1/.test(sql) && /RETURNING \*/.test(sql) && !/is_driver = TRUE/.test(sql) && !/role = \$1/.test(sql)) {
      // settings: parse assignments generically from params order is fragile;
      // the router builds sets from object keys; emulate by known fields in sql
      const user = users.find((u) => u.id === params[params.length - 1]);
      const fields = [...sql.matchAll(/(\w+) = \$\d+/g)].map((m) => m[1]);
      fields.forEach((field, i) => { user[field] = params[i]; });
      return user;
    }
    if (/is_driver = TRUE, role = 'driver'/.test(sql)) {
      const user = users.find((u) => u.id === params[3]);
      user.is_driver = true; user.role = 'driver';
      user.vehicle_model = params[0]; user.vehicle_color = params[1]; user.plate_number = params[2];
      return user;
    }
    if (/UPDATE users SET role = \$1/.test(sql)) {
      const user = users.find((u) => u.id === params[1]);
      user.role = params[0];
      if (params[0] === 'driver') user.is_driver = true;
      return user;
    }
    if (/INSERT INTO support_messages/.test(sql)) {
      const item = { id: ++seq, user_id: params[0], category: params[1], message: params[2], status: 'open', admin_reply: null, created_at: new Date().toISOString() };
      support.push(item); return item;
    }
    if (/UPDATE support_messages/.test(sql)) {
      const item = support.find((m) => m.id === params[2]);
      if (!item) return null;
      if (params[0]) item.status = params[0];
      if (params[1]) item.admin_reply = params[1];
      return item;
    }
    if (/INSERT INTO notifications/.test(sql)) {
      if (params[4] && notifications.some((n) => n.dedupe_key === params[4])) return null;
      const item = { id: ++seq, user_id: params[0], type: params[1], message: params[2], ride_id: params[3], dedupe_key: params[4], read_at: null, created_at: new Date().toISOString() };
      notifications.push(item); return item;
    }
    throw new Error(`Unexpected one() SQL: ${sql}`);
  }

  async function many(sql, params = []) {
    if (/FROM rides r/.test(sql) && /perspective/.test(sql)) {
      return rides.filter((r) => r.rider_id === params[0] || r.driver_id === params[0])
        .map((r) => ({ ...r, perspective: r.rider_id === params[0] ? 'rider' : 'driver', rider_name: 'راكب', driver_name: 'سواق' }));
    }
    if (/FROM saved_places/.test(sql)) return places.filter((p) => p.user_id === params[0]);
    if (/FROM notifications/.test(sql)) return notifications.filter((n) => n.user_id === params[0]);
    if (/FROM support_messages s/.test(sql)) {
      return support.filter((m) => !params[0] || m.status === params[0])
        .map((m) => ({ ...m, full_name: users.find((u) => u.id === m.user_id).full_name, phone: '010', email: 'a@b.c' }));
    }
    if (/FROM support_messages/.test(sql)) return support.filter((m) => m.user_id === params[0]);
    if (/FROM users/.test(sql) && /role = 'driver'/.test(sql)) {
      return users.filter((u) => u.role === 'driver' && u.is_active).map((u) => ({ id: u.id }));
    }
    throw new Error(`Unexpected many() SQL: ${sql}`);
  }

  async function query(sql, params = []) {
    if (/UPDATE notifications SET read_at = NOW\(\)/.test(sql)) {
      notifications.filter((n) => n.user_id === params[0] && !n.read_at)
        .forEach((n) => { n.read_at = new Date().toISOString(); });
      return { rows: [] };
    }
    if (/UPDATE ride_shares SET revoked_at/.test(sql)) {
      shares.filter((s) => s.ride_id === params[0] && s.user_id === params[1])
        .forEach((s) => { s.revoked_at = new Date().toISOString(); });
      return { rows: [] };
    }
    if (/UPDATE users SET password_hash/.test(sql)) {
      users.find((u) => u.id === params[1]).password_hash = params[0];
      return { rows: [] };
    }
    throw new Error(`Unexpected query() SQL: ${sql}`);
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

  const app = express();
  app.use(express.json());
  app.use('/api', createAccountRouter({
    query, one, many, tx: async (fn) => fn(null),
    requireAuth, requireAdmin, publicUser,
    signToken: (user) => `token-${user.id}-${user.role}`,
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
  return { users, rides, places, notifications, support, shares, one, many, call, close: () => server.close() };
}

test('masking helpers hide most of phone and email', () => {
  assert.equal(maskPhone('01012345678'), '0101•••678');
  assert.equal(maskEmail('mahmoud@example.com'), 'ma•••@example.com');
});

test('profile returns real rating, trips, masked contacts and unread count', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  ctx.notifications.push({ id: 1, user_id: 1, type: 'x', message: 'أ', read_at: null });
  const { status, data } = await ctx.call('GET', '/api/account/profile');
  assert.equal(status, 200);
  assert.equal(data.rating, 4); // تقييمه كسائق في رحلة 12
  assert.equal(data.ratings_count, 1);
  assert.equal(data.rider_trips, 1);
  assert.equal(data.driver_trips, 1);
  assert.equal(data.masked_phone, '0101•••678');
  assert.equal(data.unread_notifications, 1);
});

test('saved places CRUD with validation, duplicate name and ownership', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  let r = await ctx.call('POST', '/api/account/saved-places', { body: { name: 'البيت', label: 'أسيوط', lat: 27.18, lng: 31.18 } });
  assert.equal(r.status, 201);
  const id = r.data.place.id;
  r = await ctx.call('POST', '/api/account/saved-places', { body: { name: 'البيت', label: 'مكان تاني', lat: 27, lng: 31 } });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/account/saved-places', { body: { name: 'غلط', label: 'x', lat: 999, lng: 31 } });
  assert.equal(r.status, 400);
  r = await ctx.call('GET', '/api/account/saved-places');
  assert.equal(r.data.places.length, 1);
  r = await ctx.call('DELETE', `/api/account/saved-places/${id}`, { user: 2 });
  assert.equal(r.status, 404); // لا يحذف مكان غيره
  r = await ctx.call('DELETE', `/api/account/saved-places/${id}`);
  assert.equal(r.status, 200);
});

test('notifications list, mark one and read all', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  ctx.notifications.push(
    { id: 1, user_id: 1, type: 'ride_accepted', message: 'قبل', ride_id: 11, read_at: null, created_at: new Date().toISOString() },
    { id: 2, user_id: 1, type: 'offer_received', message: 'عرض', ride_id: 11, read_at: null, created_at: new Date().toISOString() },
    { id: 3, user_id: 2, type: 'x', message: 'غيره', read_at: null, created_at: new Date().toISOString() },
  );
  let r = await ctx.call('GET', '/api/account/notifications');
  assert.equal(r.data.notifications.length, 2);
  assert.equal(r.data.unread_count, 2);
  r = await ctx.call('POST', '/api/account/notifications/1/read');
  assert.equal(r.data.unread_count, 1);
  r = await ctx.call('POST', '/api/account/notifications/3/read');
  assert.equal(r.status, 404);
  r = await ctx.call('POST', '/api/account/notifications/read-all');
  assert.equal(r.data.unread_count, 0);
});

test('notifier saves once per dedupe key and broadcasts with unread count', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  const sent = [];
  const notifier = createNotifier({
    one: ctx.one, many: ctx.many,
    emitToUser: (userId, event, data) => sent.push({ userId, event, data }),
    logger: { error() {} },
  });
  const ride = { id: 11, rider_id: 1, driver_id: 2, status: 'accepted' };
  await notifier.notifyRideParties(ride, 'ride_accepted', 'السواق قبل الرحلة');
  await notifier.notifyRideParties(ride, 'ride_accepted', 'السواق قبل الرحلة');
  assert.equal(ctx.notifications.length, 2); // راكب + سائق، دون ازدواج
  assert.equal(sent.length, 2);
  assert.equal(sent[0].data.unread_count, 1);
  // عرض سعر جديد بسعر مختلف يصل، ونفس السعر لا يتكرر
  await notifier.notifyUser(1, { type: 'offer_received', message: 'عرض 60', rideId: 11, dedupeKey: 'offer:5:price:60:user:1' });
  await notifier.notifyUser(1, { type: 'offer_received', message: 'عرض 60', rideId: 11, dedupeKey: 'offer:5:price:60:user:1' });
  await notifier.notifyUser(1, { type: 'offer_received', message: 'عرض 55', rideId: 11, dedupeKey: 'offer:5:price:55:user:1' });
  assert.equal(ctx.notifications.filter((n) => n.user_id === 1).length, 3);
  // إشعار السائقين بطلب جديد
  await notifier.notifyDrivers({
    type: 'ride_requested', message: 'طلب جديد', rideId: 99,
    dedupeKeyFor: (id) => `ride:99:ride_requested:user:${id}`,
  });
  assert.equal(ctx.notifications.filter((n) => n.type === 'ride_requested').length, 1);
});

test('emergency contact validation and ride share lifecycle', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  let r = await ctx.call('PATCH', '/api/account/emergency-contact', { body: { name: 'أخي', phone: '123' } });
  assert.equal(r.status, 400);
  r = await ctx.call('PATCH', '/api/account/emergency-contact', { body: { name: 'أخي', phone: '+201012345678' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.emergency_contact_phone, '01012345678');

  r = await ctx.call('POST', '/api/account/rides/10/share'); // مكتملة
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/account/rides/11/share', { user: 3 }); // ليس طرفًا
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/account/rides/11/share');
  assert.equal(r.status, 201);
  const token = r.data.share.token;
  r = await ctx.call('GET', `/api/share/${token}`, { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.ride.status, 'started');
  assert.equal(r.data.ride.rider_name, 'محمود بدري');
  assert.equal(JSON.stringify(r.data).includes('01012345678'), false); // لا أرقام موبايل
  r = await ctx.call('DELETE', '/api/account/rides/11/share');
  assert.equal(r.status, 200);
  r = await ctx.call('GET', `/api/share/${token}`, { user: 3 });
  assert.equal(r.status, 404);
});

test('settings, password change and vehicle guard', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  let r = await ctx.call('PATCH', '/api/account/settings', { body: { vehicle_model: 'فيرنا' } });
  assert.equal(r.status, 403); // راكب لم يفعّل وضع السائق
  r = await ctx.call('PATCH', '/api/account/settings', { body: { full_name: 'محمود ب.' } });
  assert.equal(r.status, 200);
  assert.equal(ctx.users[0].full_name, 'محمود ب.');

  r = await ctx.call('POST', '/api/account/change-password', {
    body: { current_password: 'wrong', new_password: 'new-password', confirm_password: 'new-password' },
  });
  assert.equal(r.status, 401);
  r = await ctx.call('POST', '/api/account/change-password', {
    body: { current_password: 'old-password', new_password: 'short', confirm_password: 'short' },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/account/change-password', {
    body: { current_password: 'old-password', new_password: 'new-password', confirm_password: 'new-password' },
  });
  assert.equal(r.status, 200);
  assert.equal(bcrypt.compareSync('new-password', ctx.users[0].password_hash), true);
});

test('driver mode enable and switch keep the same account and wallet', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  let r = await ctx.call('POST', '/api/account/mode', { body: { mode: 'driver' } });
  assert.equal(r.status, 409);
  assert.equal(r.data.needs_driver_activation, true);

  r = await ctx.call('POST', '/api/account/driver/enable', { body: { vehicle_model: 'فيرنا' } });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/account/driver/enable', {
    body: { vehicle_model: 'هيونداي فيرنا', vehicle_color: 'أبيض', plate_number: 'أ ب ج 1234' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'driver');
  assert.equal(r.data.user.is_driver, true);
  assert.equal(r.data.user.wallet_balance_cents, 5000); // المحفظة كما هي
  assert.equal(r.data.token, 'token-1-driver');

  r = await ctx.call('POST', '/api/account/mode', { body: { mode: 'rider' } });
  assert.equal(r.data.user.role, 'rider');
  assert.equal(r.data.user.is_driver, true); // يظل مفعّلًا
  r = await ctx.call('POST', '/api/account/mode', { body: { mode: 'driver' } });
  assert.equal(r.data.user.role, 'driver');

  r = await ctx.call('POST', '/api/account/driver/enable', {
    user: 3, body: { vehicle_model: 'x', vehicle_color: 'y', plate_number: 'z' },
  });
  assert.equal(r.status, 403); // الأدمن لا يتحول
});

test('support messages: create, list own, admin reply and status', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  let r = await ctx.call('POST', '/api/account/support', { body: { category: 'ride', message: 'قصيرة؟ لا دي أطول من خمسة' } });
  assert.equal(r.status, 201);
  assert.match(r.data.info, /مش فوري/);
  const id = r.data.message.id;
  r = await ctx.call('POST', '/api/account/support', { body: { category: 'bad', message: 'رسالة صالحة الطول' } });
  assert.equal(r.status, 400);
  r = await ctx.call('GET', '/api/account/support', { user: 2 });
  assert.equal(r.data.messages.length, 0);
  r = await ctx.call('GET', '/api/admin/support', { user: 1 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', '/api/admin/support', { user: 3 });
  assert.equal(r.data.messages.length, 1);
  r = await ctx.call('PATCH', `/api/admin/support/${id}`, {
    user: 3, body: { status: 'resolved', admin_reply: 'تم حل المشكلة' },
  });
  assert.equal(r.status, 200);
  r = await ctx.call('GET', '/api/account/support');
  assert.equal(r.data.messages[0].status, 'resolved');
  assert.equal(r.data.messages[0].admin_reply, 'تم حل المشكلة');
});

test('history returns rides from both perspectives', async (t) => {
  const ctx = await startAccount();
  t.after(ctx.close);
  const r = await ctx.call('GET', '/api/account/history');
  assert.equal(r.status, 200);
  assert.equal(r.data.rides.length, 3);
  assert.equal(r.data.rides.find((ride) => ride.id === 12).perspective, 'driver');
  assert.equal(r.data.rides.find((ride) => ride.id === 10).perspective, 'rider');
});
