// Small shared UI kit. The look borrows from Indian highway signs: green boards, white lettering, amber for anything live.
import { router } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, View, ViewStyle, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Place } from '../../types';

export const C = { board: '#0B5A3C', boardDark: '#07402B', ink: '#15211B', soft: '#56645C', line: '#D5DDD7', bg: '#EEF2EE', card: '#FFFFFF', amber: '#F2A900', amberInk: '#6B4A00', amberBg: '#FFF3D1', red: '#B3261E', redBg: '#FBE9E7', blue: '#1F5FA8', tint: '#E1EEE7' };
export const useWide = () => useWindowDimensions().width >= 900;

export function Screen({ title, back = true, right, children }: { title: string; back?: boolean; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <SafeAreaView style={s.safe} edges={['top', 'left', 'right']}>
      <View style={s.bar}><View style={s.barIn}>
        {back && <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} style={s.back}><Text style={s.backText}>‹</Text></Pressable>}
        <Text accessibilityRole="header" style={s.title} numberOfLines={1}>{title}</Text>{right && <View style={{ alignSelf: 'center' }}>{right}</View>}
      </View></View>
      <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </SafeAreaView>
  );
}
/** Side by side on a wide window, stacked on a phone. */
export function Split({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  const wide = useWide();
  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: 16 }}><View style={wide ? { flex: 1.25 } : null}>{left}</View><View style={wide ? { flex: 1 } : null}>{right}</View></View>;
}
export const Card = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => <View style={[s.card, style]}>{children}</View>;
export const H = ({ children }: { children: React.ReactNode }) => <Text accessibilityRole="header" style={s.h}>{children}</Text>;
export const T = ({ children, soft, bold, style }: { children: React.ReactNode; soft?: boolean; bold?: boolean; style?: any }) => <Text style={[s.t, soft && { color: C.soft }, bold && { fontWeight: '700' }, style]}>{children}</Text>;
export const Row = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => <View style={[s.row, style]}>{children}</View>;

export function Btn({ title, onPress, kind = 'main', busy, disabled, style }: { title: string; onPress: () => void; kind?: 'main' | 'plain' | 'danger'; busy?: boolean; disabled?: boolean; style?: ViewStyle }) {
  const off = busy || disabled, fg = kind === 'main' ? '#fff' : kind === 'danger' ? C.red : C.board;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!off, busy: !!busy }} disabled={off} onPress={onPress}
      style={({ pressed }) => [s.btn, kind === 'main' ? { backgroundColor: C.board, borderColor: C.board } : { borderColor: kind === 'danger' ? C.red : C.board }, pressed && { opacity: 0.75 }, off && { opacity: 0.45 }, style]}>
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.btnText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}
export function Chips<V extends string | number>({ options, value, onChange, label }: { options: { value: V; label: string }[]; value: V | null; onChange: (v: V) => void; label?: string }) {
  return (
    <View style={{ gap: 6 }}>{label && <Text style={s.label}>{label}</Text>}
      <View style={s.chips}>{options.map((o) => {
        const on = o.value === value;
        return <Pressable key={String(o.value)} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(o.value)} style={[s.chip, on && s.chipOn]}><Text style={[s.chipText, on && { color: '#fff' }]}>{o.label}</Text></Pressable>;
      })}</View>
    </View>
  );
}
export function Field({ label, ...p }: TextInputProps & { label: string }) {
  return <View style={{ gap: 6 }}><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} placeholderTextColor="#7C8A82" {...p} style={[s.input, p.style]} /></View>;
}
export function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const b = (d: number, ch: string, name: string) => <Pressable accessibilityRole="button" accessibilityLabel={`${name} ${label}`} disabled={value + d < min || value + d > max} onPress={() => onChange(value + d)} style={[s.step, (value + d < min || value + d > max) && { opacity: 0.35 }]}><Text style={s.stepText}>{ch}</Text></Pressable>;
  return <Row style={{ justifyContent: 'space-between' }}><Text style={s.label}>{label}</Text><Row>{b(-1, '−', 'Fewer')}<Text style={s.stepValue}>{value}</Text>{b(1, '+', 'More')}</Row></Row>;
}
export const Notice = ({ text, kind = 'error' }: { text: string; kind?: 'error' | 'info' }) => text ? <View accessibilityRole="alert" style={[s.notice, kind === 'info' && { backgroundColor: C.tint }]}><Text style={{ color: kind === 'info' ? C.boardDark : C.red, fontSize: 15 }}>{text}</Text></View> : null;
export const Tag = ({ text, live }: { text: string; live?: boolean }) => <View style={[s.tag, live && { backgroundColor: C.amberBg }]}>{live && <View style={s.dot} />}<Text style={[s.tagText, live && { color: C.amberInk }]}>{text}</Text></View>;

