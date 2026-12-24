// GPS over UDP. A lost position does not matter once the next one arrives, so waiting
// for TCP to retransmit it would only make the map late. The packet carries what UDP
// does not: ordering, duplicate detection and proof of who sent it.
//
//  0  2  magic "JC"      24  8  sent-at, ms        40  2  speed, cm/s
//  2  1  version         32  4  latitude  x 1e7    42  2  heading, 0.01 deg
//  3  1  reserved        36  4  longitude x 1e7    44  8  HMAC-SHA256, truncated
//  4 16  ride id
// 20  4  sequence number                           52 bytes in total
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { config } from './config.ts';
import { BusClient } from './bus.ts';

export const PACKET_BYTES = 52;
const SIGNED = 44;
export type Fix = { rideId: string; seq: number; at: number; lat: number; lon: number; speed: number; heading: number };

export const rideKey = (secret: string, rideId: string) => crypto.createHmac('sha256', secret).update(`telemetry:${rideId}`).digest();
const tag = (b: Buffer, key: Buffer) => crypto.createHmac('sha256', key).update(b.subarray(0, SIGNED)).digest().subarray(0, 8);

export function encodeFix(f: Fix, key: Buffer): Buffer {
  const b = Buffer.alloc(PACKET_BYTES);
  b.write('JC', 0, 'latin1'); b[2] = 1;
  Buffer.from(f.rideId.replaceAll('-', ''), 'hex').copy(b, 4);
  b.writeUInt32BE(f.seq, 20); b.writeBigUInt64BE(BigInt(f.at), 24);
  b.writeInt32BE(Math.round(f.lat * 1e7), 32); b.writeInt32BE(Math.round(f.lon * 1e7), 36);
  b.writeUInt16BE(Math.min(65535, Math.round(f.speed * 100)), 40); b.writeUInt16BE(Math.round(f.heading * 100) % 36000, 42);
  tag(b, key).copy(b, SIGNED);
  return b;
}
export function decodeFix(b: Buffer, keyFor: (rideId: string) => Buffer): Fix | null {
  if (b.length !== PACKET_BYTES || b.toString('latin1', 0, 2) !== 'JC' || b[2] !== 1) return null;
  const rideId = b.toString('hex', 4, 20).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  if (!crypto.timingSafeEqual(tag(b, keyFor(rideId)), b.subarray(SIGNED))) return null;
  return { rideId, seq: b.readUInt32BE(20), at: Number(b.readBigUInt64BE(24)), lat: b.readInt32BE(32) / 1e7, lon: b.readInt32BE(36) / 1e7, speed: b.readUInt16BE(40) / 100, heading: b.readUInt16BE(42) / 100 };
}

/** Quality of one sender's stream, worked out from sequence numbers and send times. */
export class StreamStats {
  received = 0; duplicates = 0; late = 0; jitterMs = 0; lastSeen = 0;
  private first = -1; private highest = -1; private window = 0n; private transit: number | null = null;
  /** 'new' moves the car, 'late' is counted only, 'duplicate' covers replays too. */
  accept(seq: number, sentAt: number, now: number): 'new' | 'late' | 'duplicate' {
    this.lastSeen = now;
    if (this.first < 0) this.first = this.highest = seq - 1;
    const behind = this.highest - seq;
    // 64-packet sliding window, the same idea IPsec uses against replay.
    if (behind >= 0) {
      if (behind >= 64 || (this.window >> BigInt(behind)) & 1n || seq <= this.first) { this.duplicates++; return 'duplicate'; }
      this.window |= 1n << BigInt(behind); this.received++; this.late++; return 'late';
    }
    this.window = BigInt.asUintN(64, (this.window << BigInt(-behind)) | 1n); this.highest = seq; this.received++;
    // RFC 3550 jitter: a smoothed average of how much the travel time varies.
    const transit = now - sentAt;
    if (this.transit !== null) this.jitterMs += (Math.abs(transit - this.transit) - this.jitterMs) / 16;
    this.transit = transit;
    return 'new';
  }
  get expected() { return this.highest - this.first; }
  get lost() { return Math.max(0, this.expected - this.received); }
}

export function startTelemetry(bus: BusClient, secret: string, port = config.telemetryPort, host = config.bindHost) {
  const streams = new Map<string, { key: Buffer; stats: StreamStats }>();
  let rejected = 0, prevExpected = 0, prevReceived = 0;
  const recent: { e: number; r: number }[] = []; // last 10 seconds
  const sock = dgram.createSocket('udp4');
  sock.on('message', (b) => {
    const now = Date.now();
    const f = decodeFix(b, (id) => streams.get(id)?.key ?? rideKey(secret, id));
    if (!f) { rejected++; return; }
    // Only a valid signature creates state, so junk packets cannot fill memory.
    let s = streams.get(f.rideId);
    if (!s) streams.set(f.rideId, (s = { key: rideKey(secret, f.rideId), stats: new StreamStats() }));
    if (s.stats.accept(f.seq, f.at, now) === 'new')
      bus.publish(`ride:${f.rideId}`, { loc: { lat: f.lat, lon: f.lon, speed: f.speed, heading: f.heading, at: f.at, via: 'udp' } });
  });
  sock.on('error', (e) => console.error('udp', e.message));
  sock.bind(port, host);
  const timer = setInterval(() => {
    const all = [...streams.values()].map((s) => s.stats);
    const sum = (k: 'received' | 'expected' | 'late' | 'duplicates') => all.reduce((n, s) => n + s[k], 0);
    const received = sum('received'), expected = sum('expected');
    recent.push({ e: Math.max(0, expected - prevExpected), r: Math.max(0, received - prevReceived) }); if (recent.length > 10) recent.shift();
    const dE = recent.reduce((n, x) => n + x.e, 0), dR = recent.reduce((n, x) => n + x.r, 0);
    bus.publish('stats', { from: 'telemetry', streams: streams.size, received, lost: Math.max(0, expected - received), late: sum('late'), duplicates: sum('duplicates'), rejected,
      perSec: dR / recent.length, lossPct: dE > 0 ? Math.max(0, (100 * (dE - dR)) / dE) : 0, jitterMs: all.length ? all.reduce((n, s) => n + s.jitterMs, 0) / all.length : 0 });
    const cut = Date.now() - 30_000;
    for (const [id, s] of streams) if (s.stats.lastSeen < cut) streams.delete(id);
    const live = [...streams.values()].map((s) => s.stats);
    prevExpected = live.reduce((n, s) => n + s.expected, 0); prevReceived = live.reduce((n, s) => n + s.received, 0);
  }, 1000);
  return { sock, streams, close: () => { clearInterval(timer); sock.close(); } };
}
if (process.argv[1] === import.meta.filename) { startTelemetry(new BusClient(), config.secret()); console.log(`listening on udp/${config.telemetryPort}`); }
