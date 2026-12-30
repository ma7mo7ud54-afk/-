const test = require('node:test');
const assert = require('node:assert/strict');
const { createOtpService, toE164Egypt, OtpError } = require('../src/otp');
const { verificationState } = require('../src/verification');

delete process.env.RESEND_API_KEY;
for (const name of [
  'WHATSAPP_PROVIDER', 'WHATSAPP_CLOUD_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_TEMPLATE_NAME', 'WHATSAPP_TEMPLATE_LANGUAGE', 'WHATSAPP_API_VERSION',
]) delete process.env[name];

function fakeDb() {
  const rows = new Map();
  return {
    rows,
    async query(sql, params) {
      if (/^\s*UPDATE otps SET/.test(sql)) {
        const [phone, channel, purpose, attempts, maxAttempts] = params;
        const row = rows.get(`${phone}|${channel}|${purpose || 'verification'}`);
        if (row) {
          row.attempts = attempts;
          if (sql.includes('code_hash = NULL') || (maxAttempts && attempts >= maxAttempts)) {
            row.code = null;
            row.code_hash = null;
            row.provider_otp_id = null;
          }
        }
        return { rows: [] };
      }
      assert.match(sql, /provider_otp_id/);
      const [phone, channel, purpose, recipient, code, codeHash, providerOtpId, expiresAt] = params;
      rows.set(`${phone}|${channel}|${purpose}`, {
        phone, channel, purpose, recipient, code, code_hash: codeHash, attempts: 0,
        provider_otp_id: providerOtpId, expires_at: expiresAt,
      });
      return { rows: [] };
    },
    async one(sql, params) {
      return rows.get(`${params[0]}|${params[1] || 'whatsapp'}|${params[2] || 'verification'}`) || null;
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
    brevoApiKey: '',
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
  assert.equal(db.rows.get('01012345678|whatsapp|verification').provider_otp_id, 'otp_123');
  assert.equal(db.rows.get('01012345678|whatsapp|verification').code, null);
  assert.deepEqual(logs, []);
});

test('verifies success and failure through provider otp_id', async () => {
  const db = fakeDb();
  db.rows.set('01012345678|whatsapp|verification', {
    phone: '01012345678', code: null, provider_otp_id: 'otp_123', expires_at: Date.now() + 60_000,
  });
  const bodies = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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
  db.rows.set('01012345678|whatsapp|verification', {
    phone: '01012345678', code: null, provider_otp_id: 'otp_123', expires_at: Date.now() + 60_000,
  });
  let call;
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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
  assert.equal(db.rows.get('01012345678|whatsapp|verification').provider_otp_id, 'otp_123');
});

test('provider errors are Arabic and do not leak provider details', async () => {
  const db = fakeDb();
  const logs = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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
    brevoApiKey: '',
    query: db.query,
    one: db.one,
    logger: { log: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async () => { throw new Error('fetch must not be called'); },
  });

  await service.send('01012345678');
  const row = db.rows.get('01012345678|whatsapp|verification');
  const code = logs[0].match(/([0-9]{6})$/)?.[1];
  assert.equal(row.code, null);
  assert.match(row.code_hash, /^scrypt\$/);
  assert.equal(row.provider_otp_id, null);
  assert.equal(logs.length, 1);
  assert.deepEqual(await service.verify('01012345678', code), { ok: true });
  assert.equal((await service.verify('01012345678', '000000')).ok, false);
});


test('sends email OTP through OTP.com with separate provider id', async () => {
  const db = fakeDb();
  const calls = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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
  assert.equal(db.rows.get('01012345678|email|verification').provider_otp_id, 'otp_email_1');
  assert.equal(db.rows.get('01012345678|email|verification').code, null);

  assert.equal((await service.verify('01012345678', '000000', { channel: 'email' })).ok, false);
  assert.deepEqual(await service.verify('01012345678', '654321', { channel: 'email' }), { ok: true });

  await service.resend('01012345678', { channel: 'email', recipient: 'user@example.com' });
  // الكود الناجح استُهلك، فإعادة الإرسال تنشئ OTP جديدًا بدل إعادة استخدام القديم.
  assert.ok(calls.at(-1).url.endsWith('/otp/send'));
});