/** The road-sign route header used wherever a trip is shown. */
export function Board({ from, to, via, children }: { from: string; to: string; via?: Place[]; children?: React.ReactNode }) {
  return (
    <View style={s.board}>
      <Text style={s.boardText}>{from}  →  {to}</Text>
      {!!via?.length && <Text style={s.boardVia}>via {via.map((v) => v.label).join(', ')}</Text>}
      {children}
    </View>
  );
}
export const Stat = ({ value, label }: { value: string; label: string }) => <View style={{ minWidth: 76 }}><Text style={s.stat}>{value}</Text><Text style={s.statLabel}>{label}</Text></View>;

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.boardDark },
  bar: { backgroundColor: C.boardDark, alignItems: 'center' }, barIn: { flexDirection: 'row', alignItems: 'center', width: '100%', maxWidth: 1120, minHeight: 56, paddingHorizontal: 16, gap: 8 },
  back: { width: 44, height: 44, marginLeft: -12, alignItems: 'center', justifyContent: 'center' }, backText: { color: '#fff', fontSize: 34, lineHeight: 38 },
  title: { color: '#fff', fontSize: 19, fontWeight: '700', flex: 1 },
  page: { padding: 16, gap: 16, width: '100%', maxWidth: 1120, alignSelf: 'center', paddingBottom: 48 },
  card: { backgroundColor: C.card, borderRadius: 10, padding: 16, gap: 12, borderWidth: 1, borderColor: C.line },
  h: { fontSize: 17, fontWeight: '700', color: C.ink }, t: { fontSize: 15, color: C.ink, lineHeight: 21 }, row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  btn: { minHeight: 48, borderRadius: 8, borderWidth: 1.5, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' }, btnText: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 14, fontWeight: '600', color: C.soft }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 8, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff' }, chipOn: { backgroundColor: C.board, borderColor: C.board }, chipText: { fontSize: 14, color: C.ink, fontWeight: '600' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#A9B6AE', borderRadius: 8, paddingHorizontal: 12, fontSize: 16, color: C.ink, backgroundColor: '#fff' },
  step: { width: 44, height: 44, borderRadius: 8, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center' }, stepText: { fontSize: 22, color: C.board }, stepValue: { fontSize: 18, fontWeight: '700', minWidth: 28, textAlign: 'center', color: C.ink },
  notice: { backgroundColor: C.redBg, borderRadius: 8, padding: 12 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: C.tint, borderRadius: 6, paddingHorizontal: 9, paddingVertical: 4 }, tagText: { fontSize: 13, fontWeight: '700', color: C.boardDark }, dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.amber },
  board: { backgroundColor: C.board, borderRadius: 10, padding: 5, paddingVertical: 14, paddingHorizontal: 18, gap: 6, borderWidth: 3, borderColor: '#fff', outlineWidth: 2, outlineColor: C.board, outlineStyle: 'solid', margin: 2 } as any,
  boardText: { color: '#fff', fontSize: 21, fontWeight: '800', letterSpacing: 0.2 }, boardVia: { color: '#D4E8DD', fontSize: 14 },
  stat: { fontSize: 21, fontWeight: '800', color: C.ink, fontVariant: ['tabular-nums'] }, statLabel: { fontSize: 13, color: C.soft },
});
