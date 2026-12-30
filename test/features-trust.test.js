const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createTrustRouter } = require('../src/features-trust');

function makeUser(overrides = {}) {
  return {
    id: 1,
    full_name: 'محمود راكب',
    phone: '01012345678',
    email: 'rider@example.com',
    role: 'rider',
    is_driver: false,
    is_active: true,
    vehicle_model: null,
    vehicle_color: null,
    plate_number: null,
    driver_verification_status: 'unverified',
    ...overrides,
  };
}

async function startTrust() {
  const now = Date.now();
  const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();

  const users = [
    makeUser(),
    makeUser({
      id: 2, full_name: 'سواق سكة', phone: '01112345678',
      email: 'driver@example.com', role: 'driver', is_driver: true,
      vehicle_model: 'هيونداي فيرنا', vehicle_color: 'أبيض', plate_number: 'أ ب ج 1234',
    }),
    makeUser({
      id: 3, full_name: 'أدمن سكة', phone: '01212345678',
      email: 'admin@example.com', role: 'admin',
    }),
    makeUser({
      id: 4, full_name: 'فرد عائلة', phone: '01055556666',
      email: 'family@example.com',
    }),
    makeUser({
      id: 5, full_name: 'سواق تاني', phone: '01512345678',
      email: 'driver2@example.com', role: 'driver', is_driver: true,
      vehicle_model: 'كيا ريو', vehicle_color: 'أسود', plate_number: 'س ص ع 5678',
    }),
    makeUser({
      id: 6, full_name: 'راكب تاني', phone: '01098765432',
      email: 'other@example.com',
    }),
  ];

  const rides = [
    {
      id: 10, rider_id: 1, driver_id: 2, payer_id: null, status: 'completed',
      price: 50, final_price: 50, rating: 5, payment_method: 'cash',
      payment_status: 'paid', pickup_label: 'البيت', dest_label: 'الشغل',
      created_at: iso(-60_000), completed_at: iso(-30_000),
    },
    {
      id: 11, rider_id: 1, driver_id: 2, payer_id: null, status: 'started',
      price: 70, final_price: 70, rating: null, payment_method: 'wallet',
      payment_status: 'pending', pickup_label: 'أ', dest_label: 'ب',
      created_at: iso(-10_000), completed_at: null,
    },
    {
      id: 12, rider_id: 4, driver_id: 2, payer_id: 1, status: 'accepted',
      price: 60, final_price: 60, rating: null, payment_method: 'wallet',
      payment_status: 'pending', pickup_label: 'بيت العائلة', dest_label: 'الجامعة',
      created_at: iso(-5_000), completed_at: null,
    },
    {
      id: 13, rider_id: 4, driver_id: 2, payer_id: null, status: 'completed',
      price: 45, final_price: 45, rating: null, payment_method: 'cash',
      payment_status: 'paid', pickup_label: 'السوق', dest_label: 'البيت',
      created_at: iso(-120_000), completed_at: iso(-90_000),
    },
    {
      id: 15, rider_id: 1, driver_id: 2, payer_id: null, status: 'completed',
      price: 40, final_price: 40, rating: null, payment_method: 'cash',
      payment_status: 'paid', pickup_label: 'قديم', dest_label: 'قديم',
      created_at: iso(-8 * 24 * 60 * 60 * 1000),
      completed_at: iso(-8 * 24 * 60 * 60 * 1000),
    },
    {
      id: 16, rider_id: 6, driver_id: 2, payer_id: null, status: 'completed',
      price: 55, final_price: 55, rating: 4, payment_method: 'cash',
      payment_status: 'paid', pickup_label: 'ج', dest_label: 'د',
      created_at: iso(-180_000), completed_at: iso(-150_000),
    },
    {
      id: 18, rider_id: 1, driver_id: null, payer_id: null, status: 'requested',
      price: 35, final_price: 35, rating: null, payment_method: 'cash',
      payment_status: 'pending', pickup_label: 'هـ', dest_label: 'و',
      created_at: iso(), completed_at: null,
    },
  ];

  const verifications = [];
  const safetyAlerts = [];
  const support = [];
  const audioSessions = [];
  const favorites = [];
  const lostReports = [];
  const lostMessages = [];
  const family = [];
  const notifications = [];
  let seq = 100;
  let stampSeq = 0;
  const stamp = () => new Date(now + (++stampSeq)).toISOString();
  const userById = (id) => users.find((user) => user.id === id);

  function favoriteRow(favorite) {
    const driver = userById(favorite.driver_id);
    const verification = verifications.find((item) => item.user_id === driver.id);
    const rated = rides.filter((ride) =>
      ride.driver_id === driver.id && ride.status === 'completed' && ride.rating != null);
    const status = driver.driver_verification_status || verification?.status || 'unverified';
    return {
      favorite_id: favorite.id,
      driver_id: driver.id,
      favorited_at: favorite.created_at,
      driver_name: driver.full_name,
      vehicle_model: driver.vehicle_model,
      vehicle_color: driver.vehicle_color,
      vehicle_plate: driver.plate_number,
      driver_verification_status: status,
      verified: status === 'verified',
      rating_avg: rated.length
        ? rated.reduce((sum, ride) => sum + ride.rating, 0) / rated.length
        : null,
      ratings_count: rated.length,
    };
  }

  function familyRow(row) {
    const member = userById(row.member_id);
    const owner = userById(row.owner_id);
    return {
      ...row,
      member_name: member.full_name,
      member_phone: member.phone,
      owner_name: owner.full_name,
      owner_phone: owner.phone,
    };
  }

  async function one(sql, params = []) {
    if (/INSERT INTO driver_verifications/.test(sql)) {
      let row = verifications.find((item) => item.user_id === params[0]);
      if (!row) {
        row = { id: ++seq, user_id: params[0], created_at: stamp() };
        verifications.push(row);
      }
      Object.assign(row, {
        national_id_last4: params[1],
        license_last4: params[2],
        vehicle_plate: params[3],
        vehicle_model: params[4],
        vehicle_color: params[5],
        documents_note: params[6],
        status: 'pending',
        admin_note: null,
        submitted_at: stamp(),
        reviewed_at: null,
        updated_at: stamp(),
      });
      return row;
    }
    if (/UPDATE users\s+SET driver_verification_status = 'pending'/.test(sql)) {
      const user = userById(params[3]);
      user.driver_verification_status = 'pending';
      user.vehicle_model = params[0];
      user.vehicle_color = params[1];
      user.plate_number = params[2];
      return user;
    }
    if (/SELECT \* FROM driver_verifications WHERE user_id/.test(sql)) {
      return verifications.find((item) => item.user_id === params[0]) || null;
    }
    if (/UPDATE driver_verifications/.test(sql)) {
      const row = verifications.find((item) => item.id === params[2]);
      if (!row) return null;
      row.status = params[0];
      row.admin_note = params[1];
      row.reviewed_at = stamp();
      row.updated_at = stamp();
      return row;
    }
    if (/UPDATE users SET driver_verification_status = \$1/.test(sql)) {
      const user = userById(params[1]);
      user.driver_verification_status = params[0];
      return user;
    }
    if (/SELECT \* FROM rides WHERE id = \$1/.test(sql)) {
      return rides.find((ride) => ride.id === params[0]) || null;
    }
    if (/INSERT INTO safety_alerts/.test(sql)) {
      const row = {
        id: ++seq, ride_id: params[0], user_id: params[1], message: params[2],
        status: 'open', created_at: stamp(), updated_at: stamp(),
      };
      safetyAlerts.push(row);
      return row;
    }
    if (/INSERT INTO support_messages/.test(sql)) {
      const row = {
        id: ++seq, user_id: params[0], category: 'safety', message: params[1],
        status: 'open', created_at: stamp(), updated_at: stamp(),
      };
      support.push(row);
      return row;
    }
    if (/UPDATE safety_alerts/.test(sql)) {
      const row = safetyAlerts.find((item) => item.id === params[1]);
      if (!row) return null;
      row.status = params[0];
      row.updated_at = stamp();
      return row;
    }
    if (/INSERT INTO ride_audio_sessions/.test(sql)) {
      const [rideId, isRider, consent] = params;
      let row = audioSessions.find((item) => item.ride_id === rideId);
      if (!row) {
        row = {
          id: ++seq, ride_id: rideId,
          rider_consent: isRider ? consent : false,
          driver_consent: isRider ? false : consent,
          status: consent ? 'consent_pending' : 'declined',
          started_by: null, started_at: null,
          stopped_at: consent ? null : stamp(),
          created_at: stamp(), updated_at: stamp(),
        };
        audioSessions.push(row);
        return row;
      }
      if (isRider) row.rider_consent = consent;
      else row.driver_consent = consent;
      if (!consent) {
        row.status = 'declined';
        row.started_by = null;
        row.started_at = null;
        row.stopped_at = stamp();
      } else if (row.rider_consent && row.driver_consent) {
        row.status = row.status === 'recording_local' ? 'recording_local' : 'ready';
      } else {
        row.status = 'consent_pending';
      }
      row.updated_at = stamp();
      return row;
    }
    if (/SELECT \* FROM ride_audio_sessions WHERE ride_id/.test(sql)) {
      return audioSessions.find((item) => item.ride_id === params[0]) || null;
    }
    if (/UPDATE ride_audio_sessions/.test(sql) && /SET status = 'recording_local'/.test(sql)) {
      const row = audioSessions.find((item) =>
        item.ride_id === params[1] && item.rider_consent && item.driver_consent);
      if (!row) return null;
      row.status = 'recording_local';
      row.started_by = params[0];
      row.started_at = stamp();
      row.stopped_at = null;
      row.updated_at = stamp();
      return row;
    }
    if (/UPDATE ride_audio_sessions/.test(sql) && /status = 'stopped'/.test(sql)) {
      const row = audioSessions.find((item) =>
        item.ride_id === params[0] && item.status === 'recording_local');
      if (!row) return null;
      row.status = 'stopped';
      row.stopped_at = stamp();
      row.updated_at = stamp();
      return row;
    }
    if (/SELECT id FROM rides/.test(sql) && /status = 'completed'/.test(sql)) {
      return rides.find((ride) =>
        ride.rider_id === params[0] &&
        ride.driver_id === params[1] &&
        ride.status === 'completed') || null;
    }
    if (/INSERT INTO favorite_drivers/.test(sql)) {
      if (favorites.some((item) => item.rider_id === params[0] && item.driver_id === params[1])) {
        return null;
      }
      const row = {
        id: ++seq, rider_id: params[0], driver_id: params[1], created_at: stamp(),
      };
      favorites.push(row);
      return row;
    }
    if (/FROM favorite_drivers fd/.test(sql) && /fd\.driver_id = \$2/.test(sql)) {
      const favorite = favorites.find((item) =>
        item.rider_id === params[0] && item.driver_id === params[1]);
      return favorite ? favoriteRow(favorite) : null;
    }
    if (/DELETE FROM favorite_drivers/.test(sql)) {
      const index = favorites.findIndex((item) =>
        item.rider_id === params[0] && item.driver_id === params[1]);
      return index >= 0 ? favorites.splice(index, 1)[0] : null;
    }
    if (/INSERT INTO lost_item_reports/.test(sql)) {
      if (lostReports.some((item) => item.ride_id === params[0])) return null;
      const row = {
        id: ++seq, ride_id: params[0], rider_id: params[1], driver_id: params[2],
        description: params[3], status: 'open',
        created_at: stamp(), updated_at: stamp(),
      };
      lostReports.push(row);
      return row;
    }
    if (/INSERT INTO lost_item_messages/.test(sql)) {
      const row = {
        id: ++seq, report_id: params[0], sender_id: params[1],
        message: params[2], created_at: stamp(),
      };
      lostMessages.push(row);
      return row;
    }
    if (/SELECT \* FROM lost_item_reports WHERE id/.test(sql)) {
      return lostReports.find((item) => item.id === params[0]) || null;
    }
    if (/UPDATE lost_item_reports/.test(sql)) {
      const row = lostReports.find((item) =>
        item.id === params[1] && (item.rider_id === params[2] || item.driver_id === params[2]));
      if (!row) return null;
      row.status = params[0];
      row.updated_at = stamp();
      return row;
    }
    if (/FROM users WHERE phone = \$1/.test(sql)) {
      return users.find((user) => user.phone === params[0]) || null;
    }
    if (/INSERT INTO family_members/.test(sql)) {
      let row = family.find((item) =>
        item.owner_id === params[0] && item.member_id === params[1]);
      if (row && row.status !== 'declined') return null;
      if (!row) {
        row = { id: ++seq, owner_id: params[0], member_id: params[1], created_at: stamp() };
        family.push(row);
      }
      Object.assign(row, {
        monthly_limit_cents: params[2],
        status: 'invited',
        share_rides: true,
        updated_at: stamp(),
      });
      return row;
    }
    if (/FROM family_members fm/.test(sql) && /WHERE fm\.id = \$1/.test(sql)) {
      const row = family.find((item) => item.id === params[0]);
      return row ? familyRow(row) : null;
    }
    if (/UPDATE family_members SET status/.test(sql)) {
      const row = family.find((item) =>
        item.id === params[1] && item.member_id === params[2] && item.status === 'invited');
      if (!row) return null;
      row.status = params[0];
      row.updated_at = stamp();
      return row;
    }
    if (/UPDATE family_members/.test(sql) && /monthly_limit_cents/.test(sql)) {
      const row = family.find((item) =>
        item.id === params[2] && item.owner_id === params[3]);
      if (!row) return null;
      row.monthly_limit_cents = params[0];
      row.share_rides = params[1];
      row.updated_at = stamp();
      return row;
    }
    if (/DELETE FROM family_members/.test(sql)) {
      const index = family.findIndex((item) =>
        item.id === params[0] && (item.owner_id === params[1] || item.member_id === params[1]));
      return index >= 0 ? family.splice(index, 1)[0] : null;
    }
    if (/SELECT \* FROM users WHERE id = \$1/.test(sql)) {
      return userById(params[0]) || null;
    }
    throw new Error(`Unexpected one() SQL: ${sql}`);
  }

  async function many(sql, params = []) {
    if (/FROM driver_verifications dv/.test(sql)) {
      return verifications
        .filter((item) => !params[0] || item.status === params[0])
        .map((item) => {
          const driver = userById(item.user_id);
          return {
            ...item,
            driver_name: driver.full_name,
            driver_phone: driver.phone,
            driver_email: driver.email,
            user_verification_status: driver.driver_verification_status,
          };
        });
    }
    if (/SELECT id FROM users WHERE role = 'admin'/.test(sql)) {
      return users.filter((user) => user.role === 'admin' && user.is_active)
        .map((user) => ({ id: user.id }));
    }
    if (/FROM safety_alerts sa/.test(sql)) {
      return safetyAlerts
        .filter((item) => !params[0] || item.status === params[0])
        .map((item) => {
          const reporter = userById(item.user_id);
          const ride = rides.find((candidate) => candidate.id === item.ride_id);
          return {
            ...item,
            reporter_name: reporter.full_name,
            reporter_phone: reporter.phone,
            rider_id: ride.rider_id,
            driver_id: ride.driver_id,
            ride_status: ride.status,
            pickup_label: ride.pickup_label,
            dest_label: ride.dest_label,
          };
        });
    }
    if (/FROM favorite_drivers fd/.test(sql)) {
      return favorites
        .filter((item) => item.rider_id === params[0])
        .map(favoriteRow);
    }
    if (/FROM lost_item_reports lir/.test(sql)) {
      return lostReports
        .filter((item) => item.rider_id === params[0] || item.driver_id === params[0])
        .map((item) => {
          const ride = rides.find((candidate) => candidate.id === item.ride_id);
          return {
            ...item,
            rider_name: userById(item.rider_id).full_name,
            driver_name: userById(item.driver_id).full_name,
            pickup_label: ride.pickup_label,
            dest_label: ride.dest_label,
            ride_completed_at: ride.completed_at,
            perspective: item.rider_id === params[0] ? 'rider' : 'driver',
          };
        });
    }
    if (/FROM lost_item_messages/.test(sql) && /ANY/.test(sql)) {
      return lostMessages.filter((item) => params[0].includes(item.report_id));
    }
    if (/FROM rides r/.test(sql) && /LEFT JOIN family_members fm/.test(sql)) {
      return rides
        .map((ride) => {
          const relation = family.find((item) =>
            item.owner_id === params[0] &&
            item.member_id === ride.rider_id &&
            item.status === 'accepted' &&
            item.share_rides === true);
          return { ride, relation };
        })
        .filter(({ ride, relation }) => ride.payer_id === params[0] || relation)
        .map(({ ride, relation }) => ({
          ...ride,
          rider_name: userById(ride.rider_id).full_name,
          driver_name: ride.driver_id ? userById(ride.driver_id).full_name : null,
          family_member_id: relation?.id || null,
        }));
    }
    if (/FROM family_members fm/.test(sql) && /WHERE fm\.owner_id = \$1/.test(sql)) {
      return family.filter((item) => item.owner_id === params[0]).map(familyRow);
    }
    if (/FROM family_members fm/.test(sql) && /fm\.status = 'invited'/.test(sql)) {
      return family
        .filter((item) => item.member_id === params[0] && item.status === 'invited')
        .map(familyRow);
    }
    if (/FROM family_members fm/.test(sql) && /fm\.status <> 'invited'/.test(sql)) {
      return family
        .filter((item) => item.member_id === params[0] && item.status !== 'invited')
        .map(familyRow);
    }
    throw new Error(`Unexpected many() SQL: ${sql}`);
  }

  async function query(sql) {
    throw new Error(`Unexpected query() SQL: ${sql}`);
  }

  const requireAuth = (req, res, next) => {
    const user = userById(Number(req.headers['x-user-id'] || 1));
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = { id: user.id, role: user.role };
    req.dbUser = user;
    next();
  };
  const requireAdmin = (req, res, next) =>
    req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admin only' });

  const notifier = {
    async notifyUser(userId, payload) {
      const row = { id: ++seq, user_id: userId, ...payload };
      notifications.push(row);
      return row;
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createTrustRouter({
    query,
    one,
    many,
    tx: async (fn) => fn({ fakeClient: true }),
    requireAuth,
    requireAdmin,
    notifier,
  }));
  const server = await new Promise((resolve) => {
    const started = app.listen(0, () => resolve(started));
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
    users, rides, verifications, safetyAlerts, support, audioSessions,
    favorites, lostReports, lostMessages, family, notifications,
    call, close: () => server.close(),
  };
}

test('driver verification is metadata-only and admin review updates both tables', async (t) => {
  const ctx = await startTrust();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/features/driver-verification', {
    user: 1,
    body: {
      national_id_last4: '1234', license_last4: '9876',
      vehicle_plate: 'أ ب ج 1234', vehicle_model: 'فيرنا', vehicle_color: 'أبيض',
    },
  });
  assert.equal(r.status, 403); // راكب لم يفعّل وضع السائق

  r = await ctx.call('POST', '/api/features/driver-verification', {
    user: 2,
    body: {
      national_id_last4: '12345', license_last4: '9876',
      vehicle_plate: 'أ ب ج 1234', vehicle_model: 'فيرنا', vehicle_color: 'أبيض',
    },
  });
  assert.equal(r.status, 400); // آخر 4 أرقام فقط

  r = await ctx.call('POST', '/api/features/driver-verification', {
    user: 2,
    body: {
      national_id_last4: '١٢٣٤', license_last4: '9876',
      vehicle_plate: 'أ ب ج 9999', vehicle_model: 'هيونداي فيرنا',
      vehicle_color: 'فضي', documents_note: 'المستندات جاهزة للمراجعة الداخلية',
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.verification.status, 'pending');
  assert.equal(r.data.verification.national_id_last4, '1234');
  assert.match(r.data.disclaimer, /مش تحقق حكومي رسمي/);
  assert.equal(ctx.users[1].driver_verification_status, 'pending');
  assert.equal(ctx.users[1].plate_number, 'أ ب ج 9999');
  assert.equal(ctx.users[1].vehicle_color, 'فضي');
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 3 && item.type === 'driver_verification_submitted'),
    true,
  );
  const verificationId = r.data.verification.id;

  r = await ctx.call('GET', '/api/features/driver-verification', { user: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'pending');
  assert.match(r.data.disclaimer, /مراجعة داخلية/);

  r = await ctx.call('GET', '/api/admin/driver-verifications', { user: 2 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', '/api/admin/driver-verifications?status=pending', { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.verifications.length, 1);
  assert.equal(r.data.verifications[0].driver_name, 'سواق سكة');

  r = await ctx.call('PATCH', `/api/admin/driver-verifications/${verificationId}`, {
    user: 3,
    body: { status: 'verified', admin_note: 'البيانات الوصفية متسقة' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.verification.status, 'verified');
  assert.equal(ctx.verifications[0].status, 'verified');
  assert.equal(ctx.users[1].driver_verification_status, 'verified');
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 2 && item.type === 'driver_verification_reviewed'),
    true,
  );
});

test('safety alert from an active ride party reaches admins and support', async (t) => {
  const ctx = await startTrust();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/rides/11/safety-alert', {
    user: 6, body: { message: 'أنا مش طرف في الرحلة' },
  });
  assert.equal(r.status, 403);

  r = await ctx.call('POST', '/api/rides/10/safety-alert', {
    user: 1, body: { message: 'الرحلة خلصت' },
  });
  assert.equal(r.status, 409);

  r = await ctx.call('POST', '/api/rides/11/safety-alert', {
    user: 1, body: { message: 'محتاج متابعة أمان دلوقتي' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.alert.status, 'open');
  assert.equal(r.data.admins_notified, 1);
  assert.equal(ctx.support.length, 1);
  assert.equal(ctx.support[0].category, 'safety');
  assert.match(ctx.support[0].message, /رحلة #11/);
  assert.equal(
    ctx.notifications.some((item) => item.user_id === 3 && item.type === 'safety_alert'),
    true,
  );
  assert.equal(
    ctx.notifications.some((item) => item.user_id === 2 && item.type === 'safety_alert'),
    false,
  );
  const alertId = r.data.alert.id;

  r = await ctx.call('GET', '/api/admin/safety-alerts?status=open', { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.alerts.length, 1);
  assert.equal(r.data.alerts[0].reporter_name, 'محمود راكب');

  r = await ctx.call('PATCH', `/api/admin/safety-alerts/${alertId}`, {
    user: 3, body: { status: 'acknowledged' },
  });
  assert.equal(r.status, 200);
  assert.equal(ctx.safetyAlerts[0].status, 'acknowledged');
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 1 && item.type === 'safety_alert_update'),
    true,
  );
});

test('audio recording cannot start without both consents and stays local-only', async (t) => {
  const ctx = await startTrust();
  t.after(ctx.close);

  let r = await ctx.call('GET', '/api/rides/11/audio-consent', { user: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.can_record, false);
  assert.equal(r.data.server_upload, false);
  assert.match(r.data.limits, /محليًا على جهاز/);
  assert.match(r.data.limits, /مش بيترفع للسيرفر/);

  r = await ctx.call('POST', '/api/rides/11/audio-session', {
    user: 1, body: { action: 'start' },
  });
  assert.equal(r.status, 409);
  assert.equal(r.data.can_record, false);

  r = await ctx.call('POST', '/api/rides/18/audio-consent', {
    user: 1, body: { consent: true },
  });
  assert.equal(r.status, 409); // requested ليست من الحالات المسموحة

  r = await ctx.call('POST', '/api/rides/11/audio-consent', {
    user: 1, body: { consent: true },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.session.status, 'consent_pending');
  assert.equal(r.data.session.rider_consent, true);
  assert.equal(r.data.session.driver_consent, false);
  assert.equal(r.data.can_record, false);

  r = await ctx.call('POST', '/api/rides/11/audio-session', {
    user: 1, body: { action: 'start' },
  });
  assert.equal(r.status, 409); // موافقة واحدة لا تكفي

  r = await ctx.call('POST', '/api/rides/11/audio-consent', {
    user: 2, body: { consent: true },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.session.status, 'ready');
  assert.equal(r.data.can_record, true);
  assert.equal(ctx.audioSessions.length, 1); // صف واحد لكل رحلة

  r = await ctx.call('POST', '/api/rides/11/audio-session', {
    user: 1, body: { action: 'start' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.session.status, 'recording_local');
  assert.equal(r.data.session.started_by, 1);
  assert.equal(r.data.recording_storage, 'local_device_only');

  r = await ctx.call('POST', '/api/rides/11/audio-session', {
    user: 2, body: { action: 'stop' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.session.status, 'stopped');

  r = await ctx.call('POST', '/api/rides/11/audio-consent', {
    user: 2, body: { consent: false },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.session.status, 'declined');
  assert.equal(r.data.can_record, false);

  r = await ctx.call('POST', '/api/rides/11/audio-session', {
    user: 1, body: { action: 'start' },
  });
  assert.equal(r.status, 409);
});

test('favorite driver requires a previous completed ride and returns safe rating data', async (t) => {
  const ctx = await startTrust();
  t.after(ctx.close);
  ctx.users[1].driver_verification_status = 'verified';

  let r = await ctx.call('POST', '/api/features/favorite-drivers', {
    body: { driver_id: 5 },
  });
  assert.equal(r.status, 403); // لا رحلة مكتملة سابقة معه

  r = await ctx.call('POST', '/api/features/favorite-drivers', {
    body: { driver_id: 2 },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.favorite.driver_name, 'سواق سكة');
  assert.equal(r.data.favorite.verified, true);
  assert.equal(r.data.favorite.driver_verification_status, 'verified');
  assert.equal(r.data.favorite.rating_avg, 4.5);
  assert.equal(r.data.favorite.ratings_count, 2);
  assert.equal(JSON.stringify(r.data).includes('01112345678'), false);

  r = await ctx.call('POST', '/api/features/favorite-drivers', {
    body: { driver_id: 2 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.already_favorite, true);
  assert.equal(ctx.favorites.length, 1);

  r = await ctx.call('GET', '/api/features/favorite-drivers');
  assert.equal(r.status, 200);
  assert.equal(r.data.favorites.length, 1);
  assert.equal(r.data.favorites[0].vehicle_plate, 'أ ب ج 1234');

  r = await ctx.call('DELETE', '/api/features/favorite-drivers/2');
  assert.equal(r.status, 200);
  r = await ctx.call('GET', '/api/features/favorite-drivers');
  assert.equal(r.data.favorites.length, 0);
});

test('lost item report and messages stay in-platform without phone numbers', async (t) => {
  const ctx = await startTrust();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/rides/15/lost-item', {
    body: { description: 'محفظة سودا' },
  });
  assert.equal(r.status, 409); // أكثر من 7 أيام

  r = await ctx.call('POST', '/api/rides/10/lost-item', {
    user: 2, body: { description: 'محفظة سودا' },
  });
  assert.equal(r.status, 403); // الراكب فقط

  r = await ctx.call('POST', '/api/rides/10/lost-item', {
    body: { description: 'محفظة سودا صغيرة فيها بطاقة' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.report.status, 'open');
  assert.equal(r.data.message.message, 'محفظة سودا صغيرة فيها بطاقة');
  assert.equal(ctx.lostMessages.length, 1);
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 2 && item.type === 'lost_item_reported'),
    true,
  );
  assert.equal(JSON.stringify(r.data).includes('01012345678'), false);
  assert.equal(JSON.stringify(r.data).includes('01112345678'), false);
  const reportId = r.data.report.id;

  r = await ctx.call('POST', '/api/rides/10/lost-item', {
    body: { description: 'نفس البلاغ تاني' },
  });
  assert.equal(r.status, 409);

  r = await ctx.call('GET', '/api/features/lost-items', { user: 2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.reports.length, 1);
  assert.equal(r.data.reports[0].perspective, 'driver');
  assert.equal(r.data.reports[0].other_party_name, 'محمود راكب');
  assert.equal(r.data.reports[0].messages.length, 1);
  assert.equal(JSON.stringify(r.data).includes('01012345678'), false);

  r = await ctx.call('POST', `/api/features/lost-items/${reportId}/messages`, {
    user: 2, body: { message: 'كلمني على 01112345678' },
  });
  assert.equal(r.status, 400); // لا أرقام موبايل داخل الرسائل
  assert.equal(ctx.lostMessages.length, 1);

  r = await ctx.call('POST', `/api/features/lost-items/${reportId}/messages`, {
    user: 6, body: { message: 'أنا مش طرف في البلاغ' },
  });
  assert.equal(r.status, 403);

  r = await ctx.call('POST', `/api/features/lost-items/${reportId}/messages`, {
    user: 2, body: { message: 'لقيتها في الكنبة اللي ورا، نرتب التسليم هنا' },
  });
  assert.equal(r.status, 201);
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 1 && item.type === 'lost_item_message'),
    true,
  );

  r = await ctx.call('PATCH', `/api/features/lost-items/${reportId}`, {
    user: 2, body: { status: 'found' },
  });
  assert.equal(r.status, 200);
  assert.equal(ctx.lostReports[0].status, 'found');
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 1 && item.type === 'lost_item_status'),
    true,
  );
});

test('family invitation, acceptance, limits, shared rides and removal', async (t) => {
  const ctx = await startTrust();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/features/family', {
    body: { phone: '01012345678' },
  });
  assert.equal(r.status, 400); // منع النفس

  r = await ctx.call('POST', '/api/features/family', {
    body: { phone: '01000000000' },
  });
  assert.equal(r.status, 404); // غير مسجل

  r = await ctx.call('POST', '/api/features/family', {
    body: { phone: '+201055556666', monthly_limit_cents: 50000 },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.member.status, 'invited');
  assert.equal(r.data.member.member_name, 'فرد عائلة');
  assert.equal(r.data.member.monthly_limit_cents, 50000);
  assert.equal(JSON.stringify(r.data).includes('01055556666'), false);
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 4 && item.type === 'family_invitation'),
    true,
  );
  const familyId = r.data.member.id;

  r = await ctx.call('POST', '/api/features/family', {
    body: { phone: '01055556666' },
  });
  assert.equal(r.status, 409); // منع التكرار

  r = await ctx.call('GET', '/api/features/family', { user: 4 });
  assert.equal(r.status, 200);
  assert.equal(r.data.invitations.length, 1);
  assert.equal(r.data.invitations[0].owner_name, 'محمود راكب');

  r = await ctx.call('POST', `/api/features/family/${familyId}/respond`, {
    user: 1, body: { accept: true },
  });
  assert.equal(r.status, 403); // المدعو فقط

  r = await ctx.call('POST', `/api/features/family/${familyId}/respond`, {
    user: 4, body: { accept: true },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.member.status, 'accepted');
  assert.equal(
    ctx.notifications.some((item) =>
      item.user_id === 1 && item.type === 'family_invitation_response'),
    true,
  );

  r = await ctx.call('GET', '/api/features/family');
  assert.equal(r.data.members.length, 1);
  assert.equal(r.data.members[0].status, 'accepted');
  r = await ctx.call('GET', '/api/features/family', { user: 4 });
  assert.equal(r.data.invitations.length, 0);
  assert.equal(r.data.memberships.length, 1);
  assert.equal(r.data.memberships[0].status, 'accepted');

  r = await ctx.call('GET', '/api/features/family/rides');
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.data.rides.map((ride) => ride.id).sort((a, b) => a - b),
    [12, 13],
  );
  assert.equal(r.data.rides.find((ride) => ride.id === 12).paid_by_me, true);
  assert.equal(r.data.rides.find((ride) => ride.id === 13).shared_by_family, true);
  assert.equal(JSON.stringify(r.data).includes('01055556666'), false);

  r = await ctx.call('PATCH', `/api/features/family/${familyId}`, {
    user: 4, body: { monthly_limit_cents: 1000 },
  });
  assert.equal(r.status, 403); // صاحب الحساب فقط

  r = await ctx.call('PATCH', `/api/features/family/${familyId}`, {
    body: { monthly_limit_cents: 75000, active: false },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.member.monthly_limit_cents, 75000);
  assert.equal(r.data.member.active, false);
  assert.equal(r.data.member.share_rides, false);
  assert.equal(ctx.family[0].share_rides, false);

  r = await ctx.call('GET', '/api/features/family/rides');
  assert.deepEqual(r.data.rides.map((ride) => ride.id), [12]); // المدفوعة لي تبقى، المشتركة تختفي

  r = await ctx.call('DELETE', `/api/features/family/${familyId}`, { user: 4 });
  assert.equal(r.status, 200); // أي طرف يقدر يحذف
  assert.equal(ctx.family.length, 0);
  r = await ctx.call('GET', '/api/features/family');
  assert.equal(r.data.members.length, 0);
});
