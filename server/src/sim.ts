// Simulated drivers. They use the public API like any phone would: HTTP and WebSocket
// through the gateway, GPS over UDP through the bad-network relay.
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { config } from './config.ts';
import { BusClient } from './bus.ts';
import { issue } from './lib/jwt.ts';
import { pointAt, routeKm } from './lib/geo.ts';
import { PLACES } from './places.ts';
import { encodeFix } from './telemetry.ts';
import { botId, DRIVERS, RACERS } from './seed.ts';

const BASE = `http://127.0.0.1:${config.gatewayPort}`, HZ = 5;
const secret = config.secret(), bus = new BusClient(), udp = dgram.createSocket('udp4');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const place = (name: string) => PLACES.find((p) => p.label === name)!;
const token = (id: string, name: string) => issue(id, name, secret, 3600);

async function call(as: { id: string; name: string }, method: string, path: string, body?: unknown, key?: string) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { authorization: `Bearer ${token(as.id, as.name)}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, node: res.headers.get('x-served-by'), body: (await res.json()) as any };
}
async function must(...a: Parameters<typeof call>) {
  const r = await call(...a);
  if (r.status !== 200) throw new Error(`${a[1]} ${a[2]}: ${r.status} ${r.body.message}`);
  return r.body;
}

type Plan = { bot: number; stops: string[]; vehicle: string; seats: number; fare: number; women?: boolean; background?: boolean };
const PLANS: Plan[] = [
  { bot: 0, stops: ['Hyderabad', 'Bhongir', 'Jangaon', 'Warangal'], vehicle: 'Sedan', seats: 3, fare: 450 },
  { bot: 1, stops: ['Hyderabad', 'Siddipet', 'Karimnagar'], vehicle: 'Hatchback', seats: 3, fare: 520, women: true },
  { bot: 2, stops: ['Nizamabad', 'Kamareddy', 'Medak', 'Hyderabad'], vehicle: 'SUV', seats: 6, fare: 380 },
  { bot: 3, stops: ['Warangal', 'Jangaon', 'Bhongir', 'Hyderabad'], vehicle: 'Sedan', seats: 4, fare: 430 },
  { bot: 4, stops: ['Khammam', 'Suryapet', 'Nalgonda', 'Hyderabad'], vehicle: 'Van', seats: 7, fare: 400, background: true },
  { bot: 5, stops: ['Mahbubnagar', 'Hyderabad', 'Siddipet', 'Karimnagar', 'Ramagundam'], vehicle: 'SUV', seats: 5, fare: 600, background: true },
];

/** Waits until a passenger books, chatting over WebSocket meanwhile. Reconnects if its node dies. */
function waitForBooking(me: { id: string; name: string }, ride: string): Promise<(text: string) => void> {
  return new Promise((resolve) => {
    let last = 0, done = false;
    const connect = () => {
      const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws');
      const say = (text: string) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'chat', ride, text, cid: crypto.randomUUID() })); };
      ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: token(me.id, me.name) }));
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.t === 'ready') ws.send(JSON.stringify({ t: 'sub', ride, after: last }));
        if (m.t !== 'evt') return;
        last = m.seq;
        if (m.type === 'booked' && !done) { done = true; say(`Hi ${m.data.name.split(' ')[0]}, seat confirmed. Leaving in a few seconds!`); resolve(say); }
        if (m.type === 'chat' && m.actor !== me.id) setTimeout(() => say('Got it, thanks for letting me know.'), 1200);
        if (m.type === 'status' && ['completed', 'cancelled'].includes(m.data.status)) { closed = true; ws.close(); }
      };
      ws.onclose = () => { if (!closed) setTimeout(connect, 500 + Math.random() * 500); };
      ws.onerror = () => {};
    };
    let closed = false;
    connect();
  });
}

async function drive(p: Plan) {
  const me = { id: botId('driver', p.bot), name: DRIVERS[p.bot].name };
  // Clear leftovers from an earlier run before offering a new ride.
  for (const r of (await must(me, 'GET', '/rides/mine')).rides) {
    if (r.status === 'open') await call(me, 'POST', `/rides/${r.id}/cancel`);
    if (r.status === 'started') await call(me, 'POST', `/rides/${r.id}/complete`);
  }
  const route = p.stops.map(place), km = routeKm(route);
  const { id } = await must(me, 'POST', '/rides', { route, vehicle: p.vehicle, seats: p.seats, fare_paise: p.fare * 100, female_only: !!p.women, departs_at: Date.now() + 20 * 3600_000 });
  if (!p.background) { await waitForBooking(me, id); await sleep(6000); }
  const { telemetry_key } = await must(me, 'POST', `/rides/${id}/start`);
  const key = Buffer.from(telemetry_key, 'hex');
  const seconds = p.background ? 240 : 75; // hours of road squeezed into a watchable demo
  const t0 = Date.now();
  for (let seq = 1; ; seq++) {
    const f = Math.min(1, (Date.now() - t0) / (seconds * 1000)), at = pointAt(route, km * f);
    udp.send(encodeFix({ rideId: id, seq, at: Date.now(), lat: at.lat, lon: at.lon, heading: at.heading, speed: 16 + 3 * Math.sin(seq / 25) }, key), config.netemPort, '127.0.0.1');
    if (f >= 1) break;
    await sleep(1000 / HZ);
  }
  for (let i = 0; (await call(me, 'POST', `/rides/${id}/complete`)).status >= 500 && i < 10; i++) await sleep(500);
}

let racing = false;
export async function race() {
  if (racing) return; racing = true;
  try {
    const driver = { id: botId('driver', 6), name: DRIVERS[6].name }, route = [place('Hyderabad'), place('Warangal')];
    const { id } = await must(driver, 'POST', '/rides', { route, vehicle: 'Sedan', seats: 4, fare_paise: 10_000, female_only: false, departs_at: Date.now() + 3600_000 });
    const t0 = performance.now();
    // Every rider sends the same request twice at once, as a phone does after a timeout.
    const all = (await Promise.all(Array.from({ length: RACERS }, (_, i) => {
      const me = { id: botId('racer', i), name: `Racer ${i + 1}` }, key = crypto.randomUUID();
      const go = () => call(me, 'POST', `/rides/${id}/bookings`, { pickup: route[0], drop: route[1], seats: 1 }, key);
      return Promise.all([go(), go()]);
    }))).flat();
    const ms = Math.round(performance.now() - t0), won = all.filter((r) => r.status === 200);
    const { ride } = await must(driver, 'GET', `/rides/${id}`);
    await call(driver, 'POST', `/rides/${id}/cancel`);
    const nodes: Record<string, number> = {};
    for (const r of all) if (r.node) nodes[r.node] = (nodes[r.node] ?? 0) + 1;
    const result = { requests: all.length, seats: 4, booked: new Set(won.map((r) => r.body.id)).size, replayed: won.filter((r) => r.body.replayed).length, rejected: all.filter((r) => r.status === 409).length, errors: all.filter((r) => ![200, 409].includes(r.status)).length, seatsLeft: ride.seats_left, ms, nodes };
    bus.publish('stats', { from: 'sim', race: { ...result, at: Date.now() }, note: `Race finished: ${result.booked} of 4 seats sold, ${result.rejected} requests turned away, ${ms} ms` });
  } catch (e: any) { bus.publish('stats', { from: 'sim', note: `Race failed: ${e.message}` }); }
  finally { racing = false; }
}

if (process.argv[1] === import.meta.filename) {
  bus.subscribe('sim', (m) => { if (m.cmd === 'race') race(); });
  console.log(`${PLANS.length} simulated drivers`);
  for (const p of PLANS) (async () => { for (;;) { try { await drive(p); } catch (e: any) { console.log(`${DRIVERS[p.bot].name}: ${e.message}`); } await sleep(3000); } })();
}
