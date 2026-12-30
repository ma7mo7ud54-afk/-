const test = require('node:test');
const assert = require('node:assert/strict');
const { createOtpService, toE164Egypt, OtpError } = require('../src/otp');
const { verificationState } = require('../src/verification');

function fakeDb() {
  const rows = new Map();
  return {
    rows,
    async query(sql, params) {
      assert.match(sql, /provider_otp_id/);
      const [phone, channel, recipient, code, providerOtpId, expiresAt] = params;
      rows.set(`${phone}|${channel}`, {
        phone, channel, recipient, code, provider_otp_id: providerOtpId, expires_at: expiresAt,
      });
      return { rows: [] };
    },
    async one(sql, params) {
      return rows.get(`${params[0]}|${params[1] || 'whatsapp'}`) || null;
    },
  };
}

function jsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] || null },
    async json() { return body; },
  };
}

test('converts Egyptian mobile numbers to E.164', () => {
  assert.equal(toE164Egypt('01012345678'), '+201012345678');
  assert.equal(toE164Egypt('+201112345678'), '+201112345678');
  assert.throws(() => toE164Egypt('01312345678'), OtpError);
});

test('sends WhatsApp OTP through OTP.com and stores only provider id', async () => {
  const db = fakeDb();
  const calls = [];
  const logs = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { log: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse(200, { otp_id: 'otp_123', channel: 'whatsapp', status: 'pending' });
    },
  });

  await service.send('01012345678', { clientIp: '::ffff:203.0.113.10' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.otp.com/api/v1/otp/send');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key-not-real');
  assert.deepEqual(calls[0].body, {
    recipient: '+201012345678',
    channel: 'whatsapp',
    locale: 'ar',
    client_ip: '203.0.113.10',
  });
  assert.equal(db.rows.get('01012345678|whatsapp').provider_otp_id, 'otp_123');
  assert.equal(db.rows.get('01012345678|whatsapp').code, null);
  assert.deepEqual(logs, []);
});

test('verifies success and failure through provider otp_id', async () => {
  const db = fakeDb();
  db.rows.set('01012345678|whatsapp', {
    phone: '01012345678', code: null, provider_otp_id: 'otp_123', expires_at: Date.now() + 60_000,
  });
  const bodies = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      bodies.push({ url, body });
      return jsonResponse(200, body.code === '123456'
        ? { matched: true, status: 'approved' }
        : { matched: false, status: 'pending' });
    },
  });

  assert.deepEqual(await service.verify('01012345678', '000000'),
    { ok: false, status: 400, error: 'الكود غلط' });
  assert.deepEqual(await service.verify('01012345678', '123456'), { ok: true });
  assert.deepEqual(bodies.map((x) => x.body), [
    { otp_id: 'otp_123', code: '000000' },
    { otp_id: 'otp_123', code: '123456' },
  ]);
  assert.ok(bodies.every((x) => x.url.endsWith('/otp/verify')));
});

test('resends on WhatsApp using stored provider otp_id', async () => {
  const db = fakeDb();
  db.rows.set('01012345678|whatsapp', {
    phone: '01012345678', code: null, provider_otp_id: 'otp_123', expires_at: Date.now() + 60_000,
  });
  let call;
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    fetchImpl: async (url, options) => {
      call = { url, body: JSON.parse(options.body) };
      return jsonResponse(200, { otp_id: 'otp_123', channel: 'whatsapp', status: 'pending' });
    },
  });

  await service.resend('01012345678');
  assert.equal(call.url, 'https://api.otp.com/api/v1/otp/resend');
  assert.deepEqual(call.body, { otp_id: 'otp_123', channel: 'whatsapp' });
  assert.equal(db.rows.get('01012345678|whatsapp').provider_otp_id, 'otp_123');
});

