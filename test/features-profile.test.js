const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createProfileRouter } = require('../src/features-profile');

const ROOT = path.join(__dirname, '..');

function makeUser(overrides = {}) {
  return {
    id: 1,
    full_name: 'محمود راكب',
    phone: '01012345678',
    email: 'rider@example.com',
    password_hash: 'old-hash',
    role: 'rider',
    is_driver: false,
    is_active: true,
    vehicle_model: null,
    vehicle_color: null,
    plate_number: null,
    avatar_data_url: null,
    avatar_updated_at: null,
    city: null,
    driver_types: ['city', 'intercity'],
    driver_verification_status: 'unverified',
    phone_verified: true,
    email_verified: true,
    ...overrides,
  };
}

async function startProfile(t) {
  const state = {
    users: [
      makeUser(),
      makeUser({
        id: 2, full_name: 'مستخدم تاني', phone: '01112345678',
        email: 'taken@example.com',
      }),
      makeUser({
        id: 3, full_name: 'راكب بعربية', phone: '01212345678',
        email: 'car@example.com',
        vehicle_model: 'هيونداي فيرنا', vehicle_color: 'أبيض',
        plate_number: 'أ ب ج 1234',
      }),
      makeUser({
        id: 4, full_name: 'سواق سكة', phone: '01512345678',
        email: 'driver@example.com', role: 'driver', is_driver: true,
        vehicle_model: 'كيا ريو', vehicle_color: 'أسود', plate_number: 'س ص ع 5678',
        driver_verification_status: 'verified',
      }),
    ],
    requests: [],
    nextRequestId: 1,
    otpCodes: new Map(),
    otpSends: [],
    otpFailSend: false,
    notifications: [],
  };

  const findUser = (id) => state.users.find((user) => user.id === id) || null;

  async function one(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ');
    if (text.includes('INSERT INTO contact_change_requests')) {
      const row = {
        id: state.nextRequestId++,
        user_id: params[0],
        channel: params[1],
        new_value: params[2],
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        consumed_at: null,
      };
      state.requests.push(row);
      return { ...row };
    }
    if (text.includes('UPDATE contact_change_requests SET consumed_at') &&
        text.includes('WHERE user_id')) {
      let last = null;
      for (const row of state.requests) {
        if (row.user_id === params[0] && row.channel === params[1] && !row.consumed_at) {
          row.consumed_at = new Date().toISOString();
          last = row;
        }
      }
      return last ? { id: last.id } : null;
    }
    if (text.includes('UPDATE contact_change_requests SET consumed_at')) {
      const row = state.requests.find((item) => item.id === params[0]);
      if (!row) return null;
      row.consumed_at = new Date().toISOString();
      return { id: row.id };
    }
    if (text.includes('DELETE FROM contact_change_requests')) {
      const index = state.requests.findIndex((item) => item.id === params[0]);
      if (index === -1) return null;
      state.requests.splice(index, 1);
      return { id: params[0] };
    }
    if (text.includes('SELECT * FROM contact_change_requests')) {
      const rows = state.requests
        .filter((row) => row.user_id === params[0] && row.channel === params[1] &&
          !row.consumed_at && new Date(row.expires_at).getTime() > Date.now())
        .sort((a, b) => b.id - a.id);
      return rows[0] ? { ...rows[0] } : null;
    }
    if (text.includes('SELECT * FROM users WHERE id')) {
      const user = findUser(params[0]);
      return user ? { ...user } : null;
    }
    if (text.includes('lower(email)')) {
      const user = state.users.find(
        (item) => item.email && item.email.toLowerCase() === params[0] && item.id !== params[1],
      );
      return user ? { id: user.id } : null;
    }
    if (text.includes('FROM users WHERE phone')) {
      const user = state.users.find(
        (item) => item.phone === params[0] && item.id !== params[1],
      );
      return user ? { id: user.id } : null;
    }
    if (text.includes('SET avatar_data_url = $1')) {
      const user = findUser(params[1]);
      if (!user) return null;
      user.avatar_data_url = params[0];
      user.avatar_updated_at = new Date().toISOString();
      return { ...user };
    }
    if (text.includes('SET avatar_data_url = NULL')) {
      const user = findUser(params[0]);
      if (!user) return null;
      user.avatar_data_url = null;
      user.avatar_updated_at = new Date().toISOString();
      return { id: user.id };
    }
    if (text.includes('SET city = $1')) {
      const user = findUser(params[1]);
      if (!user) return null;
      user.city = params[0];
      return { ...user };
    }
    if (text.includes('SET driver_types')) {
      const user = findUser(params[1]);
      if (!user) return null;
      user.driver_types = JSON.parse(params[0]);
      user.is_driver = true;
      if (user.role !== 'admin') user.role = 'driver';
      return { ...user };
    }
    if (text.includes('SET email = $1')) {
      const user = findUser(params[1]);
      if (!user) return null;
      user.email = params[0];
      user.email_verified = true;
      return { ...user };
    }
    if (text.includes('SET phone = $1')) {
      const user = findUser(params[1]);
      if (!user) return null;
      user.phone = params[0];
      user.phone_verified = true;
      return { ...user };
    }
    if (text.includes('SET password_hash = $1')) {
      const user = findUser(params[1]);
      if (!user) return null;
      user.password_hash = params[0];
      return { ...user };
    }
    throw new Error(`fake DB: unhandled SQL: ${text}`);
  }

  async function many(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ');
    if (text.includes('SELECT created_at FROM contact_change_requests')) {
      return state.requests
        .filter((row) => row.user_id === params[0] && row.channel === params[1])
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .slice(0, params[2])
        .map((row) => ({ created_at: row.created_at }));
    }
    throw new Error(`fake DB: unhandled many SQL: ${text}`);
  }

  const otpService = {
    async send(phone, options = {}) {
      if (state.otpFailSend) {
        const err = new Error('مزود الأكواد مش متاح');
        err.status = 502;
        throw err;
      }
      state.otpSends.push({ phone, ...options });
      state.otpCodes.set(
        `${phone}|${options.channel}|${options.purpose}`, '123456',
      );
      return { channel: options.channel, purpose: options.purpose };
    },
    async verify(phone, code, options = {}) {
      const expected = state.otpCodes.get(
        `${phone}|${options.channel}|${options.purpose}`,
      );
      if (!expected) return { ok: false, status: 400, error: 'اطلب كود جديد الأول' };
      if (String(code) !== expected) return { ok: false, status: 400, error: 'الكود غلط' };
      state.otpCodes.delete(`${phone}|${options.channel}|${options.purpose}`);
      return { ok: true };
    },
  };

  function requireAuth(req, res, next) {
    const id = Number(req.headers['x-user-id'] || 1);
    const user = findUser(id);
    if (!user) return res.status(401).json({ error: 'غير مصرح' });
    req.user = { id: user.id, role: user.role };
    if (!req.headers['x-no-dbuser']) req.dbUser = { ...user };
    return next();
  }

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', createProfileRouter({
    query: async () => ({ rows: [] }),
    one,
    many,
    tx: async (fn) => fn(null),
    requireAuth,
    requireAdmin: (req, res, next) => next(),
    publicUser: (user) => ({
      id: user.id, full_name: user.full_name, phone: user.phone,
      email: user.email, role: user.role, is_driver: user.is_driver === true,
    }),
    signToken: (user) => `token-${user.id}-${user.role}`,
    otpService,
    notifier: {
      notifyUser: async (userId, payload) => {
        state.notifications.push({ userId, ...payload });
        return { id: state.notifications.length };
      },
    },
  }));

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function call(method, route, { userId = 1, body, headers = {} } = {}) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-user-id': String(userId),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  return { state, call };
}

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'), Buffer.from([0x10, 0, 0, 0]),
  Buffer.from('WEBPVP8 ', 'ascii'), Buffer.alloc(8),
]);