test('email provider errors are Arabic and do not leak details', async () => {
  const db = fakeDb();
  const logs = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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
    brevoApiKey: '',
    query: db.query,
    one: db.one,
    logger: { log: (...args) => logs.push(args.join(' ')) },
    fetchImpl: async () => { throw new Error('fetch must not be called'); },
  });
  await service.send('01012345678', { channel: 'whatsapp' });
  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });
  const whatsapp = db.rows.get('01012345678|whatsapp|verification');
  const email = db.rows.get('01012345678|email|verification');
  assert.equal(whatsapp.code, null);
  assert.match(whatsapp.code_hash, /^scrypt\$/);
  assert.equal(email.code, null);
  assert.match(email.code_hash, /^scrypt\$/);
  assert.equal(logs.length, 2);
  const emailCode = logs[1].match(/([0-9]{6})$/)?.[1];
  assert.match(emailCode, /^[0-9]{6}$/);
  const whatsappCode = logs[0].match(/([0-9]{6})$/)?.[1];
  assert.deepEqual(await service.verify('01012345678', whatsappCode, { channel: 'whatsapp' }), { ok: true });
  assert.deepEqual(await service.verify('01012345678', emailCode, { channel: 'email' }), { ok: true });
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
    brevoApiKey: '',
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
  assert.equal(db.rows.get('01012345678|email|verification').provider_otp_id, 'otp_email_retry');
  assert.deepEqual(logs, ['OTP provider request failed: channel=email status=429 attempt=1']);
});

