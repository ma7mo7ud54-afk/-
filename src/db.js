const Database = require('better-sqlite3');

const db = new Database(process.env.DB_PATH || 'sikka.db');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('rider', 'driver')),
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS rides (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rider_id INTEGER NOT NULL,
    pickup_lat REAL NOT NULL,
    pickup_lng REAL NOT NULL,
    dest_lat REAL NOT NULL,
    dest_lng REAL NOT NULL,
    distance_km REAL NOT NULL,
    price INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'requested',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (rider_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS otps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT NOT NULL,
    code TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);

// إضافة الأعمدة الجديدة لو مش موجودة
const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userCols.includes('verified')) {
  db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 1');
}

for (const col of ['vehicle_model', 'vehicle_color', 'plate_number']) {
  if (!userCols.includes(col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} TEXT`);
}

const rideCols = db.prepare('PRAGMA table_info(rides)').all().map((c) => c.name);
if (!rideCols.includes('driver_id')) {
  db.exec('ALTER TABLE rides ADD COLUMN driver_id INTEGER');
}
if (!rideCols.includes('rating')) {
  db.exec('ALTER TABLE rides ADD COLUMN rating INTEGER');
}
if (!rideCols.includes('driver_lat')) {
  db.exec('ALTER TABLE rides ADD COLUMN driver_lat REAL');
}
if (!rideCols.includes('driver_lng')) {
  db.exec('ALTER TABLE rides ADD COLUMN driver_lng REAL');
}
if (!rideCols.includes('location_at')) {
  db.exec('ALTER TABLE rides ADD COLUMN location_at TEXT');
}

for (const [col, type] of [['final_price','INTEGER'],['accepted_offer_id','INTEGER'],['arrived_at','TEXT'],['started_at','TEXT'],['completed_at','TEXT']]) {
  if (!rideCols.includes(col)) db.exec(`ALTER TABLE rides ADD COLUMN ${col} ${type}`);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS ride_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ride_id INTEGER NOT NULL REFERENCES rides(id),
    driver_id INTEGER NOT NULL REFERENCES users(id),
    price INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','withdrawn')),
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(ride_id, driver_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ride_offers_ride ON ride_offers(ride_id, status);
`);

module.exports = db;