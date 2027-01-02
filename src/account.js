const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { normalizePhone } = require('./auth');
const { findCommissionBan } = require('./commission-payments');
const { validNationalId, validCompressedPhoto } = require('./profile-completeness');

const PHONE_RE = /^01[0125][0-9]{8}$/;

function maskPhone(phone) {
  const value = String(phone || '');
  return value.length >= 7 ? `${value.slice(0, 4)}•••${value.slice(-3)}` : '•••';
}
function maskEmail(email) {
  const value = String(email || '');
  const at = value.indexOf('@');
  if (at < 1) return value ? '•••' : null;
  const name = value.slice(0, at);
  return `${name.slice(0, 2)}•••${value.slice(at)}`;
}
function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}
function validCoords(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}
function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// صورة لوحة العربية/رخصة القيادة: نفس فحص الصورة المضغوطة الحقيقية.
const validPlatePhoto = validCompressedPhoto;

function createAccountRouter({ query, one, many, tx, requireAuth, requireAdmin, publicUser, signToken, issueAuth, notifier }) {
  const router = express.Router();
  const issue = (res, user, sid) =>
    (typeof issueAuth === 'function' ? issueAuth(res, user, sid) : signToken(user));

  // ---------- ملخص الملف والتقييم الحقيقي ----------
  router.get('/account/profile', requireAuth, async (req, res) => {
    const stats = await one(
      `SELECT
         COUNT(*) FILTER (WHERE rider_id = $1 AND status = 'completed')::int AS rider_trips,
         COUNT(*) FILTER (WHERE driver_id = $1 AND status = 'completed')::int AS driver_trips,
         COUNT(rating) FILTER (WHERE driver_id = $1)::int AS ratings_count,
         AVG(rating) FILTER (WHERE driver_id = $1) AS rating_avg,
         COUNT(rider_rating) FILTER (WHERE rider_id = $1)::int AS rider_ratings_count,
         AVG(rider_rating) FILTER (WHERE rider_id = $1) AS rider_rating_avg
       FROM rides WHERE rider_id = $1 OR driver_id = $1`,
      [req.user.id],
    );
    const unread = await one(
      'SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
      [req.user.id],
    );
    // آخر تقييمات الركاب للسائق: النجوم والتعليق والتاريخ، من غير بيانات تواصل.
    const driverReviews = await many(
      `SELECT r.id AS ride_id, r.rating, r.rating_comment,
              COALESCE(r.rating_created_at, r.completed_at, r.created_at) AS created_at,
              rider.full_name AS rider_name
       FROM rides r JOIN users rider ON rider.id = r.rider_id
       WHERE r.driver_id = $1 AND r.status = 'completed' AND r.rating IS NOT NULL
       ORDER BY COALESCE(r.rating_created_at, r.completed_at, r.created_at) DESC, r.id DESC
       LIMIT 10`,
      [req.user.id],
    );
    return res.json({
      user: publicUser(req.dbUser),
      masked_phone: maskPhone(req.dbUser.phone),
      masked_email: maskEmail(req.dbUser.email),
      rating: stats?.rating_avg == null ? null : Math.round(Number(stats.rating_avg) * 100) / 100,
      ratings_count: Number(stats?.ratings_count || 0),
      rider_rating: stats?.rider_rating_avg == null ? null : Math.round(Number(stats.rider_rating_avg) * 100) / 100,
      rider_ratings_count: Number(stats?.rider_ratings_count || 0),
      loyalty_points: Number(req.dbUser.loyalty_points || 0),
      referral_code: req.dbUser.referral_code || null,
      driver_verification_status: req.dbUser.driver_verification_status || 'unverified',
      driver_verified: req.dbUser.driver_verification_status === 'verified',
      rider_trips: Number(stats?.rider_trips || 0),
      driver_trips: Number(stats?.driver_trips || 0),
      unread_notifications: Number(unread?.count || 0),
      driver_reviews: driverReviews.map((review) => ({
        ride_id: review.ride_id,
        rating: Number(review.rating),
        comment: review.rating_comment || null,
        rider_name: review.rider_name || null,
        created_at: review.created_at || null,
      })),
    });
  });

  // ---------- سجل الطلبات (راكبًا أو سائقًا) ----------
  router.get('/account/history', requireAuth, async (req, res) => {
    const rides = await many(
      `SELECT r.*, rider.full_name AS rider_name,
              driver.full_name AS driver_name, driver.vehicle_model,
              driver.vehicle_color, driver.plate_number,
              CASE WHEN r.rider_id = $1 THEN 'rider' ELSE 'driver' END AS perspective
       FROM rides r
       JOIN users rider ON rider.id = r.rider_id
       LEFT JOIN users driver ON driver.id = r.driver_id
       WHERE r.rider_id = $1 OR r.driver_id = $1
       ORDER BY r.id DESC LIMIT 100`,
      [req.user.id],
    );
    return res.json({ rides });
  });

  // ---------- الأماكن المحفوظة ----------
  router.get('/account/saved-places', requireAuth, async (req, res) => {
    const places = await many(
      'SELECT * FROM saved_places WHERE user_id = $1 ORDER BY id DESC LIMIT 50',
      [req.user.id],
    );
    return res.json({ places });
  });

  router.post('/account/saved-places', requireAuth, async (req, res) => {
    const name = cleanText(req.body?.name, 60);
    const label = cleanText(req.body?.label, 220);
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    if (!name || !label) return res.status(400).json({ error: 'اسم المكان وعنوانه مطلوبين' });
    if (!validCoords(lat, lng)) return res.status(400).json({ error: 'إحداثيات المكان مش صحيحة، حدده من الخريطة الأول' });
    try {
      const place = await one(
        `INSERT INTO saved_places (user_id, name, label, lat, lng)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [req.user.id, name, label, lat, lng],
      );
      return res.status(201).json({ place });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'عندك مكان محفوظ بنفس الاسم' });
      throw err;
    }
  });

  router.delete('/account/saved-places/:id', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'المكان مش موجود' });
    const deleted = await one(
      'DELETE FROM saved_places WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, req.user.id],
    );
    if (!deleted) return res.status(404).json({ error: 'المكان مش موجود' });
    return res.json({ ok: true });
  });

  // ---------- الإشعارات ----------
  router.get('/account/notifications', requireAuth, async (req, res) => {
    const [notifications, unread] = await Promise.all([
      many(
        'SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50',
        [req.user.id],
      ),
      one(
        'SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
        [req.user.id],
      ),
    ]);
    return res.json({ notifications, unread_count: Number(unread?.count || 0) });
  });

  router.post('/account/notifications/read-all', requireAuth, async (req, res) => {
    await query(
      'UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL',
      [req.user.id],
    );
    return res.json({ ok: true, unread_count: 0 });
  });

  router.post('/account/notifications/:id/read', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'الإشعار مش موجود' });
    const updated = await one(
      `UPDATE notifications SET read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [id, req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'الإشعار مش موجود' });
    const unread = await one(
      'SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
      [req.user.id],
    );
    return res.json({ notification: updated, unread_count: Number(unread?.count || 0) });
  });

  // ---------- الأمان: جهة طوارئ + مشاركة رحلة ----------
  router.patch('/account/emergency-contact', requireAuth, async (req, res) => {
    const name = req.body?.name === '' || req.body?.name == null ? null : cleanText(req.body.name, 80);
    const rawPhone = req.body?.phone === '' || req.body?.phone == null ? null : normalizePhone(req.body.phone);
    if (req.body?.name && !name) return res.status(400).json({ error: 'اسم جهة الطوارئ مش صحيح' });
    if (rawPhone && !PHONE_RE.test(rawPhone)) {
      return res.status(400).json({ error: 'رقم جهة الطوارئ لازم يكون موبايل مصري صحيح' });
    }
    if ((name && !rawPhone) || (!name && rawPhone)) {
      return res.status(400).json({ error: 'دخّل اسم ورقم جهة الطوارئ مع بعض، أو سيبهم فاضيين للحذف' });
    }
    const user = await one(
      `UPDATE users SET emergency_contact_name = $1, emergency_contact_phone = $2
       WHERE id = $3 RETURNING *`,
      [name, rawPhone, req.user.id],
    );
    return res.json({ user: publicUser(user) });
  });

  router.post('/account/rides/:id/share', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const ride = await one('SELECT * FROM rides WHERE id = $1', [rideId]);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    if (ride.rider_id !== req.user.id && ride.driver_id !== req.user.id) {
      return res.status(403).json({ error: 'مش مسموح تشارك الرحلة دي' });
    }
    if (!['requested', 'accepted', 'arrived', 'started'].includes(ride.status)) {
      return res.status(409).json({ error: 'مشاركة الرحلة متاحة للرحلات الجارية بس' });
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const share = await one(
      `INSERT INTO ride_shares (ride_id, user_id, token, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '12 hours') RETURNING *`,
      [ride.id, req.user.id, token],
    );
    return res.status(201).json({
      share: { id: share.id, token: share.token, expires_at: share.expires_at },
      path: `/?share=${share.token}`,
    });
  });

  router.delete('/account/rides/:id/share', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    await query(
      `UPDATE ride_shares SET revoked_at = NOW()
       WHERE ride_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [rideId, req.user.id],
    );
    return res.json({ ok: true });
  });

  // رابط مشاركة عام محدود: حالة الرحلة والأماكن والسواق والعربية والموقع
  // الحالي إن وُجد، دون أرقام موبايل أو بيانات حساب.
  router.get('/share/:token', async (req, res) => {
    const token = String(req.params.token || '');
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) {
      return res.status(404).json({ error: 'رابط المشاركة مش صالح' });
    }
    const share = await one(
      `SELECT * FROM ride_shares
       WHERE token = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
      [token],
    );
    if (!share) return res.status(404).json({ error: 'رابط المشاركة انتهى أو اتلغى' });
    const ride = await one(
      `SELECT r.id, r.status, r.pickup_label, r.dest_label, r.pickup_lat, r.pickup_lng,
              r.dest_lat, r.dest_lng, r.driver_lat, r.driver_lng, r.location_at,
              r.final_price, r.price, r.created_at,
              driver.full_name AS driver_name, driver.vehicle_model,
              driver.vehicle_color, driver.plate_number,
              rider.full_name AS rider_name
       FROM rides r
       JOIN users rider ON rider.id = r.rider_id
       LEFT JOIN users driver ON driver.id = r.driver_id
       WHERE r.id = $1`,
      [share.ride_id],
    );
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    return res.json({ ride, expires_at: share.expires_at });
  });

  // ---------- الإعدادات ----------
  router.patch('/account/settings', requireAuth, async (req, res) => {
    const updates = {};
    if (req.body?.full_name !== undefined) {
      const name = cleanText(req.body.full_name, 80);
      if (!name) return res.status(400).json({ error: 'الاسم مش صحيح' });
      updates.full_name = name;
    }
    if (req.body?.national_id !== undefined) {
      if (!req.dbUser.is_driver && req.dbUser.role !== 'driver') {
        return res.status(403).json({ error: 'الرقم القومي للسواقين بس، فعّل وضع السائق الأول' });
      }
      const nationalId = validNationalId(req.body.national_id);
      if (!nationalId) {
        return res.status(400).json({ error: 'دخّل الرقم القومي الكامل (14 رقم) صح' });
      }
      updates.national_id = nationalId;
    }
    if (req.body?.driving_license_photo_data_url !== undefined) {
      if (!req.dbUser.is_driver && req.dbUser.role !== 'driver') {
        return res.status(403).json({ error: 'صورة رخصة القيادة للسواقين بس، فعّل وضع السائق الأول' });
      }
      const licensePhoto = validPlatePhoto(req.body.driving_license_photo_data_url);
      if (!licensePhoto) {
        return res.status(400).json({ error: 'صورة رخصة القيادة مش صالحة، صوّر الرخصة صورة واضحة وحاول تاني' });
      }
      updates.driving_license_photo_data_url = licensePhoto;
    }
    const vehicleFields = ['vehicle_model', 'vehicle_color', 'plate_number'];
    const wantsVehicle = vehicleFields.some((field) => req.body?.[field] !== undefined) ||
      req.body?.plate_photo_data_url !== undefined;
    let confirmVehicle = false;
    if (wantsVehicle) {
      if (!req.dbUser.is_driver && req.dbUser.role !== 'driver') {
        return res.status(403).json({ error: 'بيانات العربية للسواقين بس، فعّل وضع السائق الأول' });
      }
      // التعديل من «حسابي»: البيانات كاملة دايمًا، ولو رقم اللوحة اتغير
      // لازم صورة لوحة جديدة مطابقة للرقم الجديد.
      const next = {};
      for (const field of vehicleFields) {
        const value = req.body[field] === undefined ? req.dbUser[field] : req.body[field];
        if (typeof value !== 'string' || !value.trim() || value.trim().length > 60) {
          return res.status(400).json({ error: 'بيانات العربية مطلوبة كاملة: الموديل واللون ورقم اللوحة' });
        }
        next[field] = value.trim();
        updates[field] = next[field];
      }
      if (await findCommissionBan(one, { plateNumber: next.plate_number })) {
        return res.status(403).json({ error: 'لوحة السيارة دي محظورة تمامًا من منصة Sikka' });
      }
      let platePhoto = null;
      if (req.body.plate_photo_data_url !== undefined &&
          req.body.plate_photo_data_url !== null && req.body.plate_photo_data_url !== '') {
        platePhoto = validPlatePhoto(req.body.plate_photo_data_url);
        if (!platePhoto) {
          return res.status(400).json({ error: 'صورة اللوحة مش صالحة، صوّر اللوحة صورة واضحة وحاول تاني' });
        }
        updates.plate_photo_data_url = platePhoto;
      }
      if (next.plate_number !== (req.dbUser.plate_number || '') && !platePhoto) {
        return res.status(400).json({ error: 'غيّرت رقم اللوحة، صوّر اللوحة الجديدة من حسابي عشان الصورة تطابق الرقم' });
      }
      confirmVehicle = Boolean(platePhoto || req.dbUser.plate_photo_data_url);
    }
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'مفيش بيانات للتحديث' });
    const keys = Object.keys(updates);
    const sets = keys.map((field, index) => `${field} = $${index + 1}`).join(', ') +
      (confirmVehicle ? ', vehicle_confirmed_at = COALESCE(vehicle_confirmed_at, NOW())' : '');
    let user;
    try {
      user = await one(
        `UPDATE users SET ${sets} WHERE id = $${keys.length + 1} RETURNING *`,
        [...Object.values(updates), req.user.id],
      );
    } catch (err) {
      if (err.code === '23505' && updates.national_id) {
        return res.status(409).json({ error: 'الرقم القومي ده مسجل على حساب تاني' });
      }
      throw err;
    }
    return res.json({ user: publicUser(user) });
  });

  router.post('/account/change-password', requireAuth, async (req, res) => {
    const current = req.body?.current_password;
    const next = req.body?.new_password;
    const confirm = req.body?.confirm_password;
    if (typeof current !== 'string' || !current) {
      return res.status(400).json({ error: 'دخّل كلمة المرور الحالية' });
    }
    if (typeof next !== 'string' || next.length < 8) {
      return res.status(400).json({ error: 'كلمة المرور الجديدة لازم تكون 8 حروف على الأقل' });
    }
    if (confirm !== undefined && confirm !== next) {
      return res.status(400).json({ error: 'تأكيد كلمة المرور مش زي الجديدة' });
    }
    const ok = await bcrypt.compare(current, req.dbUser.password_hash);
    if (!ok) return res.status(401).json({ error: 'كلمة المرور الحالية غلط' });
    if (next === current) {
      return res.status(400).json({ error: 'كلمة المرور الجديدة لازم تختلف عن الحالية' });
    }
    const hash = await bcrypt.hash(next, 10);
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    return res.json({ ok: true, message: 'تم تغيير كلمة المرور بنجاح' });
  });

  // ---------- وضع السائق: تفعيل وتبديل دون فقدان الحساب ----------
  router.post('/account/driver/enable', requireAuth, async (req, res) => {
    if (req.dbUser.role === 'admin') {
      return res.status(403).json({ error: 'حساب الإدارة مش بيتحول لوضع سائق' });
    }
    const vehicleModel = cleanText(req.body?.vehicle_model, 60);
    const vehicleColor = cleanText(req.body?.vehicle_color, 60);
    const plateNumber = cleanText(req.body?.plate_number, 60);
    if (!vehicleModel || !vehicleColor || !plateNumber) {
      return res.status(400).json({ error: 'بيانات العربية مطلوبة: الموديل واللون ورقم اللوحة' });
    }
    const nationalId = validNationalId(req.body?.national_id) ||
      validNationalId(req.dbUser.national_id);
    if (!nationalId) {
      return res.status(400).json({ error: 'دخّل الرقم القومي الكامل (14 رقم) عشان تفعّل وضع السائق' });
    }
    const licensePhoto = validPlatePhoto(req.body?.driving_license_photo_data_url)
      || req.dbUser.driving_license_photo_data_url || null;
    if (!licensePhoto) {
      return res.status(400).json({ error: 'صوّر رخصة القيادة الأول عشان تفعّل وضع السائق' });
    }
    if (await findCommissionBan(one, {
      fullName: req.dbUser.full_name, phone: req.dbUser.phone,
      email: req.dbUser.email, plateNumber,
    })) {
      return res.status(403).json({ error: 'الاسم أو البيانات أو لوحة السيارة محظورة تمامًا من منصة Sikka' });
    }
    let user;
    try {
      user = await one(
        `UPDATE users
         SET is_driver = TRUE, role = 'driver',
             vehicle_model = $1, vehicle_color = $2, plate_number = $3,
             national_id = $4, driving_license_photo_data_url = $5
         WHERE id = $6 RETURNING *`,
        [vehicleModel, vehicleColor, plateNumber, nationalId, licensePhoto, req.user.id],
      );
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'الرقم القومي ده مسجل على حساب تاني' });
      }
      throw err;
    }
    return res.json({
      ok: true, token: issue(res, user, req.sessionId), user: publicUser(user),
      message: 'تم تفعيل وضع السائق على نفس حسابك',
    });
  });

  // ---------- تأكيد بيانات العربية + صورة اللوحة (كارت الكابتن) ----------
  // بعد التأكيد الكارت يختفي نهائيًا من الرئيسية وشاشة الكابتن،
  // وأي تعديل بعد كده من «حسابي» بس (PATCH /account/settings).
  router.post('/account/driver/vehicle/confirm', requireAuth, async (req, res) => {
    if (!req.dbUser.is_driver && req.dbUser.role !== 'driver') {
      return res.status(403).json({ error: 'تأكيد بيانات العربية للسواقين بس، فعّل وضع السائق الأول' });
    }
    const vehicleModel = cleanText(req.body?.vehicle_model, 60);
    const vehicleColor = cleanText(req.body?.vehicle_color, 60);
    const plateNumber = cleanText(req.body?.plate_number, 60);
    if (!vehicleModel || !vehicleColor || !plateNumber) {
      return res.status(400).json({ error: 'بيانات العربية مطلوبة كاملة: الموديل واللون ورقم اللوحة' });
    }
    let platePhoto = null;
    if (req.body?.plate_photo_data_url) {
      platePhoto = validPlatePhoto(req.body.plate_photo_data_url);
      if (!platePhoto) {
        return res.status(400).json({ error: 'صورة اللوحة مش صالحة، صوّر اللوحة صورة واضحة وحاول تاني' });
      }
    } else if (!req.dbUser.plate_photo_data_url) {
      return res.status(400).json({ error: 'صوّر لوحة العربية الأول عشان تأكد بيانات سيارتك' });
    }
    if (await findCommissionBan(one, { plateNumber })) {
      return res.status(403).json({ error: 'لوحة السيارة دي محظورة تمامًا من منصة Sikka' });
    }
    const licensePhoto = validPlatePhoto(req.body?.driving_license_photo_data_url)
      || req.dbUser.driving_license_photo_data_url || null;
    if (!licensePhoto) {
      return res.status(400).json({ error: 'صوّر رخصة القيادة الأول عشان تأكد بياناتك كسائق' });
    }
    const user = await one(
      `UPDATE users
       SET vehicle_model = $1, vehicle_color = $2, plate_number = $3,
           plate_photo_data_url = COALESCE($4, plate_photo_data_url),
           driving_license_photo_data_url = $5,
           vehicle_confirmed_at = COALESCE(vehicle_confirmed_at, NOW())
       WHERE id = $6 RETURNING *`,
      [vehicleModel, vehicleColor, plateNumber, platePhoto, licensePhoto, req.user.id],
    );
    return res.json({
      ok: true, user: publicUser(user),
      message: 'تم تأكيد بيانات سيارتك',
    });
  });

  // ---------- حالة اتصال الكابتن / استقبال الطلبات ----------
  router.post('/account/driver/online', requireAuth, async (req, res) => {
    if (!req.dbUser.is_driver && req.dbUser.role !== 'driver') {
      return res.status(403).json({ error: 'حالة الاتصال للسواقين بس، فعّل وضع السائق الأول' });
    }
    if (typeof req.body?.online !== 'boolean') {
      return res.status(400).json({ error: 'حالة الاتصال مش صحيحة' });
    }
    const user = await one(
      'UPDATE users SET driver_online = $1 WHERE id = $2 RETURNING *',
      [req.body.online, req.user.id],
    );
    return res.json({
      ok: true, user: publicUser(user), driver_online: req.body.online,
      message: req.body.online ? 'انت متصل وبتستقبل طلبات' : 'انت غير متصل ومش هتوصلك طلبات جديدة',
    });
  });

  router.post('/account/mode', requireAuth, async (req, res) => {
    const mode = req.body?.mode;
    if (!['rider', 'driver'].includes(mode)) {
      return res.status(400).json({ error: 'الوضع المطلوب مش صحيح' });
    }
    if (req.dbUser.role === 'admin') {
      return res.status(403).json({ error: 'حساب الإدارة مش بيبدل أوضاع' });
    }
    if (mode === 'driver' && !req.dbUser.is_driver && req.dbUser.role !== 'driver') {
      return res.status(409).json({
        error: 'فعّل وضع السائق الأول ببيانات العربية',
        needs_driver_activation: true,
      });
    }
    const user = await one(
      `UPDATE users SET role = $1,
              is_driver = CASE WHEN $1 = 'driver' THEN TRUE ELSE is_driver END
       WHERE id = $2 RETURNING *`,
      [mode, req.user.id],
    );
    return res.json({
      ok: true, token: issue(res, user, req.sessionId), user: publicUser(user),
      message: mode === 'driver' ? 'أنت دلوقتي في وضع السائق' : 'رجعت لوضع الراكب',
    });
  });

  // ---------- الشكاوى والدعم ----------
  router.get('/account/support', requireAuth, async (req, res) => {
    const messages = await many(
      'SELECT * FROM support_messages WHERE user_id = $1 ORDER BY id DESC LIMIT 50',
      [req.user.id],
    );
    return res.json({ messages });
  });

  router.post('/account/support', requireAuth, async (req, res) => {
    const category = ['general', 'ride', 'payment', 'account', 'safety'].includes(req.body?.category)
      ? req.body.category : null;
    const message = cleanText(req.body?.message, 2000);
    if (!category) return res.status(400).json({ error: 'اختار نوع الشكوى' });
    if (!message || message.length < 5) {
      return res.status(400).json({ error: 'اكتب شكوى واضحة (5 حروف على الأقل)' });
    }
    const recent = await one(
      `SELECT COUNT(*)::int AS count FROM support_messages
       WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
      [req.user.id],
    );
    if (Number(recent?.count || 0) >= 10) {
      return res.status(429).json({ error: 'بعت شكاوى كتير في وقت قصير، استنى شوية' });
    }
    const saved = await one(
      `INSERT INTO support_messages (user_id, category, message)
       VALUES ($1, $2, $3) RETURNING *`,
      [req.user.id, category, message],
    );
    // بلّغ الأدمن إن فيه شكوى جديدة (إشعار محفوظ + فوري)، من غير نص الشكوى.
    if (notifier && typeof notifier.notifyUser === 'function') {
      try {
        const admins = await many(
          "SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE",
        );
        await Promise.all(admins.map((admin) => notifier.notifyUser(admin.id, {
          type: 'complaint_created',
          message: 'وصلت شكوى جديدة من عميل/سائق، افتح لوحة الإدارة لمراجعتها.',
          dedupeKey: `complaint:${saved.id}:created:admin:${admin.id}`,
          extra: { complaint_id: saved.id, status: saved.status },
        })));
      } catch { /* الشكوى اتحفظت، فشل الإشعار ما يلغيهاش */ }
    }
    return res.status(201).json({
      message: saved,
      complaint: saved,
      info: 'وصلت شكواك للأدمن وهنراجعها، الرد مش فوري وهيظهر هنا بحالتها في حسابك.',
    });
  });

  router.get('/admin/support', requireAuth, requireAdmin, async (req, res) => {
    const status = ['open', 'in_progress', 'resolved'].includes(req.query.status)
      ? req.query.status : null;
    const messages = await many(
      `SELECT s.*, u.full_name, u.phone, u.email, u.role AS user_role, u.is_driver
       FROM support_messages s JOIN users u ON u.id = s.user_id
       WHERE ($1::text IS NULL OR s.status = $1)
       ORDER BY s.id DESC LIMIT 100`,
      [status],
    );
    return res.json({ messages });
  });

  router.patch('/admin/support/:id', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'الشكوى مش موجودة' });
    const status = ['open', 'in_progress', 'resolved'].includes(req.body?.status)
      ? req.body.status : null;
    const reply = req.body?.admin_reply === undefined || req.body.admin_reply === ''
      ? null : cleanText(req.body.admin_reply, 2000);
    if (!status && !reply) return res.status(400).json({ error: 'مفيش تحديث صالح' });
    if (req.body?.admin_reply && !reply) return res.status(400).json({ error: 'الرد مش صحيح' });
    const updated = await one(
      `UPDATE support_messages
       SET status = COALESCE($1, status),
           admin_reply = COALESCE($2, admin_reply),
           updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [status, reply, id],
    );
    if (!updated) return res.status(404).json({ error: 'الشكوى مش موجودة' });
    // بلّغ صاحب الشكوى إن الأدمن رد/غيّر الحالة، ويشوف التفاصيل في حسابه.
    if (notifier && typeof notifier.notifyUser === 'function') {
      await notifier.notifyUser(updated.user_id, {
        type: 'complaint_updated',
        message: reply
          ? 'الأدمن رد على شكواك، افتح قسم الشكاوى في حسابك عشان تشوف الرد.'
          : 'حالة شكواك اتحدّثت، افتح قسم الشكاوى في حسابك عشان تشوفها.',
        dedupeKey: `complaint:${updated.id}:updated:${updated.updated_at || Date.now()}:user:${updated.user_id}`,
        extra: { complaint_id: updated.id, status: updated.status },
      });
    }
    return res.json({ message: updated, complaint: updated });
  });

  return router;
}

module.exports = { createAccountRouter, maskPhone, maskEmail, validPlatePhoto };
