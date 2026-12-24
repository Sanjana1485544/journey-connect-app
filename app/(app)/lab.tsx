import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Btn, C, Card, Chips, H, Notice, Row, Screen, Split, Stat, T, Tag } from '../../components/ui/kit';
import { useLink } from '../../hooks/useLive';
import { ApiError, errorText, get, post, request } from '../../lib/api';
import { clock } from '../../lib/format';

type Node = { name: string; healthy: boolean; breaker: string; inflight: number; tunnels: number; requests: number; errors: number; p50: number; p95: number; live: { sockets: number; rssMb: number } | null };
type State = {
  strategy: string; requests: number; retries: number; rateLimited: number; failed: number; nodes: Node[]; bus: boolean;
  telemetry: { streams: number; perSec: number; lossPct: number; jitterMs: number; late: number; duplicates: number; rejected: number } | null;
  netem: { lossPct: number; delayMs: number; jitterMs: number } | null;
  sim: { race?: { requests: number; booked: number; replayed: number; rejected: number; errors: number; seatsLeft: number; ms: number; nodes: Record<string, number>; at: number } } | null; log: { at: number; text: string }[];
};
type Hit = { node: string; retried: boolean };
const HUES: Record<string, string> = { 'api-1': '#1F5FA8', 'api-2': '#7A3E9D', 'api-3': '#0B7A6E', limited: '#F2A900', failed: '#B3261E' };
const NETS = { good: { lossPct: 0, delayMs: 0, jitterMs: 0 }, weak: { lossPct: 10, delayMs: 80, jitterMs: 60 }, tunnel: { lossPct: 45, delayMs: 200, jitterMs: 400 } };

