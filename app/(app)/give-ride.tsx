import { router } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import RouteMap from '../../components/RouteMap';
import { Btn, C, Card, Chips, Field, H, Notice, Row, Screen, Split, Stepper, T } from '../../components/ui/kit';
import { useAuth } from '../../hooks/useAuth';
import { usePlaces } from '../../hooks/usePlaces';
import { errorText, post } from '../../lib/api';
import { LatLon } from '../../types';

export default function GiveRide() {
  const { user } = useAuth(); const { places, vehicles } = usePlaces();
  const [stops, setStops] = useState<(LatLon & { label: string })[]>([]);
  const [vehicle, setVehicle] = useState('Sedan'); const [seats, setSeats] = useState(3); const [fare, setFare] = useState('');
  const [leave, setLeave] = useState(30); const [women, setWomen] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const max = vehicles[vehicle] ?? 4;
  const add = (p: LatLon & { label: string }) => setStops((s) => (s.length < 8 && s.at(-1)?.label !== p.label ? [...s, p] : s));
  const create = async () => {
    const rs = Number(fare);
    if (!Number.isInteger(rs) || rs < 1) return setError('Enter the fare in whole rupees');
    setBusy(true); setError('');
    try { const { id } = await post('/api/rides', { route: stops, vehicle, seats, fare_paise: rs * 100, female_only: women, departs_at: Date.now() + leave * 60_000 }); router.replace(`/ride/${id}`); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const kind = (i: number) => (i === 0 ? 'start' as const : i === stops.length - 1 ? 'end' as const : 'stop' as const);
  return (
    <Screen title="Offer a ride">
      <Split left={
        <Card>
          <RouteMap height={400} places={places} route={stops} markers={stops.map((p, i) => ({ ...p, id: `s${i}`, kind: kind(i) }))} onPick={(p) => add({ ...p, label: `Stop ${stops.length + 1}` })} />
          <T soft>Add your start, any stops, then your destination. Riders can join anywhere along the line.</T>
          <Chips value={null} onChange={(l: string) => add(places.find((p) => p.label === l)!)} options={places.map((p) => ({ value: p.label, label: p.label }))} />
        </Card>
      } right={
        <Card>
          <H>Route</H>
          {stops.length === 0 && <T soft>No stops yet.</T>}
          {stops.map((p, i) => <Row key={i} style={{ justifyContent: 'space-between' }}><T bold={i === 0 || i === stops.length - 1}>{i + 1}. {p.label.startsWith('Stop') ? 'Point on map' : p.label}</T>
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove stop ${i + 1}`} onPress={() => setStops((s) => s.filter((_, j) => j !== i))} style={{ minHeight: 40, justifyContent: 'center' }}><Text style={{ color: C.red, fontWeight: '600' }}>Remove</Text></Pressable></Row>)}
          <Chips label="Vehicle" value={vehicle} onChange={(v) => { setVehicle(v); setSeats((s) => Math.min(s, vehicles[v])); }} options={Object.entries(vehicles).map(([v, n]) => ({ value: v, label: `${v} (${n})` }))} />
          <Stepper label="Seats to offer" value={seats} min={1} max={max} onChange={setSeats} />
          <Field label="Fare per seat, full route (₹)" value={fare} onChangeText={setFare} keyboardType="number-pad" />
          <Chips label="Leaving in" value={leave} onChange={setLeave} options={[{ value: 15, label: '15 min' }, { value: 30, label: '30 min' }, { value: 120, label: '2 hours' }, { value: 1440, label: 'Tomorrow' }]} />
          {user?.gender === 'Female' && <Chips label="Who can book" value={women ? 'w' : 'a'} onChange={(v) => setWomen(v === 'w')} options={[{ value: 'a', label: 'Anyone' }, { value: 'w', label: 'Women only' }]} />}
          <Notice text={error} />
          <View><Btn title="Offer this ride" onPress={create} busy={busy} disabled={stops.length < 2 || !fare} /></View>
        </Card>
      } />
    </Screen>
  );
}
