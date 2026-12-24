// Local supervisor: starts every process, restarts any that die, and carries out the lab's "kill".
import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './lib/db.ts';
import { migrate } from './schema.ts';
import { seed } from './seed.ts';

process.chdir(path.resolve(import.meta.dirname, '..'));
process.env.LAB ??= '1';
if (!process.env.JWT_SECRET) { // made once per machine and never committed
  fs.mkdirSync('data', { recursive: true });
  if (!fs.existsSync('data/secret')) fs.writeFileSync('data/secret', crypto.randomBytes(48).toString('base64url'), { mode: 0o600 });
  process.env.JWT_SECRET = fs.readFileSync('data/secret', 'utf8');
}
const { config } = await import('./config.ts');
const db = openDb(config.databaseUrl);
await migrate(db); if (config.lab) await seed(db);
db.close();

let stopping = false;
const children = new Map<string, ChildProcess>(), held = new Set<string>();
function start(name: string, file: string, env: Record<string, string> = {}) {
  const c = fork(path.join(import.meta.dirname, file), { env: { ...process.env, ...env }, silent: true, execArgv: ['--disable-warning=ExperimentalWarning'] });
  children.set(name, c);
  for (const s of [c.stdout!, c.stderr!]) s.on('data', (d) => String(d).trimEnd().split('\n').forEach((l) => console.log(`${name.padEnd(9)} | ${l}`)));
  c.on('message', (m: any) => { if (m.kill && children.has(m.kill)) { held.add(m.kill); children.get(m.kill)!.kill('SIGKILL'); } });
  c.on('exit', (code, signal) => {
    if (stopping) return;
    const wait = held.delete(name) ? 8000 : 1000; // a lab kill stays down long enough to watch failover
    console.log(`${name.padEnd(9)} | exited (${signal ?? code}), restarting in ${wait / 1000}s`);
    setTimeout(() => { if (!stopping) start(name, file, env); }, wait);
  });
}
start('bus', 'bus.ts');
start('telemetry', 'telemetry.ts');
for (const u of config.upstreams) start(u.name, 'api.ts', { NODE_NAME: u.name, API_PORT: String(u.port) });
start('gateway', 'gateway.ts');
if (config.lab) { start('netem', 'netem.ts'); setTimeout(() => { if (!stopping) start('sim', 'sim.ts'); }, 2500); }
const stop = () => { stopping = true; children.forEach((c) => c.kill()); setTimeout(() => process.exit(0), 800); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
console.log(`\nJourney Connect: http://localhost:${config.gatewayPort}\n`);
