import { router } from 'expo-router';
import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import RouteMap from '../../components/RouteMap';
import { Board, Btn, Card, Chips, H, Notice, Row, Screen, Split, Stat, Stepper, T, Tag } from '../../components/ui/kit';
import { usePlaces } from '../../hooks/usePlaces';
import { errorText, post, uuid } from '../../lib/api';
import { clock, day, km, rupees } from '../../lib/format';
import { LatLon, Match } from '../../types';

type Pt = LatLon & { label: string };
export default function TakeRide() {
  const { places } = usePlaces();
  const [pick, setPick] = useState<'pickup' | 'drop'>('pickup');
  const [pts, setPts] = useState<{ pickup?: Pt; drop?: Pt }>({});
  const [radius, setRadius] = useState(10); const [gender, setGender] = useState('Any'); const [seats, setSeats] = useState(1);
  const [found, setFound] = useState<{ checked: number; matches: Match[] } | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(''); const [error, setError] = useState('');
  const keys = useRef<Record<string, string>>({});

  const choose = (p: Pt) => { setPts((x) => ({ ...x, [pick]: p })); setPick(pick === 'pickup' ? 'drop' : pick); setFound(null); setOpen(null); };
  const search = async () => {
    setBusy('search'); setError('');
    try { const r = await post('/api/rides/search', { pickup: pts.pickup, drop: pts.drop, radius_km: radius, driver_gender: gender, seats }); setFound(r); setOpen(r.matches[0]?.ride.id ?? null); }
    catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  };
  const book = async (m: Match) => {
    setBusy(m.ride.id); setError('');
    const what = JSON.stringify([m.ride.id, pts, seats]);
    const key = (keys.current[what] ??= uuid()); // same choice, same key: tapping again cannot book twice
    try { await post(`/api/rides/${m.ride.id}/bookings`, { pickup: pts.pickup, drop: pts.drop, seats }, key); router.replace(`/ride/${m.ride.id}`); }
    catch (e) { delete keys.current[what]; setError(errorText(e)); } finally { setBusy(''); }
  };
  const sel = found?.matches.find((m) => m.ride.id === open);
  const markers = [
    ...(sel ? sel.ride.route.map((p, i, a) => ({ ...p, id: `s${i}`, kind: i === 0 ? 'start' as const : i === a.length - 1 ? 'end' as const : 'stop' as const })) : []),
    ...(pts.pickup ? [{ ...pts.pickup, id: 'p', kind: 'pickup' as const, label: sel ? undefined : pts.pickup.label }] : []), ...(pts.drop ? [{ ...pts.drop, id: 'd', kind: 'drop' as const, label: sel ? undefined : pts.drop.label }] : []),
  ];
  return (
    <Screen title="Find a ride">
      <Split left={
        <Card>
          <Chips value={pick} onChange={setPick} options={[{ value: 'pickup', label: `From: ${pts.pickup?.label ?? 'choose'}` }, { value: 'drop', label: `To: ${pts.drop?.label ?? 'choose'}` }]} />
          <RouteMap height={400} places={places} route={sel?.ride.route} markers={markers} onPick={(p) => choose({ ...p, label: 'Point on map' })} />
          <T soft>Tap the map or a town to set {pick === 'pickup' ? 'where you start' : 'where you get off'}.</T>
          <Chips value={pts[pick]?.label ?? null} onChange={(l) => choose(places.find((p) => p.label === l)!)} options={places.map((p) => ({ value: p.label, label: p.label }))} />
        </Card>
      } right={
        <View style={{ gap: 16 }}>
          <Card>
            <Chips label="How far you will go to reach the route" value={radius} onChange={setRadius} options={[5, 10, 25].map((v) => ({ value: v, label: `${v} km` }))} />
            <Chips label="Driver" value={gender} onChange={setGender} options={[{ value: 'Any', label: 'Anyone' }, { value: 'Female', label: 'Women' }, { value: 'Male', label: 'Men' }]} />
            <Stepper label="Seats" value={seats} min={1} max={4} onChange={setSeats} />
            <Btn title="Search" onPress={search} busy={busy === 'search'} disabled={!pts.pickup || !pts.drop} />
            <Notice text={error} />
          </Card>
          {found && found.matches.length === 0 && <Card><H>No rides go that way yet</H><T soft>Try a larger distance, or a trip along Hyderabad–Warangal or Hyderabad–Karimnagar.</T></Card>}
          {found?.matches.map((m) => (
            <Card key={m.ride.id}>
              <Board from={m.ride.route[0].label} to={m.ride.route.at(-1)!.label} via={m.ride.route.slice(1, -1)} />
              <Row><T bold>{m.ride.driver_name}</T><T soft>{m.ride.vehicle} · {day(m.ride.departs_at)} {clock(m.ride.departs_at)}</T>{m.ride.female_only && <Tag text="Women only" />}</Row>
              <Row style={{ gap: 18 }}><Stat value={rupees(m.fare_paise * seats)} label={`for ${km(m.share_km)}`} /><Stat value={km(m.walk_km)} label="off the route" /><Stat value={String(m.ride.seats_left)} label="seats left" /></Row>
              <Row><Btn title="Book" onPress={() => book(m)} busy={busy === m.ride.id} disabled={!!busy} />{open !== m.ride.id && <Btn kind="plain" title="Show on map" onPress={() => setOpen(m.ride.id)} />}</Row>
            </Card>
          ))}
        </View>
      } />
    </Screen>
  );
}
