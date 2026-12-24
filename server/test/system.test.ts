// Whole system in one process: gateway, two API nodes, bus and telemetry on real sockets.
// Runs on SQLite; set TEST_DATABASE_URL=postgres://... to run the same tests on PostgreSQL.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/lib/db.ts';
import { startBroker, BusClient } from '../src/bus.ts';
import { startApi } from '../src/api.ts';
import { startGateway } from '../src/gateway.ts';
import { startTelemetry, encodeFix } from '../src/telemetry.ts';
import { PLACES } from '../src/places.ts';
import { issue } from '../src/lib/jwt.ts';

const secret = 'test-secret-'.repeat(4), GW = 18080, base = `http://127.0.0.1:${GW}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-'));
const url = process.env.TEST_DATABASE_URL ?? `sqlite:${dir}/t.db`;
const P = (n: string) => PLACES.find((p) => p.label === n)!;
const upstreams = [1, 2].map((i) => ({ name: `api-${i}`, host: '127.0.0.1', port: 18100 + i }));
let broker: net.Server, apis: Awaited<ReturnType<typeof startApi>>[] = [], gw: ReturnType<typeof startGateway>, tel: ReturnType<typeof startTelemetry>;
const buses: BusClient[] = [];
const bus = () => { const b = new BusClient('127.0.0.1', 18200); buses.push(b); return b; };
const until = async (f: () => unknown, what: string, ms = 6000) => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 20)); } };

before(async () => {
  broker = await startBroker(18200, '127.0.0.1');
  for (const u of upstreams) apis.push(await startApi({ node: u.name, port: u.port, host: u.host, db: openDb(url), bus: bus(), secret }));
  tel = startTelemetry(bus(), secret, 18301, '127.0.0.1');
  gw = startGateway({ upstreams, port: GW, host: '127.0.0.1', secret, rateLimit: false });
  await gw.ready; await until(() => buses.every((b) => b.connected), 'bus');
});
after(() => { setTimeout(() => process.exit(), 300).unref(); });

type User = { id: string; token: string; refresh: string };
const call = async (u: User | null, method: string, p: string, body?: any, headers: Record<string, string> = {}, root = base + '/api') => {
  const r = await fetch(root + p, { method, headers: { 'content-type': 'application/json', ...(u ? { authorization: `Bearer ${u.token}` } : {}), ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any, headers: r.headers };
};
const signup = async (gender = 'Male', name = 'Test User'): Promise<User> => {
  const r = await call(null, 'POST', '/auth/signup', { email: `${crypto.randomUUID()}@t.co`, password: 'password1', full_name: name, phone_number: '9876543210', gender });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { id: r.body.user.id, token: r.body.access_token, refresh: r.body.refresh_token };
};
const offer = async (u: User, over: any = {}) => {
  const r = await call(u, 'POST', '/rides', { route: ['Hyderabad', 'Bhongir', 'Jangaon', 'Warangal'].map(P), vehicle: 'Sedan', seats: 4, fare_paise: 40000, departs_at: Date.now() + 3600_000, ...over });
  assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id as string;
};
const book = (u: User, ride: string, over: any = {}, key: string = crypto.randomUUID()) =>
  call(u, 'POST', `/rides/${ride}/bookings`, { pickup: P('Hyderabad'), drop: P('Warangal'), seats: 1, ...over }, { 'idempotency-key': key });

class Live {
  ws: WebSocket; msgs: any[] = []; closed = 0;
  constructor(u: User, port = GW) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ws.onopen = () => this.send({ t: 'auth', token: u.token });
    this.ws.onmessage = (e) => this.msgs.push(JSON.parse(String(e.data)));
    this.ws.onclose = (e) => (this.closed = e.code); this.ws.onerror = () => {};
  }
  send(m: any) { this.ws.send(JSON.stringify(m)); }
  async sub(ride: string, after = 0) { await until(() => this.msgs.some((m) => m.t === 'ready'), 'ready'); this.send({ t: 'sub', ride, after }); await until(() => this.msgs.some((m) => ['subd', 'err'].includes(m.t)), 'sub'); return this; }
  events() { return this.msgs.filter((m) => m.t === 'evt'); }
}

test('auth: login, refresh rotation, and reuse ends the login', async () => {
  const u = await signup();
  assert.equal((await call(u, 'GET', '/me')).body.id, u.id);
  assert.equal((await call(null, 'GET', '/me')).status, 401);
  const r1 = await call(null, 'POST', '/auth/refresh', { refresh_token: u.refresh }); assert.equal(r1.status, 200);
  assert.equal((await call(null, 'POST', '/auth/refresh', { refresh_token: u.refresh })).body.error, 'refresh_reused');
  assert.equal((await call(null, 'POST', '/auth/refresh', { refresh_token: r1.body.refresh_token })).status, 401);
  assert.equal((await call(null, 'POST', '/auth/login', { email: 'no@one.x', password: 'password1' })).status, 401);
});

test('40 riders race for 4 seats, each sending twice: exactly 4 seats sold', async () => {
  const ride = await offer(await signup());
  const riders = await Promise.all(Array.from({ length: 40 }, () => signup()));
  const res = (await Promise.all(riders.map((u) => { const k = crypto.randomUUID(); return Promise.all([book(u, ride, {}, k), book(u, ride, {}, k)]); }))).flat();
  const ok = res.filter((r) => r.status === 200);
  assert.equal(new Set(ok.map((r) => r.body.id)).size, 4); assert.equal(ok.length, 8); assert.equal(ok.filter((r) => r.body.replayed).length, 4);
  assert.ok(res.filter((r) => r.status !== 200).every((r) => r.body.error === 'sold_out'));
  const db = openDb(url);
  assert.equal((await db.one('SELECT seats_left FROM rides WHERE id=$1', [ride]))!.seats_left, 0);
  assert.equal((await db.one("SELECT COUNT(*) AS n FROM bookings WHERE ride_id=$1 AND status='confirmed'", [ride]))!.n, 4);
  const seqs = (await db.all('SELECT seq FROM ride_events WHERE ride_id=$1 ORDER BY seq', [ride])).map((r) => r.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4]); db.close();
});

test('booking rules', async () => {
  const w = await signup('Female'), m = await signup('Male');
  assert.equal((await call(m, 'POST', '/rides', { route: [P('Hyderabad'), P('Warangal')], vehicle: 'Sedan', seats: 1, fare_paise: 100, female_only: true, departs_at: Date.now() + 1e6 })).status, 403);
  const ride = await offer(w, { female_only: true });
  assert.equal((await book(m, ride)).body.error, 'female_only'); assert.equal((await book(w, ride)).body.error, 'own_ride');
  const w2 = await signup('Female'), key = crypto.randomUUID();
  assert.equal((await book(w2, ride, {}, key)).status, 200);
  assert.equal((await book(w2, ride, { seats: 2 }, key)).body.error, 'key_reused'); assert.equal((await book(w2, ride)).body.error, 'already_booked');
  assert.equal((await book(w2, ride, { pickup: P('Warangal'), drop: P('Hyderabad') })).status, 400);
  const search = (u: User) => call(u, 'POST', '/rides/search', { pickup: P('Bhongir'), drop: P('Jangaon'), radius_km: 5 });
  const hit = (await search(w2)).body.matches.find((x: any) => x.ride.id === ride);
  assert.ok(hit && hit.fare_paise < 40000 && hit.ride.driver_phone === undefined); assert.ok(!(await search(m)).body.matches.some((x: any) => x.ride.id === ride));
  assert.equal((await call(m, 'GET', `/rides/${ride}`)).status, 403, 'strangers cannot see it');
});

test('cancel returns the seat; concurrent cancels return it once', async () => {
  const d = await signup(), r = await signup(), ride = await offer(d), b = (await book(r, ride, { seats: 2 })).body;
  const res = await Promise.all([1, 2, 3].map(() => call(r, 'POST', `/bookings/${b.id}/cancel`)));
  assert.equal(res.filter((x) => x.status === 200).length, 1);
  assert.equal((await call(d, 'GET', `/rides/${ride}`)).body.ride.seats_left, 4);
  assert.equal((await book(r, ride)).status, 200, 'can book again');
});

test('live events cross nodes, replay after a gap, and UDP positions arrive', async () => {
  const d = await signup(), r = await signup('Male', 'Asha'), ride = await offer(d);
  assert.equal((await book(r, ride)).status, 200);
  const a = await new Live(d, 18101).sub(ride), b = await new Live(r, 18102).sub(ride); // different API nodes on purpose
  await until(() => a.events().length === 1 && b.events().length === 1, 'replay of booking');
  b.send({ t: 'chat', ride, text: 'At the bus stop', cid: 'c1' });
  await until(() => a.events().some((e) => e.type === 'chat' && e.data.text === 'At the bus stop'), 'chat crosses nodes');
  b.ws.close();
  for (let i = 0; i < 5; i++) a.send({ t: 'chat', ride, text: `missed ${i}` });
  await until(() => a.events().length === 7, 'driver sees own chat');
  const b2 = await new Live(r, 18101).sub(ride, 2);
  await until(() => b2.events().length === 5, 'missed messages');
  assert.deepEqual(b2.events().map((e) => e.seq), [3, 4, 5, 6, 7]);

  const { telemetry_key } = (await call(d, 'POST', `/rides/${ride}/start`)).body;
  const udp = dgram.createSocket('udp4'), key = Buffer.from(telemetry_key, 'hex');
  const fix = { rideId: ride, seq: 1, at: Date.now(), lat: 17.5, lon: 78.8, speed: 20, heading: 60 };
  udp.send(encodeFix(fix, crypto.randomBytes(32)), 18301, '127.0.0.1'); // forged
  udp.send(encodeFix({ ...fix, seq: 2, lat: 17.51 }, key), 18301, '127.0.0.1');
  await until(() => b2.msgs.some((m) => m.t === 'loc'), 'position');
  const loc = b2.msgs.find((m) => m.t === 'loc');
  assert.equal(loc.lat, 17.51); assert.equal(loc.via, 'udp'); assert.ok(loc.leftKm > 0 && loc.etaMin > 0); udp.close();
  assert.equal((await call(r, 'POST', `/rides/${ride}/complete`)).status, 403);
  assert.equal((await call(d, 'POST', `/rides/${ride}/complete`)).status, 200);
  const bk = (await call(r, 'GET', '/bookings/mine')).body.bookings[0];
  const pay = await Promise.all([1, 2].map(() => call(r, 'POST', `/bookings/${bk.id}/pay`, { method: 'cash' })));
  assert.ok(pay.every((p) => p.status === 200)); await until(() => b2.events().at(-1).type === 'paid', 'paid');
  assert.equal(b2.events().filter((e) => e.type === 'paid').length, 1); assert.equal((await call(r, 'GET', '/me')).body.rides_taken, 1);
  const stranger = await new Live(await signup()).sub(ride); assert.equal(stranger.msgs.at(-1).code, 'not_on_ride');
});

test('events published while the bus is down are recovered', async () => {
  const d = await signup(), r = await signup(), ride = await offer(d); await book(r, ride);
  const b = await new Live(r, 18102).sub(ride); await until(() => b.events().length === 1, 'first');
  const live = new Set<net.Socket>(); // close the broker and every link to it
  broker.close(); for (const c of buses) (c as any).sock.destroy(); void live;
  await until(() => buses.every((c) => !c.connected), 'bus down');
  assert.equal((await call(d, 'POST', `/rides/${ride}/start`, undefined, {}, 'http://127.0.0.1:18101')).status, 200);
  await new Promise((s) => setTimeout(s, 200)); assert.equal(b.events().length, 1, 'node 2 has not heard yet');
  broker = await startBroker(18200, '127.0.0.1');
  await until(() => b.events().some((e) => e.data.status === 'started'), 'caught up from the log');
  await until(() => buses.every((c) => c.connected), 'bus back');
});

test('WebSocket rejects bad logins and unmasked or oversized frames', async () => {
  const bad = new Live({ id: '', token: issue('x', 'x', 'z'.repeat(40)), refresh: '' }); await until(() => bad.closed === 4401, 'bad token');
  const raw = (frame: Buffer) => new Promise<number>((ok) => {
    const s = net.connect(18101, '127.0.0.1', () => s.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
    let got = Buffer.alloc(0) as Buffer, sent = false;
    s.on('data', (d) => { got = Buffer.concat([got, d]); const end = got.indexOf('\r\n\r\n'); if (end < 0) return;
      if (!sent) { sent = true; assert.match(got.toString(), /s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/); s.write(frame); }
      if (got.length >= end + 8) { ok(got.readUInt16BE(end + 6)); s.destroy(); } });
  });
  assert.equal(await raw(Buffer.from([0x81, 1, 65])), 1002);
  assert.equal(await raw(Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0, 0xff, 0, 0, 1, 2, 3, 4])), 1009);
});

test('a node dies: requests keep working and WebSockets reconnect elsewhere', async () => {
  const u = await signup(), names = new Set<string>();
  for (let i = 0; i < 10; i++) names.add((await call(null, 'GET', '/whoami')).body.node);
  assert.equal(names.size, 2);
  apis[0].close();
  const res = await Promise.all(Array.from({ length: 60 }, () => call(u, 'GET', '/me')));
  assert.ok(res.every((r) => r.status === 200)); assert.ok(gw.counts.retries > 0, 'some requests were retried');
  const l = new Live(u); await until(() => l.msgs.some((m) => m.t === 'ready'), 'ws on survivor'); assert.equal(l.msgs[0].node, 'api-2');
});
