// Demo accounts, created only when LAB=1. Bots have an unusable password hash, so nobody can log in as one.
import type { Db } from './lib/db.ts';
import { hashPassword } from './auth.ts';

export const botId = (kind: 'driver' | 'racer', n: number) => `00000000-0000-4000-8${kind === 'driver' ? '001' : '002'}-${String(n).padStart(12, '0')}`;
export const DRIVERS = [
  { name: 'Ravi Kumar', gender: 'Male' }, { name: 'Lakshmi Devi', gender: 'Female' }, { name: 'Arjun Rao', gender: 'Male' }, { name: 'Priya Nair', gender: 'Female' },
  { name: 'Suresh Goud', gender: 'Male' }, { name: 'Anita Sharma', gender: 'Female' }, { name: 'Race driver', gender: 'Other' },
];
export const RACERS = 40;

export async function seed(db: Db) {
  const add = (id: string, email: string, hash: string, name: string, gender: string) =>
    db.run('INSERT INTO users (id,email,password_hash,full_name,phone_number,gender,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', [id, email, hash, name, '0000000000', gender, Date.now()]);
  if (!(await db.one("SELECT id FROM users WHERE email='rider@demo.test'"))) {
    await add('00000000-0000-4000-8000-000000000001', 'rider@demo.test', await hashPassword('demo-rider'), 'Demo Rider', 'Female');
    await add('00000000-0000-4000-8000-000000000002', 'driver@demo.test', await hashPassword('demo-driver'), 'Demo Driver', 'Female');
  }
  for (const [i, d] of DRIVERS.entries()) await add(botId('driver', i), `bot-driver-${i}@demo.test`, '!', d.name, d.gender);
  for (let i = 0; i < RACERS; i++) await add(botId('racer', i), `bot-racer-${i}@demo.test`, '!', `Racer ${i + 1}`, 'Other');
}
