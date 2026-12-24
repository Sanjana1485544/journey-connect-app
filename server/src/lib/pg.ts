// A small PostgreSQL client that speaks the v3 wire protocol over TCP.
// Written by hand to keep the server dependency-free and to show the protocol;
// in a production codebase you would use the `pg` package.
import net from 'node:net';
import crypto from 'node:crypto';

export class PgError extends Error {
  code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}
export type PgResult = { rows: Record<string, any>[]; changes: number };

const cstr = (s: string) => Buffer.from(s + '\0');
const i16 = (n: number) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const i32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
/** Message = 1 byte type + 4 byte length (which counts itself) + body. */
const msg = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), i32(body.length + 4), body]);
};
const NUMERIC_OIDS = new Set([20, 21, 23, 700, 701, 1700]);
const parseValue = (raw: string, oid: number) =>
  NUMERIC_OIDS.has(oid) ? Number(raw) : oid === 16 ? raw === 't' : raw;

type Pending = {
  resolve: (r: PgResult) => void; reject: (e: Error) => void;
  rows: Record<string, any>[]; fields: { name: string; oid: number }[]; changes: number; error?: Error;
};

export class PgConnection {
  broken = false;
  private sock!: net.Socket;
  private buf: Buffer = Buffer.alloc(0);
  private pending: Pending | null = null;
  private onStartup: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private url: URL;
  private scram: { nonce: string; first: string; serverSig?: Buffer } | null = null;
  private constructor(url: URL) { this.url = url; }

  static connect(url: URL): Promise<PgConnection> {
    const c = new PgConnection(url);
    return new Promise((resolve, reject) => {
      c.onStartup = { resolve: () => resolve(c), reject };
      c.sock = net.connect({ host: url.hostname, port: Number(url.port || 5432) });
      c.sock.setNoDelay(true);
      c.sock.on('connect', () => {
        const params = ['user', decodeURIComponent(url.username), 'database', url.pathname.slice(1)];
        const body = Buffer.concat([i32(196608), ...params.map(cstr), Buffer.from([0])]);
        c.sock.write(Buffer.concat([i32(body.length + 4), body]));
      });
      c.sock.on('data', (d) => { try { c.feed(d); } catch (e) { c.fail(e as Error); } });
      c.sock.on('error', (e) => c.fail(e));
      c.sock.on('close', () => c.fail(new PgError('connection closed', '08006')));
    });
  }

  private fail(e: Error) {
    this.broken = true;
    this.onStartup?.reject(e); this.onStartup = null;
    this.pending?.reject(e); this.pending = null;
    this.sock.destroy();
  }
  close() { this.broken = true; this.sock.end(msg('X')); }

  /** TCP is a byte stream, so a chunk may hold half a message or several. */
  private feed(chunk: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    while (this.buf.length - off >= 5) {
      const len = this.buf.readInt32BE(off + 1);
      if (this.buf.length - off < len + 1) break;
      this.handle(String.fromCharCode(this.buf[off]), this.buf.subarray(off + 5, off + 1 + len));
      off += len + 1;
    }
    this.buf = this.buf.subarray(off);
  }

  private handle(type: string, b: Buffer) {
    const p = this.pending;
    switch (type) {
      case 'R': return this.authenticate(b);
      case 'T': {
        let o = 2; const fields = [];
        for (let i = 0; i < b.readInt16BE(0); i++) {
          const end = b.indexOf(0, o);
          fields.push({ name: b.toString('utf8', o, end), oid: b.readInt32BE(end + 7) });
          o = end + 19;
        }
        if (p) p.fields = fields;
        return;
      }
      case 'D': {
        if (!p) return;
        let o = 2; const row: Record<string, any> = {};
        for (const f of p.fields) {
          const len = b.readInt32BE(o); o += 4;
          row[f.name] = len < 0 ? null : parseValue(b.toString('utf8', o, o + len), f.oid);
          if (len > 0) o += len;
        }
        p.rows.push(row); return;
      }
      case 'C':
        if (p) p.changes = Number(b.toString('utf8', 0, b.length - 1).split(' ').pop()) || 0;
        return;
      case 'E': {
        const f: Record<string, string> = {};
        for (const part of b.toString('utf8').split('\0')) if (part) f[part[0]] = part.slice(1);
        const err = new PgError(f.M, f.C);
        if (this.onStartup) return this.fail(err);
        if (p) p.error = err;
        return;
      }
      case 'Z': // ReadyForQuery ends every request
        if (this.onStartup) { this.onStartup.resolve(); this.onStartup = null; return; }
        this.pending = null;
        if (p) p.error ? p.reject(p.error) : p.resolve({ rows: p.rows, changes: p.changes });
    }
  }

