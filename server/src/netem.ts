// A deliberately bad network. Simulated phones send UDP here, and it loses, delays and
// reorders packets on demand before passing them on. (`tc netem` does this in the Linux
// kernel; this version runs on any laptop without root.)
import dgram from 'node:dgram';
import { config } from './config.ts';
import { BusClient } from './bus.ts';

export type Impairment = { lossPct: number; delayMs: number; jitterMs: number };
export function startNetem(target: number, port: number, host = config.bindHost) {
  const rules: Impairment = { lossPct: 0, delayMs: 0, jitterMs: 0 };
  const sock = dgram.createSocket('udp4');
  sock.on('message', (b) => {
    if (Math.random() * 100 < rules.lossPct) return;
    const delay = rules.delayMs + Math.random() * rules.jitterMs; // unequal delays also cause reordering
    if (delay < 1) sock.send(b, target, '127.0.0.1'); else setTimeout(() => sock.send(b, target, '127.0.0.1'), delay);
  });
  sock.on('error', (e) => console.error('udp', e.message));
  sock.bind(port, host);
  return { rules, sock };
}
if (process.argv[1] === import.meta.filename) {
  const { rules } = startNetem(config.telemetryPort, config.netemPort);
  const bus = new BusClient();
  bus.subscribe('netem', (r) => Object.assign(rules, r));
  setInterval(() => bus.publish('stats', { from: 'netem', ...rules }), 1000);
  console.log(`listening on udp/${config.netemPort}`);
}
