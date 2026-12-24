// Every process reads its settings from the environment, so the same code runs
// under the local supervisor (cluster.ts), Docker Compose, or plain `node`.
const num = (name: string, fallback: number) => {
  const v = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
};

export const config = {
  node: process.env.NODE_NAME ?? 'api-1',
  lab: process.env.LAB === '1',
  databaseUrl: process.env.DATABASE_URL ?? 'sqlite:data/journey.db',
  secret: () => {
    const s = process.env.JWT_SECRET;
    if (!s || s.length < 32) throw new Error('JWT_SECRET must be set (32+ characters)');
    return s;
  },
  gatewayPort: num('GATEWAY_PORT', Number(process.env.PORT) || 8080), // hosts such as Render choose PORT
  // Behind a host's own proxy every visitor shares one socket address, so read the forwarded one.
  // Leave this off when the gateway faces the internet directly: clients can forge the header.
  trustProxy: process.env.TRUST_PROXY === '1',
  probeTimeoutMs: num('PROBE_TIMEOUT_MS', 800),
  apiPort: num('API_PORT', 8101),
  upstreams: (process.env.UPSTREAMS ?? 'api-1=127.0.0.1:8101,api-2=127.0.0.1:8102,api-3=127.0.0.1:8103')
    .split(',').map((s) => {
      const [name, addr] = s.split('=');
      const [host, port] = addr.split(':');
      return { name, host, port: Number(port) };
    }),
  // API nodes stay on loopback unless told otherwise: only the gateway faces the network.
  bindHost: process.env.BIND_HOST ?? '127.0.0.1',
  busHost: process.env.BUS_HOST ?? '127.0.0.1',
  busPort: num('BUS_PORT', 8200),
  telemetryPort: num('TELEMETRY_PORT', 8301),
  netemPort: num('NETEM_PORT', 8300),
  rateLimit: process.env.RATE_LIMIT !== 'off',
  tlsCert: process.env.TLS_CERT,
  tlsKey: process.env.TLS_KEY,
};
