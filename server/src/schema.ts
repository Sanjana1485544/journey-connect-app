import type { Db } from './lib/db.ts';

// Money is whole paise and time is epoch milliseconds, so there is no float or timezone drift.
const TABLES = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL, phone_number TEXT NOT NULL,
    gender TEXT NOT NULL CHECK (gender IN ('Male','Female','Other')), created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS refresh_tokens (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), family TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0, expires_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS rides (
    id TEXT PRIMARY KEY, driver_id TEXT NOT NULL REFERENCES users(id),
    route TEXT NOT NULL, route_km DOUBLE PRECISION NOT NULL,
    min_lat DOUBLE PRECISION NOT NULL, max_lat DOUBLE PRECISION NOT NULL,
    min_lon DOUBLE PRECISION NOT NULL, max_lon DOUBLE PRECISION NOT NULL,
    vehicle TEXT NOT NULL, seats_total INTEGER NOT NULL CHECK (seats_total > 0),
    seats_left INTEGER NOT NULL CHECK (seats_left >= 0 AND seats_left <= seats_total),
    fare_paise INTEGER NOT NULL CHECK (fare_paise > 0), female_only INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','started','completed','cancelled')),
    departs_at BIGINT NOT NULL, created_at BIGINT NOT NULL, event_seq INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY, ride_id TEXT NOT NULL REFERENCES rides(id), passenger_id TEXT NOT NULL REFERENCES users(id),
    seats INTEGER NOT NULL CHECK (seats > 0), pickup TEXT NOT NULL, dropoff TEXT NOT NULL,
    fare_paise INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','completed','cancelled')),
    paid_method TEXT, paid_at BIGINT, created_at BIGINT NOT NULL)`,
  // Append-only log per ride. Reconnecting clients replay from the last number they saw.
  `CREATE TABLE IF NOT EXISTS ride_events (
    ride_id TEXT NOT NULL REFERENCES rides(id), seq INTEGER NOT NULL, type TEXT NOT NULL,
    actor_id TEXT, data TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (ride_id, seq))`,
  `CREATE TABLE IF NOT EXISTS idempotency (
    user_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, response TEXT,
    created_at BIGINT NOT NULL, PRIMARY KEY (user_id, key))`,
  `CREATE INDEX IF NOT EXISTS rides_search_idx ON rides (status, departs_at)`,
  `CREATE INDEX IF NOT EXISTS rides_driver_idx ON rides (driver_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS bookings_passenger_idx ON bookings (passenger_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS bookings_ride_idx ON bookings (ride_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS bookings_one_active_idx ON bookings (ride_id, passenger_id) WHERE status = 'confirmed'`,
];

export const migrate = (db: Db) => db.tx(async (t) => {
  if (db.kind === 'postgres') await t.one('SELECT pg_advisory_xact_lock(4242)'); // nodes may boot together
  for (const sql of TABLES) await t.run(sql);
});
