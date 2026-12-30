const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const {
  createCommsRouter,
  COMMS_SCHEMA_SQL,
  ensureCommsSchema,
  estimateEta,
  publicShareLocation,
} = require('../src/features-comms');
const {
  createPushService,
  createPushNotificationHook,
  generateVapidKeys,
} = require('../src/push');

// Fake DB بنفس أسلوب test/features-money.test.js: regex على SQL،
// وtx يعمل snapshot ويرجع به عند أي throw. الوقت قابل للتقدم يدويًا.
async function startComms({ pushEnv = {}, fetchImpl, limits } = {}) {
  let nowMs = Date.now();
  const now = () => nowMs;
  const iso = (ms) => new Date(ms).toISOString();

  const users = [
    { id: 1, full_name: 'راكب', phone: '01012345678', role: 'rider', is_driver: false, is_active: true },
    { id: 2, full_name: 'سواق', phone: '01512345678', role: 'driver', is_driver: true, is_active: true },
    { id: 3, full_name: 'غريب', phone: '01198765432', role: 'rider', is_driver: false, is_active: true },
  ];
  const rides = [
    {
      id: 10, rider_id: 1, driver_id: 2, status: 'accepted',
      pickup_lat: 30.0444, pickup_lng: 31.2357, dest_lat: 30.1, dest_lng: 31.3,
      driver_lat: null, driver_lng: null, location_at: null, completed_at: null,
    },
    {
      id: 11, rider_id: 1, driver_id: 2, status: 'started',
      pickup_lat: 30.0444, pickup_lng: 31.2357, dest_lat: 30.1, dest_lng: 31.3,
      driver_lat: null, driver_lng: null, location_at: null, completed_at: null,
    },
    {
      id: 12, rider_id: 1, driver_id: 2, status: 'completed',
      pickup_lat: 30.0444, pickup_lng: 31.2357, dest_lat: 30.1, dest_lng: 31.3,
      driver_lat: 30.1, driver_lng: 31.3, location_at: iso(nowMs - 3600e3),
      completed_at: iso(nowMs - 3600e3),
    },
    {
      id: 13, rider_id: 1, driver_id: 2, status: 'cancelled',
      pickup_lat: 30.0444, pickup_lng: 31.2357, dest_lat: 30.1, dest_lng: 31.3,
      driver_lat: null, driver_lng: null, location_at: null, completed_at: null,
    },
    {
      id: 14, rider_id: 1, driver_id: null, status: 'requested',
      pickup_lat: 30.0444, pickup_lng: 31.2357, dest_lat: 30.1, dest_lng: 31.3,
      driver_lat: null, driver_lng: null, location_at: null, completed_at: null,
    },
    {
      id: 15, rider_id: 1, driver_id: 2, status: 'completed',
      pickup_lat: 30.0444, pickup_lng: 31.2357, dest_lat: 30.1, dest_lng: 31.3,
      driver_lat: null, driver_lng: null, location_at: null,
      completed_at: iso(nowMs - 48 * 3600e3),
    },
  ];
  const messages = [];
  const calls = [];
  const signals = [];
  const locations = [];
  const pushSubs = [];
  const events = [];
  let seq = 100;

  async function one(sql, params = []) {
    if (sql === 'SELECT * FROM rides WHERE id = $1') {
      return rides.find((r) => r.id === params[0]) || null;
    }
    if (/FROM ride_messages/.test(sql) && /client_message_id = \$3/.test(sql)) {
      return messages.find((m) => m.ride_id === params[0]
        && m.sender_id === params[1] && m.client_message_id === params[2]) || null;
    }
    if (/INSERT INTO ride_messages/.test(sql)) {
      if (params[4] && messages.some((m) => m.ride_id === params[0]
        && m.sender_id === params[1] && m.client_message_id === params[4])) {
        const err = new Error('duplicate'); err.code = '23505'; throw err;
      }
      const row = {
        id: ++seq, ride_id: params[0], sender_id: params[1], recipient_id: params[2],
        body: params[3], client_message_id: params[4], read_at: null, created_at: params[5],
      };
      messages.push(row); return row;
    }
    if (/COUNT\(\*\)::int AS count FROM ride_messages/.test(sql)) {
      return {
        count: messages.filter((m) => m.ride_id === params[0]
          && m.recipient_id === params[1] && !m.read_at).length,
      };
    }
    if (sql === 'SELECT * FROM ride_calls WHERE id = $1') {
      return calls.find((c) => c.id === params[0]) || null;
    }
    if (/FROM ride_calls/.test(sql) && /status IN \('ringing', 'active'\)/.test(sql)) {
      return calls.filter((c) => c.ride_id === params[0]
        && ['ringing', 'active'].includes(c.status))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null;
    }
    if (/INSERT INTO ride_calls/.test(sql)) {
      const row = {
        id: params[0], ride_id: params[1], caller_id: params[2], callee_id: params[3],
        status: 'ringing', end_reason: null, created_at: params[4], expires_at: params[5],
        answered_at: null, ended_at: null, updated_at: params[4],
      };
      calls.push(row); return row;
    }
    if (/UPDATE ride_calls SET/.test(sql)) {
      const row = calls.find((c) => c.id === params[0] && params[7].includes(c.status));
      if (!row) return null;
      row.status = params[1];
      if (params[2]) row.answered_at = params[2];
      if (params[3]) row.ended_at = params[3];
      if (params[4]) row.end_reason = params[4];
      if (params[5]) row.expires_at = params[5];
      row.updated_at = params[6];
      return row;
    }
    if (/INSERT INTO call_signals/.test(sql)) {
      const row = {
        id: ++seq, call_id: params[0], ride_id: params[1], sender_id: params[2],
        recipient_id: params[3], kind: params[4],
        payload: params[5] === null ? null : JSON.parse(params[5]),
        created_at: params[6], expires_at: params[7],
      };
      signals.push(row); return row;
    }
    if (sql === 'SELECT * FROM ride_locations WHERE ride_id = $1') {
      return locations.find((l) => l.ride_id === params[0]) || null;
    }
    if (/UPDATE rides SET driver_lat/.test(sql)) {
      const ride = rides.find((r) => r.id === params[3]
        && r.driver_id === params[4] && params[5].includes(r.status));
      if (!ride) return null;
      ride.driver_lat = params[0]; ride.driver_lng = params[1]; ride.location_at = params[2];
      return { id: ride.id };
    }
    if (/INSERT INTO ride_locations/.test(sql)) {
      let row = locations.find((l) => l.ride_id === params[0]);
      const values = {
        ride_id: params[0], driver_id: params[1], lat: params[2], lng: params[3],
        heading: params[4], speed_mps: params[5], accuracy_m: params[6],
        recorded_at: params[7], updated_at: params[8],
      };
      if (row) Object.assign(row, values);
      else { row = values; locations.push(row); }
      return row;
    }
    if (/INSERT INTO push_subscriptions/.test(sql)) {
      let row = pushSubs.find((s) => s.endpoint === params[1]);
      const values = {
        user_id: params[0], endpoint: params[1], p256dh: params[2], auth: params[3],
        expiration_time: params[4], user_agent: params[5], updated_at: params[6],
      };
      if (row) Object.assign(row, values);
      else {
        row = {
          id: ++seq, ...values, created_at: params[6],
          last_success_at: null, last_failure_at: null,
        };
        pushSubs.push(row);
      }
      return row;
    }
    throw new Error(`Unexpected one() SQL: ${sql}`);
  }

  async function many(sql, params = []) {
    if (/FROM ride_messages WHERE ride_id = \$1 AND id > \$2/.test(sql)) {
      return messages.filter((m) => m.ride_id === params[0] && m.id > params[1])
        .sort((a, b) => a.id - b.id).slice(0, params[2]);
    }
    if (/FROM ride_messages WHERE ride_id = \$1 AND id < \$2/.test(sql)) {
      return messages.filter((m) => m.ride_id === params[0] && m.id < params[1])
        .sort((a, b) => b.id - a.id).slice(0, params[2]);
    }
    if (/FROM ride_messages WHERE ride_id = \$1/.test(sql)) {
      return messages.filter((m) => m.ride_id === params[0])
        .sort((a, b) => b.id - a.id).slice(0, params[1]);
    }
    if (/FROM call_signals/.test(sql)) {
      return signals.filter((s) => s.call_id === params[0]
        && s.recipient_id === params[1] && s.id > params[2])
        .sort((a, b) => a.id - b.id).slice(0, 200);
    }
    if (/FROM push_subscriptions WHERE user_id/.test(sql)) {
      return pushSubs.filter((s) => s.user_id === params[0])
        .sort((a, b) => b.id - a.id);
    }
    throw new Error(`Unexpected many() SQL: ${sql}`);
  }

  async function query(sql, params = []) {
    if (/UPDATE ride_messages SET read_at/.test(sql)) {
      let rowCount = 0;
      for (const m of messages) {
        if (m.ride_id === params[1] && m.recipient_id === params[2] && !m.read_at
          && (params[3] === null || m.id <= params[3])) {
          m.read_at = params[0]; rowCount += 1;
        }
      }
      return { rows: [], rowCount };
    }
    if (/DELETE FROM call_signals WHERE call_id/.test(sql)) {
      const before = signals.length;
      for (let i = signals.length - 1; i >= 0; i -= 1) {
        if (signals[i].call_id === params[0]) signals.splice(i, 1);
      }
      return { rows: [], rowCount: before - signals.length };
    }
    if (/DELETE FROM call_signals WHERE expires_at/.test(sql)) {
      for (let i = signals.length - 1; i >= 0; i -= 1) {
        if (signals[i].expires_at < params[0]) signals.splice(i, 1);
      }
      return { rows: [], rowCount: 0 };
    }
    if (/DELETE FROM push_subscriptions WHERE user_id = \$1 AND endpoint/.test(sql)) {
      const idx = pushSubs.findIndex((s) => s.user_id === params[0] && s.endpoint === params[1]);
      if (idx >= 0) pushSubs.splice(idx, 1);
      return { rows: [], rowCount: idx >= 0 ? 1 : 0 };
    }
    if (/DELETE FROM push_subscriptions WHERE user_id = \$1 AND id/.test(sql)) {
      const idx = pushSubs.findIndex((s) => s.user_id === params[0] && s.id === params[1]);
      if (idx >= 0) pushSubs.splice(idx, 1);
      return { rows: [], rowCount: idx >= 0 ? 1 : 0 };
    }
    if (/DELETE FROM push_subscriptions WHERE id/.test(sql)) {
      const idx = pushSubs.findIndex((s) => s.id === params[0]);
      if (idx >= 0) pushSubs.splice(idx, 1);
      return { rows: [], rowCount: idx >= 0 ? 1 : 0 };
    }
    if (/UPDATE push_subscriptions SET last_(success|failure)_at/.test(sql)) {
      const row = pushSubs.find((s) => s.id === params[0]);
      if (row) {
        if (sql.includes('last_success_at')) row.last_success_at = params[1];
        else row.last_failure_at = params[1];
        row.updated_at = params[1];
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    throw new Error(`Unexpected query() SQL: ${sql}`);
  }

  const state = { rides, messages, calls, signals, locations, pushSubs };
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
    (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admin only' }));
  const emitToUser = (userId, event, data) => events.push({ userId, event, data });
  const pushService = createPushService({
    query, one, many, env: pushEnv, fetchImpl, now, logger: { error: () => {} },
  });

  const app = express();
  app.use(express.json());
  app.use('/api', createCommsRouter({
    query, one, many, tx, requireAuth, requireAdmin,
    notifier: { notifyUser: async () => null },
    emitToUser, pushService, env: {}, now, limits,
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
  return {
    users, rides, messages, calls, signals, locations, pushSubs, events,
    pushService, call, advance: (ms) => { nowMs += ms; },
    close: () => server.close(),
  };
}

function makeSubscription(endpoint = 'https://push.example.com/sub/abc') {
  const ecdh = crypto.createECDH('prime256v1');
  const publicBytes = ecdh.generateKeys();
  const authBytes = crypto.randomBytes(16);
  return {
    ecdh,
    publicBytes,
    authBytes,
    subscription: {
      endpoint,
      expirationTime: null,
      keys: {
        p256dh: publicBytes.toString('base64url'),
        auth: authBytes.toString('base64url'),
      },
    },
  };
}

// فك تشفير aes128gcm من جهة المستقبِل للتحقق أن التنفيذ قياسي فعلًا.
function decryptPushBody(body, receiver) {
  const salt = body.subarray(0, 16);
  const idLength = body[20];
  const senderPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  const shared = receiver.ecdh.computeSecret(senderPublic);
  const hkdf = (ikm, saltValue, info, length) =>
    Buffer.from(crypto.hkdfSync('sha256', ikm, saltValue, info, length));
  const ikm = hkdf(shared, receiver.authBytes, Buffer.concat([
    Buffer.from('WebPush: info\0'), receiver.publicBytes, senderPublic,
  ]), 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0) end -= 1;
  assert.equal(padded[end - 1], 0x02);
  return JSON.parse(padded.subarray(0, end - 1).toString('utf8'));
}

test('chat: ownership, length, dedupe, pagination, read receipts, quick messages, grace window', async (t) => {
  const ctx = await startComms();
  t.after(ctx.close);

  // طرف ثالث لا يقرأ ولا يرسل
  let r = await ctx.call('GET', '/api/rides/10/messages', { user: 3 });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/rides/10/messages', { user: 3, body: { body: 'أهلًا' } });
  assert.equal(r.status, 403);
  assert.equal(ctx.messages.length, 0);

  // طول وفراغ
  r = await ctx.call('POST', '/api/rides/10/messages', { body: { body: '   ' } });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/rides/10/messages', { body: { body: 'x'.repeat(1001) } });
  assert.equal(r.status, 400);

  // إرسال ناجح + SSE للسواق فقط وبلا أرقام
  r = await ctx.call('POST', '/api/rides/10/messages', {
    body: { body: 'أنا واقف عند المدخل', client_message_id: 'c-1' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.message.sender_role, 'rider');
  const firstId = r.data.message.id;
  const sse = ctx.events.filter((e) => e.event === 'ride_message');
  assert.equal(sse.length, 1);
  assert.equal(sse[0].userId, 2);
  assert.equal(JSON.stringify(sse[0].data).includes('01012345678'), false);
  assert.equal(JSON.stringify(sse[0].data).includes('01512345678'), false);

  // إعادة بنفس client_message_id: نفس الرسالة دون ازدواج أو بث جديد
  r = await ctx.call('POST', '/api/rides/10/messages', {
    body: { body: 'أنا واقف عند المدخل', client_message_id: 'c-1' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.duplicate, true);
  assert.equal(r.data.message.id, firstId);
  assert.equal(ctx.messages.length, 1);
  assert.equal(ctx.events.filter((e) => e.event === 'ride_message').length, 1);

  // رد السواق + رسائل إضافية للتصفح
  r = await ctx.call('POST', '/api/rides/10/messages', { user: 2, body: { body: 'تمام، جاي' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.message.sender_role, 'driver');
  for (const text of ['رسالة 3', 'رسالة 4', 'رسالة 5']) {
    r = await ctx.call('POST', '/api/rides/10/messages', { body: { body: text } });
    assert.equal(r.status, 201);
  }

  // تصفح: آخر صفحتين ثم ما قبلهما ثم بعد مؤشر
  r = await ctx.call('GET', '/api/rides/10/messages?limit=2', { user: 2 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.messages.map((m) => m.body), ['رسالة 4', 'رسالة 5']);
  assert.equal(r.data.has_more, true);
  assert.equal(r.data.unread_count, 4); // 4 من الراكب لم تُقرأ بعد
  assert.ok(Array.isArray(r.data.quick_messages) && r.data.quick_messages.length > 0);
  r = await ctx.call('GET', `/api/rides/10/messages?limit=2&before_id=${r.data.next_before_id}`, { user: 2 });
  assert.deepEqual(r.data.messages.map((m) => m.body), ['تمام، جاي', 'رسالة 3']);
  r = await ctx.call('GET', `/api/rides/10/messages?after_id=${firstId}`, { user: 2 });
  assert.equal(r.data.messages.length, 4);
  r = await ctx.call('GET', '/api/rides/10/messages?limit=0', { user: 2 });
  assert.equal(r.status, 400);

  // تعليم مقروء حتى رسالة محددة ثم الكل + إشعار SSE للراكب
  const thirdId = ctx.messages[2].id;
  r = await ctx.call('POST', '/api/rides/10/messages/read', { user: 2, body: { up_to_id: thirdId } });
  assert.equal(r.status, 200);
  assert.equal(r.data.updated, 2);
  assert.equal(r.data.unread_count, 2);
  r = await ctx.call('POST', '/api/rides/10/messages/read', { user: 2, body: {} });
  assert.equal(r.data.updated, 2);
  assert.equal(r.data.unread_count, 0);
  assert.ok(ctx.events.some((e) => e.event === 'ride_message_read' && e.userId === 1));

  // رسائل جاهزة حسب الدور وتُرسل كنص عادي
  r = await ctx.call('GET', '/api/rides/10/messages/quick-messages', { user: 1 });
  assert.equal(r.data.role, 'rider');
  const quick = r.data.quick_messages[0];
  r = await ctx.call('POST', '/api/rides/10/messages', { body: { body: quick } });
  assert.equal(r.status, 201);
  assert.equal(r.data.message.body, quick);
  r = await ctx.call('GET', '/api/rides/10/messages/quick-messages', { user: 3 });
  assert.equal(r.status, 403);

  // نافذة ما بعد الرحلة: مكتملة حديثًا مسموح، قديمة/ملغاة/بلا سواق مرفوض
  r = await ctx.call('POST', '/api/rides/12/messages', { body: { body: 'نسيت حاجة في العربية' } });
  assert.equal(r.status, 201);
  r = await ctx.call('POST', '/api/rides/15/messages', { body: { body: 'أهلًا' } });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/rides/13/messages', { body: { body: 'أهلًا' } });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/rides/14/messages', { body: { body: 'أهلًا' } });
  assert.equal(r.status, 409);
});

test('chat rate limit: excess messages get 429 with retry hint', async (t) => {
  const ctx = await startComms({ limits: { chatMaxPerMinute: 3 } });
  t.after(ctx.close);
  for (let i = 0; i < 3; i += 1) {
    const r = await ctx.call('POST', '/api/rides/10/messages', { body: { body: `رسالة ${i}` } });
    assert.equal(r.status, 201);
  }
  const blocked = await ctx.call('POST', '/api/rides/10/messages', { body: { body: 'زيادة' } });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.data.retry_after_ms > 0);
  assert.equal(ctx.messages.length, 3);
  // الطرف الآخر له حد مستقل
  const reply = await ctx.call('POST', '/api/rides/10/messages', { user: 2, body: { body: 'رد' } });
  assert.equal(reply.status, 201);
  // بعد مرور النافذة يعود الإرسال
  ctx.advance(61 * 1000);
  const again = await ctx.call('POST', '/api/rides/10/messages', { body: { body: 'بعد دقيقة' } });
  assert.equal(again.status, 201);
});

test('webrtc signaling: strict parties, direction, accept/reject/end, expiry, signal cleanup', async (t) => {
  const ctx = await startComms();
  t.after(ctx.close);
  const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n';

  // طرف ثالث لا يبدأ، ورحلة غير جارية لا مكالمة لها
  let r = await ctx.call('POST', '/api/rides/10/calls', { user: 3, body: {} });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/rides/12/calls', { body: {} });
  assert.equal(r.status, 409);

  r = await ctx.call('POST', '/api/rides/10/calls', { body: {} });
  assert.equal(r.status, 201);
  assert.equal(r.data.call.status, 'ringing');
  assert.equal(r.data.call.transport, 'webrtc_p2p');
  assert.ok(r.data.ice_servers.length >= 1);
  assert.match(r.data.note, /TURN/);
  assert.match(r.data.note, /ليست مكالمة لرقم موبايل/);
  const callId = r.data.call.id;
  assert.ok(ctx.events.some((e) => e.event === 'ride_call'
    && e.userId === 2 && e.data.type === 'ride_call_incoming'));

  // مكالمة ثانية أثناء الرنين مرفوضة
  r = await ctx.call('POST', '/api/rides/10/calls', { user: 2, body: {} });
  assert.equal(r.status, 409);
  assert.equal(r.data.call.id, callId);

  // طرف ثالث مرفوض في كل شيء
  for (const [method, path, body] of [
    ['GET', `/api/calls/${callId}`, undefined],
    ['POST', `/api/calls/${callId}/accept`, {}],
    ['POST', `/api/calls/${callId}/reject`, {}],
    ['POST', `/api/calls/${callId}/end`, {}],
    ['POST', `/api/calls/${callId}/signal`, { kind: 'ice', payload: { candidate: 'candidate:x' } }],
    ['GET', `/api/calls/${callId}/signals`, undefined],
  ]) {
    r = await ctx.call(method, path, { user: 3, body });
    assert.equal(r.status, 403, `${method} ${path}`);
  }

  // اتجاه الإشارات: المتصل لا يقبل، المستقبِل لا يرسل offer ولا answer قبل القبول
  r = await ctx.call('POST', `/api/calls/${callId}/accept`, { user: 1, body: {} });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    user: 2, body: { kind: 'offer', payload: { type: 'offer', sdp } },
  });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    user: 2, body: { kind: 'answer', payload: { type: 'answer', sdp } },
  });
  assert.equal(r.status, 409);

  // offer صالح من المتصل يصل SSE للسواق، وحمولات فاسدة/ضخمة تُرفض
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    body: { kind: 'offer', payload: { type: 'offer', sdp } },
  });
  assert.equal(r.status, 201);
  assert.ok(ctx.events.some((e) => e.event === 'ride_call_signal'
    && e.userId === 2 && e.data.kind === 'offer' && e.data.payload.sdp === sdp));
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    body: { kind: 'offer', payload: { type: 'offer', sdp: 'x'.repeat(70 * 1024) } },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    body: { kind: 'ice', payload: { candidate: 42 } },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    body: { kind: 'video', payload: {} },
  });
  assert.equal(r.status, 400);

  // قبول ثم answer وICE من الطرفين، واسترجاع الإشارات للمستقبِل فقط
  r = await ctx.call('POST', `/api/calls/${callId}/accept`, { user: 2, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.call.status, 'active');
  assert.ok(r.data.call.answered_at);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    user: 2, body: { kind: 'answer', payload: { type: 'answer', sdp } },
  });
  assert.equal(r.status, 201);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    user: 2, body: { kind: 'ice', payload: { candidate: 'candidate:1 udp', sdpMid: '0', sdpMLineIndex: 0 } },
  });
  assert.equal(r.status, 201);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    body: { kind: 'ice', payload: null },
  });
  assert.equal(r.status, 201);

  r = await ctx.call('GET', `/api/calls/${callId}/signals`, { user: 1 });
  assert.deepEqual(r.data.signals.map((s) => s.kind), ['answer', 'ice']);
  r = await ctx.call('GET', `/api/calls/${callId}/signals`, { user: 2 });
  assert.deepEqual(r.data.signals.map((s) => s.kind), ['offer', 'ice']);
  assert.equal(r.data.signals[1].payload, null);

  // إنهاء: الإشارات تُمسح، وإشارة بعدها مرفوضة، والإنهاء الثاني idempotent
  r = await ctx.call('POST', `/api/calls/${callId}/end`, { body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.call.status, 'ended');
  assert.equal(ctx.signals.filter((s) => s.call_id === callId).length, 0);
  r = await ctx.call('POST', `/api/calls/${callId}/signal`, {
    body: { kind: 'ice', payload: { candidate: 'candidate:x' } },
  });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', `/api/calls/${callId}/end`, { user: 2, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.already_ended, true);

  // رفض: الحالة والإشارات والتنبيه
  r = await ctx.call('POST', '/api/rides/10/calls', { user: 2, body: {} });
  assert.equal(r.status, 201);
  const rejectedId = r.data.call.id;
  r = await ctx.call('POST', `/api/calls/${rejectedId}/signal`, {
    user: 2, body: { kind: 'offer', payload: { type: 'offer', sdp } },
  });
  assert.equal(r.status, 201);
  r = await ctx.call('POST', `/api/calls/${rejectedId}/reject`, { user: 1, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.call.status, 'rejected');
  assert.equal(ctx.signals.filter((s) => s.call_id === rejectedId).length, 0);
  assert.ok(ctx.events.some((e) => e.data.type === 'ride_call_rejected' && e.userId === 2));

  // انتهاء الرنين: القبول بعد الصلاحية 410 والحالة expired
  r = await ctx.call('POST', '/api/rides/10/calls', { body: {} });
  assert.equal(r.status, 201);
  const staleId = r.data.call.id;
  ctx.advance(46 * 1000);
  r = await ctx.call('POST', `/api/calls/${staleId}/accept`, { user: 2, body: {} });
  assert.equal(r.status, 410);
  assert.equal(ctx.calls.find((c) => c.id === staleId).status, 'expired');
  r = await ctx.call('GET', '/api/rides/10/calls/active', { user: 1 });
  assert.equal(r.data.call, null);
});

