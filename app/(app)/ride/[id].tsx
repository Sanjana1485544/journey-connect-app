import * as Location from 'expo-location';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import RouteMap from '../../../components/RouteMap';
import { Board, Btn, C, Card, Field, H, Notice, Row, Screen, Split, Stat, T, Tag } from '../../../components/ui/kit';
import { useAuth } from '../../../hooks/useAuth';
import { useLiveRide } from '../../../hooks/useLive';
import { usePlaces } from '../../../hooks/usePlaces';
import { errorText, get, post } from '../../../lib/api';
import { STATUS, clock, day, km, minutes, rupees } from '../../../lib/format';
import { live } from '../../../lib/live';
import { Booking, LatLon, Passenger, Ride, RideEvent } from '../../../types';

type Detail = { role: 'driver' | 'passenger'; ride: Ride; booking: Booking | null; passengers: Passenger[] };
const describe = (e: RideEvent) => ({
  booked: `${e.data.name} booked ${e.data.seats === 1 ? 'a seat' : `${e.data.seats} seats`}, ${e.data.pickup} to ${e.data.drop}`,
  unbooked: `${e.data.name} cancelled. ${e.data.seats_left} seats left`,
  status: ({ started: 'The ride has started', completed: 'The ride is finished', cancelled: 'The driver cancelled this ride' } as Record<string, string>)[e.data.status],
  paid: `Payment recorded: ${rupees(e.data.fare_paise ?? 0)} by ${e.data.method}`, chat: '',
}[e.type]);

