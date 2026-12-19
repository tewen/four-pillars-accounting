// SPDX-License-Identifier: AGPL-3.0-only
import { buildApp } from './app.js';
import { migrate } from './migrate.js';
import { config } from './config.js';

await migrate(config.ownerDatabaseUrl, (m) => console.log(`[migrate] ${m}`));
const app = await buildApp({ logger: true });
await app.listen({ port: config.port, host: config.host });
