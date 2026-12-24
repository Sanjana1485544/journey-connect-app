// Load test with a server killed halfway.  First run:  RATE_LIMIT=off npm start
// Then:  npm run loadtest -- [seconds] [concurrent clients]
import http from 'node:http';
import { percentile } from '../src/balancer.ts';

const seconds = Number(process.argv[2] ?? 20), clients = Number(process.argv[3] ?? 50), port = Number(process.env.GATEWAY_PORT ?? 8080);
const agent = new http.Agent({ keepAlive: true, maxSockets: clients });
const call = (method: string, path: string, token = '', body?: unknown) => new Promise<{ status: number; node: string; attempts: number; body: any }>((ok) => {
  const data = body ? JSON.stringify(body) : '';
  const r = http.request({ host: '127.0.0.1', port, method, path, agent, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
    let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => ok({ status: res.statusCode!, node: String(res.headers['x-served-by']), attempts: Number(res.headers['x-attempts'] ?? 0), body: s ? JSON.parse(s) : null }));
  });
  r.on('error', () => ok({ status: 0, node: '-', attempts: 0, body: null })); r.end(data);
});
const login = await call('POST', '/api/auth/login', '', { email: 'rider@demo.test', password: 'demo-rider' });
if (login.status !== 200) throw new Error(`login failed (${login.status}); is the server running with LAB on?`);
const token = login.body.access_token;

const ms: number[] = [], status: Record<string, number> = {}, nodes: Record<string, number> = {};
let retried = 0, bySecond: number[] = [];
const t0 = performance.now(), end = t0 + seconds * 1000;
setTimeout(async () => { console.log('killing api-2:', (await call('POST', '/lab/kill', token, { node: 'api-2' })).status); }, seconds * 500);
await Promise.all(Array.from({ length: clients }, async () => {
  while (performance.now() < end) {
    const s = performance.now(), r = await call('GET', '/api/me', token);
    ms.push(performance.now() - s); status[r.status] = (status[r.status] ?? 0) + 1; nodes[r.node] = (nodes[r.node] ?? 0) + 1;
    if (r.attempts > 1) retried++;
    const sec = Math.floor((performance.now() - t0) / 1000); bySecond[sec] = (bySecond[sec] ?? 0) + 1;
  }
}));
console.log(JSON.stringify({ seconds, clients, requests: ms.length, perSecond: Math.round(ms.length / seconds), p50ms: +percentile(ms, 50).toFixed(1), p95ms: +percentile(ms, 95).toFixed(1), p99ms: +percentile(ms, 99).toFixed(1), status, nodes, retriedAndServed: retried, bySecond }, null, 1));
process.exit(0);
