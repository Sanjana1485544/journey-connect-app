// The only process the outside world talks to: TLS, rate limits, load balancing,
// retries, WebSocket tunnelling, metrics, and the web app itself.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { config } from './config.ts';
import { Balancer, RateLimiter, percentile, type Backend } from './balancer.ts';
import { HttpError, readBody, sendJson } from './lib/http.ts';
import { bearer, verify } from './lib/jwt.ts';
import { BusClient } from './bus.ts';

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length', 'expect']);
const TIMEOUT_MS = 5000, MAX_TRIES = 3;
const WEB_ROOT = path.resolve(import.meta.dirname, '../public');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };

export function startGateway(o: { upstreams: typeof config.upstreams; port: number; host?: string; secret: string; bus?: BusClient; rateLimit?: boolean; lab?: boolean; trustProxy?: boolean; probeTimeoutMs?: number; tls?: { cert: Buffer; key: Buffer } }) {
  const lb = new Balancer(o.upstreams);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 200, timeout: 30_000 }); // reuse connections instead of a TCP handshake per request
  const apiLimit = new RateLimiter(100, 30), authLimit = new RateLimiter(20, 0.5);
  const counts = { requests: 0, retries: 0, rateLimited: 0, failed: 0, byStatus: {} as Record<string, number> };
  const peers: Record<string, any> = {}; // latest stats each process published
  const log: { at: number; text: string }[] = [];
  const note = (text: string) => { log.unshift({ at: Date.now(), text }); log.length = Math.min(log.length, 40); };
  o.bus?.subscribe('stats', (s) => { peers[s.from] = { ...s, seen: Date.now() }; if (s.note) note(s.note); });

  const who = (req: http.IncomingMessage) => verify(bearer(req.headers.authorization), o.secret);

  const clientIp = (req: http.IncomingMessage) =>
    (o.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

  // ---- active health checks ----
  const probe = (b: Backend) => new Promise<boolean>((done) => {
    const r = http.get({ host: b.up.host, port: b.up.port, path: '/healthz', timeout: o.probeTimeoutMs ?? 800, agent: false }, (res) => { res.resume(); done(res.statusCode === 200); });
    r.on('timeout', () => r.destroy()); r.on('error', () => done(false));
  });
  const probeAll = () => Promise.all(lb.backends.map(async (b) => { if (b.probe(await probe(b))) note(`${b.up.name} is ${b.healthy ? 'healthy, back in rotation' : 'down, removed from rotation'}`); }));
  const timers = [setInterval(probeAll, 1000), setInterval(() => { apiLimit.sweep(); authLimit.sweep(); }, 30_000)];
  const ready = probeAll().then(probeAll).then(() => {});

  // ---- HTTP proxy ----
  function attempt(b: Backend, req: http.IncomingMessage, url: string, body: Buffer, headers: http.OutgoingHttpHeaders): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
      const up = http.request({ host: b.up.host, port: b.up.port, method: req.method, path: url, headers, agent }, (res) => { clearTimeout(t); resolve(res); });
      const t = setTimeout(() => up.destroy(Object.assign(new Error('upstream timeout'), { code: 'TIMEOUT' })), TIMEOUT_MS);
      up.on('error', (e) => { clearTimeout(t); reject(e); });
      up.end(body);
    });
  }
  async function proxy(req: http.IncomingMessage, res: http.ServerResponse, url: string) {
    const user = who(req), ip = clientIp(req);
    if (o.rateLimit !== false) {
      const wait = url.startsWith('/auth/') ? authLimit.take(ip) : apiLimit.take(user?.sub ?? ip);
      if (wait) { counts.rateLimited++; return finish(res, 429, { error: 'rate_limited', message: `Too many requests. Try again in ${wait}s` }, { 'retry-after': String(wait) }); }
    }
    const body = await readBody(req); // small and capped, so it can be resent on a retry
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
    headers['x-request-id'] = crypto.randomUUID(); headers['x-forwarded-for'] = ip; headers['content-length'] = body.length;

    // Repeating a request is only safe if doing it twice equals doing it once.
    const repeatable = req.method === 'GET' || !!req.headers['idempotency-key'];
    const tried = new Set<Backend>();
    let lastTimeout = false;
    while (tried.size < MAX_TRIES) {
      const b = lb.pick(tried);
      if (!b) break;
      if (tried.size) counts.retries++;
      tried.add(b); b.inflight++; b.requests++; b.breaker.begin();
      const t0 = performance.now();
      let released = false;
      const release = () => { if (!released) { released = true; b.inflight--; } };
      try {
        const up = await attempt(b, req, url, body, headers);
        b.observe(performance.now() - t0);
        up.statusCode! >= 500 ? (b.errors++, b.breaker.failure()) : b.breaker.success();
        const out: http.OutgoingHttpHeaders = { 'x-request-id': headers['x-request-id'] as string, 'x-attempts': String(tried.size), ...CORS };
        for (const [k, v] of Object.entries(up.headers)) if (!HOP.has(k) || k === 'content-length') out[k] = v;
        count(up.statusCode!);
        res.writeHead(up.statusCode!, out);
        up.pipe(res);
        up.on('error', () => res.destroy()); up.on('close', release); res.on('close', () => { up.destroy(); release(); });
        return;
      } catch (e: any) {
        release(); b.errors++; b.breaker.failure();
        lastTimeout = e.code === 'TIMEOUT';
        // ECONNREFUSED means the request never arrived, so even an unsafe one can go elsewhere.
        if (!repeatable && e.code !== 'ECONNREFUSED') break;
      }
    }
    counts.failed++;
    finish(res, lastTimeout ? 504 : tried.size ? 502 : 503, { error: 'unavailable', message: 'The service is not responding. Please try again' });
  }
  const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-served-by,x-attempts,x-request-id,retry-after' }; // tokens are headers, not cookies, so * grants nothing by itself
  const count = (s: number) => { counts.requests++; counts.byStatus[s] = (counts.byStatus[s] ?? 0) + 1; };
  const finish = (res: http.ServerResponse, status: number, body: unknown, h: Record<string, string> = {}) => { count(status); sendJson(res, status, body, { ...CORS, ...h }); };

  // ---- web app ----
  function serveFile(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    let file = path.join(WEB_ROOT, path.normalize(decodeURIComponent(pathname)));
    if (!file.startsWith(WEB_ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_ROOT, 'index.html');
    if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'not_found', message: 'Web app not built' });
    const hashed = file.includes(`${path.sep}_expo${path.sep}`);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    fs.createReadStream(file).pipe(res);
  }

  // ---- Network Lab ----
  const labState = () => ({
    strategy: lb.strategy, ...counts, buckets: apiLimit.size,
    nodes: lb.backends.map((b) => ({ name: b.up.name, healthy: b.healthy, breaker: b.breaker.state, inflight: b.inflight, tunnels: b.sockets, requests: b.requests, errors: b.errors,
      p50: percentile(b.latencies, 50), p95: percentile(b.latencies, 95), live: fresh(b.up.name) })),
    bus: o.bus?.connected ?? false, telemetry: fresh('telemetry'), netem: fresh('netem'), sim: peers.sim ?? null, log,
  });
  const fresh = (k: string) => (peers[k] && Date.now() - peers[k].seen < 4000 ? peers[k] : null);
  async function lab(req: http.IncomingMessage, res: http.ServerResponse, action: string) {
    if (!o.lab) throw new HttpError(404, 'not_found', 'The lab is switched off');
    if (!who(req)) throw new HttpError(401, 'unauthorized', 'Please sign in');
    if (action === 'state' && req.method === 'GET') return finish(res, 200, labState());
    if (req.method !== 'POST') throw new HttpError(405, 'method', 'Use POST');
    let b: any; try { b = JSON.parse((await readBody(req)).toString() || '{}'); } catch { throw new HttpError(400, 'bad_json', 'Invalid JSON'); }
    if (action === 'strategy' && ['round-robin', 'least-connections'].includes(b.strategy)) { lb.strategy = b.strategy; note(`Strategy set to ${b.strategy}`); }
    else if (action === 'kill' && lb.backends.some((x) => x.up.name === b.node)) { note(`Killing ${b.node}`); process.send?.({ kill: b.node }); }
    else if (action === 'netem') {
      const c = (v: any, max: number) => Math.min(max, Math.max(0, Number(v) || 0));
      const rules = { lossPct: c(b.lossPct, 90), delayMs: c(b.delayMs, 2000), jitterMs: c(b.jitterMs, 2000) };
      o.bus?.publish('netem', rules); note(`UDP network: ${rules.lossPct}% loss, ${rules.delayMs} ms delay, ${rules.jitterMs} ms jitter`);
    } else if (action === 'race') { o.bus?.publish('sim', { cmd: 'race' }); note('Race started: 40 riders, 4 seats'); }
    else throw new HttpError(400, 'bad_request', 'Unknown lab action');
    finish(res, 200, { ok: true });
  }

  function metrics() {
    const l = ['# TYPE jc_requests_total counter'];
    for (const [s, n] of Object.entries(counts.byStatus)) l.push(`jc_requests_total{status="${s}"} ${n}`);
    l.push('# TYPE jc_retries_total counter', `jc_retries_total ${counts.retries}`, '# TYPE jc_rate_limited_total counter', `jc_rate_limited_total ${counts.rateLimited}`, '# TYPE jc_upstream_up gauge');
    for (const b of lb.backends) l.push(`jc_upstream_up{node="${b.up.name}"} ${b.healthy ? 1 : 0}`);
    l.push('# TYPE jc_upstream_requests_total counter');
    for (const b of lb.backends) l.push(`jc_upstream_requests_total{node="${b.up.name}"} ${b.requests}`);
    l.push('# TYPE jc_upstream_p95_ms gauge');
    for (const b of lb.backends) l.push(`jc_upstream_p95_ms{node="${b.up.name}"} ${percentile(b.latencies, 95).toFixed(2)}`);
    return l.join('\n') + '\n';
  }

  const onRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    try {
      const pathname = req.url!.split('?')[0];
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...CORS, 'access-control-allow-methods': 'GET,POST', 'access-control-allow-headers': 'authorization,content-type,idempotency-key', 'access-control-max-age': '600' }); return res.end(); }
      if (pathname.startsWith('/api/')) return await proxy(req, res, req.url!.slice(4));
      if (pathname.startsWith('/lab/')) return await lab(req, res, pathname.slice(5));
      if (pathname === '/metrics') { res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }); return res.end(metrics()); }
      serveFile(req, res, pathname);
    } catch (e: any) {
      if (res.headersSent) return res.destroy();
      if (!(e instanceof HttpError) && !(e instanceof URIError)) console.error(e);
      finish(res, e.status ?? (e instanceof URIError ? 400 : 500), { error: e.code ?? 'internal', message: e.status ? e.message : 'Something went wrong' });
    }
  };

  // ---- WebSocket tunnel: after the upgrade the gateway just copies bytes both ways ----
  const onUpgrade = (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
    client.on('error', () => {});
    if (req.url !== '/ws') return void client.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    const tried = new Set<Backend>();
    const next = () => {
      const b = lb.pick(tried, 'sockets');
      if (!b) return void client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      tried.add(b); b.breaker.begin(); b.sockets++;
      const up = net.connect(b.up.port, b.up.host);
      let open = false;
      up.setNoDelay(true); (client as net.Socket).setNoDelay?.(true);
      up.on('connect', () => {
        open = true; b.breaker.success();
        const h = ['host: api', 'connection: Upgrade', 'upgrade: websocket', `x-forwarded-for: ${clientIp(req).replace(/[^0-9a-fA-F:.]/g, '')}`];
        for (const k of ['sec-websocket-key', 'sec-websocket-version']) if (req.headers[k]) h.push(`${k}: ${req.headers[k]}`);
        up.write(`GET /ws HTTP/1.1\r\n${h.join('\r\n')}\r\n\r\n`); if (head.length) up.write(head);
        client.pipe(up); up.pipe(client);
      });
      up.on('error', () => { if (!open) b.breaker.failure(); });
      up.on('close', () => { b.sockets--; open || client.destroyed ? client.destroy() : next(); });
      client.on('close', () => up.destroy());
    };
    next();
  };

  const server = o.tls ? https.createServer(o.tls, onRequest) : http.createServer(onRequest);
  server.headersTimeout = 10_000; server.requestTimeout = 15_000; // slow-client (Slowloris) protection
  server.on('upgrade', onUpgrade);
  const listening = new Promise<void>((ok, no) => { server.once('error', no); server.listen(o.port, o.host ?? '0.0.0.0', ok); });
  return { server, lb, counts, ready: Promise.all([ready, listening]), close: () => { timers.forEach(clearInterval); agent.destroy(); server.close(); server.closeAllConnections(); } };
}

if (process.argv[1] === import.meta.filename) {
  const tls = config.tlsCert && config.tlsKey ? { cert: fs.readFileSync(config.tlsCert), key: fs.readFileSync(config.tlsKey) } : undefined;
  const g = startGateway({ upstreams: config.upstreams, port: config.gatewayPort, secret: config.secret(), bus: new BusClient(), rateLimit: config.rateLimit, lab: config.lab, trustProxy: config.trustProxy, probeTimeoutMs: config.probeTimeoutMs, tls });
  await g.ready;
  console.log(`listening on ${tls ? 'https' : 'http'}/${config.gatewayPort}`);
}
