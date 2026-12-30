const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createAuthRouter, parseIdentifier } = require('../src/auth');

function makeUser(overrides = {}) {
  return {
    id: 1,
    full_name: 'عميل تجريبي',
    phone: '01012345678',
    email: 'user@example.com',
    password_hash: bcrypt.hashSync('old-password', 4),
    role: 'rider',
    verified: true,
    phone_verified: true,
    email_verified: true,
    is_active: true,
    wallet_balance_cents: 0,
    ...overrides,
  };
}

function fakeOtp() {
  const sent = [];
  const entries = new Map();
  return {
    enabled: true,
    resendEnabled: true,
    brevoEnabled: false,
    sent,
    entries,
    async send(phone, options = {}) {
      const entry = {
        phone,
        channel: options.channel || 'whatsapp',
        purpose: options.purpose || 'verification',
        recipient: options.recipient || phone,
        code: '123456',
        attempts: 0,
        expires_at: Date.now() + 10 * 60 * 1000,
      };
      entries.set(`${phone}|${entry.channel}|${entry.purpose}`, entry);
      sent.push({ phone, ...options });
      return { channel: entry.channel, purpose: entry.purpose };
    },
    async resend(phone, options = {}) {
      return this.send(phone, options);
    },
    async verify(phone, code, options = {}) {
      const channel = options.channel || 'whatsapp';
      const purpose = options.purpose || 'verification';
      const entry = entries.get(`${phone}|${channel}|${purpose}`);
      if (!entry) return { ok: false, status: 400, error: 'اطلب كود جديد الأول' };
      if (Date.now() > entry.expires_at) {
        return { ok: false, status: 400, error: 'الكود انتهت صلاحيته، اطلب كود جديد' };
      }
      if (entry.attempts >= 5) {
        return { ok: false, status: 400, error: 'محاولات التأكيد خلصت، اطلب كود جديد' };
      }
      if (entry.code !== String(code)) {
        entry.attempts += 1;
        return entry.attempts >= 5
          ? { ok: false, status: 400, error: 'محاولات التأكيد خلصت، اطلب كود جديد' }
          : { ok: false, status: 400, error: 'الكود غلط' };
      }
      entries.delete(`${phone}|${channel}|${purpose}`);
      return { ok: true };
    },
  };
}

