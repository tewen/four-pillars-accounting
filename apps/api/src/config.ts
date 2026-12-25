// SPDX-License-Identifier: AGPL-3.0-only
/**
 * SUPER_ADMIN_EMAILS (comma separated). Unset: anyone can sign up. Set, even to an empty value:
 * public sign-up is closed and only these users can create accounts, so a blank value fails closed.
 */
export function parseSuperAdmins(v: string | undefined): string[] | null {
  return v === undefined ? null : v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export const config = {
  superAdminEmails: parseSuperAdmins(process.env.SUPER_ADMIN_EMAILS),
  ownerDatabaseUrl: process.env.DATABASE_URL ?? 'postgres://fourpillars:fourpillars@localhost:5433/fourpillars',
  appDatabaseUrl: process.env.APP_DATABASE_URL ?? 'postgres://fourpillars_app:fourpillars_app@localhost:5433/fourpillars',
  // Serverless instances each hold their own pool, so keep it small there.
  dbPoolMax: Number(process.env.DB_POOL_MAX ?? (process.env.VERCEL ? 5 : 20)),
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '127.0.0.1',
  cookieSecure: process.env.NODE_ENV === 'production',
  sessionIdleMinutes: 30,
  sessionAbsoluteHours: 12,
};
