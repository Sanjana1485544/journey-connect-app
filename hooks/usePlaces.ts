import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { Place } from '../types';
let cache: { places: Place[]; vehicles: Record<string, number> } | null = null;
export function usePlaces() {
  const [d, set] = useState(cache);
  useEffect(() => { if (!cache) get('/api/places').then((r) => { cache = r; set(r); }).catch(() => {}); }, []);
  return d ?? { places: [], vehicles: {} };
}