async function startAuth({ users = [makeUser()], otpService = fakeOtp(), now = Date.now } = {}) {
  const deletedOtps = [];
  async function one(sql, params = []) {
    if (/lower\(email\)/.test(sql)) {
      return users.find((u) => String(u.email || '').toLowerCase() === params[0]) || null;
    }
    if (/WHERE phone = \$1/.test(sql)) return users.find((u) => u.phone === params[0]) || null;
    if (/WHERE id = \$1/.test(sql) && /SELECT/.test(sql)) {
      return users.find((u) => u.id === params[0]) || null;
    }
    if (/INSERT INTO users/.test(sql)) {
      const user = makeUser({
        id: Math.max(0, ...users.map((u) => u.id)) + 1,
        full_name: params[0], phone: params[1], email: params[2],
        password_hash: params[3], role: params[4],
        verified: false, phone_verified: false, email_verified: false,
      });
      users.push(user);
      return user;
    }
    if (/UPDATE users\s+SET email =/.test(sql)) {
      const user = users.find((u) => u.id === params[2]);
      user.email = params[0];
      if (!params[1]) user.email_verified = false;
      user.verified = false;
      return user;
    }
    if (/UPDATE users SET password_hash/.test(sql)) {
      const user = users.find((u) => u.id === params[1]);
      user.password_hash = params[0];
      return user;
    }
    if (/UPDATE users SET (phone_verified|email_verified) = TRUE/.test(sql)) {
      const user = users.find((u) => u.id === params[0]);
      if (sql.includes('phone_verified')) user.phone_verified = true;
      else user.email_verified = true;
      return user;
    }
    if (/UPDATE users SET verified = TRUE/.test(sql)) {
      const user = users.find((u) => u.id === params[0]);
      user.verified = true;
      return user;
    }
    throw new Error(`Unexpected SQL in fake DB: ${sql}`);
  }
  async function query(sql, params = []) {
    if (/DELETE FROM otps/.test(sql)) {
      deletedOtps.push({ sql, params });
      return { rows: [] };
    }
    throw new Error(`Unexpected query in fake DB: ${sql}`);
  }
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter({
    query,
    one,
    tx: async (callback) => callback({}),
    otpService,
    signToken: (user) => `token-${user.id}`,
    publicUser: (user) => ({
      id: user.id, full_name: user.full_name, phone: user.phone,
      email: user.email, role: user.role,
    }),
    requireAuth: (req, res, next) => next(),
    now,
    logger: { error: () => {} },
  }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  return {
    users, otpService, deletedOtps,
    async post(path, body) {
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('parses phone and email identifiers', () => {
  assert.deepEqual(parseIdentifier(' +20 101 234 5678 '), {
    type: 'phone', value: '01012345678', channel: 'whatsapp',
  });
  assert.deepEqual(parseIdentifier('User@Example.COM'), {
    type: 'email', value: 'user@example.com', channel: 'email',
  });
  assert.equal(parseIdentifier('01312345678'), null);
  assert.equal(parseIdentifier('not-an-email'), null);
});

test('logs in with phone, +20 phone, or email', async (t) => {
  const auth = await startAuth();
  t.after(auth.close);

  for (const identifier of ['01012345678', '+201012345678', 'USER@example.com']) {
    const result = await auth.post('/login', { identifier, password: 'old-password' });
    assert.equal(result.status, 200);
    assert.equal(result.body.token, 'token-1');
    assert.equal(result.body.user.email, 'user@example.com');
  }
  const wrong = await auth.post('/login', { identifier: 'user@example.com', password: 'wrong' });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body.error, /الموبايل أو الإيميل/);
});

test('recovers by WhatsApp when email is forgotten and rate-limits resend', async (t) => {
  let current = 1_700_000_000_000;
  const auth = await startAuth({ now: () => current });
  t.after(auth.close);

  const first = await auth.post('/forgot-password', { identifier: '01012345678' });
  assert.equal(first.status, 200);
  assert.match(first.body.message, /لو الحساب موجود/);
  assert.equal(auth.otpService.sent.length, 1);
  assert.deepEqual(auth.otpService.sent[0], {
    phone: '01012345678',
    clientIp: '127.0.0.1',
    channel: 'whatsapp',
    recipient: 'user@example.com',
    purpose: 'password_reset',
  });

  const immediate = await auth.post('/forgot-password', { identifier: '01012345678' });
  assert.deepEqual(immediate, first);
  assert.equal(auth.otpService.sent.length, 1);

  const wrong = await auth.post('/reset-password', {
    identifier: '01012345678', code: '000000',
    password: 'new-password', confirm_password: 'new-password',
  });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, 'الكود غلط');

  current += 61_000;
  const reset = await auth.post('/reset-password', {
    identifier: '01012345678', code: '123456',
    password: 'new-password', confirm_password: 'new-password',
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.token, 'token-1');
  assert.match(reset.body.message, /كلمة مرور جديدة/);
  assert.equal((await auth.post('/login', {
    identifier: '01012345678', password: 'new-password',
  })).status, 200);
});

test('recovers by branded email channel when phone is forgotten', async (t) => {
  const auth = await startAuth();
  t.after(auth.close);

  const forgot = await auth.post('/forgot-password', { identifier: 'User@Example.com' });
  assert.equal(forgot.status, 200);
  assert.equal(auth.otpService.sent.length, 1);
  assert.equal(auth.otpService.sent[0].channel, 'email');
  assert.equal(auth.otpService.sent[0].recipient, 'user@example.com');
  assert.equal(auth.otpService.sent[0].purpose, 'password_reset');

  const reset = await auth.post('/reset-password', {
    identifier: 'user@example.com', code: '123456',
    password: 'email-password', confirm_password: 'email-password',
  });
  assert.equal(reset.status, 200);
  assert.equal((await auth.post('/login', {
    identifier: 'user@example.com', password: 'email-password',
  })).status, 200);
});

test('forgot password does not reveal whether account exists', async (t) => {
  const auth = await startAuth();
  t.after(auth.close);

  const existing = await auth.post('/forgot-password', { identifier: '01012345678' });
  const missing = await auth.post('/forgot-password', { identifier: '01112345678' });
  const missingEmail = await auth.post('/forgot-password', { identifier: 'missing@example.com' });
  assert.deepEqual(missing, existing);
  assert.deepEqual(missingEmail, existing);
  assert.equal(auth.otpService.sent.length, 1);
});

test('verification code cannot reset password and reset code cannot verify account', async (t) => {
  const user = makeUser({ verified: false, phone_verified: false, email_verified: false });
  const auth = await startAuth({ users: [user] });
  t.after(auth.close);

  await auth.otpService.send(user.phone, { channel: 'whatsapp', purpose: 'verification' });
  const resetWithVerification = await auth.post('/reset-password', {
    identifier: user.phone, code: '123456',
    password: 'new-password', confirm_password: 'new-password',
  });
  assert.equal(resetWithVerification.status, 400);

  await auth.otpService.send(user.phone, { channel: 'whatsapp', purpose: 'password_reset' });
  const verifyWithReset = await auth.post('/verify', {
    phone: user.phone, channel: 'email', code: '123456',
  });
  assert.equal(verifyWithReset.status, 400);
  assert.equal(user.email_verified, false);
});

test('duplicate verified registration directs to login or recovery without leaking account data', async (t) => {
  const auth = await startAuth();
  t.after(auth.close);

  for (const body of [
    {
      full_name: 'شخص آخر', phone: '01012345678', email: 'other@example.com',
      password: 'password123', role: 'rider',
    },
    {
      full_name: 'شخص آخر', phone: '01112345678', email: 'user@example.com',
      password: 'password123', role: 'rider',
    },
  ]) {
    const result = await auth.post('/register', body);
    assert.equal(result.status, 409);
    assert.equal(result.body.account_exists, true);
    assert.deepEqual(result.body.actions, ['login', 'forgot_password']);
    assert.match(result.body.error, /سجّل دخول.*استعد كلمة المرور/);
    assert.equal(result.body.user, undefined);
    assert.equal(result.body.phone, undefined);
    assert.equal(result.body.email, undefined);
  }
});