test('GET profile from dbUser and from DB fallback', async (t) => {
  const { call } = await startProfile(t);

  const withDbUser = await call('GET', '/features/profile', { userId: 4 });
  assert.equal(withDbUser.status, 200);
  assert.equal(withDbUser.data.user.email, 'driver@example.com');
  assert.equal(withDbUser.data.has_avatar, false);
  assert.equal(withDbUser.data.avatar_data_url, null);
  assert.deepEqual(withDbUser.data.driver_types, ['city', 'intercity']);
  assert.equal(withDbUser.data.driver_verification_status, 'verified');

  const fallback = await call('GET', '/features/profile', {
    userId: 1, headers: { 'x-no-dbuser': '1' },
  });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.data.user.id, 1);
  assert.equal(fallback.data.city, null);
});

test('avatar accepts png/jpeg/webp, stores, then deletes', async (t) => {
  const { state, call } = await startProfile(t);

  const png = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: `data:image/png;base64,${PNG_1PX}` },
  });
  assert.equal(png.status, 200);
  assert.equal(png.data.has_avatar, true);
  assert.equal(state.users[0].avatar_data_url, `data:image/png;base64,${PNG_1PX}`);
  assert.ok(state.users[0].avatar_updated_at);

  const jpeg = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: `data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}` },
  });
  assert.equal(jpeg.status, 200);

  const webp = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: `data:image/webp;base64,${WEBP_BYTES.toString('base64')}` },
  });
  assert.equal(webp.status, 200);

  const removed = await call('DELETE', '/features/profile/avatar');
  assert.equal(removed.status, 200);
  assert.equal(removed.data.has_avatar, false);
  assert.equal(state.users[0].avatar_data_url, null);
});

