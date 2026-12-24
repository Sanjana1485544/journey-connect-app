import crypto from 'node:crypto';
import type { Db, Queryable, Row } from './lib/db.ts';
import { isUniqueViolation } from './lib/db.ts';
import { HttpError, type Router } from './lib/http.ts';
import { fareShare, matchRoute, routeKm, type Point } from './lib/geo.ts';
import { BOUNDS, PLACES, labelFor } from './places.ts';
import { rideKey } from './telemetry.ts';
import { sha256 } from './auth.ts';

export const VEHICLES: Record<string, number> = { Hatchback: 3, Sedan: 4, SUV: 7, Van: 8 };
export type RideEvent = { seq: number; type: string; actor: string | null; data: any; at: number };
const bad = (m: string) => new HttpError(400, 'bad_request', m);

function point(v: any, what: string): Required<Point> {
  const lat = Number(v?.lat), lon = Number(v?.lon);
  if (v == null || !(lat >= BOUNDS.south && lat <= BOUNDS.north && lon >= BOUNDS.west && lon <= BOUNDS.east)) throw bad(`${what} must be inside Telangana`);
  return { lat, lon, label: labelFor({ lat, lon }) };
}
const int = (v: any, min: number, max: number, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${what} must be between ${min} and ${max}`);
  return n;
};

/** Bumping the counter locks the ride row, so numbers are gap-free and follow commit order. */
export async function addEvent(t: Queryable, rideId: string, type: string, actor: string | null, data: any): Promise<RideEvent> {
  const r = await t.one('UPDATE rides SET event_seq=event_seq+1 WHERE id=$1 RETURNING event_seq', [rideId]);
  const at = Date.now();
  await t.run('INSERT INTO ride_events (ride_id,seq,type,actor_id,data,created_at) VALUES ($1,$2,$3,$4,$5,$6)', [rideId, r!.event_seq, type, actor, JSON.stringify(data), at]);
  return { seq: r!.event_seq, type, actor, data, at };
}

/** Only the driver and people with a seat may see a ride's live data. */
export async function rideRole(db: Queryable, rideId: string, userId: string): Promise<{ role: 'driver' | 'passenger'; ride: Row; booking?: Row }> {
  const ride = await db.one('SELECT * FROM rides WHERE id=$1', [rideId]);
  if (!ride) throw new HttpError(404, 'not_found', 'Ride not found');
  if (ride.driver_id === userId) return { role: 'driver', ride };
  const booking = await db.one("SELECT * FROM bookings WHERE ride_id=$1 AND passenger_id=$2 AND status<>'cancelled' ORDER BY created_at DESC LIMIT 1", [rideId, userId]);
  if (!booking) throw new HttpError(403, 'not_on_ride', 'You are not on this ride');
  return { role: 'passenger', ride, booking };
}

const RIDE_COLS = `r.id,r.driver_id,r.route,r.route_km,r.vehicle,r.seats_total,r.seats_left,r.fare_paise,r.female_only,r.status,r.departs_at,r.created_at,u.full_name AS driver_name,u.gender AS driver_gender`;
const rideOut = ({ route, female_only, ...r }: Row) => ({ ...r, route: JSON.parse(route), female_only: !!female_only });
const bookingOut = (b: Row) => ({ ...b, pickup: JSON.parse(b.pickup), dropoff: JSON.parse(b.dropoff) });

export function rideRoutes(r: Router, db: Db, secret: string, publish: (rideId: string, ev: RideEvent) => void) {
  /** Runs `fn` in a transaction, then broadcasts its events once they are safely committed. */
  async function change<T>(rideId: string, fn: (t: Queryable, emit: (type: string, data: any, actor?: string) => Promise<void>) => Promise<T>): Promise<T> {
    let events: RideEvent[] = [];
    const out = await db.tx((t) => {
      events = []; // the transaction may be retried
      return fn(t, async (type, data, actor) => { events.push(await addEvent(t, rideId, type, actor ?? null, data)); });
    });
    events.forEach((e) => publish(rideId, e));
    return out;
  }

  r.on('GET', '/places', () => ({ places: PLACES, bounds: BOUNDS, vehicles: VEHICLES }), true);

  r.on('POST', '/rides', async ({ body, userId }) => {
    const seatsMax = Object.hasOwn(VEHICLES, body.vehicle) ? VEHICLES[body.vehicle] : 0;
    if (!seatsMax) throw bad('Choose a vehicle');
    if (!Array.isArray(body.route) || body.route.length < 2 || body.route.length > 8) throw bad('A route needs a start, an end and at most 6 stops');
    const route = body.route.map((p: any, i: number) => point(p, `Stop ${i + 1}`));
    const km = routeKm(route);
    if (km < 1) throw bad('Start and end are too close');
    const seats = int(body.seats, 1, seatsMax, 'Seats'), fare = int(body.fare_paise, 100, 1_000_000, 'Fare (paise)');
    const departs = int(body.departs_at, Date.now() - 60_000, Date.now() + 30 * 86400_000, 'Departure time');
    if (body.female_only) {
      const u = await db.one('SELECT gender FROM users WHERE id=$1', [userId]);
      if (u?.gender !== 'Female') throw new HttpError(403, 'female_only', 'Only women drivers can offer women-only rides');
    }
    const id = crypto.randomUUID(), lats = route.map((p: Point) => p.lat), lons = route.map((p: Point) => p.lon);
    await db.run(`INSERT INTO rides (id,driver_id,route,route_km,min_lat,max_lat,min_lon,max_lon,vehicle,seats_total,seats_left,fare_paise,female_only,departs_at,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [id, userId, JSON.stringify(route), km, Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons), body.vehicle, seats, seats, fare, body.female_only ? 1 : 0, departs, Date.now()]);
    return { id };
  });

  r.on('POST', '/rides/search', async ({ body, userId }) => {
    const pickup = point(body.pickup, 'Pickup'), drop = point(body.drop, 'Drop'), radius = int(body.radius_km ?? 10, 1, 50, 'Radius');
    const me = await db.one('SELECT gender FROM users WHERE id=$1', [userId]);
    const dLat = radius / 111, dLon = radius / (111 * Math.cos((pickup.lat * Math.PI) / 180)) * 1.02;
    // Cheap bounding-box test in SQL first, exact geometry on the survivors after.
    const rows = await db.all(`SELECT ${RIDE_COLS} FROM rides r JOIN users u ON u.id=r.driver_id
      WHERE r.status='open' AND r.departs_at>$1 AND r.seats_left>=$2 AND r.driver_id<>$3
        AND (r.female_only=0 OR $4='Female') AND ($5='Any' OR u.gender=$5)
        AND r.min_lat<=$6 AND r.max_lat>=$7 AND r.min_lon<=$8 AND r.max_lon>=$9
      ORDER BY r.departs_at LIMIT 500`,
      [Date.now() - 3600_000, int(body.seats ?? 1, 1, 8, 'Seats'), userId, me?.gender ?? '', ['Male', 'Female', 'Other'].includes(body.driver_gender) ? body.driver_gender : 'Any',
        Math.min(pickup.lat, drop.lat) + dLat, Math.max(pickup.lat, drop.lat) - dLat, Math.min(pickup.lon, drop.lon) + dLon, Math.max(pickup.lon, drop.lon) - dLon]);
    const matches = rows.flatMap((row) => {
      const ride = rideOut(row) as any, m = matchRoute(ride.route, pickup, drop, radius);
      return m ? [{ ride, walk_km: m.walkKm, share_km: m.shareKm, board: m.pickup.point, alight: m.drop.point, fare_paise: fareShare(ride.fare_paise, m.shareKm, ride.route_km) }] : [];
    }).sort((a, b) => a.walk_km - b.walk_km || a.fare_paise - b.fare_paise);
    return { checked: rows.length, matches: matches.slice(0, 30) };
  });

  r.on('GET', '/rides/mine', async ({ userId }) => ({
    rides: (await db.all(`SELECT ${RIDE_COLS} FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.driver_id=$1 ORDER BY r.created_at DESC LIMIT 50`, [userId])).map(rideOut),
  }));

  r.on('GET', '/rides/:id', async ({ params, userId }) => {
    const { role, booking } = await rideRole(db, params.id, userId);
    const ride = await db.one(`SELECT ${RIDE_COLS},u.phone_number AS driver_phone FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.id=$1`, [params.id]);
    const passengers = role === 'driver' ? (await db.all(`SELECT b.id,b.passenger_id,b.seats,b.pickup,b.dropoff,b.fare_paise,b.status,b.paid_method,u.full_name,u.phone_number,u.gender
      FROM bookings b JOIN users u ON u.id=b.passenger_id WHERE b.ride_id=$1 AND b.status<>'cancelled' ORDER BY b.created_at`, [params.id])).map(bookingOut) : [];
    return { role, ride: rideOut(ride!), booking: booking ? bookingOut(booking) : null, passengers };
  });

  /** Status moves one way only: open -> started -> completed, or open -> cancelled. */
  const transition = (from: string, to: string) => async ({ params, userId }: { params: Record<string, string>; userId: string }) => {
    await change(params.id, async (t, emit) => {
      if (!(await t.run('UPDATE rides SET status=$1 WHERE id=$2 AND driver_id=$3 AND status=$4', [to, params.id, userId, from]))) {
        const ride = await t.one('SELECT driver_id,status FROM rides WHERE id=$1', [params.id]);
        if (!ride) throw new HttpError(404, 'not_found', 'Ride not found');
        if (ride.driver_id !== userId) throw new HttpError(403, 'not_driver', 'Only the driver can do that');
        throw new HttpError(409, 'wrong_status', `This ride is already ${ride.status}`);
      }
      if (to !== 'started') await t.run("UPDATE bookings SET status=$1 WHERE ride_id=$2 AND status='confirmed'", [to, params.id]);
      await emit('status', { status: to }, userId);
    });
    // The key lets this driver's device sign its UDP packets.
    return { status: to, ...(to === 'started' ? { telemetry_key: rideKey(secret, params.id).toString('hex') } : {}) };
  };
  r.on('POST', '/rides/:id/start', transition('open', 'started'));
  r.on('POST', '/rides/:id/complete', transition('started', 'completed'));
  r.on('POST', '/rides/:id/cancel', transition('open', 'cancelled'));

  r.on('POST', '/rides/:id/bookings', async ({ req, params, body, userId, userName }) => {
    const key = String(req.headers['idempotency-key'] ?? '');
    if (key.length < 8 || key.length > 100) throw bad('Idempotency-Key header is required');
    const seats = int(body.seats ?? 1, 1, 8, 'Seats'), pickup = point(body.pickup, 'Pickup'), drop = point(body.drop, 'Drop');
    const hash = sha256(JSON.stringify([params.id, seats, pickup, drop]));
    return change(params.id, async (t, emit) => {
      // 1. Claim the key. A retry finds it taken and gets the first answer back.
      if (!(await t.run('INSERT INTO idempotency (user_id,key,request_hash,created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [userId, key, hash, Date.now()]))) {
        const prev = await t.one('SELECT request_hash,response FROM idempotency WHERE user_id=$1 AND key=$2', [userId, key]);
        if (prev!.request_hash !== hash) throw new HttpError(422, 'key_reused', 'That Idempotency-Key was used for a different request');
        return { ...JSON.parse(prev!.response), replayed: true };
      }
      const ride = await t.one('SELECT r.*,u.gender AS my_gender FROM rides r LEFT JOIN users u ON u.id=$2 WHERE r.id=$1', [params.id, userId]);
      if (!ride) throw new HttpError(404, 'not_found', 'Ride not found');
      if (ride.driver_id === userId) throw new HttpError(409, 'own_ride', 'You cannot book your own ride');
      if (ride.female_only && ride.my_gender !== 'Female') throw new HttpError(403, 'female_only', 'This ride is for women only');
      const m = matchRoute(JSON.parse(ride.route), pickup, drop, 50);
      if (!m) throw bad('Your trip does not follow this route');
      // 2. Check and take the seats in one statement. Reading first and writing later is what lets two people take the last seat.
      const taken = await t.one("UPDATE rides SET seats_left=seats_left-$1 WHERE id=$2 AND status='open' AND seats_left>=$1 RETURNING seats_left", [seats, params.id]);
      if (!taken)
        throw new HttpError(409, 'sold_out', 'Not enough seats left on this ride');
      const id = crypto.randomUUID(), fare = fareShare(ride.fare_paise, m.shareKm, ride.route_km) * seats;
      try {
        await t.run('INSERT INTO bookings (id,ride_id,passenger_id,seats,pickup,dropoff,fare_paise,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, params.id, userId, seats, JSON.stringify(pickup), JSON.stringify(drop), fare, Date.now()]);
      } catch (e) { if (isUniqueViolation(e)) throw new HttpError(409, 'already_booked', 'You already have a seat on this ride'); throw e; }
      await emit('booked', { name: userName, seats, seats_left: taken.seats_left, pickup: pickup.label, drop: drop.label }, userId);
      const response = { id, ride_id: params.id, seats, fare_paise: fare, status: 'confirmed' };
      await t.run('UPDATE idempotency SET response=$1 WHERE user_id=$2 AND key=$3', [JSON.stringify(response), userId, key]);
      return response;
    });
  });

  r.on('GET', '/bookings/mine', async ({ userId }) => ({
    bookings: (await db.all(`SELECT b.*,r.status AS ride_status,r.departs_at,r.vehicle,u.full_name AS driver_name FROM bookings b
      JOIN rides r ON r.id=b.ride_id JOIN users u ON u.id=r.driver_id WHERE b.passenger_id=$1 ORDER BY b.created_at DESC LIMIT 50`, [userId])).map(bookingOut),
  }));

  r.on('POST', '/bookings/:id/cancel', async ({ params, userId, userName }) => {
    const b = await db.one('SELECT ride_id,seats FROM bookings WHERE id=$1 AND passenger_id=$2', [params.id, userId]);
    if (!b) throw new HttpError(404, 'not_found', 'Booking not found');
    return change(b.ride_id, async (t, emit) => {
      // Always lock the ride before its bookings; one lock order everywhere avoids deadlocks.
      if (!(await t.run("UPDATE rides SET event_seq=event_seq WHERE id=$1 AND status='open'", [b.ride_id]))) throw new HttpError(409, 'wrong_status', 'This ride has already started or ended');
      if (!(await t.run("UPDATE bookings SET status='cancelled' WHERE id=$1 AND status='confirmed'", [params.id]))) throw new HttpError(409, 'wrong_status', 'This booking is not active');
      const ride = await t.one('UPDATE rides SET seats_left=seats_left+$1 WHERE id=$2 RETURNING seats_left', [b.seats, b.ride_id]);
      await emit('unbooked', { name: userName, seats: b.seats, seats_left: ride!.seats_left }, userId);
      return { status: 'cancelled' };
    });
  });

  // Records how a finished ride was paid. No money moves; a real gateway would confirm by webhook.
  r.on('POST', '/bookings/:id/pay', async ({ params, body, userId }) => {
    if (!['upi', 'card', 'cash'].includes(body.method)) throw bad('Choose a payment method');
    const b = await db.one('SELECT ride_id,status,fare_paise,paid_method FROM bookings WHERE id=$1 AND passenger_id=$2', [params.id, userId]);
    if (!b) throw new HttpError(404, 'not_found', 'Booking not found');
    if (b.status !== 'completed') throw new HttpError(409, 'wrong_status', 'You can pay once the ride is finished');
    await change(b.ride_id, async (t, emit) => {
      if (await t.run('UPDATE bookings SET paid_method=$1,paid_at=$2 WHERE id=$3 AND paid_at IS NULL', [body.method, Date.now(), params.id])) await emit('paid', { method: body.method, fare_paise: b.fare_paise }, userId);
    });
    return { paid: true, fare_paise: b.fare_paise };
  });
}
