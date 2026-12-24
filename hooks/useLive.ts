import { useEffect, useState } from 'react';
import { live, LinkState } from '../lib/live';
import { Fix, RideEvent } from '../types';

export function useLink(): LinkState {
  const [s, set] = useState(live.state);
  useEffect(() => { const off = live.onState(set), release = live.hold(); return () => { off(); release(); }; }, []);
  return s;
}
export function useLiveRide(id: string, onChange: () => void) {
  const link = useLink();
  const [events, setEvents] = useState<RideEvent[]>([]);
  const [fix, setFix] = useState<Fix | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setEvents([]); setFix(null); setError('');
    return live.watch(id, {
      onEvent: (e) => { setEvents((x) => [...x, e]); if (e.type !== 'chat') onChange(); },
      onFix: setFix, onError: setError,
    });
  }, [id, onChange]);
  return { link, events, fix, error };
}
