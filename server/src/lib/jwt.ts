import crypto from 'node:crypto';

export type Claims = { sub: string; name: string; exp: number };
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
const sign = (data: string, secret: string) => crypto.createHmac('sha256', secret).update(data).digest();

export function issue(sub: string, name: string, secret: string, ttlSec = 900): string {
  const body = `${HEADER}.${b64(JSON.stringify({ sub, name, exp: Math.floor(Date.now() / 1000) + ttlSec }))}`;
  return `${body}.${b64(sign(body, secret))}`;
}

/** The header must match ours exactly, which shuts out alg=none and algorithm swapping. */
export function verify(token: string | undefined, secret: string): Claims | null {
  const [h, p, s, extra] = (token ?? '').split('.');
  if (h !== HEADER || !p || !s || extra !== undefined) return null;
  const given = Buffer.from(s, 'base64url'), want = sign(`${h}.${p}`, secret);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return null;
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as Claims;
  return claims.exp > Date.now() / 1000 ? claims : null;
}
export const bearer = (h: string | undefined) => (h?.startsWith('Bearer ') ? h.slice(7) : undefined);
