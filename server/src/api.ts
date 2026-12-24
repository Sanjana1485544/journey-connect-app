import http from 'node:http';
import { config } from './config.ts';
import { openDb, type Db } from './lib/db.ts';
import { HttpError, Router, sendJson } from './lib/http.ts';
import { bearer, verify } from './lib/jwt.ts';
import { acceptWebSocket } from './lib/ws.ts';
import { BusClient } from './bus.ts';
import { Hub } from './hub.ts';
import { authRoutes } from './auth.ts';
import { rideRoutes } from './rides.ts';
import { migrate } from './schema.ts';

export async function startApi(o: { node: string; port: number; host: string; db: Db; bus: BusClient; secret: string }) {
  await migrate(o.db);
  const hub = new Hub(o.db, o.bus, o.node, o.secret);
  const router = new Router((req) => verify(bearer(req.headers.authorization), o.secret));
  authRoutes(router, o.db, o.secret);
  rideRoutes(router, o.db, o.secret, (id, ev) => hub.publish(id, ev));
  router.on('GET', '/whoami', () => ({ node: o.node }), true);
  router.on('GET', '/healthz', async () => { await o.db.one('SELECT 1 AS ok'); return { ok: true, node: o.node }; }, true);

  let requests = 0;
  const server = http.createServer(async (req, res) => {
    requests++;
    const headers = { 'x-served-by': o.node };
    try { sendJson(res, 200, await router.handle(req), headers); }
    catch (e: any) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.code, message: e.message }, headers);
      console.error(req.headers['x-request-id'], req.method, req.url, e);
      sendJson(res, 500, { error: 'internal', message: 'Something went wrong' }, headers);
    }
  });
  server.keepAliveTimeout = 65_000; // longer than the gateway's, so the gateway never reuses a closing socket
  server.on('upgrade', (req, socket, head) => {
    const ws = req.url === '/ws' ? acceptWebSocket(req, socket, head) : (socket.destroy(), null);
    if (ws) hub.accept(ws);
  });
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(o.port, o.host, ok); });
  const timer = setInterval(() => o.bus.publish('stats', { from: o.node, sockets: hub.clients.size, rooms: hub.rooms.size, sent: hub.sent, dropped: hub.droppedLocations, requests, rssMb: Math.round(process.memoryUsage.rss() / 1e6) }), 1000);
  return { server, hub, close: () => { clearInterval(timer); hub.clients.forEach((c) => c.ws.close(1001, 'shutting down')); server.close(); server.closeAllConnections(); } };
}

if (process.argv[1] === import.meta.filename) {
  const db = openDb(config.databaseUrl);
  const api = await startApi({ node: config.node, port: config.apiPort, host: config.bindHost, db, bus: new BusClient(), secret: config.secret() });
  console.log(`listening on http/${config.apiPort} (${db.kind})`);
  process.on('SIGTERM', () => { api.close(); setTimeout(() => process.exit(0), 500); });
}
