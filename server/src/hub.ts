// Live rides over WebSocket. Durable events (bookings, chat, status) carry a sequence
// number and are never skipped; locations are disposable, only the newest one matters.
import type { Db } from './lib/db.ts';
import type { BusClient } from './bus.ts';
import type { WsConnection } from './lib/ws.ts';
import { verify } from './lib/jwt.ts';
import { nearest, type Point } from './lib/geo.ts';
import { rideRole, addEvent, type RideEvent } from './rides.ts';

type Sub = { conn: Client; last: number; busy: boolean; dirty: boolean };
type Room = { subs: Set<Sub>; route: Point[]; km: number; off: () => void };
type Client = { ws: WsConnection; userId: string; subs: Map<string, Sub>; lastLoc: number };
const SLOW_BYTES = 256 * 1024;
const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f-]{36}$/.test(s);

export class Hub {
  clients = new Set<Client>(); rooms = new Map<string, Room>();
  sent = 0; droppedLocations = 0;
  private db: Db; private bus: BusClient; private node: string; private secret: string;
  constructor(db: Db, bus: BusClient, node: string, secret: string) {
    this.db = db; this.bus = bus; this.node = node; this.secret = secret;
    bus.onReconnect = () => { for (const [id, r] of this.rooms) for (const s of r.subs) this.catchUp(id, s); };
  }

  accept(ws: WsConnection) {
    let client: Client | null = null;
    let expiry: NodeJS.Timeout | undefined;
    // The token arrives in the first message, not the URL, because URLs end up in logs.
    const deadline = setTimeout(() => ws.close(4401, 'login timeout'), 5000);
    let chain: Promise<void> = Promise.resolve(); // handle one message at a time, in order
    let queued = 0;
    ws.on('message', (text: string) => {
      if (++queued > 100) return ws.close(1008, 'too many messages');
      chain = chain.then(async () => {
        queued--;
        let m: any;
        try { m = JSON.parse(text); } catch { return ws.close(1007, 'invalid JSON'); }
        if (!m || typeof m !== 'object') return ws.close(1007, 'invalid message');
        if (!client) {
          const claims = m.t === 'auth' ? verify(m.token, this.secret) : null;
          clearTimeout(deadline);
          if (!claims) return ws.close(4401, 'bad token');
          client = { ws, userId: claims.sub, subs: new Map(), lastLoc: 0 };
          this.clients.add(client);
          expiry = setTimeout(() => ws.close(4401, 'token expired'), Math.min(claims.exp * 1000 - Date.now(), 2 ** 31 - 1));
          return ws.send({ t: 'ready', node: this.node });
        }
        try { await this.onMessage(client, m); }
        catch (e: any) {
          if (!e.status) console.error('ws error', e);
          ws.send({ t: 'err', ride: m.ride, cid: m.cid, code: e.code ?? 'internal', message: e.status ? e.message : 'Something went wrong' });
        }
      });
    });
    ws.on('close', () => {
      clearTimeout(deadline); clearTimeout(expiry);
      chain.then(() => { if (client) { this.clients.delete(client); for (const id of [...client.subs.keys()]) this.leave(client, id); } });
    });
  }

  private async onMessage(c: Client, m: any) {
    if (m.t === 'ping') return c.ws.send({ t: 'pong', ts: m.ts });
    if (!isUuid(m.ride)) return c.ws.send({ t: 'err', cid: m.cid, code: 'bad_request', message: 'Missing ride' });
    if (m.t === 'unsub') return this.leave(c, m.ride);
    if (m.t === 'sub') return this.join(c, m.ride, Number.isInteger(m.after) && m.after >= 0 ? m.after : 0);
    const { role, ride } = await rideRole(this.db, m.ride, c.userId);
    if (m.t === 'chat') {
      const text = String(m.text ?? '').trim().slice(0, 500);
      if (!text) return;
      const ev = await this.db.tx((t) => addEvent(t, m.ride, 'chat', c.userId, { text, cid: String(m.cid ?? '').slice(0, 40) }));
      return this.publish(m.ride, ev);
    }
    if (m.t === 'loc' && role === 'driver' && ride.status === 'started') {
      const now = Date.now();
      if (now - c.lastLoc < 200 || !(Math.abs(m.lat) <= 90 && Math.abs(m.lon) <= 180)) return;
      c.lastLoc = now;
      this.bus.publish(`ride:${m.ride}`, { loc: { lat: m.lat, lon: m.lon, speed: Number(m.speed) || 0, heading: Number(m.heading) || 0, at: now, via: 'websocket' } });
    }
  }

