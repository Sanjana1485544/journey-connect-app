// One small interface over two engines. SQLite needs no install; PostgreSQL gives
// row-level locking under real concurrency. All SQL in the project runs on both.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { PgConnection, PgPool } from './pg.ts';

export type Row = Record<string, any>;
export interface Queryable {
  all(sql: string, params?: unknown[]): Promise<Row[]>;
  one(sql: string, params?: unknown[]): Promise<Row | undefined>;
  /** Returns the number of rows changed. */
  run(sql: string, params?: unknown[]): Promise<number>;
}
export interface Db extends Queryable {
  kind: 'sqlite' | 'postgres';
  tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T>;
  close(): void;
}

class SqliteDb implements Db {
  kind = 'sqlite' as const;
  private db: DatabaseSync;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    // WAL lets the API processes read while one of them writes.
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');
  }
  private exec(sql: string, params: unknown[] = []) {
    const st = this.db.prepare(sql.replace(/\$(\d+)/g, '?$1'));
    const p = params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)) as any[];
    if ((st as any).columns().length) { const rows = st.all(...p) as Row[]; return { rows, changes: rows.length }; }
    return { rows: [], changes: Number(st.run(...p).changes) };
  }
  private raw: Queryable = {
    all: async (s, p) => this.exec(s, p).rows,
    one: async (s, p) => this.exec(s, p).rows[0],
    run: async (s, p) => this.exec(s, p).changes,
  };
  // One connection per process: queue work so nothing slips inside someone else's transaction.
  private queue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }
  all(s: string, p?: unknown[]) { return this.queue(() => this.raw.all(s, p)); }
  one(s: string, p?: unknown[]) { return this.queue(() => this.raw.one(s, p)); }
  run(s: string, p?: unknown[]) { return this.queue(() => this.raw.run(s, p)); }
  tx<T>(fn: (t: Queryable) => Promise<T>) {
    return this.queue(async () => {
      this.db.exec('BEGIN IMMEDIATE'); // take the write lock up front, across processes
      try { const r = await fn(this.raw); this.db.exec('COMMIT'); return r; }
      catch (e) { this.db.exec('ROLLBACK'); throw e; }
    });
  }
  close() { this.db.close(); }
}

class PostgresDb implements Db {
  kind = 'postgres' as const;
  private pool: PgPool;
  constructor(url: string) { this.pool = new PgPool(url, 10); }
  private on(c: PgConnection): Queryable {
    return {
      all: async (s, p) => (await c.query(s, p)).rows,
      one: async (s, p) => (await c.query(s, p)).rows[0],
      run: async (s, p) => (await c.query(s, p)).changes,
    };
  }
  private async withConn<T>(fn: (c: PgConnection) => Promise<T>) {
    const c = await this.pool.acquire();
    try { return await fn(c); } finally { this.pool.release(c); }
  }
  all(s: string, p?: unknown[]) { return this.withConn((c) => this.on(c).all(s, p)); }
  one(s: string, p?: unknown[]) { return this.withConn((c) => this.on(c).one(s, p)); }
  run(s: string, p?: unknown[]) { return this.withConn((c) => this.on(c).run(s, p)); }
  async tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.withConn(async (c) => {
          await c.query('BEGIN');
          try { const r = await fn(this.on(c)); await c.query('COMMIT'); return r; }
          catch (e) { if (!c.broken) await c.query('ROLLBACK'); throw e; }
        });
      } catch (e: any) {
        // 40P01 deadlock, 40001 serialization failure: the database asks us to retry.
        if (attempt < 3 && (e.code === '40P01' || e.code === '40001')) continue;
        throw e;
      }
    }
  }
  close() { this.pool.close(); }
}

export function openDb(url: string): Db {
  if (url.startsWith('sqlite:')) return new SqliteDb(url.slice(7));
  if (/^postgres(ql)?:/.test(url)) return new PostgresDb(url);
  throw new Error('DATABASE_URL must start with sqlite: or postgres:');
}
export const isUniqueViolation = (e: any) => e?.code === '23505' || /UNIQUE constraint failed/.test(e?.message ?? '');
