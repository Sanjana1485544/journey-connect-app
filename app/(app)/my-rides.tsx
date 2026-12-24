import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Board, Btn, Card, H, Notice, Row, Screen, Split, T, Tag } from '../../components/ui/kit';
import { errorText, get } from '../../lib/api';
import { STATUS, day, rupees } from '../../lib/format';
import { Booking, Ride } from '../../types';

export default function MyRides() {
  const [b, setB] = useState<Booking[]>([]); const [r, setR] = useState<Ride[]>([]); const [error, setError] = useState(''); const [ready, setReady] = useState(false);
  useFocusEffect(useCallback(() => {
    Promise.all([get('/api/bookings/mine'), get('/api/rides/mine')]).then(([x, y]) => { setB(x.bookings); setR(y.rides); setReady(true); setError(''); }).catch((e) => setError(errorText(e)));
  }, []));
  return (
    <Screen title="My rides">
      <Notice text={error} />
      <Split left={<Card>
        <H>As a rider</H>{ready && !b.length && <T soft>You have not booked a ride yet.</T>}
        {b.map((x) => <React.Fragment key={x.id}><Board from={x.pickup.label} to={x.dropoff.label} />
          <Row><Tag text={x.status === 'cancelled' ? 'Cancelled' : STATUS[x.ride_status!]} live={x.status !== 'cancelled' && x.ride_status === 'started'} /><T soft>{x.driver_name} · {day(x.created_at)} · {rupees(x.fare_paise)}{x.paid_method ? ` paid by ${x.paid_method}` : ''}</T></Row>
          {x.status !== 'cancelled' && <Row>{x.status === 'completed' && !x.paid_method && <Btn title={`Pay ${rupees(x.fare_paise)}`} onPress={() => router.push({ pathname: '/payment', params: { booking: x.id } })} />}<Btn kind="plain" title="Open" onPress={() => router.push(`/ride/${x.ride_id}`)} /></Row>}</React.Fragment>)}
      </Card>} right={<Card>
        <H>As a driver</H>{ready && !r.length && <T soft>You have not offered a ride yet.</T>}
        {r.map((x) => <React.Fragment key={x.id}><Board from={x.route[0].label} to={x.route.at(-1)!.label} /><Row><Tag text={STATUS[x.status]} live={x.status === 'started'} /><T soft>{day(x.created_at)} · {x.seats_total - x.seats_left} seats sold</T><Btn kind="plain" title="Open" onPress={() => router.push(`/ride/${x.id}`)} /></Row></React.Fragment>)}
      </Card>} />
    </Screen>
  );
}