test('avatar rejects oversize, wrong type, and magic mismatch', async (t) => {
  const { state, call } = await startProfile(t);

  const bigPng = Buffer.concat([
    Buffer.from(PNG_1PX, 'base64'),
    Buffer.alloc(300 * 1024), // الإجمالي أكبر من 300KB بعد الفك
  ]);
  const oversize = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: `data:image/png;base64,${bigPng.toString('base64')}` },
  });
  assert.equal(oversize.status, 413);

  const gif = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: `data:image/gif;base64,${PNG_1PX}` },
  });
  assert.equal(gif.status, 400);

  // معلن PNG لكن المحتوى JPEG: الـmagic bytes تكشفه.
  const mismatch = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: `data:image/png;base64,${JPEG_BYTES.toString('base64')}` },
  });
  assert.equal(mismatch.status, 400);

  const garbage = await call('POST', '/features/profile/avatar', {
    body: { image_data_url: 'data:image/png;base64,%%%not-base64%%%' },
  });
  assert.equal(garbage.status, 400);
  assert.equal(state.users[0].avatar_data_url, null);
});

test('city canonicalizes known cities and validates free text', async (t) => {
  const { state, call } = await startProfile(t);

  const known = await call('POST', '/features/profile/city', { body: { city: 'Cairo' } });
  assert.equal(known.status, 200);
  assert.equal(known.data.city, 'القاهرة');

  const arabic = await call('POST', '/features/profile/city', { body: { city: 'عين شمس' } });
  assert.equal(arabic.status, 200);
  assert.equal(state.users[0].city, 'عين شمس');

  for (const bad of ['x', 'مدينة123', 'a'.repeat(61), '', 42]) {
    const rejected = await call('POST', '/features/profile/city', { body: { city: bad } });
    assert.equal(rejected.status, 400, `city=${bad}`);
  }
});

test('driver-types needs activation, activates with vehicle, validates subset', async (t) => {
  const { state, call } = await startProfile(t);

  const noVehicle = await call('POST', '/features/profile/driver-types', {
    userId: 1, body: { types: ['city'] },
  });
  assert.equal(noVehicle.status, 409);
  assert.equal(noVehicle.data.code, 'needs_driver_activation');

  const activated = await call('POST', '/features/profile/driver-types', {
    userId: 3, body: { types: ['intercity', 'city', 'city'] },
  });
  assert.equal(activated.status, 200);
  assert.deepEqual(activated.data.driver_types, ['city', 'intercity']);
  assert.equal(activated.data.role, 'driver');
  assert.equal(activated.data.token, 'token-3-driver');
  assert.equal(state.users[2].is_driver, true);

  const subset = await call('POST', '/features/profile/driver-types', {
    userId: 4, body: { types: ['intercity'] },
  });
  assert.equal(subset.status, 200);
  assert.deepEqual(subset.data.driver_types, ['intercity']);

  for (const bad of [[], ['airport'], 'city', undefined]) {
    const rejected = await call('POST', '/features/profile/driver-types', {
      userId: 4, body: { types: bad },
    });
    assert.equal(rejected.status, 400, `types=${bad}`);
  }
});