export default function Lab() {
  const link = useLink();
  const [st, setSt] = useState<State | null>(null); const [error, setError] = useState(''); const [hits, setHits] = useState<Hit[]>([]); const [sending, setSending] = useState(false);
  const [raceAsked, setRaceAsked] = useState(0); const alive = useRef(true);
  const poll = useCallback(async () => { try { setSt(await get<State>('/lab/state')); setError(''); } catch (e) { setError(errorText(e)); } }, []);
  useEffect(() => { alive.current = true; poll(); const t = setInterval(poll, 1000); return () => { alive.current = false; clearInterval(t); }; }, [poll]);
  const cmd = (a: string, b: object = {}) => post(`/lab/${a}`, b).then(poll).catch((e) => setError(errorText(e)));

  const burst = async (n: number, together: number) => {
    setSending(true); setHits([]); let left = n;
    const one = async () => {
      while (left-- > 0 && alive.current) {
        let h: Hit;
        try { const r = await request('GET', '/api/whoami'); h = { node: r.data.node, retried: r.attempts > 1 }; }
        catch (e) { h = { node: e instanceof ApiError && e.status === 429 ? 'limited' : 'failed', retried: false }; }
        setHits((x) => [...x, h]); if (together === 1) await new Promise((r) => setTimeout(r, 90));
      }
    };
    await Promise.all(Array.from({ length: together }, one)); setSending(false);
  };
  const tally = hits.reduce<Record<string, number>>((t, h) => ({ ...t, [h.node]: (t[h.node] ?? 0) + 1 }), {});
  const race = st?.sim?.race, racing = raceAsked > (race?.at ?? 0) && Date.now() - raceAsked < 15_000;
  const net = st?.netem && (Object.keys(NETS) as (keyof typeof NETS)[]).find((k) => NETS[k].lossPct === st.netem!.lossPct);
  const name = (k: string) => ({ limited: 'rate limited (429)', failed: 'failed' }[k] ?? k);
  return (
    <Screen title="Network Lab">
      <Notice text={error} />
      <Card>
        <H>Servers behind the gateway</H>
        <T soft>Your live connection: {link.status === 'online' ? `${link.node}, ${link.rttMs ?? '–'} ms round trip` : 'reconnecting…'}{link.reconnects ? `, ${link.reconnects} reconnects` : ''}</T>
        <View style={s.nodes}>{st?.nodes.map((n) => (
          <View key={n.name} style={[s.node, { borderColor: n.healthy ? HUES[n.name] : C.red }, !n.healthy && { backgroundColor: C.redBg }]}>
            <Row style={{ justifyContent: 'space-between' }}><Text style={[s.nodeName, { color: HUES[n.name] ?? C.ink }]}>{n.name}</Text><Tag text={n.healthy ? (link.node === n.name && link.status === 'online' ? 'Up · you are here' : 'Up') : 'Down'} /></Row>
            <Row style={{ gap: 14 }}><Stat value={n.requests.toLocaleString()} label="requests" /><Stat value={`${n.p95.toFixed(0)} ms`} label="p95 latency" /><Stat value={String(n.tunnels)} label="WebSockets" /></Row>
            <Text style={s.small}>Circuit breaker: {n.breaker}</Text>
            <Btn kind="danger" title={`Kill ${n.name}`} disabled={!n.healthy} onPress={() => cmd('kill', { node: n.name })} />
          </View>))}</View>
        <Chips label="Load balancing" value={st?.strategy ?? null} onChange={(v) => cmd('strategy', { strategy: v })} options={[{ value: 'least-connections', label: 'Least connections' }, { value: 'round-robin', label: 'Round robin' }]} />
      </Card>
      <Split left={
        <View style={{ gap: 16 }}>
          <Card>
            <H>Send requests</H>
            <T soft>Each square is one request, coloured by the server that answered. Kill a server while the slow stream runs.</T>
            <Row><Btn title="100, one by one" busy={sending} onPress={() => burst(100, 1)} /><Btn kind="plain" title="200 at once" disabled={sending} onPress={() => burst(200, 25)} /></Row>
            {hits.length > 0 && <><View style={s.strip} accessibilityLabel={`${hits.length} responses`}>{hits.map((h, i) => <View key={i} style={[s.sq, { backgroundColor: HUES[h.node] ?? C.soft }, h.retried && s.retried]} />)}</View>
              <Row>{Object.entries(tally).sort().map(([k, n]) => <Row key={k} style={{ gap: 6 }}><View style={[s.sq, { backgroundColor: HUES[k] }]} /><T>{name(k)}: {n}</T></Row>)}{hits.some((h) => h.retried) && <Row style={{ gap: 6 }}><View style={[s.sq, s.retried]} /><T>retried on another server: {hits.filter((h) => h.retried).length}</T></Row>}</Row></>}
          </Card>
          <Card>
            <H>Race for the last seats</H>
            <T soft>40 riders try to book 4 seats at the same moment, and each sends the request twice.</T>
            <Row><Btn title="Start the race" busy={racing} onPress={() => { setRaceAsked(Date.now()); cmd('race'); }} /></Row>
            {race && !racing && <><Row style={{ gap: 24 }}><Stat value={`${race.booked} of 4`} label="seats sold" /><Stat value={String(race.replayed)} label="duplicates caught" /><Stat value={String(race.rejected)} label="turned away" /><Stat value={`${race.ms} ms`} label={`for ${race.requests} requests`} /></Row>
              <T soft>Handled by {Object.entries(race.nodes).sort().map(([k, n]) => `${k} (${n})`).join(', ')}.{race.errors ? ` ${race.errors} errors.` : ''}</T></>}
          </Card>
        </View>
      } right={
        <View style={{ gap: 16 }}>
          <Card>
            <H>Drivers’ GPS over UDP</H>
            <Chips label="Mobile signal" value={net ?? null} onChange={(k) => cmd('netem', NETS[k as keyof typeof NETS])} options={[{ value: 'good', label: 'Good' }, { value: 'weak', label: 'Weak' }, { value: 'tunnel', label: 'Very poor' }]} />
            {st?.telemetry ? <><Row style={{ gap: 20 }}><Stat value={`${st.telemetry.lossPct.toFixed(0)}%`} label="lost, last 10 s" /><Stat value={`${st.telemetry.jitterMs.toFixed(0)} ms`} label="jitter" /><Stat value={st.telemetry.perSec.toFixed(1)} label="fixes a second" /></Row>
              <T soft>{st.telemetry.streams} cars moving. {st.telemetry.late} arrived out of order, {st.telemetry.duplicates} duplicates and {st.telemetry.rejected} forged packets dropped.</T></> : <T soft>Waiting for telemetry…</T>}
          </Card>
          <Card>
            <H>What happened</H>
            <T soft>{st ? `${st.requests.toLocaleString()} requests, ${st.retries} retried, ${st.rateLimited} rate limited, ${st.failed} failed` : ''}</T>
            {st?.log.slice(0, 9).map((l, i) => <T key={`${l.at}-${i}`} style={{ fontSize: 14 }}>{clock(l.at)}  {l.text}</T>)}
          </Card>
        </View>
      } />
    </Screen>
  );
}
const s = StyleSheet.create({
  nodes: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, node: { flexGrow: 1, flexBasis: 260, borderWidth: 2, borderRadius: 10, padding: 14, gap: 10 }, nodeName: { fontSize: 18, fontWeight: '800' }, small: { fontSize: 14, color: C.soft },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 }, sq: { width: 14, height: 14, borderRadius: 3 }, retried: { borderWidth: 3, borderColor: C.ink },
});
