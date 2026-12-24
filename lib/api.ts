import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { User } from '../types';

const PORT = 8080;
/** Browser: same origin as the gateway. Phone: the computer running Expo, or EXPO_PUBLIC_API_URL. */
function findBase(): string {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL.replace(/\/+$/, '');
  if (Platform.OS === 'web' && typeof window !== 'undefined')
    return window.location.port === '8081' ? `http://${window.location.hostname}:${PORT}` : window.location.origin;
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return `http://${host ?? 'localhost'}:${PORT}`;
}
export const BASE = findBase();

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
type Session = { access_token: string; refresh_token: string };
const KEY = 'jc.session';
let session: Session | null = null;
let refreshing: Promise<boolean> | null = null;
let onSignedOut = () => {};
export const setSignedOutHandler = (fn: () => void) => { onSignedOut = fn; };

export async function loadSession() {
  const raw = await AsyncStorage.getItem(KEY);
  try { session = raw ? JSON.parse(raw) : null; } catch { session = null; }
  return !!session;
}
async function save(s: Session | null) {
  session = s;
  if (s) await AsyncStorage.setItem(KEY, JSON.stringify(s)); else await AsyncStorage.removeItem(KEY);
}

export function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  return Array.from(b, (x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}

export type Reply<T> = { data: T; node: string; attempts: number; ms: number };
async function send<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 12_000);
  const t0 = Date.now();
  try {
    const res = await fetch(BASE + path, {
      method, signal: abort.signal, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}), ...headers },
    });
    const data = await res.json();
    if (!res.ok) throw new ApiError(res.status, data.error, data.message);
    return { data, node: res.headers.get('x-served-by') ?? '', attempts: Number(res.headers.get('x-attempts') ?? 1), ms: Date.now() - t0 };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, 'offline', 'Cannot reach the server. Check your connection and try again');
  } finally { clearTimeout(timer); }
}

/** Refresh tokens work once, so several requests expiring together must share a single refresh. */
export function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    if (!session) return false;
    try {
      const { data } = await send<Session>('POST', '/api/auth/refresh', { refresh_token: session.refresh_token });
      await save(data); return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { await save(null); onSignedOut(); }
      return false;
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}
export const accessToken = () => session?.access_token ?? null;

export async function request<T = any>(method: 'GET' | 'POST', path: string, body?: unknown, key?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = key ? { 'Idempotency-Key': key } : {};
  try { return await send<T>(method, path, body, headers); }
  catch (e) {
    if (e instanceof ApiError && e.status === 401 && session && (await refresh())) return send<T>(method, path, body, headers);
    // Safe to repeat: the server recognises the key and will not book twice.
    if (e instanceof ApiError && e.status === 0 && (key || method === 'GET')) return send<T>(method, path, body, headers);
    throw e;
  }
}
export const get = async <T = any>(path: string) => (await request<T>('GET', path)).data;
export const post = async <T = any>(path: string, body: unknown = {}, key?: string) => (await request<T>('POST', path, body, key)).data;

export async function signIn(email: string, password: string) {
  const { data } = await send<Session & { user: User }>('POST', '/api/auth/login', { email, password });
  await save(data); return data.user;
}
export async function signUp(profile: Record<string, string>) {
  const { data } = await send<Session & { user: User }>('POST', '/api/auth/signup', profile);
  await save(data); return data.user;
}
export async function signOut() {
  const s = session; await save(null);
  if (s) send('POST', '/api/auth/logout', { refresh_token: s.refresh_token }).catch(() => {});
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
