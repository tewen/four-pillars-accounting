// SPDX-License-Identifier: AGPL-3.0-only
export const config = {
  ownerDatabaseUrl: process.env.DATABASE_URL ?? 'postgres://fourpillars:fourpillars@localhost:5433/fourpillars',
  appDatabaseUrl: process.env.APP_DATABASE_URL ?? 'postgres://fourpillars_app:fourpillars_app@localhost:5433/fourpillars',
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '127.0.0.1',
  cookieSecure: process.env.NODE_ENV === 'production',
  sessionIdleMinutes: 30,
  sessionAbsoluteHours: 12,
};
