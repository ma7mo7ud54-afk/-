const crypto = require('crypto');
const { getAccountLock } = require('./commission-payments');

// جلسة محفوظة: توكن وصول طويل العمر (90 يوم) مربوط بجلسة في قاعدة
// البيانات قابلة للإلغاء، وكوكي تحديث HttpOnly بنفس الجلسة عشان
// إعادة فتح الموقع ترجع الحساب على طول حتى لو التخزين المحلي اتمسح.
// تسجيل الخروج يلغي الجلسة على السيرفر، فالتوكن القديم ما يشتغلش تاني.
const SESSION_DAYS = 90;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const REFRESH_COOKIE = 'sikka_refresh';
const REGISTERED_COOKIE = 'sikka_registered';

function createSessionService({ query, one, jwt, secret, publicUser, verificationState, now = Date.now }) {
  function signToken(user, sid) {
    return jwt.sign(
      { id: user.id, role: user.role, sid: sid || crypto.randomUUID() },
      secret,
      { expiresIn: `${SESSION_DAYS}d` },
    );
  }

  function refreshToken(user, sid) {
    return jwt.sign(
      { id: user.id, role: user.role, sid, type: 'refresh' },
      secret,
      { expiresIn: `${SESSION_DAYS}d` },
    );
  }

  function cookieOptions(req) {
    const proto = String(req?.headers?.['x-forwarded-proto'] || '');
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(req?.secure || proto.includes('https')),
      path: '/api/auth',
      maxAge: SESSION_MS,
    };
  }

  // يصدر توكن وصول + كوكي تحديث لنفس الجلسة (جديدة أو موجودة).
  function issueAuth(res, user, sid) {
    const sessionId = sid || crypto.randomUUID();
    if (res && typeof res.cookie === 'function') {
      res.cookie(REFRESH_COOKIE, refreshToken(user, sessionId), cookieOptions(res.req));
      // تلميح غير حساس بس: الجهاز سجل قبل كده، فالواجهة تدخّله على طول
      // من غير شاشة بداية/أصوات حتى لو التخزين المحلي اتمسح.
      res.cookie(REGISTERED_COOKIE, '1', {
        ...cookieOptions(res.req), httpOnly: false, path: '/',
      });
    }
    return signToken(user, sessionId);
  }

  function parseCookies(req) {
    const out = {};
    for (const part of String(req?.headers?.cookie || '').split(';')) {
      const index = part.indexOf('=');
      if (index < 1) continue;
      out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
    }
    return out;
  }

  async function ensureSession(userId, sid, expiresAt) {
    await query(
      `INSERT INTO user_sessions (id, user_id, expires_at)
       VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
      [sid, userId, expiresAt],
    );
    return one('SELECT * FROM user_sessions WHERE id = $1', [sid]);
  }

  function sessionValid(row, userId) {
    return Boolean(row && row.user_id === userId && !row.revoked_at &&
      new Date(row.expires_at).getTime() > now());
  }

  // فحص جلسة توكن الوصول في requireAuth. التوكنات القديمة من غير sid
  // تعدي لحد ما تتجدد من /me، عشان محدش يخرج فجأة بعد النشر.
  async function verifyAccessSession(payload) {
    if (!payload?.sid) return true;
    const expiresAt = payload.exp
      ? new Date(payload.exp * 1000)
      : new Date(now() + SESSION_MS);
    const row = await ensureSession(payload.id, payload.sid, expiresAt);
    if (!sessionValid(row, payload.id)) return false;
    if (!row.last_used_at || now() - new Date(row.last_used_at).getTime() > 60 * 60 * 1000) {
      await query(
        'UPDATE user_sessions SET last_used_at = NOW() WHERE id = $1 AND revoked_at IS NULL',
        [payload.sid],
      );
    }
    return true;
  }

  async function extendSession(sid) {
    await query(
      `UPDATE user_sessions
       SET expires_at = $2, last_used_at = NOW()
       WHERE id = $1 AND revoked_at IS NULL`,
      [sid, new Date(now() + SESSION_MS)],
    );
  }

  // تجديد منزلق من /me: توكن قديم من غير جلسة أو قرب ينتهي ياخد
  // توكن جديد وكوكي تحديث، فالجلسة تفضل عايشة مع الاستخدام.
  async function renewAuth(req, res, user) {
    const sid = req.sessionId || null;
    const expMs = req.tokenExp ? req.tokenExp * 1000 : 0;
    if (sid && expMs - now() > SESSION_MS / 2) return null;
    const token = issueAuth(res, user, sid || undefined);
    if (sid) await extendSession(sid);
    return token;
  }

  // استرجاع الجلسة من كوكي التحديث لما توكن الوصول مش موجود/منتهي.
  async function refreshAuth(req, res) {
    const raw = parseCookies(req)[REFRESH_COOKIE];
    if (!raw) return res.status(401).json({ error: 'مفيش جلسة محفوظة' });
    let payload;
    try {
      payload = jwt.verify(raw, secret);
      if (payload.type !== 'refresh' || !payload.sid) throw new Error('wrong token type');
    } catch {
      return res.status(401).json({ error: 'الجلسة المحفوظة انتهت، سجل دخولك تاني' });
    }
    const row = await ensureSession(
      payload.id, payload.sid,
      payload.exp ? new Date(payload.exp * 1000) : new Date(now() + SESSION_MS),
    );
    if (!sessionValid(row, payload.id)) {
      return res.status(401).json({ error: 'الجلسة المحفوظة انتهت، سجل دخولك تاني' });
    }
    const user = await one('SELECT * FROM users WHERE id = $1', [payload.id]);
    if (!user || !verificationState(user).verified) {
      return res.status(401).json({ error: 'الجلسة المحفوظة انتهت، سجل دخولك تاني' });
    }
    // المقفول نهائيًا حسابه متوقف، لكن جلسته ترجع لشاشة القفل بس:
    // التواصل مع الإدارة أو الخروج، وكل API تاني مقفول في requireAuth.
    const accountLock = await getAccountLock(one, user).catch(() => null);
    if (user.is_active === false && !accountLock) {
      return res.status(401).json({ error: 'الجلسة المحفوظة انتهت، سجل دخولك تاني' });
    }
    const token = issueAuth(res, user, payload.sid);
    await extendSession(payload.sid);
    return res.json({ ok: true, token, user: publicUser(user) });
  }

  // تسجيل الخروج: إلغاء الجلسة على السيرفر + مسح الكوكي، حتى لو
  // التوكن نفسه لسه ساري التوقيع.
  async function logoutAuth(req, res) {
    const sids = new Set();
    const header = req.headers?.authorization || '';
    const access = header.startsWith('Bearer ') ? header.slice(7) : null;
    for (const raw of [access, parseCookies(req)[REFRESH_COOKIE]]) {
      if (!raw) continue;
      try {
        const payload = jwt.verify(raw, secret, { ignoreExpiration: true });
        if (payload.sid && payload.id) sids.add([payload.sid, payload.id]);
      } catch { /* توكن تالف: مفيش جلسة نلغيها */ }
    }
    for (const [sid, userId] of sids) {
      await query(
        `INSERT INTO user_sessions (id, user_id, expires_at, revoked_at)
         VALUES ($1, $2, NOW(), NOW())
         ON CONFLICT (id) DO UPDATE SET revoked_at = COALESCE(user_sessions.revoked_at, NOW())`,
        [sid, userId],
      );
    }
    if (res && typeof res.clearCookie === 'function') {
      res.clearCookie(REFRESH_COOKIE, { ...cookieOptions(req), maxAge: undefined });
      res.clearCookie(REGISTERED_COOKIE, {
        ...cookieOptions(req), httpOnly: false, path: '/', maxAge: undefined,
      });
    }
    return res.json({ ok: true, message: 'تم تسجيل الخروج' });
  }

  return {
    signToken, issueAuth, verifyAccessSession, renewAuth, refreshAuth, logoutAuth,
    SESSION_DAYS, REFRESH_COOKIE, REGISTERED_COOKIE,
  };
}

module.exports = { createSessionService, SESSION_DAYS, REFRESH_COOKIE, REGISTERED_COOKIE };
