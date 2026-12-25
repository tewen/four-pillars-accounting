// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Creates an account and its first organization directly in the database, for
 * deployments where SUPER_ADMIN_EMAILS closes public sign-up. Run migrations first.
 *
 *   pnpm create-admin you@example.com "Your Name" "Your Organization"
 *
 * Prompts for the password; set ADMIN_PASSWORD to run without a terminal.
 */
import { config } from './config.js';
import { closePool } from './lib/db.js';
import { readNewPassword } from './lib/prompt.js';
import { createAccount, signupSchema } from './routes/auth.js';

try {
  const [email, name, orgName] = process.argv.slice(2);
  if (!email || !name || !orgName) throw new Error('Usage: pnpm create-admin <email> <name> <organization>');
  const db = new URL(config.appDatabaseUrl);
  console.log(`Creating ${email} in ${db.host}${db.pathname}`);
  const password = await readNewPassword();
  const parsed = signupSchema.safeParse({ email, name, orgName, password });
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  await createAccount(parsed.data);
  console.log('Account created.');
  if (!config.superAdminEmails?.includes(parsed.data.email)) {
    console.log('This email is not in SUPER_ADMIN_EMAILS here. Set it on the server for this user to be a super admin.');
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await closePool();
}
