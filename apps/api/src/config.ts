export const config = {
  ownerDatabaseUrl: process.env.DATABASE_URL ?? 'postgres://openledger:openledger@localhost:5433/openledger',
  appDatabaseUrl: process.env.APP_DATABASE_URL ?? 'postgres://openledger_app:openledger_app@localhost:5433/openledger',
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '127.0.0.1',
  cookieSecure: process.env.NODE_ENV === 'production',
  sessionIdleMinutes: 30,
  sessionAbsoluteHours: 12,
};
