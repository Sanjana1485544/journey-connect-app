// Pub/sub over a small custom TCP protocol. A rider on api-1 and a driver on api-3
// share a ride, so whatever one node learns has to reach the others.
//
// Frame:  [4-byte big-endian length][UTF-8 JSON]
// Client: {op:'sub'|'unsub', topic} | {op:'pub', topic, data}
// Broker: {topic, data}
import net from 'node:net';
import { config } from './config.ts';

const MAX_FRAME = 1024 * 1024;
export function encode(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj));
  const out = Buffer.allocUnsafe(4 + body.length);
  out.writeUInt32BE(body.length); body.copy(out, 4);
  return out;
}
/** Rebuilds messages from the byte stream, however TCP happened to split it. */
export function decoder(onMessage: (m: any) => void) {
  let buf: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0);
      if (len > MAX_FRAME) throw new Error('frame too large');
      if (buf.length < 4 + len) return;
      const m = JSON.parse(buf.toString('utf8', 4, 4 + len));
      buf = buf.subarray(4 + len);
      onMessage(m);
    }
  };
}

export function startBroker(port = config.busPort, host = config.bindHost): Promise<net.Server> {
  const topics = new Map<string, Set<net.Socket>>();
  const server = net.createServer((sock) => {
    const mine = new Set<string>();
    sock.setNoDelay(true); sock.setKeepAlive(true, 10_000);
    const drop = (t: string) => { mine.delete(t); const s = topics.get(t); s?.delete(sock); if (s && !s.size) topics.delete(t); };
    const feed = decoder((m) => {
      if (m.op === 'sub') { mine.add(m.topic); (topics.get(m.topic) ?? topics.set(m.topic, new Set()).get(m.topic)!).add(sock); }
      else if (m.op === 'unsub') drop(m.topic);
      else if (m.op === 'pub') {
        const frame = encode({ topic: m.topic, data: m.data });
        for (const s of topics.get(m.topic) ?? []) {
          // A subscriber that stops reading must not eat the broker's memory.
          if (s.writableLength > 8 * MAX_FRAME) s.destroy(); else s.write(frame);
        }
      }
    });
    sock.on('data', (d) => { try { feed(d); } catch { sock.destroy(); } });
    sock.on('error', () => {});
    sock.on('close', () => [...mine].forEach(drop));
  });
  return new Promise((ok, no) => { server.once('error', no); server.listen(port, host, () => ok(server)); });
}

export class BusClient {
  connected = false;
  private sock?: net.Socket; private handlers = new Map<string, Set<(d: any) => void>>();
  private tries = 0; private closed = false; private host: string; private port: number;
  /** Runs after a dropped link comes back; messages may have been missed. */
  onReconnect: () => void = () => {};
  constructor(host = config.busHost, port = config.busPort) { this.host = host; this.port = port; this.connect(); }

  private connect() {
    const sock = (this.sock = net.connect(this.port, this.host));
    let opened = false;
    sock.setNoDelay(true); sock.setKeepAlive(true, 10_000);
    const feed = decoder((m) => this.handlers.get(m.topic)?.forEach((h) => h(m.data)));
    sock.on('connect', () => {
      opened = this.connected = true;
      const again = this.tries > 0; this.tries = 0;
      for (const topic of this.handlers.keys()) sock.write(encode({ op: 'sub', topic }));
      if (again) this.onReconnect();
    });
    sock.on('data', (d) => { try { feed(d); } catch { sock.destroy(); } });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.connected = false;
      if (this.closed) return;
      if (opened) this.tries = 0;
      // Exponential backoff with jitter, so clients do not all come back at the same instant.
      const wait = Math.min(3000, 100 * 2 ** this.tries++) * (0.5 + Math.random() / 2);
      setTimeout(() => this.connect(), wait).unref();
    });
  }
  subscribe(topic: string, fn: (d: any) => void): () => void {
    let set = this.handlers.get(topic);
    if (!set) { this.handlers.set(topic, (set = new Set())); if (this.connected) this.sock!.write(encode({ op: 'sub', topic })); }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (!set.size && this.handlers.get(topic) === set) { this.handlers.delete(topic); if (this.connected) this.sock!.write(encode({ op: 'unsub', topic })); }
    };
  }
  /** Best effort. Anything that must not be lost is in the database first. */
  publish(topic: string, data: unknown) { if (this.connected) this.sock!.write(encode({ op: 'pub', topic, data })); }
  close() { this.closed = true; this.sock?.destroy(); }
}
if (process.argv[1] === import.meta.filename) { await startBroker(); console.log(`listening on tcp/${config.busPort}`); }
