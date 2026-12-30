const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL مش موجود. عيّنه لرابط PostgreSQL من Neon أو قاعدة محلية.');
}

function sslConfig(connectionString) {
  if (process.env.PGSSLMODE === 'disable') return false;
  try {
    const url = new URL(connectionString);
    const sslMode = url.searchParams.get('sslmode');
    if (sslMode === 'disable') return false;
    if (['localhost', '127.0.0.1', '::1'].includes(url.hostname) && !sslMode) return false;
  } catch {
    // Let pg report a malformed connection string when the pool is first used.
  }
  // Neon and most hosted Postgres providers require TLS. Their pooled URLs
  // normally include sslmode=require; this also protects URLs without it.
  return { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== 'false' };
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: sslConfig(DATABASE_URL),
  max: Math.max(1, Number(process.env.PG_POOL_MAX || 5)),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  console.error('PostgreSQL pool error:', err.message);
});

async function query(text, params = [], client = pool) {
  return client.query(text, params);
}

async function one(text, params = [], client = pool) {
  const result = await query(text, params, client);
  return result.rows[0] || null;
}

async function many(text, params = [], client = pool) {
  const result = await query(text, params, client);
  return result.rows;
}

async function tx(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
    throw err;
  } finally {
    client.release();
  }
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    full_name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('rider', 'driver', 'admin')),
    verified BOOLEAN NOT NULL DEFAULT TRUE,
    phone_verified BOOLEAN NOT NULL DEFAULT TRUE,
    email_verified BOOLEAN NOT NULL DEFAULT TRUE,
    vehicle_model TEXT,
    vehicle_color TEXT,
    plate_number TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    wallet_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (wallet_balance_cents >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS otps (
    id SERIAL PRIMARY KEY,
    phone TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp', 'email')),
    purpose TEXT NOT NULL DEFAULT 'verification' CHECK (purpose IN ('verification', 'password_reset')),
    recipient TEXT,
    code TEXT,
    code_hash TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    provider_otp_id TEXT,
    expires_at BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (phone, channel, purpose)
  );

  CREATE TABLE IF NOT EXISTS rides (
    id SERIAL PRIMARY KEY,
    rider_id INTEGER NOT NULL REFERENCES users(id),
    driver_id INTEGER REFERENCES users(id),
    pickup_lat DOUBLE PRECISION NOT NULL,
    pickup_lng DOUBLE PRECISION NOT NULL,
    dest_lat DOUBLE PRECISION NOT NULL,
    dest_lng DOUBLE PRECISION NOT NULL,
    distance_km DOUBLE PRECISION NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0),
    final_price INTEGER CHECK (final_price IS NULL OR final_price >= 0),
    accepted_offer_id INTEGER,
    status TEXT NOT NULL DEFAULT 'requested'
      CHECK (status IN ('requested', 'accepted', 'arrived', 'started', 'completed', 'cancelled')),
    rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
    driver_lat DOUBLE PRECISION,
    driver_lng DOUBLE PRECISION,
    location_at TIMESTAMPTZ,
    arrived_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    pickup_label TEXT,
    dest_label TEXT,
    route_distance_km DOUBLE PRECISION,
    route_duration_min DOUBLE PRECISION,
    payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'wallet')),
    payment_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (payment_status IN ('pending', 'paid', 'cash_due')),
    commission_cents INTEGER NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
    driver_earning_cents INTEGER NOT NULL DEFAULT 0 CHECK (driver_earning_cents >= 0),
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS ride_offers (
    id SERIAL PRIMARY KEY,
    ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    driver_id INTEGER NOT NULL REFERENCES users(id),
    price INTEGER NOT NULL CHECK (price >= 0),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (ride_id, driver_id)
  );

  CREATE TABLE IF NOT EXISTS wallet_transactions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    ride_id INTEGER REFERENCES rides(id),
    type TEXT NOT NULL CHECK (type IN ('test_topup', 'ride_debit', 'ride_credit', 'adjustment')),
    amount_cents INTEGER NOT NULL,
    balance_after_cents INTEGER NOT NULL CHECK (balance_after_cents >= 0),
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, ride_id, type)
  );

  -- Additive, idempotent migrations for databases created by an earlier
  -- PostgreSQL version of this schema.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT TRUE;
  -- Separate phone/email confirmation. Nullable during backfill so existing
  -- rows can inherit the legacy overall verified flag exactly once: accounts
  -- already verified keep access (both true), unverified accounts stay
  -- unverified until each required channel is confirmed.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN;
  UPDATE users
     SET phone_verified = COALESCE(phone_verified, verified),
         email_verified = COALESCE(email_verified, verified)
   WHERE phone_verified IS NULL OR email_verified IS NULL;
  ALTER TABLE users ALTER COLUMN phone_verified SET DEFAULT TRUE;
  ALTER TABLE users ALTER COLUMN email_verified SET DEFAULT TRUE;
  ALTER TABLE users ALTER COLUMN phone_verified SET NOT NULL;
  ALTER TABLE users ALTER COLUMN email_verified SET NOT NULL;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS vehicle_model TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS vehicle_color TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS plate_number TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_balance_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS provider_otp_id TEXT;
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS code_hash TEXT;
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS channel TEXT;
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS purpose TEXT;
  ALTER TABLE otps ADD COLUMN IF NOT EXISTS recipient TEXT;
  UPDATE otps SET purpose = 'verification' WHERE purpose IS NULL;
  ALTER TABLE otps ALTER COLUMN purpose SET DEFAULT 'verification';
  ALTER TABLE otps ALTER COLUMN purpose SET NOT NULL;
  UPDATE otps SET channel = 'whatsapp' WHERE channel IS NULL;
  UPDATE otps SET recipient = phone WHERE recipient IS NULL;
  ALTER TABLE otps ALTER COLUMN channel SET DEFAULT 'whatsapp';
  ALTER TABLE otps ALTER COLUMN channel SET NOT NULL;
  ALTER TABLE otps ALTER COLUMN code DROP NOT NULL;
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'otps_phone_key'
    ) THEN
      ALTER TABLE otps DROP CONSTRAINT otps_phone_key;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'otps_phone_channel_key'
    ) THEN
      ALTER TABLE otps DROP CONSTRAINT otps_phone_channel_key;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'otps_channel_check'
    ) THEN
      ALTER TABLE otps ADD CONSTRAINT otps_channel_check
        CHECK (channel IN ('whatsapp', 'email'));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'otps_purpose_check'
    ) THEN
      ALTER TABLE otps ADD CONSTRAINT otps_purpose_check
        CHECK (purpose IN ('verification', 'password_reset'));
    END IF;
  END $$;
  DROP INDEX IF EXISTS otps_phone_channel_unique;
  CREATE UNIQUE INDEX IF NOT EXISTS otps_phone_channel_purpose_unique
    ON otps(phone, channel, purpose);
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS driver_id INTEGER REFERENCES users(id);
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS rating INTEGER;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS driver_lat DOUBLE PRECISION;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS driver_lng DOUBLE PRECISION;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS location_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS final_price INTEGER;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS accepted_offer_id INTEGER;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS pickup_label TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS dest_label TEXT;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS route_distance_km DOUBLE PRECISION;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS route_duration_min DOUBLE PRECISION;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cash';
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'pending';
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS commission_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS driver_earning_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE rides ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'rides_accepted_offer_id_fk'
    ) THEN
      ALTER TABLE rides
        ADD CONSTRAINT rides_accepted_offer_id_fk
        FOREIGN KEY (accepted_offer_id) REFERENCES ride_offers(id);
    END IF;
  END $$;

  CREATE INDEX IF NOT EXISTS idx_rides_status_created ON rides(status, id DESC);
  CREATE INDEX IF NOT EXISTS idx_rides_rider_created ON rides(rider_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_rides_driver_created ON rides(driver_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ride_offers_ride ON ride_offers(ride_id, status);
  CREATE INDEX IF NOT EXISTS idx_wallet_transactions_user ON wallet_transactions(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_users_role_active ON users(role, is_active);

  -- القائمة الجانبية: وضع سائق قابل للتبديل دون فقدان الحساب، جهة طوارئ،
  -- أماكن محفوظة، إشعارات محفوظة، رسائل دعم، وروابط مشاركة رحلة آمنة.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS is_driver BOOLEAN NOT NULL DEFAULT FALSE;
  UPDATE users SET is_driver = TRUE WHERE role = 'driver' AND is_driver = FALSE;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT;

  CREATE TABLE IF NOT EXISTS saved_places (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    label TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS saved_places_user_name_unique
    ON saved_places(user_id, lower(name));
  CREATE INDEX IF NOT EXISTS idx_saved_places_user ON saved_places(user_id, id DESC);

  CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    ride_id INTEGER REFERENCES rides(id) ON DELETE SET NULL,
    dedupe_key TEXT UNIQUE,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user_created
    ON notifications(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
    ON notifications(user_id) WHERE read_at IS NULL;

  CREATE TABLE IF NOT EXISTS support_messages (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT 'general'
      CHECK (category IN ('general', 'ride', 'payment', 'account', 'safety')),
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
      CHECK (status IN ('open', 'in_progress', 'resolved')),
    admin_reply TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_support_user_created
    ON support_messages(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_support_status_created
    ON support_messages(status, id DESC);

  CREATE TABLE IF NOT EXISTS ride_shares (
    id SERIAL PRIMARY KEY,
    ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_ride_shares_ride ON ride_shares(ride_id, id DESC);
`;

let initPromise;
function initDb() {
  if (!initPromise) {
    initPromise = pool.query(SCHEMA_SQL).then(() => undefined).catch((err) => {
      initPromise = undefined;
      throw err;
    });
  }
  return initPromise;
}

async function healthCheck() {
  await pool.query('SELECT 1');
  return true;
}

module.exports = { pool, query, one, many, tx, initDb, healthCheck };
