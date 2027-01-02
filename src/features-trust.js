const express = require('express');
const { normalizePhone } = require('./auth');
const { findCommissionBan } = require('./commission-payments');
const { validNationalId } = require('./profile-completeness');

const PHONE_RE = /^01[0125][0-9]{8}$/;
const ACTIVE_RIDE_STATUSES = ['accepted', 'arrived', 'started'];

const VERIFICATION_DISCLAIMER =
  'دي مراجعة داخلية لبيانات وصفية قدمها السائق داخل المنصة، ومش تحقق حكومي رسمي ولا بديل عن فحص المستندات الأصلية.';
const AUDIO_LIMITS =
  'التسجيل بيتم محليًا على جهاز الطرف اللي بدأه بس، ومش بيترفع للسيرفر ولا بيتحفظ عند Sikka. السيرفر بيحفظ حالة موافقة الطرفين ووقت البدء/الإيقاف فقط، وإيقاف الطرف التاني أو سحب موافقته بيحدّث الحالة ويطلب الإيقاف لكنه ما يقدرش يمسح ملفًا على جهاز الطرف الأول.';
const LOST_ITEM_PRIVACY =
  'التواصل عن الحاجة الضايعة بيتم داخل المنصة من غير مشاركة أرقام موبايل.';

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}

function optionalText(value, max) {
  if (value === undefined || value === null || value === '') return null;
  return cleanText(value, max);
}

function normalizeDigits(value) {
  return String(value)
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
}

function cleanLast4(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = normalizeDigits(String(value).trim());
  return /^[0-9]{4}$/.test(text) ? text : null;
}

function maskPhone(phone) {
  const value = String(phone || '');
  return value.length >= 7 ? `${value.slice(0, 4)}•••${value.slice(-3)}` : '•••';
}

function containsPhoneNumber(text) {
  const compact = normalizeDigits(text).replace(/[\s().-]/g, '');
  return /(?:\+?20|0020)?01[0125][0-9]{8}/.test(compact) || /[0-9]{11,}/.test(compact);
}

function validMonthlyLimit(value) {
  if (value === null) return null;
  return Number.isInteger(value) && value >= 0 && value <= 100_000_000 ? value : undefined;
}

function isDriverUser(user) {
  return Boolean(user && (user.is_driver === true || user.role === 'driver'));
}

function rideParty(ride, userId) {
  if (!ride) return null;
  if (ride.rider_id === userId) return 'rider';
  if (ride.driver_id === userId) return 'driver';
  return null;
}