test('provider errors are Arabic and do not leak provider details', async () => {
  const db = fakeDb();
  const logs = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async () => jsonResponse(409, { error: 'secret provider detail' }),
  });

  await assert.rejects(
    () => service.send('01012345678'),
    (err) => err instanceof OtpError
      && err.status === 422
      && /واتساب/.test(err.message)
      && !err.message.includes('secret provider detail'),
  );
  assert.equal(db.rows.size, 0);
  assert.deepEqual(logs, ['OTP provider request failed: channel=whatsapp status=409 attempt=1']);
});

test('without API key keeps local trial OTP behavior', async () => {
  const db = fakeDb();
  const logs = [];
  const service = createOtpService({
    apiKey: '',
    query: db.query,
    one: db.one,
    logger: { log: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async () => { throw new Error('fetch must not be called'); },
  });

  await service.send('01012345678');
  const row = db.rows.get('01012345678|whatsapp');
  assert.match(row.code, /^[0-9]{6}$/);
  assert.equal(row.provider_otp_id, null);
  assert.equal(logs.length, 1);
  assert.deepEqual(await service.verify('01012345678', row.code), { ok: true });
  assert.equal((await service.verify('01012345678', '000000')).ok, false);
});


test('sends email OTP through OTP.com with separate provider id', async () => {
  const db = fakeDb();
  const calls = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      if (url.endsWith('/otp/send')) return jsonResponse(200, { otp_id: 'otp_email_1', channel: 'email', status: 'pending' });
      if (url.endsWith('/otp/resend')) return jsonResponse(200, { otp_id: 'otp_email_1', channel: 'email', status: 'pending' });
      return jsonResponse(200, body.code === '654321'
        ? { matched: true, status: 'approved' }
        : { matched: false, status: 'pending' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'User@Example.com', clientIp: '203.0.113.10' });
  assert.deepEqual(calls[0].body, {
    recipient: 'user@example.com', channel: 'email', locale: 'ar', client_ip: '203.0.113.10',
  });
  assert.equal(db.rows.get('01012345678|email').provider_otp_id, 'otp_email_1');
  assert.equal(db.rows.get('01012345678|email').code, null);

  assert.equal((await service.verify('01012345678', '000000', { channel: 'email' })).ok, false);
  assert.deepEqual(await service.verify('01012345678', '654321', { channel: 'email' }), { ok: true });

  await service.resend('01012345678', { channel: 'email', recipient: 'user@example.com' });
  assert.ok(calls.at(-1).url.endsWith('/otp/resend'));
  assert.deepEqual(calls.at(-1).body, { otp_id: 'otp_email_1', channel: 'email' });
});

test('email provider errors are Arabic and do not leak details', async () => {
  const db = fakeDb();
  const logs = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async () => jsonResponse(422, { error: 'secret provider detail' }),
  });
  await assert.rejects(
    () => service.send('01012345678', { channel: 'email', recipient: 'user@example.com' }),
    (err) => err instanceof OtpError && /الإيميل/.test(err.message) && !err.message.includes('secret'),
  );
  assert.deepEqual(logs, ['OTP provider request failed: channel=email status=422 attempt=1']);
  assert.ok(!logs.join(' ').includes('user@example.com'));
  assert.ok(!logs.join(' ').includes('test-key-not-real'));
});

test('without API key local mode keeps separate whatsapp and email codes', async () => {
  const db = fakeDb();
  const logs = [];
  const service = createOtpService({
    apiKey: '',
    query: db.query,
    one: db.one,
    logger: { log: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async () => { throw new Error('fetch must not be called'); },
  });
  await service.send('01012345678', { channel: 'whatsapp' });
  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });
  const whatsapp = db.rows.get('01012345678|whatsapp');
  const email = db.rows.get('01012345678|email');
  assert.match(whatsapp.code, /^[0-9]{6}$/);
  assert.match(email.code, /^[0-9]{6}$/);
  assert.equal(logs.length, 2);
  assert.deepEqual(await service.verify('01012345678', whatsapp.code, { channel: 'whatsapp' }), { ok: true });
  assert.deepEqual(await service.verify('01012345678', email.code, { channel: 'email' }), { ok: true });
});

