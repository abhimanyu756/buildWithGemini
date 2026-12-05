import pg from 'pg';
import { env } from '../config.js';

// numeric -> JS number (our numerics are small: minutes, readings, tolerances).
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// date -> 'YYYY-MM-DD' string, not a JS Date shifted by timezone.
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
export type Db = pg.Pool | pg.PoolClient;

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