export default function RideScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth(); const { places } = usePlaces();
  const [d, setD] = useState<Detail | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState('');
  const [text, setText] = useState(''); const [waiting, setWaiting] = useState<{ cid: string; text: string }[]>([]); const [sharing, setSharing] = useState<'' | 'gps' | 'demo'>('');
  const load = useCallback(() => { get<Detail>(`/api/rides/${id}`).then(setD).catch((e) => setError(errorText(e))); }, [id]);
  const { link, events, fix, error: liveError } = useLiveRide(id, load);
  useEffect(load, [load]);
  const scroll = useRef<ScrollView>(null);
  const confirmed = new Set(events.map((e) => e.data?.cid));
  const pending = waiting.filter((w) => !confirmed.has(w.cid));

  const act = async (what: string, path: string) => {
    setBusy(what); setError('');
    try { await post(path); load(); } catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  };
  const say = () => { const t = text.trim(); if (!t) return; const cid = live.chat(id, t); setWaiting((w) => [...w, { cid, text: t }]); setText(''); };

  // Driver position: the phone's own GPS, or a pretend drive so the feature can be shown at a desk.
  const started = d?.ride.status === 'started', route = d?.ride.route;
  useEffect(() => {
    if (!sharing || !started || !route) return;
    if (sharing === 'gps') {
      let sub: Location.LocationSubscription | undefined, off = false;
      (async () => {
        const p = await Location.requestForegroundPermissionsAsync();
        if (!p.granted) { setError('Location permission is needed to share your position'); setSharing(''); return; }
        const s = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 5 }, (l) => live.position(id, { lat: l.coords.latitude, lon: l.coords.longitude, speed: Math.max(0, l.coords.speed ?? 0), heading: Math.max(0, l.coords.heading ?? 0) }));
        if (off) s.remove(); else sub = s;
      })().catch((e) => setError(errorText(e)));
      return () => { off = true; sub?.remove(); };
    }
    const legs = route.slice(1).map((b, i) => ({ a: route[i], b, len: Math.hypot(b.lat - route[i].lat, b.lon - route[i].lon) })), total = legs.reduce((n, l) => n + l.len, 0), t0 = Date.now();
    const timer = setInterval(() => {
      let at = Math.min(1, (Date.now() - t0) / 60_000) * total;
      const leg = legs.find((l) => { if (at <= l.len) return true; at -= l.len; return false; }) ?? legs.at(-1)!;
      const f = Math.min(1, at / leg.len), dLat = leg.b.lat - leg.a.lat, dLon = leg.b.lon - leg.a.lon;
      live.position(id, { lat: leg.a.lat + dLat * f, lon: leg.a.lon + dLon * f, speed: 18, heading: (Math.atan2(dLon * 0.95, dLat) * 180 / Math.PI + 360) % 360 });
    }, 250);
    return () => clearInterval(timer);
  }, [sharing, started, route, id]);

  if (!d) return <Screen title="Ride"><Card><T>{error || 'Loading…'}</T></Card></Screen>;
  const { ride, booking, role } = d, driver = role === 'driver';
  const car: LatLon | null = ride.status === 'started' && fix ? fix : null;
  const markers = [
    ...ride.route.map((p, i) => ({ ...p, id: `s${i}`, kind: i === 0 ? 'start' as const : i === ride.route.length - 1 ? 'end' as const : 'stop' as const })),
    ...(booking ? [{ ...booking.pickup, label: undefined, id: 'p', kind: 'pickup' as const }, { ...booking.dropoff, label: undefined, id: 'd', kind: 'drop' as const }] : []),
    ...d.passengers.map((p) => ({ ...p.pickup, label: undefined, id: p.id, kind: 'pickup' as const })),
    ...(car && fix ? [{ ...car, id: 'car', kind: 'car' as const, heading: fix.heading }] : []),
  ];
  return (
    <Screen title={driver ? 'Your ride' : `Ride with ${ride.driver_name}`} right={<Tag text={STATUS[ride.status]} live={ride.status === 'started'} />}>
      <Notice text={error || liveError} />
      <Split left={
        <View style={{ gap: 16 }}>
          <Board from={ride.route[0].label} to={ride.route.at(-1)!.label} via={ride.route.slice(1, -1)} />
          <RouteMap height={380} places={places.filter((p) => !ride.route.some((r) => r.label === p.label))} route={ride.route} markers={markers} />
          <Card>
            {ride.status === 'started' ? (car && fix ? <Row style={{ gap: 24 }}>
              <Stat value={fix.etaMin === null ? 'Stopped' : minutes(fix.etaMin)} label="to the last stop" /><Stat value={km(fix.leftKm)} label={`left of ${km(fix.totalKm)}`} /><Stat value={`${Math.round(fix.speed * 3.6)} km/h`} label="speed" /><Stat value={fix.via === 'udp' ? 'UDP' : 'WebSocket'} label="GPS arrives by" />
            </Row> : <T soft>{driver ? 'Share your position so riders can follow you.' : 'Waiting for the driver’s position…'}</T>)
              : ride.status === 'open' ? <T>Leaves {day(ride.departs_at)} at {clock(ride.departs_at)}. {ride.seats_left} of {ride.seats_total} seats free.</T> : <T>{describe({ type: 'status', data: { status: ride.status } } as RideEvent)}.</T>}
            {driver && ride.status === 'open' && <Row><Btn title="Start ride" busy={busy === 'start'} onPress={() => act('start', `/api/rides/${id}/start`)} /><Btn kind="danger" title="Cancel ride" busy={busy === 'cancel'} onPress={() => act('cancel', `/api/rides/${id}/cancel`)} /></Row>}
            {driver && started && <Row><Btn title="Finish ride" busy={busy === 'complete'} onPress={() => act('complete', `/api/rides/${id}/complete`)} />{sharing ? <Btn kind="plain" title="Stop sharing" onPress={() => setSharing('')} /> : <><Btn kind="plain" title="Share my GPS" onPress={() => setSharing('gps')} /><Btn kind="plain" title="Simulate the drive" onPress={() => setSharing('demo')} /></>}</Row>}
            {booking && booking.status === 'confirmed' && ride.status === 'open' && <Row><Btn kind="danger" title="Cancel my seat" busy={busy === 'unbook'} onPress={async () => { await act('unbook', `/api/bookings/${booking.id}/cancel`); router.replace('/'); }} /></Row>}
            {booking && booking.status === 'completed' && (booking.paid_method ? <T soft>Paid {rupees(booking.fare_paise)} by {booking.paid_method}.</T> : <Row><Btn title={`Pay ${rupees(booking.fare_paise)}`} onPress={() => router.push({ pathname: '/payment', params: { booking: booking.id } })} /></Row>)}
          </Card>
        </View>
      } right={
        <View style={{ gap: 16 }}>
          <Card>
            <H>{driver ? 'Passengers' : 'Your seat'}</H>
            {driver ? (d.passengers.length ? d.passengers.map((p) => <View key={p.id}><T bold>{p.full_name} · {p.seats === 1 ? '1 seat' : `${p.seats} seats`} · {rupees(p.fare_paise)}{p.paid_method ? ' paid' : ''}</T><T soft>{p.pickup.label} to {p.dropoff.label} · {p.phone_number}</T></View>) : <T soft>No bookings yet. They appear here the moment someone books.</T>)
              : booking && <><T>{booking.pickup.label} to {booking.dropoff.label}, {booking.seats === 1 ? '1 seat' : `${booking.seats} seats`}, {rupees(booking.fare_paise)}</T><T soft>{ride.vehicle} · Driver’s phone {ride.driver_phone}</T></>}
          </Card>
          <Card>
            <H>Ride chat</H>
            <ScrollView ref={scroll} style={{ maxHeight: 300 }} contentContainerStyle={{ gap: 8 }} onContentSizeChange={() => scroll.current?.scrollToEnd()}>
              {events.map((e) => e.type === 'chat'
                ? <View key={e.seq} style={[s.msg, e.actor === user?.id && s.mine]}><Text style={[s.msgText, e.actor === user?.id && { color: '#fff' }]}>{e.data.text}</Text><Text style={[s.time, e.actor === user?.id && { color: '#CFE5D9' }]}>{clock(e.at)}</Text></View>
                : <Text key={e.seq} style={s.system}>{describe(e)}</Text>)}
              {pending.map((p) => <View key={p.cid} style={[s.msg, s.mine, { opacity: 0.55 }]}><Text style={[s.msgText, { color: '#fff' }]}>{p.text}</Text><Text style={[s.time, { color: '#CFE5D9' }]}>Sending…</Text></View>)}
            </ScrollView>
            <Field label="Message" value={text} onChangeText={setText} onSubmitEditing={say} submitBehavior="submit" returnKeyType="send" maxLength={500} />
            <Btn title="Send" onPress={say} disabled={!text.trim()} />
          </Card>
          <Card>
            <H>Live connection</H>
            <Row style={{ gap: 20 }}><Stat value={link.status === 'online' ? link.node : 'Reconnecting'} label="your server" /><Stat value={link.rttMs === null ? '–' : `${link.rttMs} ms`} label="round trip" /><Stat value={String(link.reconnects)} label="reconnects" /><Stat value={String(link.replayed)} label="events recovered" /></Row>
          </Card>
        </View>
      } />
    </Screen>
  );
}
const s = StyleSheet.create({
  msg: { alignSelf: 'flex-start', maxWidth: '85%', backgroundColor: C.bg, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 }, mine: { alignSelf: 'flex-end', backgroundColor: C.board },
  msgText: { fontSize: 15, color: C.ink }, time: { fontSize: 12, color: C.soft, marginTop: 2 }, system: { fontSize: 14, color: C.soft, textAlign: 'center', paddingVertical: 2 },
});
