// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Vercel Function entry point, bundled by scripts/build-vercel.mjs. Unlike server.ts it never runs
 * migrations: those need the owner connection, which the deployed app is not given.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from './app.js';
import { assertTenantIsolation } from './lib/db.js';

async function start() {
  if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL is not set');
  await assertTenantIsolation();
  // Vercel overwrites X-Forwarded-For, so it is safe to take the client IP from it.
  const app = await buildApp({ logger: true, trustProxy: true });
  await app.ready();
  return app;
}

let starting: ReturnType<typeof start> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    starting ??= start();
    const app = await starting;
    app.server.emit('request', req, res);
  } catch (e) {
    starting = null; // retry on the next request
    console.error('API failed to start:', (e as Error).message);
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'The service is unavailable' } }));
  }
}
