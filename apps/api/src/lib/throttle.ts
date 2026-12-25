// SPDX-License-Identifier: AGPL-3.0-only
import { pool } from './db.js';
import { AppError } from './errors.js';
import { sha256 } from './hash.js';

const MAX_ATTEMPTS = 5;

/**
 * S11: counts a password attempt before it is checked, so parallel guesses cannot slip past the limit.
 * Stored in Postgres because each serverless instance has its own memory. Returns a function that
 * clears the count, to call once the password proves correct.
 */
export async function countAttempt(...parts: string[]): Promise<() => Promise<void>> {
  const key = sha256(parts.join('|'));
  const r = await pool().query(
    `INSERT INTO login_attempts AS a (key, n, until) VALUES ($1, 1, now() + interval '1 minute')
     ON CONFLICT (key) DO UPDATE SET
       n = CASE WHEN a.until > now() THEN a.n + 1 ELSE 1 END,
       until = CASE WHEN a.until > now() AND a.n >= $2 THEN a.until ELSE now() + interval '1 minute' END
     RETURNING n`, [key, MAX_ATTEMPTS]);
  if (r.rows[0].n > MAX_ATTEMPTS) throw new AppError(429, 'Too many attempts; try again in a minute', 'RATE_LIMITED');
  return async () => {
    await pool().query(`DELETE FROM login_attempts WHERE key = $1`, [key]);
    await pool().query(`DELETE FROM login_attempts WHERE key IN (
      SELECT key FROM login_attempts WHERE until < now() LIMIT 100 FOR UPDATE SKIP LOCKED)`);
  };
}
