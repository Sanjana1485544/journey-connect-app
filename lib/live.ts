// One WebSocket for the whole app. It reconnects by itself and asks for whatever it missed.
import { Fix, RideEvent } from '../types';
import { BASE, accessToken, refresh, uuid } from './api';

export type LinkState = { status: 'offline' | 'connecting' | 'online'; node: string; rttMs: number | null; reconnects: number; replayed: number };
type Watch = { last: number; onEvent: (e: RideEvent) => void; onFix: (f: Fix) => void; onError: (m: string) => void };
type Outgoing = { ride: string; text: string; cid: string };

class Live {
  state: LinkState = { status: 'offline', node: '', rttMs: null, reconnects: 0, replayed: 0 };
  private ws: WebSocket | null = null; private users = 0; private tries = 0; private everOnline = false;
  private retry?: ReturnType<typeof setTimeout>; private pinger?: ReturnType<typeof setInterval>;
  private lastPong = 0; private watches = new Map<string, Watch>(); private outbox: Outgoing[] = [];
  private listeners = new Set<(s: LinkState) => void>(); private syncing = new Set<string>();

  onState(fn: (s: LinkState) => void) { this.listeners.add(fn); fn(this.state); return () => { this.listeners.delete(fn); }; }
  private set(p: Partial<LinkState>) { this.state = { ...this.state, ...p }; this.listeners.forEach((f) => f(this.state)); }

  /** Keeps the link open while at least one screen needs it. */
  hold() {
    if (this.users++ === 0) this.connect();
    return () => { if (--this.users === 0) this.stop(); };
  }
  private stop() {
    clearTimeout(this.retry); clearInterval(this.pinger);
    const ws = this.ws; this.ws = null; ws?.close();
    this.tries = 0; this.everOnline = false; this.outbox = [];
    this.set({ status: 'offline', node: '', rttMs: null, reconnects: 0, replayed: 0 });
  }
  private connect() {
    this.set({ status: 'connecting' });
    const ws = (this.ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws'));
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: accessToken() }));
    ws.onmessage = (e) => { if (ws === this.ws) this.receive(JSON.parse(String(e.data))); };
    ws.onclose = async (e) => {
      if (ws !== this.ws) return;
      clearInterval(this.pinger); this.set({ status: 'connecting', rttMs: null });
      if (e.code === 4401 && !(await refresh()) && !accessToken()) return this.set({ status: 'offline' });
      // Backoff with jitter: after a crash, thousands of phones must not all return in the same instant.
      const wait = Math.min(10_000, 300 * 2 ** this.tries++) * (0.5 + Math.random() / 2);
      if (ws === this.ws) this.retry = setTimeout(() => this.connect(), wait);
    };
  }
  private send(m: unknown) { if (this.ws?.readyState === 1 && this.state.status === 'online') this.ws.send(JSON.stringify(m)); }

  private receive(m: any) {
    if (m.t === 'ready') {
      this.tries = 0; this.lastPong = Date.now();
      this.set({ status: 'online', node: m.node, reconnects: this.state.reconnects + (this.everOnline ? 1 : 0) }); this.everOnline = true;
      this.watches.forEach((w, ride) => { this.syncing.add(ride); this.send({ t: 'sub', ride, after: w.last }); });
      const ping = () => {
        if (Date.now() - this.lastPong > 9000) return this.ws?.close(); // the link looks open but is dead
        this.send({ t: 'ping', ts: Date.now() });
      };
      clearInterval(this.pinger); this.pinger = setInterval(ping, 3000); ping();
      return;
    }
    if (m.t === 'pong') { this.lastPong = Date.now(); return this.set({ rttMs: Date.now() - m.ts }); }
    const w = this.watches.get(m.ride);
    if (m.t === 'synced') { this.syncing.delete(m.ride); this.outbox.filter((o) => o.ride === m.ride).forEach((o) => this.send({ t: 'chat', ...o })); }
    if (m.t === 'err') w?.onError(m.message);
    if (m.t === 'loc') w?.onFix(m);
    if (m.t === 'evt' && w && m.seq > w.last) {
      if (this.syncing.has(m.ride) && w.last > 0) this.set({ replayed: this.state.replayed + 1 });
      w.last = m.seq;
      if (m.data?.cid) this.outbox = this.outbox.filter((o) => o.cid !== m.data.cid);
      w.onEvent({ seq: m.seq, type: m.type, actor: m.actor, data: m.data, at: m.at });
    }
  }
  watch(ride: string, h: Omit<Watch, 'last'>) {
    this.watches.set(ride, { last: 0, ...h }); this.syncing.add(ride);
    this.send({ t: 'sub', ride, after: 0 });
    return () => { this.watches.delete(ride); this.send({ t: 'unsub', ride }); };
  }
  /** Kept until the server echoes it back, so a message typed in a tunnel still arrives. */
  chat(ride: string, text: string) {
    const o = { ride, text, cid: uuid() };
    this.outbox.push(o); if (!this.syncing.has(ride)) this.send({ t: 'chat', ...o });
    return o.cid;
  }
  position(ride: string, p: { lat: number; lon: number; speed: number; heading: number }) { this.send({ t: 'loc', ride, ...p }); }
}
export const live = new Live();