  private authenticate(b: Buffer) {
    const kind = b.readInt32BE(0);
    const user = decodeURIComponent(this.url.username), pass = decodeURIComponent(this.url.password);
    if (kind === 0) return;
    if (kind === 3) { this.sock.write(msg('p', cstr(pass))); return; }
    if (kind === 5) {
      const md5 = (...x: (string | Buffer)[]) => { const h = crypto.createHash('md5'); x.forEach((v) => h.update(v)); return h.digest('hex'); };
      this.sock.write(msg('p', cstr('md5' + md5(md5(pass, user), b.subarray(4, 8))))); return;
    }
    if (kind === 10) { // SCRAM-SHA-256: proves we know the password without sending it
      const nonce = crypto.randomBytes(18).toString('base64');
      this.scram = { nonce, first: `n=,r=${nonce}` };
      const first = Buffer.from('n,,' + this.scram.first);
      this.sock.write(msg('p', cstr('SCRAM-SHA-256'), i32(first.length), first)); return;
    }
    const s = this.scram!;
    if (kind === 11) {
      const serverFirst = b.toString('utf8', 4);
      const a = Object.fromEntries(serverFirst.split(',').map((x) => [x[0], x.slice(2)]));
      if (!a.r.startsWith(s.nonce)) throw new PgError('SCRAM nonce mismatch', '28000');
      const hmac = (k: Buffer, d: string) => crypto.createHmac('sha256', k).update(d).digest();
      const salted = crypto.pbkdf2Sync(pass, Buffer.from(a.s, 'base64'), Number(a.i), 32, 'sha256');
      const clientKey = hmac(salted, 'Client Key');
      const stored = crypto.createHash('sha256').update(clientKey).digest();
      const noProof = `c=biws,r=${a.r}`;
      const authMsg = `${s.first},${serverFirst},${noProof}`;
      const sig = hmac(stored, authMsg);
      const proof = Buffer.from(clientKey.map((v, i) => v ^ sig[i])).toString('base64');
      s.serverSig = hmac(hmac(salted, 'Server Key'), authMsg);
      this.sock.write(msg('p', Buffer.from(`${noProof},p=${proof}`))); return;
    }
    if (kind === 12) {
      if (b.toString('utf8', 4).slice(2) !== s.serverSig!.toString('base64')) throw new PgError('server failed SCRAM check', '28000');
      return;
    }
    throw new PgError(`unsupported auth method ${kind}`, '28000');
  }

  /** Extended query protocol: values travel separately from SQL, so injection is impossible. */
  query(sql: string, params: unknown[] = []): Promise<PgResult> {
    if (this.broken) return Promise.reject(new PgError('connection is closed', '08006'));
    if (this.pending) return Promise.reject(new Error('connection busy'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject, rows: [], fields: [], changes: 0 };
      const values = params.flatMap((v) => {
        if (v === null || v === undefined) return [i32(-1)];
        const t = Buffer.from(String(v)); return [i32(t.length), t];
      });
      this.sock.write(Buffer.concat([
        msg('P', cstr(''), cstr(sql), i16(0)),
        msg('B', cstr(''), cstr(''), i16(0), i16(params.length), ...values, i16(0)),
        msg('D', Buffer.from('P'), cstr('')),
        msg('E', cstr(''), i32(0)),
        msg('S'),
      ]));
    });
  }
}

export class PgPool {
  private url: URL; private max: number;
  private idle: PgConnection[] = []; private size = 0;
  private waiters: { resolve: (c: PgConnection) => void; reject: (e: Error) => void }[] = [];
  constructor(url: string, max = 10) { this.url = new URL(url); this.max = max; }

  async acquire(): Promise<PgConnection> {
    for (let c; (c = this.idle.pop());) { if (!c.broken) return c; this.size--; }
    if (this.size < this.max) {
      this.size++;
      try { return await PgConnection.connect(this.url); } catch (e) { this.size--; throw e; }
    }
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }
  release(c: PgConnection) {
    const w = this.waiters.shift();
    if (!c.broken) { w ? w.resolve(c) : this.idle.push(c); return; }
    this.size--;
    if (w) this.acquire().then(w.resolve, w.reject);
  }
  close() { this.idle.forEach((c) => c.close()); this.idle = []; }
}
