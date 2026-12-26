// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId, zMoney, zDims } from '../lib/route.js';
import { bankSummaries, createBankAccount, importCsv, previewCsv, listLines, reconcileLine, unreconcileLine, loadBank } from '../services/bank.js';

const zColumn = z.number().int().min(0).nullable();
// Omitted columns are guessed from the header; null means the file has no such column.
const statementSchema = z.object({
  csv: z.string().min(1), dateFormat: z.enum(['auto', 'YMD', 'MDY', 'DMY']).default('auto'), invertSign: z.boolean().default(false),
  mapping: z.object({ date: zColumn, amount: zColumn, debit: zColumn, credit: zColumn, description: zColumn, payee: zColumn, reference: zColumn, id: zColumn }).partial().optional(),
});

export default async function bankRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/entities/:entityId/bank-accounts', 'read', undefined, async ({ db, params }) => bankSummaries(db, params.entityId));

  route(app, 'post', '/api/entities/:entityId/bank-accounts', 'accounts.manage', z.object({
    name: z.string().min(1), code: z.string().min(1), currency: z.string().length(3).optional(), institution: z.string().nullable().optional(),
    mask: z.string().max(8).nullable().optional(), type: z.enum(['BANK', 'CREDIT_CARD']).default('BANK'),
  }), async ({ db, ctx, body, params }) => createBankAccount(db, ctx, params.entityId, body));

  route(app, 'post', '/api/bank-accounts/:id/import/preview', 'bank.code', statementSchema,
    async ({ db, ctx, body, params }) => previewCsv(db, ctx, params.id, body.csv, body));

  route(app, 'post', '/api/bank-accounts/:id/import', 'bank.code', statementSchema,
    async ({ db, ctx, body, params }) => importCsv(db, ctx, params.id, body.csv, body));

  route(app, 'get', '/api/bank-accounts/:id/lines', 'read', undefined, async ({ db, ctx, params, query }) =>
    listLines(db, ctx, params.id, (query.state as any) || 'UNRECONCILED', Math.min(Number(query.limit ?? 200), 500)));

  route(app, 'get', '/api/bank-accounts/:id', 'read', undefined, async ({ db, ctx, params }) => loadBank(db, ctx, params.id));

  route(app, 'post', '/api/bank-lines/:id/reconcile', 'bank.reconcile', z.discriminatedUnion('action', [
    z.object({ action: z.literal('match'), targets: z.array(z.object({ type: z.enum(['DOCUMENT', 'JOURNAL_ENTRY']), id: zId, amount: zMoney.optional() })).min(1) }),
    z.object({ action: z.literal('create'), accountId: zId, contactId: zId.nullable().optional(), description: z.string().nullable().optional(), taxRateId: zId.nullable().optional(), dimensions: zDims }),
    z.object({ action: z.literal('transfer'), toBankAccountId: zId, description: z.string().nullable().optional() }),
  ]), async ({ db, ctx, body, params }) => reconcileLine(db, ctx, params.id, body));

  route(app, 'post', '/api/bank-lines/:id/unreconcile', 'bank.reconcile', undefined, async ({ db, ctx, params }) => { await unreconcileLine(db, ctx, params.id); return { ok: true }; });
}
