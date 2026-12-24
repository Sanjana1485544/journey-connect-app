import { distKm, type Point } from './lib/geo.ts';
// Approximate town centres in Telangana. Replaces two Google Geocoding calls per ride in the old list screen.
export const PLACES: Required<Point>[] = ([
  ['Hyderabad', 17.385, 78.487], ['Secunderabad', 17.440, 78.498], ['Warangal', 17.969, 79.594],
  ['Karimnagar', 18.439, 79.129], ['Nizamabad', 18.673, 78.094], ['Khammam', 17.247, 80.151],
  ['Nalgonda', 17.058, 79.267], ['Mahbubnagar', 16.749, 77.985], ['Siddipet', 18.102, 78.852],
  ['Suryapet', 17.140, 79.624], ['Bhongir', 17.511, 78.889], ['Jangaon', 17.726, 79.152],
  ['Medak', 18.045, 78.261], ['Sangareddy', 17.625, 78.082], ['Ramagundam', 18.755, 79.474],
  ['Jagtial', 18.795, 78.912], ['Kamareddy', 18.320, 78.342], ['Kothagudem', 17.551, 80.619],
] as [string, number, number][]).map(([label, lat, lon]) => ({ label, lat, lon }));
export const BOUNDS = { south: 16.5, north: 19.5, west: 77.5, east: 81.5 };

export function labelFor(p: Point): string {
  let best = PLACES[0], d = Infinity;
  for (const pl of PLACES) { const k = distKm(p, pl); if (k < d) { d = k; best = pl; } }
  return d < 3 ? best.label : `${Math.round(d)} km from ${best.label}`;
}
