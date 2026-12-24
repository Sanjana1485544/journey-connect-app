import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './lib/db.ts';
import { isUniqueViolation } from './lib/db.ts';
import { HttpError, type Router } from './lib/http.ts';
import { issue } from './lib/jwt.ts';

const scrypt = promisify(crypto.scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
const REFRESH_MS = 30 * 24 * 3600_000;
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export async function hashPassword(p: string) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(p, salt, 32)).toString('hex')}`;
}
async function checkPassword(p: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const got = await scrypt(p, Buffer.from(salt, 'hex'), 32), want = Buffer.from(hash ?? '', 'hex');
  return want.length === got.length && crypto.timingSafeEqual(got, want);
}
const DUMMY = '00:' + '0'.repeat(64);

export async function publicUser(db: Db, id: string) {
  const u = await db.one(`SELECT id,email,full_name,phone_number,gender,created_at,
    (SELECT COUNT(*) FROM rides WHERE driver_id=u.id AND status='completed') AS rides_given,
    (SELECT COUNT(*) FROM bookings WHERE passenger_id=u.id AND status='completed') AS rides_taken
    FROM users u WHERE id=$1`, [id]);
  if (!u) throw new HttpError(401, 'unauthorized', 'Account not found');
  return u;
}

export function authRoutes(r: Router, db: Db, secret: string) {
  async function session(userId: string, name: string, family: string = crypto.randomUUID()) {
    const refresh = crypto.randomBytes(32).toString('base64url');
    // Only the hash is stored: a leaked database holds no usable tokens.
    await db.run('INSERT INTO refresh_tokens (token_hash,user_id,family,expires_at) VALUES ($1,$2,$3,$4)', [sha256(refresh), userId, family, Date.now() + REFRESH_MS]);
    return { access_token: issue(userId, name, secret), refresh_token: refresh, user: await publicUser(db, userId) };
  }
  r.on('POST', '/auth/signup', async ({ body }) => {
    const s = (k: string) => String(body[k] ?? '').trim();
    const email = s('email').toLowerCase(), name = s('full_name'), phone = s('phone_number'), gender = s('gender'), password = String(body.password ?? '');
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'bad_email', 'Enter a valid email address');
    if (password.length < 8 || password.length > 200) throw new HttpError(400, 'bad_password', 'Password must be at least 8 characters');
    if (!name || name.length > 80) throw new HttpError(400, 'bad_name', 'Enter your name');
    if (!/^\+?[0-9 ]{10,15}$/.test(phone)) throw new HttpError(400, 'bad_phone', 'Enter a valid phone number');
    if (!['Male', 'Female', 'Other'].includes(gender)) throw new HttpError(400, 'bad_gender', 'Select a gender');
    const id = crypto.randomUUID();
    try {
      await db.run('INSERT INTO users (id,email,password_hash,full_name,phone_number,gender,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, email, await hashPassword(password), name, phone, gender, Date.now()]);
    } catch (e) { if (isUniqueViolation(e)) throw new HttpError(409, 'email_taken', 'That email already has an account'); throw e; }
    return session(id, name);
  }, true);
  r.on('POST', '/auth/login', async ({ body }) => {
    const u = await db.one('SELECT id,full_name,password_hash FROM users WHERE email=$1', [String(body.email ?? '').trim().toLowerCase()]);
    // Hash even when the user is missing, so response time does not reveal which emails exist.
    const ok = await checkPassword(String(body.password ?? ''), u?.password_hash ?? DUMMY);
    if (!u || !ok) throw new HttpError(401, 'bad_credentials', 'Wrong email or password');
    return session(u.id, u.full_name);
  }, true);
  r.on('POST', '/auth/refresh', async ({ body }) => {
    const hash = sha256(String(body.refresh_token ?? ''));
    const t = await db.one('SELECT t.*, u.full_name FROM refresh_tokens t JOIN users u ON u.id=t.user_id WHERE token_hash=$1', [hash]);
    if (!t || t.expires_at < Date.now()) throw new HttpError(401, 'bad_refresh', 'Please sign in again');
    if (!(await db.run('UPDATE refresh_tokens SET used=1 WHERE token_hash=$1 AND used=0', [hash]))) {
      // Each token works once. A second use suggests theft, so end that whole login.
      await db.run('DELETE FROM refresh_tokens WHERE family=$1', [t.family]);
      throw new HttpError(401, 'refresh_reused', 'Please sign in again');
    }
    return session(t.user_id, t.full_name, t.family);
  }, true);
  r.on('POST', '/auth/logout', async ({ body }) => {
    await db.run('DELETE FROM refresh_tokens WHERE family IN (SELECT family FROM refresh_tokens WHERE token_hash=$1)', [sha256(String(body.refresh_token ?? ''))]);
    return { ok: true };
  }, true);
  r.on('GET', '/me', ({ userId }) => publicUser(db, userId));
}