function createTrustRouter({ query, one, many, tx, requireAuth, requireAdmin, notifier }) {
  const router = express.Router();

  // query موجود في العقد للتوافق مع بقية الـrouters؛ أغلب العمليات هنا
  // تحتاج RETURNING فتستخدم one/many، والعمليات متعددة الجداول تستخدم tx.
  void query;

  async function notify(userId, payload) {
    if (!userId || !notifier || typeof notifier.notifyUser !== 'function') return null;
    try {
      return await notifier.notifyUser(userId, payload);
    } catch {
      // الإشعار مهم، لكن فشله لا يجب أن يلغي عملية أمان/ثقة تم حفظها.
      return null;
    }
  }

  async function currentUser(req) {
    if (req.dbUser) return req.dbUser;
    return one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  }

  async function getRide(rideId) {
    return one('SELECT * FROM rides WHERE id = $1', [rideId]);
  }

  function audioPayload(session, ride) {
    const riderConsent = session?.rider_consent === true;
    const driverConsent = session?.driver_consent === true;
    const status = session?.status || 'consent_pending';
    const canRecord = Boolean(
      riderConsent &&
      driverConsent &&
      status !== 'declined' &&
      ride &&
      ACTIVE_RIDE_STATUSES.includes(ride.status),
    );
    return {
      session: {
        id: session?.id || null,
        ride_id: ride?.id || session?.ride_id || null,
        rider_consent: riderConsent,
        driver_consent: driverConsent,
        status,
        started_by: session?.started_by || null,
        started_at: session?.started_at || null,
        stopped_at: session?.stopped_at || null,
        created_at: session?.created_at || null,
        updated_at: session?.updated_at || null,
      },
      can_record: canRecord,
      recording_storage: 'local_device_only',
      server_upload: false,
      limits: AUDIO_LIMITS,
    };
  }

  function favoritePayload(row) {
    if (!row) return null;
    const status = row.driver_verification_status || 'unverified';
    return {
      id: row.favorite_id || row.id,
      driver_id: row.driver_id,
      driver_name: row.driver_name,
      vehicle_model: row.vehicle_model || null,
      vehicle_color: row.vehicle_color || null,
      vehicle_plate: row.vehicle_plate || null,
      driver_verification_status: status,
      verified: row.verified === true || status === 'verified',
      rating_avg: row.rating_avg == null
        ? null
        : Math.round(Number(row.rating_avg) * 100) / 100,
      ratings_count: Number(row.ratings_count || 0),
      favorited_at: row.favorited_at || row.created_at || null,
    };
  }

  function familyPayload(row) {
    if (!row) return null;
    const shareRides = row.share_rides !== false;
    return {
      id: row.id,
      owner_id: row.owner_id,
      member_id: row.member_id,
      owner_name: row.owner_name || null,
      member_name: row.member_name || null,
      masked_phone: maskPhone(row.member_phone || row.owner_phone),
      monthly_limit_cents: row.monthly_limit_cents == null
        ? null
        : Number(row.monthly_limit_cents),
      status: row.status,
      share_rides: shareRides,
      // لا يوجد عمود active في الـschema المتفق عليها؛ active هنا alias
      // قابل للعكس لـshare_rides، وليس إلغاءً لقبول العضو.
      active: shareRides,
      created_at: row.created_at || null,
      updated_at: row.updated_at || null,
    };
  }

  async function getFamilyById(id) {
    return one(
      `SELECT fm.*,
              member.full_name AS member_name, member.phone AS member_phone,
              owner.full_name AS owner_name, owner.phone AS owner_phone
       FROM family_members fm
       JOIN users member ON member.id = fm.member_id
       JOIN users owner ON owner.id = fm.owner_id
       WHERE fm.id = $1`,
      [id],
    );
  }

  // ---------- توثيق السائق: بيانات وصفية ومراجعة داخلية فقط ----------
  router.get('/features/driver-verification', requireAuth, async (req, res) => {
    const [user, verification] = await Promise.all([
      currentUser(req),
      one(
        'SELECT * FROM driver_verifications WHERE user_id = $1',
        [req.user.id],
      ),
    ]);
    return res.json({
      is_driver: isDriverUser(user),
      status: verification?.status || user?.driver_verification_status || 'unverified',
      verification: verification || null,
      disclaimer: VERIFICATION_DISCLAIMER,
    });
  });

  router.post('/features/driver-verification', requireAuth, async (req, res) => {
    const user = await currentUser(req);
    if (!isDriverUser(user)) {
      return res.status(403).json({ error: 'توثيق السائق متاح بعد تفعيل وضع السائق بس' });
    }

    const fullNationalId = req.body?.national_id === undefined
      ? null : validNationalId(req.body.national_id);
    if (req.body?.national_id !== undefined && !fullNationalId) {
      return res.status(400).json({ error: 'دخّل الرقم القومي الكامل (14 رقم) صح' });
    }
    const nationalIdLast4 = fullNationalId
      ? fullNationalId.slice(-4)
      : cleanLast4(req.body?.national_id_last4);
    const licenseLast4 = cleanLast4(req.body?.license_last4);
    const vehiclePlate = cleanText(req.body?.vehicle_plate, 60);
    const vehicleModel = cleanText(req.body?.vehicle_model, 60);
    const vehicleColor = cleanText(req.body?.vehicle_color, 40);
    const documentsNote = optionalText(req.body?.documents_note, 1000);

    if (!nationalIdLast4 || !licenseLast4) {
      return res.status(400).json({
        error: 'دخّل الرقم القومي الكامل (14 رقم) وآخر 4 أرقام من الرخصة',
      });
    }
    if (!vehiclePlate || !vehicleModel || !vehicleColor) {
      return res.status(400).json({ error: 'بيانات العربية مطلوبة: اللوحة والموديل واللون' });
    }
    if (req.body?.documents_note && !documentsNote) {
      return res.status(400).json({ error: 'ملاحظة المستندات طويلة أو مش صحيحة' });
    }

    if (await findCommissionBan(one, { plateNumber: vehiclePlate })) {
      return res.status(403).json({ error: 'لوحة السيارة دي محظورة تمامًا من منصة Sikka' });
    }
    const verification = await tx(async (client) => {
      const saved = await one(
        `INSERT INTO driver_verifications (
           user_id, national_id_last4, license_last4, vehicle_plate,
           vehicle_model, vehicle_color, documents_note, status,
           admin_note, submitted_at, reviewed_at, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', NULL, NOW(), NULL, NOW(), NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           national_id_last4 = EXCLUDED.national_id_last4,
           license_last4 = EXCLUDED.license_last4,
           vehicle_plate = EXCLUDED.vehicle_plate,
           vehicle_model = EXCLUDED.vehicle_model,
           vehicle_color = EXCLUDED.vehicle_color,
           documents_note = EXCLUDED.documents_note,
           status = 'pending',
           admin_note = NULL,
           submitted_at = NOW(),
           reviewed_at = NULL,
           updated_at = NOW()
         RETURNING *`,
        [
          req.user.id, nationalIdLast4, licenseLast4, vehiclePlate,
          vehicleModel, vehicleColor, documentsNote,
        ],
        client,
      );
      await one(
        `UPDATE users
         SET driver_verification_status = 'pending',
             vehicle_model = $1, vehicle_color = $2, plate_number = $3,
             national_id = COALESCE($5, national_id)
         WHERE id = $4
         RETURNING id, driver_verification_status, vehicle_model, vehicle_color, plate_number`,
        [vehicleModel, vehicleColor, vehiclePlate, req.user.id, fullNationalId],
        client,
      );
      return saved;
    });

    let admins = [];
    try {
      admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE");
    } catch {
      admins = [];
    }
    const submittedStamp = verification.submitted_at
      ? new Date(verification.submitted_at).getTime()
      : Date.now();
    await Promise.all(admins.map((admin) => notify(admin.id, {
      type: 'driver_verification_submitted',
      message: 'سائق بعت بيانات توثيق وصفية للمراجعة الداخلية',
      dedupeKey: `driver-verification:${verification.id}:submitted:${submittedStamp}:user:${admin.id}`,
      extra: { driver_verification_id: verification.id, status: 'pending' },
    })));

    return res.status(201).json({
      verification,
      status: 'pending',
      disclaimer: VERIFICATION_DISCLAIMER,
    });
  });

  router.get('/admin/driver-verifications', requireAuth, requireAdmin, async (req, res) => {
    const status = req.query.status === undefined ? null : req.query.status;
    if (status !== null && !['pending', 'verified', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'حالة التوثيق المطلوبة مش صحيحة' });
    }
    const verifications = await many(
      `SELECT dv.*, u.full_name AS driver_name, u.phone AS driver_phone,
              u.email AS driver_email,
              u.driver_verification_status AS user_verification_status
       FROM driver_verifications dv
       JOIN users u ON u.id = dv.user_id
       WHERE ($1::text IS NULL OR dv.status = $1)
       ORDER BY CASE dv.status WHEN 'pending' THEN 0 ELSE 1 END,
                dv.submitted_at DESC NULLS LAST, dv.id DESC
       LIMIT 100`,
      [status],
    );
    return res.json({ verifications, disclaimer: VERIFICATION_DISCLAIMER });
  });

  router.patch('/admin/driver-verifications/:id', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'طلب التوثيق مش موجود' });
    const status = ['verified', 'rejected'].includes(req.body?.status)
      ? req.body.status
      : null;
    const adminNote = optionalText(req.body?.admin_note, 1000);
    if (!status) return res.status(400).json({ error: 'الحالة لازم تكون verified أو rejected' });
    if (req.body?.admin_note && !adminNote) {
      return res.status(400).json({ error: 'ملاحظة الإدارة طويلة أو مش صحيحة' });
    }

    const verification = await tx(async (client) => {
      const updated = await one(
        `UPDATE driver_verifications
         SET status = $1, admin_note = $2, reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [status, adminNote, id],
        client,
      );
      if (!updated) return null;
      await one(
        `UPDATE users SET driver_verification_status = $1
         WHERE id = $2
         RETURNING id, driver_verification_status`,
        [status, updated.user_id],
        client,
      );
      return updated;
    });
    if (!verification) return res.status(404).json({ error: 'طلب التوثيق مش موجود' });

    const reviewedStamp = verification.reviewed_at
      ? new Date(verification.reviewed_at).getTime()
      : Date.now();
    await notify(verification.user_id, {
      type: 'driver_verification_reviewed',
      message: status === 'verified'
        ? 'تم قبول بيانات توثيق السائق في المراجعة الداخلية'
        : 'بيانات توثيق السائق محتاجة تعديل بعد المراجعة الداخلية',
      dedupeKey: `driver-verification:${verification.id}:reviewed:${status}:${reviewedStamp}:user:${verification.user_id}`,
      extra: { driver_verification_id: verification.id, status },
    });

    return res.json({ verification, status, disclaimer: VERIFICATION_DISCLAIMER });
  });

  // ---------- تنبيه أمان أثناء رحلة جارية ----------
  router.post('/rides/:id/safety-alert', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const ride = await getRide(rideId);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    if (!rideParty(ride, req.user.id)) {
      return res.status(403).json({ error: 'تنبيه الأمان متاح لطرفي الرحلة بس' });
    }
    if (!ACTIVE_RIDE_STATUSES.includes(ride.status)) {
      return res.status(409).json({ error: 'تنبيه الأمان متاح أثناء رحلة جارية بس' });
    }

    const suppliedMessage = optionalText(req.body?.message, 1000);
    if (req.body?.message && !suppliedMessage) {
      return res.status(400).json({ error: 'رسالة تنبيه الأمان طويلة أو مش صحيحة' });
    }
    const message = suppliedMessage || 'تنبيه أمان من أحد طرفي الرحلة';

    const alert = await one(
      `INSERT INTO safety_alerts (ride_id, user_id, message, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'open', NOW(), NOW())
       RETURNING *`,
      [ride.id, req.user.id, message],
    );

    // نسخة دعم بسيطة بأفضل جهد؛ فشلها لا يلغي تنبيه الأمان نفسه.
    let supportMessage = null;
    try {
      supportMessage = await one(
        `INSERT INTO support_messages (user_id, category, message, status, created_at, updated_at)
         VALUES ($1, 'safety', $2, 'open', NOW(), NOW())
         RETURNING *`,
        [req.user.id, `تنبيه أمان لرحلة #${ride.id}: ${message}`],
      );
    } catch {
      supportMessage = null;
    }

    let admins = [];
    try {
      admins = await many("SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE");
    } catch {
      admins = [];
    }
    const notified = await Promise.all(admins.map((admin) => notify(admin.id, {
      type: 'safety_alert',
      message: `تنبيه أمان عاجل في رحلة #${ride.id}`,
      rideId: ride.id,
      dedupeKey: `safety-alert:${alert.id}:user:${admin.id}`,
      extra: { safety_alert_id: alert.id, status: 'open' },
    })));

    return res.status(201).json({
      alert,
      support_message_id: supportMessage?.id || null,
      admins_notified: notified.filter(Boolean).length,
      message: 'وصل تنبيه الأمان للإدارة. لو في خطر فوري اتصل بخدمات الطوارئ المحلية مباشرة.',
    });
  });

  router.get('/admin/safety-alerts', requireAuth, requireAdmin, async (req, res) => {
    const status = req.query.status === undefined ? null : req.query.status;
    if (status !== null && !['open', 'acknowledged', 'resolved'].includes(status)) {
      return res.status(400).json({ error: 'حالة تنبيه الأمان المطلوبة مش صحيحة' });
    }
    const alerts = await many(
      `SELECT sa.*, u.full_name AS reporter_name, u.phone AS reporter_phone,
              r.rider_id, r.driver_id, r.status AS ride_status,
              r.pickup_label, r.dest_label
       FROM safety_alerts sa
       JOIN users u ON u.id = sa.user_id
       JOIN rides r ON r.id = sa.ride_id
       WHERE ($1::text IS NULL OR sa.status = $1)
       ORDER BY CASE sa.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
                sa.id DESC
       LIMIT 100`,
      [status],
    );
    return res.json({ alerts });
  });

  router.patch('/admin/safety-alerts/:id', requireAuth, requireAdmin, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'تنبيه الأمان مش موجود' });
    const status = ['acknowledged', 'resolved'].includes(req.body?.status)
      ? req.body.status
      : null;
    if (!status) {
      return res.status(400).json({ error: 'الحالة لازم تكون acknowledged أو resolved' });
    }
    const alert = await one(
      `UPDATE safety_alerts SET status = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [status, id],
    );
    if (!alert) return res.status(404).json({ error: 'تنبيه الأمان مش موجود' });

    await notify(alert.user_id, {
      type: 'safety_alert_update',
      message: status === 'acknowledged'
        ? 'الإدارة شافت تنبيه الأمان وبدأت متابعته'
        : 'الإدارة قفلت تنبيه الأمان بعد المتابعة',
      rideId: alert.ride_id,
      dedupeKey: `safety-alert:${alert.id}:status:${status}:user:${alert.user_id}`,
      extra: { safety_alert_id: alert.id, status },
    });
    return res.json({ alert });
  });

  // ---------- تسجيل صوتي محلي بموافقة الطرفين ----------
  router.post('/rides/:id/audio-consent', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    if (typeof req.body?.consent !== 'boolean') {
      return res.status(400).json({ error: 'لازم تبعت consent بقيمة true أو false' });
    }
    const ride = await getRide(rideId);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const party = rideParty(ride, req.user.id);
    if (!party) return res.status(403).json({ error: 'موافقة التسجيل متاحة لطرفي الرحلة بس' });
    if (!ACTIVE_RIDE_STATUSES.includes(ride.status)) {
      return res.status(409).json({ error: 'موافقة التسجيل متاحة لرحلة accepted أو arrived أو started بس' });
    }

    const isRider = party === 'rider';
    const consent = req.body.consent;
    const session = await one(
      `INSERT INTO ride_audio_sessions (
         ride_id, rider_consent, driver_consent, status, created_at, updated_at
       ) VALUES (
         $1,
         CASE WHEN $2 THEN $3 ELSE FALSE END,
         CASE WHEN $2 THEN FALSE ELSE $3 END,
         CASE WHEN $3 THEN 'consent_pending' ELSE 'declined' END,
         NOW(), NOW()
       )
       ON CONFLICT (ride_id) DO UPDATE SET
         rider_consent = CASE WHEN $2 THEN $3 ELSE ride_audio_sessions.rider_consent END,
         driver_consent = CASE WHEN $2 THEN ride_audio_sessions.driver_consent ELSE $3 END,
         status = CASE
           WHEN NOT $3 THEN 'declined'
           WHEN (CASE WHEN $2 THEN $3 ELSE ride_audio_sessions.rider_consent END)
            AND (CASE WHEN $2 THEN ride_audio_sessions.driver_consent ELSE $3 END)
             THEN CASE
               WHEN ride_audio_sessions.status = 'recording_local' THEN 'recording_local'
               ELSE 'ready'
             END
           ELSE 'consent_pending'
         END,
         started_by = CASE WHEN NOT $3 THEN NULL ELSE ride_audio_sessions.started_by END,
         started_at = CASE WHEN NOT $3 THEN NULL ELSE ride_audio_sessions.started_at END,
         stopped_at = CASE WHEN NOT $3 THEN NOW() ELSE ride_audio_sessions.stopped_at END,
         updated_at = NOW()
       RETURNING *`,
      [ride.id, isRider, consent],
    );

    const otherId = isRider ? ride.driver_id : ride.rider_id;
    const stamp = session.updated_at ? new Date(session.updated_at).getTime() : Date.now();
    await notify(otherId, {
      type: 'audio_consent',
      message: consent
        ? 'الطرف التاني وافق على التسجيل الصوتي المحلي للرحلة'
        : 'الطرف التاني رفض أو سحب موافقته على التسجيل الصوتي',
      rideId: ride.id,
      dedupeKey: `audio-consent:${session.id}:${party}:${consent}:${stamp}:user:${otherId}`,
      extra: {
        audio_session_id: session.id,
        status: session.status,
        rider_consent: session.rider_consent,
        driver_consent: session.driver_consent,
      },
    });

    return res.json(audioPayload(session, ride));
  });

  router.get('/rides/:id/audio-consent', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const ride = await getRide(rideId);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    if (!rideParty(ride, req.user.id)) {
      return res.status(403).json({ error: 'حالة التسجيل متاحة لطرفي الرحلة بس' });
    }
    const session = await one(
      'SELECT * FROM ride_audio_sessions WHERE ride_id = $1',
      [ride.id],
    );
    return res.json(audioPayload(session, ride));
  });

  router.post('/rides/:id/audio-session', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const action = ['start', 'stop'].includes(req.body?.action) ? req.body.action : null;
    if (!action) return res.status(400).json({ error: 'الإجراء لازم يكون start أو stop' });

    const ride = await getRide(rideId);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const party = rideParty(ride, req.user.id);
    if (!party) return res.status(403).json({ error: 'جلسة التسجيل متاحة لطرفي الرحلة بس' });

    const existing = await one(
      'SELECT * FROM ride_audio_sessions WHERE ride_id = $1',
      [ride.id],
    );

    if (action === 'start') {
      if (!ACTIVE_RIDE_STATUSES.includes(ride.status)) {
        return res.status(409).json({
          error: 'التسجيل يبدأ أثناء رحلة جارية بس',
          ...audioPayload(existing, ride),
        });
      }
      if (!existing || existing.rider_consent !== true || existing.driver_consent !== true) {
        return res.status(409).json({
          error: 'لازم الراكب والسواق يوافقوا قبل بدء التسجيل',
          ...audioPayload(existing, ride),
        });
      }
      if (existing.status === 'recording_local') {
        return res.json({ action, ...audioPayload(existing, ride) });
      }
      const session = await one(
        `UPDATE ride_audio_sessions
         SET status = 'recording_local', started_by = $1,
             started_at = NOW(), stopped_at = NULL, updated_at = NOW()
         WHERE ride_id = $2 AND rider_consent = TRUE AND driver_consent = TRUE
         RETURNING *`,
        [req.user.id, ride.id],
      );
      if (!session) {
        return res.status(409).json({
          error: 'موافقة أحد الطرفين اتسحبت، فمش ممكن بدء التسجيل',
          ...audioPayload(existing, ride),
        });
      }
      const otherId = party === 'rider' ? ride.driver_id : ride.rider_id;
      const stamp = session.started_at ? new Date(session.started_at).getTime() : Date.now();
      await notify(otherId, {
        type: 'audio_recording_started',
        message: 'بدأ التسجيل الصوتي المحلي على جهاز الطرف التاني بعد موافقة الطرفين',
        rideId: ride.id,
        dedupeKey: `audio-session:${session.id}:started:${stamp}:user:${otherId}`,
        extra: { audio_session_id: session.id, status: session.status },
      });
      return res.json({ action, ...audioPayload(session, ride) });
    }

    // stop: مسموح لأي طرف، وحتى بعد انتهاء الرحلة، لإغلاق الحالة.
    if (!existing) {
      return res.status(409).json({
        error: 'مفيش جلسة تسجيل للرحلة دي',
        ...audioPayload(null, ride),
      });
    }
    if (existing.status === 'stopped' || existing.status === 'declined') {
      return res.json({ action, ...audioPayload(existing, ride) });
    }
    if (existing.status !== 'recording_local') {
      return res.status(409).json({
        error: 'مفيش تسجيل شغال دلوقتي',
        ...audioPayload(existing, ride),
      });
    }
    const session = await one(
      `UPDATE ride_audio_sessions
       SET status = 'stopped', stopped_at = NOW(), updated_at = NOW()
       WHERE ride_id = $1 AND status = 'recording_local'
       RETURNING *`,
      [ride.id],
    );
    if (!session) return res.json({ action, ...audioPayload(existing, ride) });

    const otherId = party === 'rider' ? ride.driver_id : ride.rider_id;
    const stamp = session.stopped_at ? new Date(session.stopped_at).getTime() : Date.now();
    await notify(otherId, {
      type: 'audio_recording_stopped',
      message: 'اتطلب إيقاف التسجيل الصوتي المحلي واتقفلت حالة الجلسة',
      rideId: ride.id,
      dedupeKey: `audio-session:${session.id}:stopped:${stamp}:user:${otherId}`,
      extra: { audio_session_id: session.id, status: session.status },
    });
    return res.json({ action, ...audioPayload(session, ride) });
  });

  // ---------- سائق مفضل ----------
  const favoriteSelect = `
    SELECT fd.id AS favorite_id, fd.driver_id, fd.created_at AS favorited_at,
           d.full_name AS driver_name, d.vehicle_model, d.vehicle_color,
           d.plate_number AS vehicle_plate,
           COALESCE(d.driver_verification_status, dv.status, 'unverified')
             AS driver_verification_status,
           (COALESCE(d.driver_verification_status, dv.status, 'unverified') = 'verified')
             AS verified,
           AVG(r.rating) AS rating_avg,
           COUNT(r.rating)::int AS ratings_count
    FROM favorite_drivers fd
    JOIN users d ON d.id = fd.driver_id
    LEFT JOIN driver_verifications dv ON dv.user_id = d.id
    LEFT JOIN rides r
      ON r.driver_id = d.id AND r.status = 'completed' AND r.rating IS NOT NULL`;

  router.get('/features/favorite-drivers', requireAuth, async (req, res) => {
    const rows = await many(
      `${favoriteSelect}
       WHERE fd.rider_id = $1
       GROUP BY fd.id, fd.driver_id, fd.created_at, d.full_name,
                d.vehicle_model, d.vehicle_color, d.plate_number,
                d.driver_verification_status, dv.status
       ORDER BY fd.id DESC
       LIMIT 100`,
      [req.user.id],
    );
    return res.json({ favorites: rows.map(favoritePayload) });
  });

  router.post('/features/favorite-drivers', requireAuth, async (req, res) => {
    const driverId = validId(req.body?.driver_id);
    if (!driverId) return res.status(400).json({ error: 'اختار سواق صحيح' });
    if (driverId === req.user.id) {
      return res.status(400).json({ error: 'مش ممكن تضيف نفسك كسواق مفضل' });
    }

    const previousRide = await one(
      `SELECT id FROM rides
       WHERE rider_id = $1 AND driver_id = $2 AND status = 'completed'
       ORDER BY id DESC LIMIT 1`,
      [req.user.id, driverId],
    );
    if (!previousRide) {
      return res.status(403).json({
        error: 'تقدر تضيف سواق مفضل بعد ما تكمل رحلة معاه كراكب',
      });
    }

    const inserted = await one(
      `INSERT INTO favorite_drivers (rider_id, driver_id, created_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (rider_id, driver_id) DO NOTHING
       RETURNING *`,
      [req.user.id, driverId],
    );
    const row = await one(
      `${favoriteSelect}
       WHERE fd.rider_id = $1 AND fd.driver_id = $2
       GROUP BY fd.id, fd.driver_id, fd.created_at, d.full_name,
                d.vehicle_model, d.vehicle_color, d.plate_number,
                d.driver_verification_status, dv.status`,
      [req.user.id, driverId],
    );
    return res.status(inserted ? 201 : 200).json({
      favorite: favoritePayload(row),
      already_favorite: !inserted,
    });
  });

  router.delete('/features/favorite-drivers/:driverId', requireAuth, async (req, res) => {
    const driverId = validId(req.params.driverId);
    if (!driverId) return res.status(404).json({ error: 'السواق المفضل مش موجود' });
    const deleted = await one(
      `DELETE FROM favorite_drivers
       WHERE rider_id = $1 AND driver_id = $2
       RETURNING id, driver_id`,
      [req.user.id, driverId],
    );
    if (!deleted) return res.status(404).json({ error: 'السواق المفضل مش موجود' });
    return res.json({ ok: true, driver_id: driverId });
  });

  // ---------- حاجة ضاعت ----------
  router.post('/rides/:id/lost-item', requireAuth, async (req, res) => {
    const rideId = validId(req.params.id);
    if (!rideId) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    const description = cleanText(req.body?.description, 1000);
    if (!description || description.length < 3) {
      return res.status(400).json({ error: 'اكتب وصف واضح للحاجة الضايعة' });
    }
    if (containsPhoneNumber(description)) {
      return res.status(400).json({ error: 'متكتبش رقم موبايل في البلاغ؛ التواصل داخل المنصة بس' });
    }

    const ride = await getRide(rideId);
    if (!ride) return res.status(404).json({ error: 'الرحلة مش موجودة' });
    if (ride.rider_id !== req.user.id) {
      return res.status(403).json({ error: 'راكب الرحلة بس يقدر يبلغ عن حاجة ضاعت' });
    }
    if (ride.status !== 'completed' || !ride.driver_id) {
      return res.status(409).json({ error: 'بلاغ الحاجة الضايعة متاح بعد رحلة مكتملة بس' });
    }
    const completedAt = new Date(ride.completed_at || ride.created_at).getTime();
    if (Number.isFinite(completedAt) && Date.now() - completedAt > 7 * 24 * 60 * 60 * 1000) {
      return res.status(409).json({ error: 'عدى أكتر من 7 أيام على الرحلة، فمش متاح فتح بلاغ جديد هنا' });
    }

    const created = await tx(async (client) => {
      const report = await one(
        `INSERT INTO lost_item_reports (
           ride_id, rider_id, driver_id, description, status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'open', NOW(), NOW())
         ON CONFLICT (ride_id) DO NOTHING
         RETURNING *`,
        [ride.id, ride.rider_id, ride.driver_id, description],
        client,
      );
      if (!report) return null;
      const message = await one(
        `INSERT INTO lost_item_messages (report_id, sender_id, message, created_at)
         VALUES ($1, $2, $3, NOW())
         RETURNING *`,
        [report.id, req.user.id, description],
        client,
      );
      return { report, message };
    });
    if (!created) {
      return res.status(409).json({ error: 'في بلاغ حاجة ضايعة موجود للرحلة دي بالفعل' });
    }

    await notify(ride.driver_id, {
      type: 'lost_item_reported',
      message: 'الراكب بلغ عن حاجة ممكن تكون ضاعت في رحلتكم',
      rideId: ride.id,
      dedupeKey: `lost-item:${created.report.id}:reported:user:${ride.driver_id}`,
      extra: { lost_item_report_id: created.report.id, status: 'open' },
    });
    return res.status(201).json({
      report: created.report,
      message: created.message,
      privacy: LOST_ITEM_PRIVACY,
    });
  });

  router.get('/features/lost-items', requireAuth, async (req, res) => {
    const reports = await many(
      `SELECT lir.*, rider.full_name AS rider_name, driver.full_name AS driver_name,
              r.pickup_label, r.dest_label, r.completed_at AS ride_completed_at,
              CASE WHEN lir.rider_id = $1 THEN 'rider' ELSE 'driver' END AS perspective
       FROM lost_item_reports lir
       JOIN users rider ON rider.id = lir.rider_id
       JOIN users driver ON driver.id = lir.driver_id
       JOIN rides r ON r.id = lir.ride_id
       WHERE lir.rider_id = $1 OR lir.driver_id = $1
       ORDER BY lir.id DESC
       LIMIT 100`,
      [req.user.id],
    );

    let messages = [];
    if (reports.length) {
      messages = await many(
        `SELECT * FROM lost_item_messages
         WHERE report_id = ANY($1::int[])
         ORDER BY id ASC`,
        [reports.map((report) => report.id)],
      );
    }
    const byReport = new Map();
    for (const message of messages) {
      if (!byReport.has(message.report_id)) byReport.set(message.report_id, []);
      byReport.get(message.report_id).push(message);
    }

    return res.json({
      reports: reports.map((report) => ({
        ...report,
        other_party_name: report.perspective === 'rider'
          ? report.driver_name
          : report.rider_name,
        messages: byReport.get(report.id) || [],
      })),
      privacy: LOST_ITEM_PRIVACY,
    });
  });

  router.post('/features/lost-items/:id/messages', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'بلاغ الحاجة الضايعة مش موجود' });
    const text = cleanText(req.body?.message, 1000);
    if (!text) return res.status(400).json({ error: 'اكتب رسالة صحيحة' });
    if (containsPhoneNumber(text)) {
      return res.status(400).json({ error: 'متشاركش رقم موبايل هنا؛ التواصل داخل المنصة بس' });
    }

    const report = await one('SELECT * FROM lost_item_reports WHERE id = $1', [id]);
    if (!report) return res.status(404).json({ error: 'بلاغ الحاجة الضايعة مش موجود' });
    if (report.rider_id !== req.user.id && report.driver_id !== req.user.id) {
      return res.status(403).json({ error: 'الرسائل متاحة لطرفي البلاغ بس' });
    }
    if (report.status === 'closed') {
      return res.status(409).json({ error: 'البلاغ مقفول ومش متاح تبعت رسائل جديدة' });
    }

    const message = await one(
      `INSERT INTO lost_item_messages (report_id, sender_id, message, created_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING *`,
      [report.id, req.user.id, text],
    );
    const otherId = report.rider_id === req.user.id ? report.driver_id : report.rider_id;
    await notify(otherId, {
      type: 'lost_item_message',
      message: 'وصلك رد جديد في بلاغ الحاجة الضايعة',
      rideId: report.ride_id,
      dedupeKey: `lost-item-message:${message.id}:user:${otherId}`,
      extra: { lost_item_report_id: report.id, status: report.status },
    });
    return res.status(201).json({ message, privacy: LOST_ITEM_PRIVACY });
  });

  router.patch('/features/lost-items/:id', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'بلاغ الحاجة الضايعة مش موجود' });
    const status = ['found', 'closed'].includes(req.body?.status)
      ? req.body.status
      : null;
    if (!status) return res.status(400).json({ error: 'الحالة لازم تكون found أو closed' });

    const existing = await one('SELECT * FROM lost_item_reports WHERE id = $1', [id]);
    if (!existing) return res.status(404).json({ error: 'بلاغ الحاجة الضايعة مش موجود' });
    if (existing.rider_id !== req.user.id && existing.driver_id !== req.user.id) {
      return res.status(403).json({ error: 'تحديث البلاغ متاح لصاحبه أو السواق بس' });
    }

    const report = await one(
      `UPDATE lost_item_reports SET status = $1, updated_at = NOW()
       WHERE id = $2 AND (rider_id = $3 OR driver_id = $3)
       RETURNING *`,
      [status, id, req.user.id],
    );
    if (!report) return res.status(404).json({ error: 'بلاغ الحاجة الضايعة مش موجود' });

    const otherId = report.rider_id === req.user.id ? report.driver_id : report.rider_id;
    const stamp = report.updated_at ? new Date(report.updated_at).getTime() : Date.now();
    await notify(otherId, {
      type: 'lost_item_status',
      message: status === 'found'
        ? 'اتحدّث بلاغ الحاجة الضايعة: اتلقت'
        : 'اتقفل بلاغ الحاجة الضايعة',
      rideId: report.ride_id,
      dedupeKey: `lost-item:${report.id}:status:${status}:${stamp}:user:${otherId}`,
      extra: { lost_item_report_id: report.id, status },
    });
    return res.json({ report, privacy: LOST_ITEM_PRIVACY });
  });

  // ---------- العائلة ----------
  router.get('/features/family/rides', requireAuth, async (req, res) => {
    const rows = await many(
      `SELECT r.id, r.rider_id, r.driver_id, r.payer_id, r.status,
              r.pickup_label, r.dest_label, r.price, r.final_price,
              r.payment_method, r.payment_status, r.created_at, r.completed_at,
              rider.full_name AS rider_name, driver.full_name AS driver_name,
              fm.id AS family_member_id
       FROM rides r
       JOIN users rider ON rider.id = r.rider_id
       LEFT JOIN users driver ON driver.id = r.driver_id
       LEFT JOIN family_members fm
         ON fm.owner_id = $1
        AND fm.member_id = r.rider_id
        AND fm.status = 'accepted'
        AND fm.share_rides = TRUE
       WHERE r.payer_id = $1 OR fm.id IS NOT NULL
       ORDER BY r.id DESC
       LIMIT 100`,
      [req.user.id],
    );
    return res.json({
      rides: rows.map((ride) => ({
        id: ride.id,
        rider_id: ride.rider_id,
        rider_name: ride.rider_name,
        driver_name: ride.driver_name || null,
        payer_id: ride.payer_id || null,
        paid_by_me: ride.payer_id === req.user.id,
        shared_by_family: Boolean(ride.family_member_id),
        status: ride.status,
        pickup_label: ride.pickup_label || null,
        dest_label: ride.dest_label || null,
        price: ride.price,
        final_price: ride.final_price ?? ride.price,
        payment_method: ride.payment_method,
        payment_status: ride.payment_status,
        created_at: ride.created_at,
        completed_at: ride.completed_at || null,
      })),
    });
  });

  router.get('/features/family', requireAuth, async (req, res) => {
    const [members, invitations, memberships] = await Promise.all([
      many(
        `SELECT fm.*, member.full_name AS member_name, member.phone AS member_phone,
                owner.full_name AS owner_name, owner.phone AS owner_phone
         FROM family_members fm
         JOIN users member ON member.id = fm.member_id
         JOIN users owner ON owner.id = fm.owner_id
         WHERE fm.owner_id = $1
         ORDER BY fm.id DESC`,
        [req.user.id],
      ),
      many(
        `SELECT fm.*, member.full_name AS member_name, member.phone AS member_phone,
                owner.full_name AS owner_name, owner.phone AS owner_phone
         FROM family_members fm
         JOIN users member ON member.id = fm.member_id
         JOIN users owner ON owner.id = fm.owner_id
         WHERE fm.member_id = $1 AND fm.status = 'invited'
         ORDER BY fm.id DESC`,
        [req.user.id],
      ),
      many(
        `SELECT fm.*, member.full_name AS member_name, member.phone AS member_phone,
                owner.full_name AS owner_name, owner.phone AS owner_phone
         FROM family_members fm
         JOIN users member ON member.id = fm.member_id
         JOIN users owner ON owner.id = fm.owner_id
         WHERE fm.member_id = $1 AND fm.status <> 'invited'
         ORDER BY fm.id DESC`,
        [req.user.id],
      ),
    ]);
    return res.json({
      members: members.map(familyPayload),
      invitations: invitations.map(familyPayload),
      memberships: memberships.map(familyPayload),
    });
  });

  router.post('/features/family', requireAuth, async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    if (!PHONE_RE.test(phone)) {
      return res.status(400).json({ error: 'دخّل رقم موبايل مصري صحيح لعضو العائلة' });
    }
    const monthlyLimit = req.body?.monthly_limit_cents === undefined
      ? null
      : validMonthlyLimit(req.body.monthly_limit_cents);
    if (monthlyLimit === undefined) {
      return res.status(400).json({ error: 'الحد الشهري لازم يكون رقمًا صحيحًا بالقرش أو null' });
    }

    const target = await one(
      'SELECT id, full_name, phone, role, is_active FROM users WHERE phone = $1',
      [phone],
    );
    if (!target || target.is_active === false) {
      return res.status(404).json({ error: 'الرقم ده مش مسجل في Sikka أو الحساب مش متاح' });
    }
    if (target.id === req.user.id) {
      return res.status(400).json({ error: 'مش ممكن تضيف نفسك لعائلتك' });
    }

    const member = await one(
      `INSERT INTO family_members (
         owner_id, member_id, monthly_limit_cents, status, share_rides,
         created_at, updated_at
       ) VALUES ($1, $2, $3, 'invited', TRUE, NOW(), NOW())
       ON CONFLICT (owner_id, member_id) DO UPDATE SET
         monthly_limit_cents = EXCLUDED.monthly_limit_cents,
         status = 'invited',
         share_rides = TRUE,
         updated_at = NOW()
       WHERE family_members.status = 'declined'
       RETURNING *`,
      [req.user.id, target.id, monthlyLimit],
    );
    if (!member) {
      return res.status(409).json({ error: 'الشخص ده مضاف أو مدعو لعائلتك بالفعل' });
    }

    const stamp = member.updated_at ? new Date(member.updated_at).getTime() : Date.now();
    await notify(target.id, {
      type: 'family_invitation',
      message: 'وصلك دعوة انضمام لعائلة على Sikka',
      dedupeKey: `family:${member.id}:invitation:${stamp}:user:${target.id}`,
      extra: { family_member_id: member.id, status: 'invited' },
    });

    const owner = await currentUser(req);
    return res.status(201).json({
      member: familyPayload({
        ...member,
        member_name: target.full_name,
        member_phone: target.phone,
        owner_name: owner?.full_name || null,
        owner_phone: owner?.phone || null,
      }),
    });
  });

  router.post('/features/family/:id/respond', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'دعوة العائلة مش موجودة' });
    if (typeof req.body?.accept !== 'boolean') {
      return res.status(400).json({ error: 'لازم تبعت accept بقيمة true أو false' });
    }
    const existing = await getFamilyById(id);
    if (!existing) return res.status(404).json({ error: 'دعوة العائلة مش موجودة' });
    if (existing.member_id !== req.user.id) {
      return res.status(403).json({ error: 'المدعو بس يقدر يرد على الدعوة' });
    }
    if (existing.status !== 'invited') {
      return res.status(409).json({ error: 'الدعوة دي اترد عليها بالفعل' });
    }

    const status = req.body.accept ? 'accepted' : 'declined';
    const updated = await one(
      `UPDATE family_members SET status = $1, updated_at = NOW()
       WHERE id = $2 AND member_id = $3 AND status = 'invited'
       RETURNING *`,
      [status, id, req.user.id],
    );
    if (!updated) return res.status(409).json({ error: 'الدعوة دي اترد عليها بالفعل' });

    await notify(updated.owner_id, {
      type: 'family_invitation_response',
      message: status === 'accepted'
        ? 'عضو العائلة قبل دعوتك'
        : 'عضو العائلة رفض دعوتك',
      dedupeKey: `family:${updated.id}:response:${status}:user:${updated.owner_id}`,
      extra: { family_member_id: updated.id, status },
    });
    return res.json({
      member: familyPayload({
        ...existing,
        ...updated,
        member_name: existing.member_name,
        member_phone: existing.member_phone,
        owner_name: existing.owner_name,
        owner_phone: existing.owner_phone,
      }),
    });
  });

  router.patch('/features/family/:id', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'عضو العائلة مش موجود' });

    const hasLimit = req.body?.monthly_limit_cents !== undefined;
    const hasActive = req.body?.active !== undefined;
    const hasShare = req.body?.share_rides !== undefined;
    if (!hasLimit && !hasActive && !hasShare) {
      return res.status(400).json({ error: 'مفيش بيانات للتحديث' });
    }
    const monthlyLimit = hasLimit
      ? validMonthlyLimit(req.body.monthly_limit_cents)
      : undefined;
    if (hasLimit && monthlyLimit === undefined) {
      return res.status(400).json({ error: 'الحد الشهري لازم يكون رقمًا صحيحًا بالقرش أو null' });
    }
    if (hasActive && typeof req.body.active !== 'boolean') {
      return res.status(400).json({ error: 'active لازم تكون true أو false' });
    }
    if (hasShare && typeof req.body.share_rides !== 'boolean') {
      return res.status(400).json({ error: 'share_rides لازم تكون true أو false' });
    }
    if (hasActive && hasShare && req.body.active !== req.body.share_rides) {
      return res.status(400).json({ error: 'active وshare_rides لازم يكونوا نفس القيمة هنا' });
    }

    const existing = await getFamilyById(id);
    if (!existing) return res.status(404).json({ error: 'عضو العائلة مش موجود' });
    if (existing.owner_id !== req.user.id) {
      return res.status(403).json({ error: 'صاحب حساب العائلة بس يقدر يعدل الحد أو التفعيل' });
    }
    if (existing.status === 'declined') {
      return res.status(409).json({ error: 'الدعوة مرفوضة؛ ابعت دعوة جديدة الأول' });
    }

    const nextLimit = hasLimit ? monthlyLimit : existing.monthly_limit_cents;
    const nextShare = hasShare
      ? req.body.share_rides
      : hasActive
        ? req.body.active
        : existing.share_rides !== false;
    const updated = await one(
      `UPDATE family_members
       SET monthly_limit_cents = $1, share_rides = $2, updated_at = NOW()
       WHERE id = $3 AND owner_id = $4
       RETURNING *`,
      [nextLimit, nextShare, id, req.user.id],
    );
    if (!updated) return res.status(404).json({ error: 'عضو العائلة مش موجود' });

    const stamp = updated.updated_at ? new Date(updated.updated_at).getTime() : Date.now();
    await notify(updated.member_id, {
      type: 'family_updated',
      message: 'اتحدّثت إعداداتك في حساب عائلة على Sikka',
      dedupeKey: `family:${updated.id}:updated:${stamp}:user:${updated.member_id}`,
      extra: { family_member_id: updated.id, status: updated.status },
    });
    return res.json({
      member: familyPayload({
        ...existing,
        ...updated,
        member_name: existing.member_name,
        member_phone: existing.member_phone,
        owner_name: existing.owner_name,
        owner_phone: existing.owner_phone,
      }),
    });
  });

  router.delete('/features/family/:id', requireAuth, async (req, res) => {
    const id = validId(req.params.id);
    if (!id) return res.status(404).json({ error: 'عضو العائلة مش موجود' });
    const existing = await getFamilyById(id);
    if (!existing) return res.status(404).json({ error: 'عضو العائلة مش موجود' });
    if (existing.owner_id !== req.user.id && existing.member_id !== req.user.id) {
      return res.status(403).json({ error: 'حذف العضو متاح لأي طرف في علاقة العائلة بس' });
    }
    const deleted = await one(
      `DELETE FROM family_members
       WHERE id = $1 AND (owner_id = $2 OR member_id = $2)
       RETURNING *`,
      [id, req.user.id],
    );
    if (!deleted) return res.status(404).json({ error: 'عضو العائلة مش موجود' });

    const otherId = deleted.owner_id === req.user.id
      ? deleted.member_id
      : deleted.owner_id;
    await notify(otherId, {
      type: 'family_removed',
      message: 'اتحذفت علاقة عائلة على Sikka',
      dedupeKey: `family:${deleted.id}:removed:${Date.now()}:user:${otherId}`,
      extra: { family_member_id: deleted.id },
    });
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createTrustRouter };
