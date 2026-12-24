export type Point = { lat: number; lon: number; label?: string };
const KM_PER_DEG = 111.32;

/** Flat-earth distance. Well under 1% error at the few-hundred-km scale used here. */
export function distKm(a: Point, b: Point) {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(x, b.lat - a.lat) * KM_PER_DEG;
}
export function routeKm(route: Point[]) {
  let km = 0;
  for (let i = 1; i < route.length; i++) km += distKm(route[i - 1], route[i]);
  return km;
}

export type Projection = { offKm: number; alongKm: number; point: Point };
/** Closest point to `p` on each leg of the route. */
export function projections(route: Point[], p: Point): Projection[] {
  const out: Projection[] = [];
  let before = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1], b = route[i], kx = Math.cos(p.lat * (Math.PI / 180));
    const bx = (b.lon - a.lon) * kx, by = b.lat - a.lat, px = (p.lon - a.lon) * kx, py = p.lat - a.lat;
    const len2 = bx * bx + by * by;
    const t = len2 ? Math.min(1, Math.max(0, (px * bx + py * by) / len2)) : 0;
    const point = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    const leg = distKm(a, b);
    out.push({ offKm: distKm(p, point), alongKm: before + leg * t, point });
    before += leg;
  }
  return out;
}
export const nearest = (route: Point[], p: Point) => projections(route, p).reduce((m, x) => (x.offKm < m.offKm ? x : m));

/** Best pickup/drop pair near the route where pickup comes first. Null when none fits. */
export function matchRoute(route: Point[], pickup: Point, drop: Point, radiusKm: number) {
  const ps = projections(route, pickup).filter((x) => x.offKm <= radiusKm);
  const ds = projections(route, drop).filter((x) => x.offKm <= radiusKm);
  let best: { pickup: Projection; drop: Projection; walkKm: number; shareKm: number } | null = null;
  for (const a of ps) for (const b of ds) {
    if (b.alongKm - a.alongKm < 0.5) continue;
    const walkKm = a.offKm + b.offKm;
    if (!best || walkKm < best.walkKm) best = { pickup: a, drop: b, walkKm, shareKm: b.alongKm - a.alongKm };
  }
  return best;
}
/** Position after driving `km` along the route. */
export function pointAt(route: Point[], km: number): Point & { heading: number } {
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1], b = route[i], leg = distKm(a, b);
    if (km <= leg || i === route.length - 1) {
      const t = leg ? Math.min(1, km / leg) : 0;
      const kx = Math.cos(a.lat * (Math.PI / 180));
      const heading = (Math.atan2((b.lon - a.lon) * kx, b.lat - a.lat) * 180 / Math.PI + 360) % 360;
      return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, heading };
    }
    km -= leg;
  }
  return { ...route[0], heading: 0 };
}
/** Fare for part of a route, pro rata by distance, with a floor of 15% and whole rupees. */
export const fareShare = (farePaise: number, shareKm: number, totalKm: number) =>
  Math.max(100, Math.round((farePaise * Math.max(0.15, Math.min(1, shareKm / totalKm))) / 100) * 100);
