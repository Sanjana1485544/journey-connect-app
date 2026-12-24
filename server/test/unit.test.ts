import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Balancer, Breaker, RateLimiter } from '../src/balancer.ts';
import { decodeFix, encodeFix, rideKey, StreamStats } from '../src/telemetry.ts';
import { decoder, encode } from '../src/bus.ts';
import { distKm, fareShare, matchRoute, pointAt, routeKm } from '../src/lib/geo.ts';
import { issue, verify } from '../src/lib/jwt.ts';
import { PLACES } from '../src/places.ts';

const P = (n: string) => PLACES.find((p) => p.label === n)!;
const secret = 'x'.repeat(32);

test('bus framing survives any split of the byte stream', () => {
  const msgs = [{ a: 1 }, { b: 'తెలుగు' }, { c: 'x'.repeat(5000) }];
  const all = Buffer.concat(msgs.map(encode));
  for (const size of [1, 3, 7, 1000, all.length]) {
    const got: any[] = []; const feed = decoder((m) => got.push(m));
    for (let i = 0; i < all.length; i += size) feed(all.subarray(i, i + size));
    assert.deepEqual(got, msgs);
  }
});

test('telemetry packet round-trips, and any changed byte is rejected', () => {
  const rideId = crypto.randomUUID(), key = rideKey(secret, rideId);
  const pkt = encodeFix({ rideId, seq: 7, at: 1_760_000_000_000, lat: 17.385, lon: 78.487, speed: 16.5, heading: 271.25 }, key);
  assert.equal(pkt.length, 52);
  assert.deepEqual(decodeFix(pkt, (id) => rideKey(secret, id)), { rideId, seq: 7, at: 1_760_000_000_000, lat: 17.385, lon: 78.487, speed: 16.5, heading: 271.25 });
  for (let i = 0; i < 52; i++) { const b = Buffer.from(pkt); b[i] ^= 1; assert.equal(decodeFix(b, (id) => rideKey(secret, id)), null, `byte ${i}`); }
});

test('stream stats: loss, late arrival, duplicate and replay', () => {
  const s = new StreamStats();
  assert.equal(s.accept(1, 0, 10), 'new'); assert.equal(s.accept(2, 0, 10), 'new');
  assert.equal(s.accept(5, 0, 10), 'new'); assert.equal(s.lost, 2);
  assert.equal(s.accept(4, 0, 10), 'late'); assert.equal(s.lost, 1);
  assert.equal(s.accept(4, 0, 10), 'duplicate'); assert.equal(s.accept(5, 0, 10), 'duplicate');
  s.accept(200, 0, 10); assert.equal(s.accept(100, 0, 10), 'duplicate', 'outside the window');
  assert.equal(s.received, 5);
});

test('circuit breaker opens, waits, tries once, closes', () => {
  const b = new Breaker(3, 1000);
  b.failure(0); b.failure(0); assert.equal(b.state, 'closed');
  b.failure(0); assert.equal(b.state, 'open'); assert.equal(b.ready(500), false); assert.equal(b.ready(1000), true);
  b.begin(); assert.equal(b.state, 'half-open'); assert.equal(b.ready(1000), false, 'one trial at a time');
  b.failure(1000); assert.equal(b.state, 'open'); b.begin(); b.success(); assert.equal(b.state, 'closed');
});

test('balancer strategies skip unhealthy servers', () => {
  const lb = new Balancer(['a', 'b', 'c'].map((name) => ({ name, host: '', port: 0 })));
  assert.equal(lb.pick(), null);
  lb.backends.forEach((b) => (b.healthy = true)); lb.strategy = 'round-robin';
  assert.equal(new Set([lb.pick(), lb.pick(), lb.pick()]).size, 3);
  lb.strategy = 'least-connections'; lb.backends[0].inflight = 5; lb.backends[1].inflight = 2; lb.backends[2].sockets = 9;
  for (let i = 0; i < 5; i++) assert.equal(lb.pick()!.up.name, 'c');
  assert.notEqual(lb.pick(new Set(), 'sockets')!.up.name, 'c');
  lb.backends[2].healthy = false; assert.equal(lb.pick()!.up.name, 'b');
});

test('token bucket allows a burst, then the steady rate', () => {
  const r = new RateLimiter(5, 1);
  for (let i = 0; i < 5; i++) assert.equal(r.take('u', 0), 0);
  assert.equal(r.take('u', 0), 1); assert.equal(r.take('other', 0), 0);
  assert.equal(r.take('u', 1000), 0); assert.ok(r.take('u', 1000) > 0);
  r.sweep(60_000); assert.equal(r.size, 0);
});

test('route matching respects direction, radius and partial trips', () => {
  const route = ['Hyderabad', 'Bhongir', 'Jangaon', 'Warangal'].map(P);
  const full = matchRoute(route, P('Hyderabad'), P('Warangal'), 5)!;
  assert.ok(Math.abs(full.shareKm - routeKm(route)) < 0.1);
  const part = matchRoute(route, P('Bhongir'), P('Jangaon'), 5)!;
  assert.ok(Math.abs(part.shareKm - distKm(P('Bhongir'), P('Jangaon'))) < 0.1);
  assert.equal(matchRoute(route, P('Warangal'), P('Hyderabad'), 5), null, 'wrong way');
  assert.equal(matchRoute(route, P('Khammam'), P('Warangal'), 5), null, 'too far');
  assert.ok(fareShare(45000, part.shareKm, full.shareKm) < 45000); assert.equal(fareShare(45000, full.shareKm, routeKm(route)), 45000);
  assert.ok(distKm(pointAt(route, routeKm(route)), P('Warangal')) < 0.01);
});

test('JWT rejects tampering, alg=none, wrong secret and expiry', () => {
  const t = issue('u1', 'A', secret);
  assert.equal(verify(t, secret)!.sub, 'u1'); assert.equal(verify(t, 'y'.repeat(32)), null);
  const [h, , s] = t.split('.'); const evil = Buffer.from(JSON.stringify({ sub: 'admin', exp: 9e9 })).toString('base64url');
  assert.equal(verify(`${h}.${evil}.${s}`, secret), null);
  assert.equal(verify(`${Buffer.from('{"alg":"none"}').toString('base64url')}.${evil}.`, secret), null);
  assert.equal(verify(issue('u1', 'A', secret, -1), secret), null); assert.equal(verify(undefined, secret), null);
});
