export type Gender = 'Male' | 'Female' | 'Other';
export type LatLon = { lat: number; lon: number };
export type Place = LatLon & { label: string };
export interface User { id: string; email: string; full_name: string; phone_number: string; gender: Gender; rides_given: number; rides_taken: number; created_at: number }
export interface Ride {
  id: string; driver_id: string; driver_name: string; driver_gender: Gender; driver_phone?: string;
  route: Place[]; route_km: number; vehicle: string; seats_total: number; seats_left: number;
  fare_paise: number; female_only: boolean; status: 'open' | 'started' | 'completed' | 'cancelled'; departs_at: number; created_at: number;
}
export interface Booking {
  id: string; ride_id: string; passenger_id: string; seats: number; pickup: Place; dropoff: Place; fare_paise: number;
  status: 'confirmed' | 'completed' | 'cancelled'; paid_method: string | null; created_at: number;
  ride_status?: Ride['status']; departs_at?: number; vehicle?: string; driver_name?: string;
}
export interface Passenger { id: string; passenger_id: string; full_name: string; phone_number: string; seats: number; pickup: Place; dropoff: Place; fare_paise: number; status: string; paid_method: string | null }
export interface Match { ride: Ride; walk_km: number; share_km: number; board: LatLon; alight: LatLon; fare_paise: number }
export interface RideEvent { seq: number; type: 'booked' | 'unbooked' | 'status' | 'chat' | 'paid'; actor: string | null; data: any; at: number }
export interface Fix extends LatLon { speed: number; heading: number; at: number; via: 'udp' | 'websocket'; leftKm: number; totalKm: number; etaMin: number | null }