  /** Called after the event is committed. The bus message is a nudge; the database is the truth. */
  publish(rideId: string, ev: RideEvent) {
    const topic = `ride:${rideId}`;
    if (this.bus.connected) this.bus.publish(topic, { ev });
    else this.onBus(rideId, { ev }); // bus down: at least serve this node's own clients
  }

  private async join(c: Client, id: string, after: number) {
    const { ride } = await rideRole(this.db, id, c.userId);
    this.leave(c, id);
    let room = this.rooms.get(id);
    if (!room) {
      room = { subs: new Set(), route: JSON.parse(ride.route), km: ride.route_km, off: this.bus.subscribe(`ride:${id}`, (d) => this.onBus(id, d)) };
      this.rooms.set(id, room);
    }
    const sub: Sub = { conn: c, last: after, busy: false, dirty: false };
    c.subs.set(id, sub); room.subs.add(sub); // join first, then replay, so nothing falls in between
    c.ws.send({ t: 'subd', ride: id });
    await this.catchUp(id, sub);
    c.ws.send({ t: 'synced', ride: id }); // the client may now safely resend chat it never saw confirmed
  }
  private leave(c: Client, id: string) {
    const sub = c.subs.get(id), room = this.rooms.get(id);
    c.subs.delete(id);
    if (sub && room) { room.subs.delete(sub); if (!room.subs.size) { room.off(); this.rooms.delete(id); } }
  }
  /** Sends everything in the log after `sub.last`, repeating if more arrived meanwhile. */
  private async catchUp(id: string, sub: Sub) {
    if (sub.busy) { sub.dirty = true; return; }
    sub.busy = true;
    try {
      do {
        sub.dirty = false;
        const rows = await this.db.all('SELECT seq,type,actor_id,data,created_at FROM ride_events WHERE ride_id=$1 AND seq>$2 ORDER BY seq', [id, sub.last]);
        for (const r of rows) this.deliver(id, sub, { seq: r.seq, type: r.type, actor: r.actor_id, data: JSON.parse(r.data), at: r.created_at });
      } while (sub.dirty);
    } catch (e) { console.error('replay failed', e); sub.conn.ws.close(1011, 'replay failed'); }
    finally { sub.busy = false; }
  }
  private deliver(id: string, sub: Sub, ev: RideEvent) {
    if (ev.seq <= sub.last) return;
    sub.last = ev.seq; this.sent++;
    sub.conn.ws.send({ t: 'evt', ride: id, ...ev });
  }
  private onBus(id: string, d: { ev?: RideEvent; loc?: any }) {
    const room = this.rooms.get(id);
    if (!room) return;
    if (d.ev) for (const s of room.subs) {
      if (!s.busy && d.ev.seq === s.last + 1) this.deliver(id, s, d.ev);
      else if (s.busy || d.ev.seq > s.last) this.catchUp(id, s); // gap: read the log instead of guessing
    }
    if (d.loc) {
      const leftKm = Math.max(0, room.km - nearest(room.route, d.loc).alongKm);
      const msg = { t: 'loc', ride: id, ...d.loc, leftKm, totalKm: room.km, etaMin: d.loc.speed > 0.5 ? (leftKm * 1000) / d.loc.speed / 60 : null };
      for (const s of room.subs) {
        // Backpressure: a slow phone skips stale positions instead of queueing them.
        if (s.conn.ws.bufferedBytes > SLOW_BYTES) this.droppedLocations++;
        else { s.conn.ws.send(msg); this.sent++; }
      }
    }
  }
}