test('account activates only after both phone and email are verified', () => {
  assert.deepEqual(
    verificationState({ verified: false, phone_verified: false, email_verified: false }),
    { verified: false, phone_verified: false, email_verified: false },
  );
  assert.equal(verificationState({ verified: false, phone_verified: true, email_verified: false }).verified, false);
  assert.equal(verificationState({ verified: false, phone_verified: false, email_verified: true }).verified, false);
  assert.deepEqual(
    verificationState({ verified: false, phone_verified: true, email_verified: true }),
    { verified: true, phone_verified: true, email_verified: true },
  );
  // Legacy already-verified accounts keep access.
  assert.deepEqual(
    verificationState({ verified: true }),
    { verified: true, phone_verified: true, email_verified: true },
  );
});

test('retries email send after 429 and succeeds without duplicate stored OTP', async () => {
  const db = fakeDb();
  const sleeps = [];
  const logs = [];
  let calls = 0;
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    sleep: async (ms) => sleeps.push(ms),
    retryDelaysMs: [10, 20],
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(429, { error: 'rate limited' }, { 'retry-after': '1' });
      return jsonResponse(200, { otp_id: 'otp_email_retry', channel: 'email', status: 'pending' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });

  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [1000]);
  assert.equal(db.rows.size, 1);
  assert.equal(db.rows.get('01012345678|email').provider_otp_id, 'otp_email_retry');
  assert.deepEqual(logs, ['OTP provider request failed: channel=email status=429 attempt=1']);
});

test('stops after bounded retries when email send keeps returning 429', async () => {
  const db = fakeDb();
  const sleeps = [];
  const logs = [];
  let calls = 0;
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    sleep: async (ms) => sleeps.push(ms),
    retryDelaysMs: [10, 20],
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(429, { error: 'rate limited' });
    },
  });

  await assert.rejects(
    () => service.send('01012345678', { channel: 'email', recipient: 'user@example.com' }),
    (err) => err instanceof OtpError && err.status === 429 && /الإيميل/.test(err.message),
  );

  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(db.rows.size, 0);
  assert.deepEqual(logs, [
    'OTP provider request failed: channel=email status=429 attempt=1',
    'OTP provider request failed: channel=email status=429 attempt=2',
    'OTP provider request failed: channel=email status=429 attempt=3',
  ]);
  assert.ok(!logs.join(' ').includes('user@example.com'));
});

test('retries resend after 429 but does not retry verify', async () => {
  const db = fakeDb();
  db.rows.set('01012345678|email', {
    phone: '01012345678', channel: 'email', recipient: 'user@example.com',
    code: null, provider_otp_id: 'otp_email_1', expires_at: Date.now() + 60_000,
  });
  const sleeps = [];
  const calls = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: () => {} },
    sleep: async (ms) => sleeps.push(ms),
    retryDelaysMs: [10, 20],
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith('/otp/resend') && calls.filter((x) => x.endsWith('/otp/resend')).length === 1) {
        return jsonResponse(429, { error: 'rate limited' });
      }
      if (url.endsWith('/otp/verify')) return jsonResponse(429, { error: 'rate limited' });
      return jsonResponse(200, { otp_id: 'otp_email_1', channel: 'email', status: 'pending' });
    },
  });

  await service.resend('01012345678', { channel: 'email', recipient: 'user@example.com' });
  assert.deepEqual(sleeps, [10]);
  assert.equal(calls.filter((x) => x.endsWith('/otp/resend')).length, 2);

  const verifyResult = await service.verify('01012345678', '123456', { channel: 'email' });
  assert.equal(verifyResult.ok, false);
  assert.equal(verifyResult.status, 429);
  assert.equal(calls.filter((x) => x.endsWith('/otp/verify')).length, 1);
  assert.deepEqual(sleeps, [10]);
});