test('stops after bounded retries when email send keeps returning 429', async () => {
  const db = fakeDb();
  const sleeps = [];
  const logs = [];
  let calls = 0;
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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
  db.rows.set('01012345678|email|verification', {
    phone: '01012345678', channel: 'email', recipient: 'user@example.com',
    code: null, provider_otp_id: 'otp_email_1', expires_at: Date.now() + 60_000,
  });
  const sleeps = [];
  const calls = [];
  const service = createOtpService({
    apiKey: 'test-key-not-real',
    brevoApiKey: '',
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


function extractBrevoCode(call) {
  return call.body.textContent.match(/([0-9]{6})/)?.[1];
}

test('sends branded email code through Brevo, hashes it, and verifies locally', async () => {
  const db = fakeDb();
  const calls = [];
  const logs = [];
  const startedAt = 1_700_000_000_000;
  const service = createOtpService({
    apiKey: 'otp-test-key',
    brevoApiKey: 'brevo-test-key-not-real',
    emailFromAddress: 'no-reply@storexia.site',
    emailFromName: 'Sikka Safe Speed',
    query: db.query,
    one: db.one,
    now: () => startedAt,
    logger: {
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => logs.push(args.join(' ')),
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse(201, { messageId: 'brevo-message-1' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'User@Example.com' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(calls[0].options.headers['api-key'], 'brevo-test-key-not-real');
  assert.deepEqual(calls[0].body.sender, { name: 'Sikka Safe Speed', email: 'no-reply@storexia.site' });
  assert.deepEqual(calls[0].body.to, [{ email: 'user@example.com' }]);
  assert.equal(calls[0].body.subject, 'كود تأكيد حسابك في Sikka Safe Speed');
  assert.match(calls[0].body.htmlContent, /dir="rtl"/);
  assert.match(calls[0].body.htmlContent, /sikka-logo-circle\.png/);
  assert.match(calls[0].body.htmlContent, /10 دقائق/);
  assert.match(calls[0].body.textContent, /ما تشاركش الكود/);

  const code = extractBrevoCode(calls[0]);
  assert.match(code, /^[0-9]{6}$/);
  const row = db.rows.get('01012345678|email|verification');
  assert.equal(row.code, null);
  assert.match(row.code_hash, /^scrypt\$/);
  assert.ok(!row.code_hash.includes(code));
  assert.equal(row.provider_otp_id, null);
  assert.equal(row.expires_at, startedAt + 10 * 60 * 1000);
  assert.deepEqual(logs, []);

  const wrongCode = code === '000000' ? '000001' : '000000';
  assert.deepEqual(await service.verify('01012345678', wrongCode, { channel: 'email' }),
    { ok: false, status: 400, error: 'الكود غلط' });
  assert.equal(row.attempts, 1);
  assert.deepEqual(await service.verify('01012345678', code, { channel: 'email' }), { ok: true });
  assert.equal(row.code_hash, null);
  // A consumed code cannot be reused.
  assert.equal((await service.verify('01012345678', code, { channel: 'email' })).ok, false);
  assert.ok(!logs.join(' ').includes(code));
  assert.ok(!logs.join(' ').includes('brevo-test-key-not-real'));
  assert.ok(!logs.join(' ').includes('user@example.com'));
});

test('Brevo email resend generates a fresh code without OTP.com', async () => {
  const db = fakeDb();
  const calls = [];
  const service = createOtpService({
    apiKey: 'otp-test-key',
    brevoApiKey: 'brevo-test-key-not-real',
    query: db.query,
    one: db.one,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(201, { messageId: `brevo-${calls.length}` });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });
  const firstHash = db.rows.get('01012345678|email|verification').code_hash;
  await service.resend('01012345678', { channel: 'email', recipient: 'user@example.com' });

  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.url === 'https://api.brevo.com/v3/smtp/email'));
  assert.notEqual(db.rows.get('01012345678|email|verification').code_hash, firstHash);
  assert.equal(db.rows.get('01012345678|email|verification').provider_otp_id, null);
  assert.deepEqual(
    await service.verify('01012345678', extractBrevoCode(calls[1]), { channel: 'email' }),
    { ok: true },
  );
});

test('expired Brevo email code is rejected and attempts are limited', async () => {
  const db = fakeDb();
  let currentTime = 1_700_000_000_000;
  const calls = [];
  const service = createOtpService({
    apiKey: '',
    brevoApiKey: 'brevo-test-key-not-real',
    query: db.query,
    one: db.one,
    now: () => currentTime,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(201, { messageId: 'brevo-message' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });
  const code = extractBrevoCode(calls[0]);
  currentTime += 10 * 60 * 1000 + 1;
  assert.deepEqual(await service.verify('01012345678', code, { channel: 'email' }),
    { ok: false, status: 400, error: 'الكود انتهت صلاحيته، اطلب كود جديد' });

  currentTime -= 10 * 60 * 1000 + 1;
  await service.resend('01012345678', { channel: 'email', recipient: 'user@example.com' });
  const freshCode = extractBrevoCode(calls[1]);
  const wrongCode = freshCode === '000000' ? '000001' : '000000';
  for (let i = 0; i < 4; i += 1) {
    assert.equal((await service.verify('01012345678', wrongCode, { channel: 'email' })).error, 'الكود غلط');
  }
  assert.match((await service.verify('01012345678', wrongCode, { channel: 'email' })).error, /محاولات التأكيد خلصت/);
  assert.equal((await service.verify('01012345678', freshCode, { channel: 'email' })).ok, false);
});

test('Brevo retries 429/5xx with same code and safe Arabic errors/logs', async () => {
  const db = fakeDb();
  const calls = [];
  const sleeps = [];
  const logs = [];
  const statuses = [429, 503, 201];
  const service = createOtpService({
    apiKey: 'otp-test-key',
    brevoApiKey: 'brevo-test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    sleep: async (ms) => sleeps.push(ms),
    retryDelaysMs: [10, 20],
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(statuses[calls.length - 1], { message: 'provider detail' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(extractBrevoCode(calls[0]), extractBrevoCode(calls[2]));
  assert.deepEqual(logs, [
    'Brevo provider request failed: channel=email status=429 attempt=1',
    'Brevo provider request failed: channel=email status=503 attempt=2',
  ]);
  assert.ok(!logs.join(' ').includes(extractBrevoCode(calls[0])));
  assert.ok(!logs.join(' ').includes('brevo-test-key-not-real'));
  assert.ok(!logs.join(' ').includes('user@example.com'));

  const failingDb = fakeDb();
  const failingLogs = [];
  const failing = createOtpService({
    apiKey: 'otp-test-key',
    brevoApiKey: 'brevo-test-key-not-real',
    query: failingDb.query,
    one: failingDb.one,
    logger: { error: (...args) => failingLogs.push(args.join(' ')) },
    fetchImpl: async () => jsonResponse(400, { message: 'secret provider detail' }),
  });
  await assert.rejects(
    () => failing.send('01012345678', { channel: 'email', recipient: 'user@example.com' }),
    (err) => err instanceof OtpError && /الإيميل/.test(err.message) && !err.message.includes('secret'),
  );
  assert.equal(failingDb.rows.get('01012345678|email|verification').code_hash, null);
  assert.ok(!failingLogs.join(' ').includes('user@example.com'));
});

test('WhatsApp remains on OTP.com when Brevo email is enabled', async () => {
  const db = fakeDb();
  const calls = [];
  const service = createOtpService({
    apiKey: 'otp-test-key',
    brevoApiKey: 'brevo-test-key-not-real',
    query: db.query,
    one: db.one,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(200, { otp_id: 'otp_whatsapp_1', channel: 'whatsapp', status: 'pending' });
    },
  });

  await service.send('01012345678', { channel: 'whatsapp' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.otp.com/api/v1/otp/send');
  assert.deepEqual(calls[0].body, {
    recipient: '+201012345678', channel: 'whatsapp', locale: 'ar',
  });
  assert.equal(db.rows.get('01012345678|whatsapp|verification').provider_otp_id, 'otp_whatsapp_1');
});

function extractResendCode(call) {
  return call.body.text.match(/([0-9]{6})/)?.[1];
}

test('Resend is first choice for branded email and verifies hashed local code', async () => {
  const db = fakeDb();
  const calls = [];
  const logs = [];
  const startedAt = 1_700_000_000_000;
  const service = createOtpService({
    apiKey: 'otp-test-key',
    resendApiKey: 'resend-test-key-not-real',
    brevoApiKey: 'brevo-test-key-not-real',
    emailFromAddress: 'no-reply@storexia.site',
    emailFromName: 'Sikka Safe Speed',
    query: db.query,
    one: db.one,
    now: () => startedAt,
    logger: {
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => logs.push(args.join(' ')),
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse(200, { id: 'resend-message-1' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'User@Example.com' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer resend-test-key-not-real');
  assert.equal(calls[0].body.from, 'Sikka Safe Speed <no-reply@storexia.site>');
  assert.deepEqual(calls[0].body.to, ['user@example.com']);
  assert.equal(calls[0].body.subject, 'كود تأكيد حسابك في Sikka Safe Speed');
  assert.match(calls[0].body.html, /dir="rtl"/);
  assert.match(calls[0].body.html, /sikka-logo-circle\.png/);
  assert.match(calls[0].body.text, /10 دقائق/);

  const code = extractResendCode(calls[0]);
  const row = db.rows.get('01012345678|email|verification');
  assert.equal(row.code, null);
  assert.match(row.code_hash, /^scrypt\$/);
  assert.equal(row.provider_otp_id, null);
  assert.equal(row.expires_at, startedAt + 10 * 60 * 1000);
  assert.deepEqual(await service.verify('01012345678', code, { channel: 'email' }), { ok: true });
  assert.deepEqual(logs, []);
  assert.ok(!logs.join(' ').includes(code));
  assert.ok(!logs.join(' ').includes('resend-test-key-not-real'));
  assert.ok(!logs.join(' ').includes('user@example.com'));
});

test('Resend resend makes fresh code; retries 429/5xx same code without leaks', async () => {
  const db = fakeDb();
  const calls = [];
  const sleeps = [];
  const logs = [];
  const statuses = [429, 503, 200, 200];
  const service = createOtpService({
    apiKey: 'otp-test-key',
    resendApiKey: 'resend-test-key-not-real',
    brevoApiKey: 'brevo-test-key-not-real',
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    sleep: async (ms) => sleeps.push(ms),
    retryDelaysMs: [10, 20],
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(statuses[calls.length - 1], { message: 'provider detail' });
    },
  });

  await service.send('01012345678', { channel: 'email', recipient: 'user@example.com' });
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(extractResendCode(calls[0]), extractResendCode(calls[2]));
  const firstHash = db.rows.get('01012345678|email|verification').code_hash;

  await service.resend('01012345678', { channel: 'email', recipient: 'user@example.com' });
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.url === 'https://api.resend.com/emails'));
  assert.notEqual(db.rows.get('01012345678|email|verification').code_hash, firstHash);
  assert.deepEqual(
    await service.verify('01012345678', extractResendCode(calls[3]), { channel: 'email' }),
    { ok: true },
  );
  assert.deepEqual(logs, [
    'Resend provider request failed: channel=email status=429 attempt=1',
    'Resend provider request failed: channel=email status=503 attempt=2',
  ]);
  assert.ok(!logs.join(' ').includes(extractResendCode(calls[0])));
  assert.ok(!logs.join(' ').includes('resend-test-key-not-real'));
  assert.ok(!logs.join(' ').includes('user@example.com'));
});

test('WhatsApp remains OTP.com when Resend email is enabled', async () => {
  const db = fakeDb();
  const calls = [];
  const service = createOtpService({
    apiKey: 'otp-test-key',
    resendApiKey: 'resend-test-key-not-real',
    query: db.query,
    one: db.one,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(200, { otp_id: 'otp_whatsapp_resend', channel: 'whatsapp', status: 'pending' });
    },
  });
  await service.send('01012345678', { channel: 'whatsapp' });
  assert.equal(calls[0].url, 'https://api.otp.com/api/v1/otp/send');
  assert.equal(db.rows.get('01012345678|whatsapp|verification').provider_otp_id, 'otp_whatsapp_resend');
});

test('password reset WhatsApp and verification codes are purpose-separated', async () => {
  const db = fakeDb();
  const calls = [];
  const service = createOtpService({
    apiKey: 'otp-test-key',
    query: db.query,
    one: db.one,
    logger: { error: () => {} },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      if (url.endsWith('/otp/send')) {
        const id = calls.filter((call) => call.url.endsWith('/otp/send')).length === 1
          ? 'otp_verification' : 'otp_reset';
        return jsonResponse(200, { otp_id: id, channel: 'whatsapp', status: 'pending' });
      }
      const expected = body.otp_id === 'otp_verification' ? '111111' : '222222';
      return jsonResponse(200, body.code === expected
        ? { matched: true, status: 'approved' }
        : { matched: false, status: 'pending' });
    },
  });

  await service.send('01012345678', { channel: 'whatsapp', purpose: 'verification' });
  await service.send('01012345678', { channel: 'whatsapp', purpose: 'password_reset' });
  assert.equal(db.rows.get('01012345678|whatsapp|verification').provider_otp_id, 'otp_verification');
  assert.equal(db.rows.get('01012345678|whatsapp|password_reset').provider_otp_id, 'otp_reset');
  assert.equal(db.rows.get('01012345678|whatsapp|password_reset').code, null);
  assert.equal(db.rows.get('01012345678|whatsapp|password_reset').code_hash, null);

  assert.equal((await service.verify('01012345678', '111111', {
    channel: 'whatsapp', purpose: 'password_reset',
  })).ok, false);
  assert.equal((await service.verify('01012345678', '222222', {
    channel: 'whatsapp', purpose: 'verification',
  })).ok, false);
  assert.deepEqual(await service.verify('01012345678', '222222', {
    channel: 'whatsapp', purpose: 'password_reset',
  }), { ok: true });
  assert.deepEqual(await service.verify('01012345678', '111111', {
    channel: 'whatsapp', purpose: 'verification',
  }), { ok: true });
});

test('password reset email is branded, hashed, expiring, and attempt-limited', async () => {
  const db = fakeDb();
  const calls = [];
  const logs = [];
  let current = 1_700_000_000_000;
  const service = createOtpService({
    apiKey: 'otp-test-key',
    resendApiKey: 'resend-test-key-not-real',
    emailFromAddress: 'no-reply@storexia.site',
    emailFromName: 'Sikka Safe Speed',
    query: db.query,
    one: db.one,
    now: () => current,
    logger: {
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => logs.push(args.join(' ')),
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(200, { id: `resend-${calls.length}` });
    },
  });

  await service.send('01012345678', {
    channel: 'email', recipient: 'user@example.com', purpose: 'password_reset',
  });
  assert.equal(calls[0].body.from, 'Sikka Safe Speed <no-reply@storexia.site>');
  assert.equal(calls[0].body.subject, 'كود استعادة كلمة المرور في Sikka Safe Speed');
  assert.match(calls[0].body.text, /استعادة كلمة المرور/);
  const code = extractResendCode(calls[0]);
  const row = db.rows.get('01012345678|email|password_reset');
  assert.equal(row.code, null);
  assert.match(row.code_hash, /^scrypt\$/);
  assert.equal(row.expires_at, current + 10 * 60 * 1000);
  assert.equal((await service.verify('01012345678', code, {
    channel: 'email', purpose: 'verification',
  })).ok, false);

  current += 10 * 60 * 1000 + 1;
  assert.match((await service.verify('01012345678', code, {
    channel: 'email', purpose: 'password_reset',
  })).error, /انتهت صلاحيته/);

  current -= 10 * 60 * 1000 + 1;
  await service.resend('01012345678', {
    channel: 'email', recipient: 'user@example.com', purpose: 'password_reset',
  });
  const freshCode = extractResendCode(calls[1]);
  const wrongCode = freshCode === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i += 1) {
    await service.verify('01012345678', wrongCode, {
      channel: 'email', purpose: 'password_reset',
    });
  }
  assert.equal((await service.verify('01012345678', freshCode, {
    channel: 'email', purpose: 'password_reset',
  })).ok, false);
  assert.deepEqual(logs, []);
  assert.ok(!logs.join(' ').includes(code));
  assert.ok(!logs.join(' ').includes('user@example.com'));
});

// ---------- WhatsApp Cloud API (اختياري) ----------

const CLOUD_DEPS = {
  whatsappProvider: 'cloud',
  whatsappCloudToken: 'cloud-test-token-not-real',
  whatsappPhoneNumberId: '123456789012345',
  whatsappTemplateName: 'sikka_otp',
};

function extractCloudCode(call) {
  return call.body.template.components[0].parameters[0].text;
}

test('Cloud send uses authentication template, hashes code, verifies locally', async () => {
  const db = fakeDb();
  const calls = [];
  const logs = [];
  const events = [];
  const startedAt = 1_700_000_000_000;
  const service = createOtpService({
    // مفتاح OTP.com موجود أيضًا: اختيار cloud صراحةً يجب أن يغلبه.
    apiKey: 'otp-test-key',
    ...CLOUD_DEPS,
    query: db.query,
    one: db.one,
    now: () => startedAt,
    logger: {
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => logs.push(args.join(' ')),
    },
    onServiceEvent: (event) => events.push(event),
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse(200, { messages: [{ id: 'wamid.test123' }] });
    },
  });

  assert.equal(service.whatsappProvider, 'cloud');
  assert.equal(service.whatsappCloudEnabled, true);
  await service.send('01012345678', { channel: 'whatsapp' });

  assert.equal(calls.length, 1);
  // الافتراضي: v21.0 ولغة القالب ar.
  assert.equal(calls[0].url, 'https://graph.facebook.com/v21.0/123456789012345/messages');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer cloud-test-token-not-real');
  const code = extractCloudCode(calls[0]);
  assert.match(code, /^[0-9]{6}$/);
  assert.deepEqual(calls[0].body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '201012345678',
    type: 'template',
    template: {
      name: 'sikka_otp',
      language: { code: 'ar' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        {
          type: 'button', sub_type: 'url', index: '0',
          parameters: [{ type: 'text', text: code }],
        },
      ],
    },
  });

  const row = db.rows.get('01012345678|whatsapp|verification');
  assert.equal(row.code, null);
  assert.match(row.code_hash, /^scrypt\$/);
  assert.ok(!row.code_hash.includes(code));
  assert.equal(row.provider_otp_id, null);
  assert.equal(row.expires_at, startedAt + 5 * 60 * 1000);

  // التحقق محلي hashed: لا طلبات شبكة إضافية، والكود المستهلك لا يعاد استخدامه.
  const wrongCode = code === '000000' ? '000001' : '000000';
  assert.deepEqual(await service.verify('01012345678', wrongCode),
    { ok: false, status: 400, error: 'الكود غلط' });
  assert.deepEqual(await service.verify('01012345678', code), { ok: true });
  assert.equal((await service.verify('01012345678', code)).ok, false);
  assert.equal(calls.length, 1);

  assert.deepEqual(events, [{
    type: 'whatsapp_otp', provider: 'cloud', channel: 'whatsapp',
    purpose: 'verification', action: 'send', status: 'sent',
    providerMessageId: 'wamid.test123',
  }]);
  const visible = `${logs.join(' ')} ${JSON.stringify(events)}`;
  assert.ok(!visible.includes(code));
  assert.ok(!visible.includes('cloud-test-token-not-real'));
  assert.ok(!visible.includes('01012345678'));
  assert.ok(!visible.includes('201012345678'));
});

test('Cloud resend generates a fresh code and honours language/version overrides', async () => {
  const db = fakeDb();
  const calls = [];
  const events = [];
  const service = createOtpService({
    apiKey: '',
    ...CLOUD_DEPS,
    whatsappTemplateLanguage: 'en_US',
    whatsappApiVersion: 'v20.0',
    query: db.query,
    one: db.one,
    logger: { error: () => {} },
    onServiceEvent: async (event) => events.push(event),
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(200, { messages: [{ id: `wamid.${calls.length}` }] });
    },
  });

  await service.send('01012345678');
  const firstCode = extractCloudCode(calls[0]);
  const firstHash = db.rows.get('01012345678|whatsapp|verification').code_hash;
  await service.resend('01012345678');

  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.url === 'https://graph.facebook.com/v20.0/123456789012345/messages'));
  assert.ok(calls.every((call) => call.body.template.language.code === 'en_US'));
  assert.notEqual(db.rows.get('01012345678|whatsapp|verification').code_hash, firstHash);
  const secondCode = extractCloudCode(calls[1]);
  if (secondCode !== firstCode) {
    assert.equal((await service.verify('01012345678', firstCode)).ok, false);
  }
  assert.deepEqual(await service.verify('01012345678', secondCode), { ok: true });
  assert.deepEqual(events.map((event) => [event.action, event.status]),
    [['send', 'sent'], ['resend', 'sent']]);
});

test('Cloud retries 429/5xx with same code; throwing onServiceEvent is harmless', async () => {
  const db = fakeDb();
  const calls = [];
  const sleeps = [];
  const logs = [];
  const statuses = [429, 503, 200];
  const service = createOtpService({
    apiKey: '',
    ...CLOUD_DEPS,
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    sleep: async (ms) => sleeps.push(ms),
    retryDelaysMs: [10, 20],
    onServiceEvent: () => { throw new Error('recorder down'); },
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(statuses[calls.length - 1], { error: { message: 'provider detail' } });
    },
  });

  await service.send('01012345678');
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(extractCloudCode(calls[0]), extractCloudCode(calls[2]));
  assert.deepEqual(logs, [
    'WhatsAppCloud provider request failed: channel=whatsapp status=429 attempt=1',
    'WhatsAppCloud provider request failed: channel=whatsapp status=503 attempt=2',
  ]);
  assert.deepEqual(
    await service.verify('01012345678', extractCloudCode(calls[2])),
    { ok: true },
  );
  assert.ok(!logs.join(' ').includes('cloud-test-token-not-real'));
  assert.ok(!logs.join(' ').includes('01012345678'));
});

test('Cloud auth/template errors are safe, invalidate code, and never leak secrets', async () => {
  const db = fakeDb();
  const logs = [];
  const events = [];
  let calls = 0;
  const service = createOtpService({
    apiKey: '',
    ...CLOUD_DEPS,
    query: db.query,
    one: db.one,
    logger: { error: (...args) => logs.push(args.join(' ')) },
    onServiceEvent: (event) => events.push(event),
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(401, {
        error: { message: 'bad token cloud-test-token-not-real for 201012345678' },
      });
    },
  });

  await assert.rejects(
    () => service.send('01012345678'),
    (err) => err instanceof OtpError
      && err.status === 502
      && /واتساب/.test(err.message)
      && !err.message.includes('cloud-test-token-not-real')
      && !err.message.includes('201012345678'),
  );
  assert.equal(calls, 1); // 401 لا يعاد
  assert.equal(db.rows.get('01012345678|whatsapp|verification').code_hash, null);
  assert.deepEqual(logs, ['WhatsAppCloud provider request failed: channel=whatsapp status=401 attempt=1']);
  assert.deepEqual(events, [{
    type: 'whatsapp_otp', provider: 'cloud', channel: 'whatsapp',
    purpose: 'verification', action: 'send', status: 'failed', httpStatus: 401,
  }]);
  const visible = `${logs.join(' ')} ${JSON.stringify(events)}`;
  assert.ok(!visible.includes('cloud-test-token-not-real'));
  assert.ok(!visible.includes('01012345678'));
});

test('Cloud is not activated without its variables', async () => {
  // provider=cloud لكن التوكن ناقص ومفتاح OTP.com موجود => يبقى OTP.com.
  const db = fakeDb();
  const calls = [];
  const fallback = createOtpService({
    apiKey: 'otp-test-key',
    whatsappProvider: 'cloud',
    whatsappCloudToken: '',
    whatsappPhoneNumberId: '123456789012345',
    whatsappTemplateName: 'sikka_otp',
    query: db.query,
    one: db.one,
    logger: { error: () => {} },
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse(200, { otp_id: 'otp_fallback', channel: 'whatsapp', status: 'pending' });
    },
  });
  assert.equal(fallback.whatsappProvider, 'otpcom');
  assert.equal(fallback.whatsappCloudEnabled, false);
  await fallback.send('01012345678');
  assert.equal(calls[0].url, 'https://api.otp.com/api/v1/otp/send');

  // provider=cloud بلا متغيرات وبلا OTP.com => خطأ آمن، لا إرسال ولا كود محلي.
  const emptyDb = fakeDb();
  const events = [];
  const unconfigured = createOtpService({
    apiKey: '',
    whatsappProvider: 'cloud',
    query: emptyDb.query,
    one: emptyDb.one,
    logger: { error: () => {}, log: () => { throw new Error('must not log a local code'); } },
    onServiceEvent: (event) => events.push(event),
    fetchImpl: async () => { throw new Error('fetch must not be called'); },
  });
  assert.equal(unconfigured.whatsappProvider, 'cloud-unconfigured');
  assert.equal(unconfigured.whatsappCloudEnabled, false);
  await assert.rejects(
    () => unconfigured.send('01012345678'),
    (err) => err instanceof OtpError && err.status === 503 && /واتساب/.test(err.message),
  );
  await assert.rejects(() => unconfigured.resend('01012345678'), OtpError);
  assert.equal(emptyDb.rows.size, 0);
  assert.deepEqual(events.map((event) => [event.action, event.status, event.reason]),
    [['send', 'failed', 'not_configured'], ['resend', 'failed', 'not_configured']]);
});

test('default provider is OTP.com when its key exists, else Cloud when complete', async () => {
  const db = fakeDb();
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return url.includes('graph.facebook.com')
      ? jsonResponse(200, { messages: [{ id: 'wamid.default' }] })
      : jsonResponse(200, { otp_id: 'otp_default', channel: 'whatsapp', status: 'pending' });
  };
  const withOtpComKey = createOtpService({
    apiKey: 'otp-test-key',
    whatsappCloudToken: CLOUD_DEPS.whatsappCloudToken,
    whatsappPhoneNumberId: CLOUD_DEPS.whatsappPhoneNumberId,
    whatsappTemplateName: CLOUD_DEPS.whatsappTemplateName,
    query: db.query, one: db.one, logger: { error: () => {} }, fetchImpl,
  });
  assert.equal(withOtpComKey.whatsappProvider, 'otpcom');
  await withOtpComKey.send('01012345678');

  const cloudOnly = createOtpService({
    apiKey: '',
    whatsappCloudToken: CLOUD_DEPS.whatsappCloudToken,
    whatsappPhoneNumberId: CLOUD_DEPS.whatsappPhoneNumberId,
    whatsappTemplateName: CLOUD_DEPS.whatsappTemplateName,
    query: db.query, one: db.one, logger: { error: () => {} }, fetchImpl,
  });
  assert.equal(cloudOnly.whatsappProvider, 'cloud');
  await cloudOnly.send('01012345678');

  assert.deepEqual(urls, [
    'https://api.otp.com/api/v1/otp/send',
    'https://graph.facebook.com/v21.0/123456789012345/messages',
  ]);
});
