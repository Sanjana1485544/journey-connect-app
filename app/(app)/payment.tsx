import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Board, Btn, Card, Chips, H, Notice, Screen, Stat, T } from '../../components/ui/kit';
import { errorText, get, post } from '../../lib/api';
import { rupees } from '../../lib/format';
import { Booking } from '../../types';

export default function Payment() {
  const { booking: id } = useLocalSearchParams<{ booking: string }>();
  const [b, setB] = useState<Booking | null>(null); const [method, setMethod] = useState<'upi' | 'card' | 'cash' | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { get<{ bookings: Booking[] }>('/api/bookings/mine').then((r) => { const x = r.bookings.find((y) => y.id === id); if (x) setB(x); else setError('Booking not found'); }).catch((e) => setError(errorText(e))); }, [id]);
  const pay = async () => { setBusy(true); setError(''); try { await post(`/api/bookings/${id}/pay`, { method }); router.replace('/my-rides'); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  return (
    <Screen title="Payment">
      <Card style={{ maxWidth: 520, width: '100%', alignSelf: 'center' }}>
        <Notice text={error} />
        {b && <>
          <Board from={b.pickup.label} to={b.dropoff.label} /><Stat value={rupees(b.fare_paise)} label={`to ${b.driver_name}`} />
          {b.paid_method ? <T>Already paid by {b.paid_method}.</T> : <><H>How did you pay?</H>
            <Chips value={method} onChange={setMethod} options={[{ value: 'upi', label: 'UPI' }, { value: 'card', label: 'Card' }, { value: 'cash', label: 'Cash' }]} />
            <Notice kind="info" text="Demo: this records the payment. No money is moved." />
            <Btn title="Record payment" onPress={pay} busy={busy} disabled={!method} /></>}
        </>}
      </Card>
    </Screen>
  );
}
