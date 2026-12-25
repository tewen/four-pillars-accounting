// SPDX-License-Identifier: AGPL-3.0-only
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { AppError, fromPg } from './lib/errors.js';
import { zodError } from './lib/route.js';
import { ZodError } from 'zod';
import authRoutes from './routes/auth.js';
import orgRoutes from './routes/org.js';
import settingsRoutes from './routes/settings.js';
import contactRoutes from './routes/contacts.js';
import journalRoutes from './routes/journals.js';
import documentRoutes from './routes/documents.js';
import paymentRoutes from './routes/payments.js';
import bankRoutes from './routes/bank.js';
import reportRoutes from './routes/reports.js';
import auditRoutes from './routes/audit.js';

export async function buildApp(opts: { logger?: boolean; trustProxy?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? false, bodyLimit: 10 * 1024 * 1024 });
  await app.register(cookie);

  app.setErrorHandler((err: any, _req, reply) => {
    const e = err instanceof AppError ? err : err instanceof ZodError ? zodError(err) : fromPg(err);
    if (e) return reply.code(e.status).send({ error: { code: e.code, message: e.message, field: e.field } });
    if (err.validation || err.statusCode === 400) return reply.code(400).send({ error: { code: 'VALIDATION', message: err.message } });
    app.log.error(err);
    if (!opts.logger) console.error(err);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Unexpected error' } });
  });

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes);
  await app.register(orgRoutes);
  await app.register(settingsRoutes);
  await app.register(contactRoutes);
  await app.register(journalRoutes);
  await app.register(documentRoutes);
  await app.register(paymentRoutes);
  await app.register(bankRoutes);
  await app.register(reportRoutes);
  await app.register(auditRoutes);
  return app;
}
