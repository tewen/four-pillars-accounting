// SPDX-License-Identifier: AGPL-3.0-only
import pg from 'pg';
import { config } from '../config.js';
import { fromPg } from './errors.js';

// Return DATE columns as 'YYYY-MM-DD' strings (no timezone shifts). NUMERIC stays string by default.
pg.types.setTypeParser(1082, (v) => v);
// bigint (int8) -> number is safe for counts and sequence values we use
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = pg.PoolClient;

let appPool: pg.Pool | null = null;
export function pool(): pg.Pool {
  if (!appPool) {
    appPool = new pg.Pool({ connectionString: config.appDatabaseUrl, max: config.dbPoolMax });
    // The server may drop idle connections (e.g. a database that scales to zero). Without a listener that
    // would crash the process; the pool already discards the client.
    appPool.on('error', (e) => console.error('idle database connection lost:', e.message));
  }
  return appPool;
}
/** Refuses a connection that skips row-level security (an owner or admin role), which would mix tenants' data. */
export async function assertTenantIsolation() {
  const r = await pool().query(`SELECT row_security_active('accounts') AS active`);
  if (!r.rows[0].active) throw new Error('APP_DATABASE_URL connects as a role that bypasses row-level security; use fourpillars_app');
}
export async function closePool() {
  await appPool?.end();
  appPool = null;
}

export interface TxContext { orgId?: string | null; userId?: string | null; role?: string | null }

/**
 * Run `fn` in a transaction with tenant context set via set_config(..., true)
 * so RLS policies (org_id = current_setting('app.org_id')) apply.
 */
export async function withTx<T>(ctx: TxContext, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('app.role', $3, true)`,
      [ctx.orgId ?? '', ctx.userId ?? '', ctx.role ?? ''],
    );
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw fromPg(e) ?? e;
  } finally {
    client.release();
  }
}

export async function one<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await db.query(sql, params);
  return (r.rows[0] as T) ?? null;
}
export async function many<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}
