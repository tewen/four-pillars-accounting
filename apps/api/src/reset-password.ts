// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sets a new password for someone who is locked out, and signs them out everywhere.
 *
 *   pnpm reset-password person@example.com
 *
 * Prompts for the password; set ADMIN_PASSWORD to run without a terminal.
 */
import { config } from './config.js';
import { closePool, pool } from './lib/db.js';
import { readNewPassword } from './lib/prompt.js';
import { newPasswordSchema, setPassword } from './routes/auth.js';

try {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error('Usage: pnpm reset-password <email>');
  const db = new URL(config.appDatabaseUrl);
  const u = (await pool().query(`SELECT id FROM users WHERE email = $1`, [email])).rows[0];
  if (!u) throw new Error(`No account for ${email} in ${db.host}${db.pathname}`);
  console.log(`Resetting the password for ${email} in ${db.host}${db.pathname}`);
  const parsed = newPasswordSchema.safeParse(await readNewPassword());
  if (!parsed.success) throw new Error(`password: ${parsed.error.issues[0].message}`);
  await setPassword(u.id, parsed.data);
  console.log('Password changed. Existing sessions were signed out.');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await closePool();
}
