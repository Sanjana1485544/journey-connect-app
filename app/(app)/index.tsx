import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { Board, Btn, Card, H, Notice, Row, Screen, Split, T, Tag } from '../../components/ui/kit';
import { useAuth } from '../../hooks/useAuth';
import { errorText, get } from '../../lib/api';
import { STATUS, clock, count, day } from '../../lib/format';
import { Booking, Ride } from '../../types';

type Trip = { id: string; from: string; to: string; line: string; status: Ride['status'] };
export default function Home() {
  const { user, reload } = useAuth();
  const [trips, setTrips] = useState<Trip[] | null>(null); const [error, setError] = useState('');
  useFocusEffect(useCallback(() => {
    (async () => {
      try {
        const [{ bookings }, { rides }] = await Promise.all([get<{ bookings: Booking[] }>('/api/bookings/mine'), get<{ rides: Ride[] }>('/api/rides/mine')]);
        setTrips([
          ...bookings.filter((b) => b.status === 'confirmed').map((b) => ({ id: b.ride_id, from: b.pickup.label, to: b.dropoff.label, status: b.ride_status!, line: `Riding with ${b.driver_name} · ${day(b.departs_at!)} ${clock(b.departs_at!)}` })),
          ...rides.filter((r) => ['open', 'started'].includes(r.status)).map((r) => ({ id: r.id, from: r.route[0].label, to: r.route.at(-1)!.label, status: r.status, line: `You are driving · ${r.seats_total - r.seats_left} of ${r.seats_total} seats taken` })),
        ]); setError(''); reload().catch(() => {});
      } catch (e) { setError(errorText(e)); }
    })();
  }, [reload]));
  return (
    <Screen title="Journey Connect" back={false} right={<Pressable accessibilityRole="button" onPress={() => router.push('/profile')} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: '#fff', fontWeight: '600', fontSize: 15 }}>{user?.full_name}</Text></Pressable>}>
      <Notice text={error} />
      <Split left={
        <Card>
          <H>Current trips</H>
          {trips?.length === 0 && <T soft>No trips right now. Find a ride, or offer your own seats.</T>}
          {trips?.map((t) => (
            <Pressable key={t.id} accessibilityRole="link" onPress={() => router.push(`/ride/${t.id}`)} style={{ gap: 8 }}>
              <Board from={t.from} to={t.to} />
              <Row><Tag text={STATUS[t.status]} live={t.status === 'started'} /><T soft>{t.line}</T></Row>
            </Pressable>
          ))}
          <Row><Btn title="Find a ride" onPress={() => router.push('/take-ride')} /><Btn kind="plain" title="Offer a ride" onPress={() => router.push('/give-ride')} /></Row>
        </Card>
      } right={<>
        <Card><H>Your history</H><T>{count(user?.rides_taken ?? 0, 'ride', 'rides')} taken, {count(user?.rides_given ?? 0, 'ride', 'rides')} given</T><Btn kind="plain" title="All my rides" onPress={() => router.push('/my-rides')} /></Card>
        <Card style={{ marginTop: 16 }}><H>Network Lab</H><T soft>See which server answers you, take one down, and add packet loss to the drivers’ GPS.</T><Btn kind="plain" title="Open the lab" onPress={() => router.push('/lab')} /></Card>
      </>} />
    </Screen>
  );
}
