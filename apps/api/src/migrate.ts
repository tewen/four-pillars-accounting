// SPDX-License-Identifier: AGPL-3.0-only
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import { config } from './config.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

const APP_ROLE = 'fourpillars_app';

/**
 * Creates the API's database role with the password in APP_DATABASE_URL. The first migration would
 * otherwise create it with the development password, which is public.
 */
async function ensureAppRole(client: pg.Client, ownerUrl: string, log: (m: string) => void) {
  if ((await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [APP_ROLE])).rows[0]) return;
  const app = new URL(config.appDatabaseUrl);
  const password = decodeURIComponent(app.password);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(ownerUrl).hostname);
  if (!local && (app.username !== APP_ROLE || !password || password === APP_ROLE)) {
    throw new Error(`Set APP_DATABASE_URL to connect as ${APP_ROLE} with a strong password of your choice; migrating creates that role`);
  }
  await client.query(`CREATE ROLE ${APP_ROLE} LOGIN PASSWORD ${client.escapeLiteral(password || APP_ROLE)}`);
  log(`created role ${APP_ROLE}`);
}

/** Applies pending *.sql migrations in order, each in its own transaction. */
export async function migrate(url = config.ownerDatabaseUrl, log = console.log) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    await client.query(`SELECT pg_advisory_lock(727274)`);
    await ensureAppRole(client, url, log);
    const done = new Set((await client.query(`SELECT name FROM schema_migrations`)).rows.map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(path.join(dir, f), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [f]);
        await client.query('COMMIT');
        log(`applied ${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(727274)`).catch(() => {});
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate().then(() => console.log('migrations up to date')).catch((e) => { console.error(e.message); process.exit(1); });
}
