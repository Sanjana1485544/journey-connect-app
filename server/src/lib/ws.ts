// WebSocket server side of RFC 6455: handshake, frame parsing, control frames, limits.
import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import type net from 'node:net';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 64 * 1024;
const OP = { cont: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 };

export function encodeFrame(op: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | op; // FIN + opcode. Servers never mask.
  if (n < 126) head[1] = n;
  else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

/** Emits 'message' (string) and 'close' (code). */
export class WsConnection extends EventEmitter {
  private sock: net.Socket; private buf: Buffer = Buffer.alloc(0);
  private parts: Buffer[] = []; private partsSize = 0; private fragmented = false;
  private alive = true; private done = false; private closeCode = 1006;
  private heartbeat: NodeJS.Timeout;

  constructor(sock: net.Socket, head: Buffer) {
    super();
    this.sock = sock;
    sock.setNoDelay(true); sock.setTimeout(0);
    sock.on('data', (d) => this.feed(d));
    sock.on('error', () => {});
    sock.on('close', () => { this.done = true; clearInterval(this.heartbeat); this.emit('close', this.closeCode); });
    // A dead phone does not send a TCP FIN. If a ping gets no pong by the next tick, drop it.
    this.heartbeat = setInterval(() => {
      if (!this.alive) return void this.sock.destroy();
      this.alive = false; this.write(OP.ping, Buffer.alloc(0));
    }, 15_000);
    if (head.length) this.feed(head);
  }
  get bufferedBytes() { return this.sock.writableLength; }
  send(obj: unknown) { this.write(OP.text, Buffer.from(JSON.stringify(obj))); }
  close(code = 1000, reason = '') {
    if (this.done) return;
    this.closeCode = code;
    const b = Buffer.alloc(2 + Buffer.byteLength(reason)); b.writeUInt16BE(code); b.write(reason, 2);
    this.write(OP.close, b); this.done = true; this.sock.end();
    setTimeout(() => this.sock.destroy(), 1000).unref();
  }
  private write(op: number, p: Buffer) { if (!this.done && this.sock.writable) this.sock.write(encodeFrame(op, p)); }

  private feed(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (!this.done) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, o = 2;
      if (b[0] & 0x70 || !masked) return this.close(1002, 'protocol error'); // clients must mask
      if (op >= 8 && (len > 125 || !fin)) return this.close(1002, 'bad control frame');
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); o = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); o = 10; }
      if (len + this.partsSize > MAX_MESSAGE) return this.close(1009, 'message too big');
      if (b.length < o + 4 + len) return;
      const mask = b.subarray(o, o + 4), payload = Buffer.from(b.subarray(o + 4, o + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(o + 4 + len);
      this.alive = true;
      if (op === OP.ping) this.write(OP.pong, payload);
      else if (op === OP.pong) { /* alive flag already set */ }
      else if (op === OP.close) { this.close(payload.length >= 2 ? payload.readUInt16BE(0) : 1000); return; }
      else if (op === OP.binary) return this.close(1003, 'text only');
      else if ((op === OP.text) === this.fragmented || op > 2) return this.close(1002, 'bad fragment');
      else {
        this.parts.push(payload); this.partsSize += len; this.fragmented = !fin;
        if (fin) { const text = Buffer.concat(this.parts).toString('utf8'); this.parts = []; this.partsSize = 0; this.emit('message', text); }
      }
    }
  }
}

export function acceptWebSocket(req: http.IncomingMessage, socket: Duplex, head: Buffer): WsConnection | null {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WsConnection(socket as net.Socket, head);
}
