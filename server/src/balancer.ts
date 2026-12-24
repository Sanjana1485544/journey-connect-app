export type Strategy = 'round-robin' | 'least-connections';
export type Upstream = { name: string; host: string; port: number };

/** Stops sending traffic to a server that keeps failing, then tests it with one request. */
export class Breaker {
  state: 'closed' | 'open' | 'half-open' = 'closed';
  private failures = 0; private openedAt = 0; private threshold: number; private cooldownMs: number;
  constructor(threshold = 3, cooldownMs = 3000) { this.threshold = threshold; this.cooldownMs = cooldownMs; }
  ready(now = Date.now()) { return this.state === 'closed' || (this.state === 'open' && now - this.openedAt >= this.cooldownMs); }
  /** Call when a request is really being sent. */
  begin() { if (this.state === 'open') this.state = 'half-open'; }
  success() { this.state = 'closed'; this.failures = 0; }
  failure(now = Date.now()) {
    if (this.state === 'half-open' || ++this.failures >= this.threshold) { this.state = 'open'; this.openedAt = now; this.failures = 0; }
  }
}

export class Backend {
  up: Upstream; breaker = new Breaker();
  healthy = false; inflight = 0; sockets = 0; requests = 0; errors = 0;
  latencies: number[] = [];
  private streak = 0;
  constructor(up: Upstream) { this.up = up; }
  /** Two results in a row are needed to change state, so one blip does not flap the pool. */
  probe(ok: boolean): boolean {
    this.streak = ok === this.healthy ? 0 : this.streak + 1;
    if (this.streak < 2) return false;
    this.healthy = ok; this.streak = 0;
    if (ok) this.breaker.success();
    return true;
  }
  observe(ms: number) { this.latencies.push(ms); if (this.latencies.length > 500) this.latencies.shift(); }
}

export class Balancer {
  backends: Backend[]; strategy: Strategy = 'least-connections';
  private turn = 0;
  constructor(ups: Upstream[]) { this.backends = ups.map((u) => new Backend(u)); }
  /** Requests are balanced by requests in flight, tunnels by open tunnels: an idle WebSocket costs almost nothing. */
  pick(skip: Set<Backend> = new Set(), load: 'inflight' | 'sockets' = 'inflight'): Backend | null {
    const ok = this.backends.filter((b) => b.healthy && b.breaker.ready() && !skip.has(b));
    if (!ok.length) return null;
    const first = this.turn++ % ok.length;
    const order = [...ok.slice(first), ...ok.slice(0, first)]; // rotating the start also breaks ties fairly
    return this.strategy === 'round-robin' ? order[0] : order.reduce((m, b) => (b[load] < m[load] ? b : m));
  }
}

/** Token bucket: allows a short burst, then a steady rate. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private burst: number; private perSec: number;
  constructor(burst: number, perSec: number) { this.burst = burst; this.perSec = perSec; }
  /** 0 means allowed; otherwise the seconds to wait. */
  take(key: string, now = Date.now()): number {
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.perSec); b.at = now;
    this.buckets.set(key, b);
    if (b.tokens >= 1) { b.tokens--; return 0; }
    return Math.ceil((1 - b.tokens) / this.perSec);
  }
  sweep(now = Date.now()) { for (const [k, b] of this.buckets) if ((now - b.at) / 1000 > this.burst / this.perSec) this.buckets.delete(k); }
  get size() { return this.buckets.size; }
}
export const percentile = (xs: number[], p: number) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