test('change-email: duplicate rejected, wrong code, then success', async (t) => {
  const { state, call } = await startProfile(t);

  const duplicate = await call('POST', '/features/profile/change-email', {
    body: { email: 'TAKEN@example.com' },
  });
  assert.equal(duplicate.status, 409);

  const same = await call('POST', '/features/profile/change-email', {
    body: { email: 'rider@example.com' },
  });
  assert.equal(same.status, 400);

  const invalid = await call('POST', '/features/profile/change-email', {
    body: { email: 'not-an-email' },
  });
  assert.equal(invalid.status, 400);

  const sent = await call('POST', '/features/profile/change-email', {
    body: { email: 'New@Example.com' },
  });
  assert.equal(sent.status, 200);
  assert.deepEqual(state.otpSends.at(-1), {
    phone: '01012345678', channel: 'email',
    recipient: 'new@example.com', purpose: 'email_change',
  });
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].new_value, 'new@example.com');

  const wrong = await call('POST', '/features/profile/change-email/confirm', {
    body: { code: '000000' },
  });
  assert.equal(wrong.status, 400);
  assert.equal(state.users[0].email, 'rider@example.com');

  const confirmed = await call('POST', '/features/profile/change-email/confirm', {
    body: { code: '123456' },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.email, 'new@example.com');
  assert.equal(state.users[0].email, 'new@example.com');
  assert.equal(state.users[0].email_verified, true);
  assert.ok(state.requests[0].consumed_at);
  assert.equal(state.notifications.at(-1).type, 'email_changed');
});

test('change-email rate limit: one per minute and five per hour', async (t) => {
  const { state, call } = await startProfile(t);

  const first = await call('POST', '/features/profile/change-email', {
    body: { email: 'a@example.com' },
  });
  assert.equal(first.status, 200);
  const immediate = await call('POST', '/features/profile/change-email', {
    body: { email: 'b@example.com' },
  });
  assert.equal(immediate.status, 429);

  // خمس طلبات في آخر ساعة (آخرها من 5 دقائق) تمنع طلبًا سادسًا.
  state.requests.length = 0;
  for (const minutesAgo of [5, 10, 15, 20, 25]) {
    state.requests.push({
      id: state.nextRequestId++, user_id: 1, channel: 'email',
      new_value: 'x@example.com',
      created_at: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(),
      expires_at: new Date(Date.now() + 60 * 1000).toISOString(),
      consumed_at: new Date().toISOString(),
    });
  }
  const sixth = await call('POST', '/features/profile/change-email', {
    body: { email: 'c@example.com' },
  });
  assert.equal(sixth.status, 429);
});

test('change-phone: normalize, duplicate, wrong code, success with new token', async (t) => {
  const { state, call } = await startProfile(t);

  const duplicate = await call('POST', '/features/profile/change-phone', {
    body: { phone: '+201112345678' },
  });
  assert.equal(duplicate.status, 409);

  const invalid = await call('POST', '/features/profile/change-phone', {
    body: { phone: '01312345678' },
  });
  assert.equal(invalid.status, 400);

  const sent = await call('POST', '/features/profile/change-phone', {
    body: { phone: '+20 101 555 6677' },
  });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.phone, '01015556677');
  // الكود متخزن بمفتاح الرقم الجديد نفسه.
  assert.deepEqual(state.otpSends.at(-1), {
    phone: '01015556677', channel: 'whatsapp', purpose: 'phone_change',
  });

  const wrong = await call('POST', '/features/profile/change-phone/confirm', {
    body: { code: '999999' },
  });
  assert.equal(wrong.status, 400);
  assert.equal(state.users[0].phone, '01012345678');

  const confirmed = await call('POST', '/features/profile/change-phone/confirm', {
    body: { code: '123456' },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.phone, '01015556677');
  assert.equal(confirmed.data.token, 'token-1-rider');
  assert.equal(state.users[0].phone, '01015556677');
  assert.equal(state.users[0].phone_verified, true);
  assert.equal(state.notifications.at(-1).type, 'phone_changed');
});

