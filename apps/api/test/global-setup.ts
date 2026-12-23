// SPDX-License-Identifier: AGPL-3.0-only
import pg from 'pg';

/** Create the test database if needed (owner connects via the default db). */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://fourpillars:fourpillars@localhost:5433/fourpillars_test');
  const dbName = url.pathname.slice(1);
  const admin = new URL(url.toString());
  admin.pathname = '/postgres';
  const c = new pg.Client({ connectionString: admin.toString() });
  await c.connect();
  try {
    const r = await c.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName]);
    if (!r.rows[0]) await c.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  } finally {
    await c.end();
  }
}
