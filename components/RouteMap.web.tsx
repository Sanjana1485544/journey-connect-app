// Drawn as SVG: react-native-maps does not run in a browser, and this needs no map key or internet.
import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { LatLon } from '../types';
import { MARKER, MapProps } from './map-types';

export default function RouteMap({ route = [], highlight = [], markers = [], places = [], onPick, height = 360 }: MapProps) {
  const [w, setW] = useState(600);
  const key = route.map((p) => `${p.lat},${p.lon}`).join('|');
  const { x, y, inv } = useMemo(() => {
    const pts: LatLon[] = !onPick && route.length > 1 ? route : [{ lat: 16.65, lon: 77.75 }, { lat: 18.95, lon: 80.85 }];
    const k = Math.cos((17.9 * Math.PI) / 180), la = pts.map((p) => p.lat), lo = pts.map((p) => p.lon);
    const [s, n, we, e] = [Math.min(...la), Math.max(...la), Math.min(...lo), Math.max(...lo)];
    const scale = Math.min((w - 90) / Math.max(0.05, (e - we) * k), (height - 80) / Math.max(0.05, n - s));
    const cx = (we + e) / 2, cy = (s + n) / 2;
    return { x: (p: LatLon) => w / 2 + (p.lon - cx) * k * scale, y: (p: LatLon) => height / 2 - (p.lat - cy) * scale, inv: (px: number, py: number) => ({ lon: cx + (px - w / 2) / (k * scale), lat: cy - (py - height / 2) / scale }) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, w, height, !!onPick]);
  const line = (ps: LatLon[]) => ps.map((p) => `${x(p).toFixed(1)},${y(p).toFixed(1)}`).join(' ');

  // Skip labels that would sit on top of one already placed. Marked points go first.
  const taken: number[][] = [];
  const label = (p: LatLon, text: string): 'start' | 'end' | null => {
    const len = 14 + text.length * 7.6;
    for (const side of ['start', 'end'] as const) { // to the right of the dot, else to its left
      const box = side === 'start' ? [x(p) - 6, y(p) - 14, x(p) + len, y(p) + 10] : [x(p) - len, y(p) - 14, x(p) + 6, y(p) + 10];
      if (box[2] > w || box[0] < 0 || box[1] < 0 || box[3] > height || taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box); return side;
    }
    return null;
  };
  const marks = markers.filter((m) => m.kind !== 'car').map((m) => ({ m, show: m.label ? label(m, m.label) : null }));
  const towns = places.map((p) => ({ p, show: label(p, p.label) }));
  const cars = markers.filter((m) => m.kind === 'car');

  return (
    <View onLayout={(e) => setW(Math.max(200, e.nativeEvent.layout.width))} style={{ height, borderRadius: 10, overflow: 'hidden', backgroundColor: '#E4ECE2', borderWidth: 1, borderColor: '#D5DDD7' }}>
      <svg width={w} height={height} role="img" aria-label={onPick ? 'Map of Telangana. Click to choose a point' : 'Map of the route'} style={{ display: 'block', cursor: onPick ? 'crosshair' : 'default', fontFamily: 'system-ui, sans-serif' }}
        onClick={(e) => { if (onPick) { const r = e.currentTarget.getBoundingClientRect(); onPick(inv(e.clientX - r.left, e.clientY - r.top)); } }}>
        {towns.map(({ p, show }) => <g key={p.label}><circle cx={x(p)} cy={y(p)} r={3} fill="#8A9A8F" />{show && <text textAnchor={show} x={x(p) + (show === 'start' ? 7 : -7)} y={y(p) + 4} fontSize={12} fill="#4A5A50">{p.label}</text>}</g>)}
        {route.length > 1 && <><polyline points={line(route)} fill="none" stroke="#fff" strokeWidth={9} strokeLinejoin="round" strokeLinecap="round" /><polyline points={line(route)} fill="none" stroke={MARKER.start} strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" /></>}
        {highlight.length > 1 && <polyline points={line(highlight)} fill="none" stroke={MARKER.pickup} strokeWidth={6} strokeLinejoin="round" strokeLinecap="round" />}
        {marks.map(({ m, show }) => <g key={m.id}><circle cx={x(m)} cy={y(m)} r={7} fill={MARKER[m.kind]} stroke="#fff" strokeWidth={2.5} />{show && <text textAnchor={show} x={x(m) + (show === 'start' ? 12 : -12)} y={y(m) + 5} fontSize={13} fontWeight={700} fill="#15211B" stroke="#E4ECE2" strokeWidth={4} paintOrder="stroke">{m.label}</text>}</g>)}
        {cars.map((m) => <g key={m.id} style={{ transform: `translate(${x(m)}px,${y(m)}px)`, transition: 'transform .3s linear' }}><circle r={17} fill={MARKER.car} opacity={0.28} /><g transform={`rotate(${m.heading ?? 0})`}><path d="M0 -12 L8.5 9 L0 4.5 L-8.5 9 Z" fill={MARKER.car} stroke="#15211B" strokeWidth={1.8} strokeLinejoin="round" /></g></g>)}
      </svg>
    </View>
  );
}