test('password change by email code, generic error on email mismatch', async (t) => {
  const { state, call } = await startProfile(t);

  const mismatchCode = await call('POST', '/features/profile/password-code', {
    body: { email: 'someone-else@example.com' },
  });
  assert.equal(mismatchCode.status, 400);
  assert.equal(state.otpSends.length, 0);

  const mismatchConfirm = await call('POST', '/features/profile/password', {
    body: {
      email: 'someone-else@example.com', code: '123456',
      new_password: 'new-password-1', confirm_password: 'new-password-1',
    },
  });
  assert.equal(mismatchConfirm.status, 400);
  assert.equal(mismatchConfirm.data.error, mismatchCode.data.error);

  const sent = await call('POST', '/features/profile/password-code', {
    body: { email: 'Rider@Example.com' },
  });
  assert.equal(sent.status, 200);
  assert.deepEqual(state.otpSends.at(-1), {
    phone: '01012345678', channel: 'email',
    recipient: 'rider@example.com', purpose: 'password_change',
  });

  const short = await call('POST', '/features/profile/password', {
    body: {
      email: 'rider@example.com', code: '123456',
      new_password: 'short', confirm_password: 'short',
    },
  });
  assert.equal(short.status, 400);

  const unconfirmed = await call('POST', '/features/profile/password', {
    body: {
      email: 'rider@example.com', code: '123456',
      new_password: 'new-password-1', confirm_password: 'new-password-2',
    },
  });
  assert.equal(unconfirmed.status, 400);

  const wrongCode = await call('POST', '/features/profile/password', {
    body: {
      email: 'rider@example.com', code: '000000',
      new_password: 'new-password-1', confirm_password: 'new-password-1',
    },
  });
  assert.equal(wrongCode.status, 400);
  assert.equal(state.users[0].password_hash, 'old-hash');

  const done = await call('POST', '/features/profile/password', {
    body: {
      email: 'rider@example.com', code: '123456',
      new_password: 'new-password-1', confirm_password: 'new-password-1',
    },
  });
  assert.equal(done.status, 200);
  assert.notEqual(state.users[0].password_hash, 'old-hash');
  assert.equal(await bcrypt.compare('new-password-1', state.users[0].password_hash), true);
  assert.equal(state.notifications.at(-1).type, 'password_changed');
});

test('manifest is installable-shaped with honest icon entries', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8'),
  );
  assert.equal(manifest.name, 'Sikka Safe Speed');
  assert.equal(manifest.short_name, 'Sikka');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.ok(manifest.background_color);
  assert.ok(manifest.theme_color);
  const sizes = manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`);
  assert.ok(sizes.includes('192x192:any'));
  assert.ok(sizes.includes('512x512:any'));
  assert.ok(sizes.includes('512x512:maskable'));
  // الملف الفعلي 800x800، والمقاس الحقيقي مذكور كمان.
  assert.ok(sizes.includes('800x800:any'));
  for (const icon of manifest.icons) {
    assert.equal(icon.src, 'assets/sikka-logo-circle.png');
    assert.ok(fs.existsSync(path.join(ROOT, 'public', icon.src)));
  }
});

test('service worker never caches /api or non-GET and versions its cache', () => {
  const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  assert.match(sw, /CACHE_VERSION/);
  assert.match(sw, /caches\.delete/); // حذف الكاش القديم عند التفعيل
  assert.match(sw, /request\.method !== 'GET'/);
  assert.match(sw, /isApiOrHealth/);
  assert.match(sw, /'\/api\/'/);
  assert.match(sw, /'\/health'/);
  // فحص /api بييجي قبل أي cache.put، والتخزين للأصول الثابتة بس.
  assert.ok(sw.indexOf('isApiOrHealth(url.pathname)') < sw.indexOf('cache.put'));
  assert.match(sw, /isStaticAsset/);
  assert.match(sw, /request\.mode === 'navigate'/); // offline fallback
  assert.match(sw, /caches\.match\('\/index\.html'\)/);
});

test('pwa.js injects install button in the four placements and hides standalone', () => {
  const pwa = fs.readFileSync(path.join(ROOT, 'public/js/pwa.js'), 'utf8');
  // المواضع الأربعة: البداية، الراكب، القائمة الجانبية، السائق/رحلاتي.
  for (const selector of ['#welcome', '#ride', '#sideDrawer', '#drivers', '#history']) {
    assert.ok(pwa.includes(selector), `missing placement ${selector}`);
  }
  assert.match(pwa, /نزّل تطبيق Sikka/);
  assert.match(pwa, /window\.installSikkaApp/);
  assert.match(pwa, /beforeinstallprompt/);
  assert.match(pwa, /appinstalled/);
  assert.match(pwa, /display-mode: standalone/);
  assert.match(pwa, /navigator\.standalone/);
  // إغلاق مؤقت لكل موضع لوحده في sessionStorage.
  assert.match(pwa, /sessionStorage/);
  assert.match(pwa, /sikka-install-dismissed:/);
  // CSS بيتحقن من pwa.js نفسه، وتسجيل الـSW عند load.
  assert.match(pwa, /sikka-pwa-style/);
  assert.match(pwa, /serviceWorker\.register\('\/sw\.js'/);
  assert.match(pwa, /إضافة إلى الشاشة الرئيسية/); // تعليمات iOS/Android
});