test('live location: driver-only, active-only, rate limit, ETA by phase, staleness, share helper', async (t) => {
  const ctx = await startComms();
  t.after(ctx.close);

  // الراكب والغريب لا يرسلان موقعًا، والغريب لا يقرأ
  let r = await ctx.call('POST', '/api/rides/10/location', {
    user: 1, body: { lat: 30.05, lng: 31.24 },
  });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/rides/10/location', {
    user: 3, body: { lat: 30.05, lng: 31.24 },
  });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', '/api/rides/10/location', { user: 3 });
  assert.equal(r.status, 403);

  // خارج رحلة جارية مرفوض، وإحداثيات/اتجاه فاسد مرفوض
  r = await ctx.call('POST', '/api/rides/12/location', {
    user: 2, body: { lat: 30.05, lng: 31.24 },
  });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/rides/13/location', {
    user: 2, body: { lat: 30.05, lng: 31.24 },
  });
  assert.equal(r.status, 409);
  r = await ctx.call('POST', '/api/rides/10/location', {
    user: 2, body: { lat: 91, lng: 31.24 },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/rides/10/location', {
    user: 2, body: { lat: 30.05, lng: 31.24, heading: 400 },
  });
  assert.equal(r.status, 400);

  // إرسال صالح قبل البدء: الهدف نقطة الركوب، وETA موجب، وبث SSE للراكب
  r = await ctx.call('POST', '/api/rides/10/location', {
    user: 2,
    body: { lat: 30.05, lng: 31.24, heading: 90, speed_mps: 10, accuracy_m: 8 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.driver.lat, 30.05);
  assert.equal(r.data.driver.heading, 90);
  assert.equal(r.data.eta.target_type, 'pickup');
  assert.ok(r.data.eta.distance_km > 0 && r.data.eta.eta_minutes > 0);
  assert.ok(r.data.location_at && r.data.computed_at);
  assert.equal(r.data.stale, false);
  assert.ok(ctx.events.some((e) => e.event === 'ride_location' && e.userId === 1));
  // مزامنة توافقية مع rides لرابط المشاركة الحالي
  const ride10 = ctx.rides.find((x) => x.id === 10);
  assert.equal(ride10.driver_lat, 30.05);
  assert.equal(ctx.locations.length, 1);

  // فاصل أدنى بين التحديثات
  r = await ctx.call('POST', '/api/rides/10/location', {
    user: 2, body: { lat: 30.051, lng: 31.241 },
  });
  assert.equal(r.status, 429);
  assert.ok(r.data.retry_after_ms > 0);
  ctx.advance(2100);
  r = await ctx.call('POST', '/api/rides/10/location', {
    user: 2, body: { lat: 30.051, lng: 31.241 },
  });
  assert.equal(r.status, 200);
  assert.equal(ctx.locations.length, 1); // آخر موقع فقط، بلا سجل

  // قراءة الراكب ثم قِدم الموقع
  r = await ctx.call('GET', '/api/rides/10/location', { user: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.driver.lat, 30.051);
  assert.equal(r.data.pickup.lat, 30.0444);
  assert.equal(r.data.dest.lat, 30.1);
  ctx.advance(61 * 1000);
  r = await ctx.call('GET', '/api/rides/10/location', { user: 1 });
  assert.equal(r.data.stale, true);
  assert.ok(r.data.location_age_seconds >= 61);

  // بعد بدء الرحلة الهدف الوجهة
  r = await ctx.call('POST', '/api/rides/11/location', {
    user: 2, body: { lat: 30.06, lng: 31.25, speed_mps: 0 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.eta.target_type, 'destination');
  assert.equal(r.data.eta.assumed_speed_kmh, 25); // سرعة صفر => افتراضية مدينة

  // بعد انتهاء الرحلة لا يظهر موقع السائق
  r = await ctx.call('GET', '/api/rides/12/location', { user: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.driver, null);
  assert.equal(r.data.eta, null);

  // وحدة ETA وحمولة المشاركة الآمنة
  assert.equal(estimateEta({
    from: { lat: 30, lng: 31 }, to: { lat: 30, lng: 31 },
    status: 'arrived', targetType: 'pickup',
  }).eta_seconds, 0);
  const share = publicShareLocation(
    ctx.rides.find((x) => x.id === 10),
    ctx.locations[0],
  );
  assert.equal(share.driver.lat, 30.051);
  assert.equal(JSON.stringify(share).includes('rider_id'), false);
  assert.equal(JSON.stringify(share).includes('driver_id'), false);
  assert.equal(JSON.stringify(share).includes('01512345678'), false);
  const endedShare = publicShareLocation(ctx.rides.find((x) => x.id === 12), ctx.locations[0]);
  assert.equal(endedShare.driver, null);
});

test('web push disabled cleanly without VAPID env', async (t) => {
  const ctx = await startComms({ pushEnv: {} });
  t.after(ctx.close);
  const receiver = makeSubscription();

  let r = await ctx.call('GET', '/api/features/push/config');
  assert.deepEqual(r.data, { enabled: false, public_key: null, publicKey: null });
  r = await ctx.call('POST', '/api/features/push/subscriptions', {
    body: { subscription: receiver.subscription },
  });
  assert.equal(r.status, 503);
  assert.equal(r.data.push_enabled, false);
  assert.equal(ctx.pushSubs.length, 0);
  r = await ctx.call('POST', '/api/features/push/test', { body: {} });
  assert.equal(r.status, 503);
  const result = await ctx.pushService.sendPushToUser(1, { title: 'x', body: 'y' });
  assert.deepEqual(result, { enabled: false, sent: 0, failed: 0, removed: 0 });
});

test('web push: subscribe/list/unsubscribe, real aes128gcm + VAPID, safe payload, 410 cleanup', async (t) => {
  const vapid = generateVapidKeys();
  const sent = [];
  let nextStatus = 201;
  const fetchImpl = async (endpoint, options) => {
    sent.push({ endpoint, options });
    return { status: nextStatus };
  };
  const ctx = await startComms({
    pushEnv: {
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: 'mailto:ops@example.com',
    },
    fetchImpl,
  });
  t.after(ctx.close);
  const receiver = makeSubscription();

  let r = await ctx.call('GET', '/api/features/push/config');
  assert.equal(r.data.enabled, true);
  assert.equal(r.data.public_key, vapid.publicKey);

  // اشتراكات فاسدة: http خارجي ومفاتيح ناقصة
  r = await ctx.call('POST', '/api/features/push/subscriptions', {
    body: { subscription: { ...receiver.subscription, endpoint: 'http://push.example.com/x' } },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/features/push/subscriptions', {
    body: { subscription: { endpoint: receiver.subscription.endpoint, keys: { p256dh: 'bad', auth: 'bad' } } },
  });
  assert.equal(r.status, 400);

  // اشتراك صالح: الرد بلا endpoint كامل وبلا مفاتيح
  r = await ctx.call('POST', '/api/features/push/subscriptions', {
    body: { subscription: receiver.subscription },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.device.endpoint_host, 'push.example.com');
  const deviceJson = JSON.stringify(r.data);
  assert.equal(deviceJson.includes(receiver.subscription.endpoint), false);
  assert.equal(deviceJson.includes(receiver.subscription.keys.p256dh), false);
  assert.equal(deviceJson.includes(receiver.subscription.keys.auth), false);
  const deviceId = r.data.device.id;

  r = await ctx.call('GET', '/api/features/push/subscriptions');
  assert.equal(r.data.devices.length, 1);
  r = await ctx.call('GET', '/api/features/push/subscriptions', { user: 3 });
  assert.equal(r.data.devices.length, 0);

  // إرسال: تحقق VAPID JWT وفك التشفير كالمستقبِل، والحمولة آمنة فقط
  const result = await ctx.pushService.sendPushToUser(1, {
    title: 'Sikka Safe Speed',
    body: 'وصلك رسالة جديدة في رحلتك',
    url: '/?ride=10',
    tag: 'sikka-ride_message',
    phone: '01012345678',
    secret: 'لا يجب أن يصل',
  });
  assert.deepEqual(result, { enabled: true, sent: 1, failed: 0, removed: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint, receiver.subscription.endpoint);
  assert.equal(sent[0].options.headers['Content-Encoding'], 'aes128gcm');
  const auth = sent[0].options.headers.Authorization;
  assert.match(auth, new RegExp(`^vapid t=[A-Za-z0-9_.-]+, k=${vapid.publicKey}$`));
  const jwt = auth.match(/t=([A-Za-z0-9_.-]+),/)[1];
  const [headerB64, claimsB64, signatureB64] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(claimsB64, 'base64url').toString('utf8'));
  assert.equal(claims.aud, 'https://push.example.com');
  assert.equal(claims.sub, 'mailto:ops@example.com');
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  const publicPoint = Buffer.from(vapid.publicKey, 'base64url');
  const vapidPublicKey = crypto.createPublicKey({
    key: {
      kty: 'EC', crv: 'P-256',
      x: publicPoint.subarray(1, 33).toString('base64url'),
      y: publicPoint.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
  assert.equal(crypto.verify(
    'sha256',
    Buffer.from(`${headerB64}.${claimsB64}`),
    { key: vapidPublicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signatureB64, 'base64url'),
  ), true);
  const payload = decryptPushBody(sent[0].options.body, receiver);
  assert.deepEqual(Object.keys(payload).sort(), ['body', 'tag', 'title', 'url']);
  assert.equal(JSON.stringify(payload).includes('01012345678'), false);
  assert.equal(JSON.stringify(payload).includes('لا يجب أن يصل'), false);

  // Hook الإشعارات: نص عام حتى لو حمل الإشعار الأصلي بيانات حساسة
  const hook = createPushNotificationHook(ctx.pushService);
  await hook(1, { type: 'ride_message', rideId: 10, message: 'رقمي 01012345678' });
  const hookPayload = decryptPushBody(sent[1].options.body, receiver);
  assert.equal(hookPayload.body, 'وصلك رسالة جديدة في رحلتك');
  assert.equal(hookPayload.url, '/?ride=10');
  assert.equal(JSON.stringify(hookPayload).includes('01012345678'), false);

  // اشتراك منتهي عند خدمة الـpush يُحذف
  nextStatus = 410;
  const gone = await ctx.pushService.sendPushToUser(1, { body: 'اختبار' });
  assert.deepEqual(gone, { enabled: true, sent: 0, failed: 0, removed: 1 });
  assert.equal(ctx.pushSubs.length, 0);

  // إعادة اشتراك ثم إلغاء: الغريب لا يلغي جهاز غيره، وصاحبه يلغيه بالـendpoint
  nextStatus = 201;
  r = await ctx.call('POST', '/api/features/push/subscriptions', {
    body: { subscription: receiver.subscription },
  });
  assert.equal(r.status, 201);
  r = await ctx.call('DELETE', '/api/features/push/subscriptions', {
    user: 3, body: { id: ctx.pushSubs[0].id },
  });
  assert.equal(r.data.removed, 0);
  assert.equal(ctx.pushSubs.length, 1);
  r = await ctx.call('DELETE', '/api/features/push/subscriptions', {
    body: { endpoint: receiver.subscription.endpoint },
  });
  assert.equal(r.data.removed, 1);
  assert.equal(ctx.pushSubs.length, 0);
  assert.ok(deviceId > 0);
});

test('comms schema is idempotent DDL covering all new tables', async () => {
  for (const table of [
    'ride_messages', 'ride_calls', 'call_signals', 'ride_locations', 'push_subscriptions',
  ]) {
    assert.match(COMMS_SCHEMA_SQL, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  assert.equal(/DROP TABLE|DELETE FROM/.test(COMMS_SCHEMA_SQL), false);
  const calls = [];
  await ensureCommsSchema({ query: async (sql) => { calls.push(sql); } });
  assert.deepEqual(calls, [COMMS_SCHEMA_SQL]);
});
