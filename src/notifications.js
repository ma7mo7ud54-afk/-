// إشعارات محفوظة في قاعدة البيانات + بث SSE فوري.
// dedupe_key يمنع ازدواج نفس الحدث لنفس المستخدم حتى لو تكرر الاستدعاء.
function createNotifier({ one, many, emitToUser, onNotify = null, logger = console }) {
  async function notifyUser(userId, { type, message, rideId = null, dedupeKey = null, extra = {}, push = null, awaitPush = false }) {
    if (!userId) return null;
    try {
      const row = await one(
        `INSERT INTO notifications (user_id, type, message, ride_id, dedupe_key)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING *`,
        [userId, type, message, rideId, dedupeKey],
      );
      if (!row) return null; // مكرر: لا بث ولا صف جديد
      const unread = await one(
        'SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
        [userId],
      );
      emitToUser(userId, 'ride', {
        type, message, ride_id: rideId,
        notification_id: row.id, unread_count: Number(unread?.count || 0),
        ...extra,
      });
      if (typeof onNotify === 'function') {
        // Web Push يوصل حتى لو التطبيق مغلق، ولا يفشل الإشعار المحفوظ/SSE.
        // الأحداث العادية لا تنتظر شبكة Push؛ إعلان التحديث وحده ينتظر
        // اكتمال المحاولة حتى لا يُعلَّم كمكتمل قبل الإرسال فعليًا.
        const pushPromise = Promise.resolve(
          onNotify(userId, { type, rideId, message, extra, push }),
        ).catch(() => null);
        if (awaitPush) await pushPromise;
      }
      return row;
    } catch (err) {
      // فشل الإشعار لا يجب أن يُفشل عملية الرحلة نفسها
      if (typeof logger.error === 'function') logger.error('Notification failed:', err.message);
      return null;
    }
  }

  async function notifyRideParties(ride, type, message, extra = {}) {
    const targets = [ride.rider_id, ride.driver_id].filter(Boolean);
    const results = [];
    for (const userId of targets) {
      results.push(await notifyUser(userId, {
        type, message, rideId: ride.id,
        dedupeKey: `ride:${ride.id}:${type}:user:${userId}`,
        extra: { status: ride.status, ...extra },
      }));
    }
    return results;
  }

  async function notifyDrivers({ type, message, rideId = null, dedupeKeyFor, extra = {} }) {
    let drivers = [];
    try {
      drivers = await many(
        `SELECT id FROM users
         WHERE role = 'driver' AND is_active = TRUE AND verified = TRUE AND COALESCE(driver_online, TRUE) = TRUE AND driver_admin_confirmed_at IS NOT NULL`,
      );
    } catch (err) {
      if (typeof logger.error === 'function') logger.error('Notify drivers failed:', err.message);
      return [];
    }
    const results = [];
    for (const driver of drivers) {
      results.push(await notifyUser(driver.id, {
        type, message, rideId,
        dedupeKey: dedupeKeyFor ? dedupeKeyFor(driver.id) : null,
        extra,
      }));
    }
    return results;
  }

  return { notifyUser, notifyRideParties, notifyDrivers };
}

module.exports = { createNotifier };
