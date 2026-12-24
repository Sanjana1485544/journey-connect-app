import { LatLon } from '../types';
export type MapMarker = LatLon & { id: string; kind: 'start' | 'stop' | 'end' | 'pickup' | 'drop' | 'car'; label?: string; heading?: number };
export type MapProps = { route?: LatLon[]; highlight?: LatLon[]; markers?: MapMarker[]; places?: (LatLon & { label: string })[]; onPick?: (p: LatLon) => void; height?: number };
export const MARKER = { start: '#0B5A3C', stop: '#56645C', end: '#B3261E', pickup: '#1F5FA8', drop: '#7A3E9D', car: '#F2A900' };
