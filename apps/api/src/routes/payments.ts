// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId, zDate, zMoney } from '../lib/route.js';
import { many, one } from '../lib/db.js';
import { notFound } from '../lib/errors.js';
import { assertEntity } from '../lib/session.js';
import { recordPayment, voidPayment } from '../services/payments.js';

export default async function paymentRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/entities/:entityId/payments', 'read', undefined, async ({ db, params, query }) => many(db, `
    SELECT p.*, c.name AS contact_name, b.name AS bank_account_name,
      coalesce((SELECT jsonb_agg(jsonb_build_object('documentId', d.id, 'number', coalesce(d.number, d.reference), 'amount', pa.amount)) FROM payment_allocations pa JOIN documents d ON d.id = pa.document_id WHERE pa.payment_id = p.id), '[]') AS allocations,
      EXISTS (SELECT 1 FROM match_links m WHERE m.journal_entry_id = p.journal_entry_id) AS reconciled
    FROM payments p JOIN contacts c ON c.id = p.contact_id JOIN bank_accounts b ON b.id = p.bank_account_id
    WHERE p.entity_id = $1 AND ($2::text IS NULL OR p.type = $2) ORDER BY p.date DESC, p.created_at DESC LIMIT 500`, [params.entityId, query.type || null]));

  route(app, 'get', '/api/payments/:id', 'read', undefined, async ({ db, ctx, params }) => {
    const p = await one(db, `SELECT p.*, c.name AS contact_name FROM payments p JOIN contacts c ON c.id = p.contact_id WHERE p.id = $1`, [params.id]);
    if (!p) throw notFound('Payment');
    assertEntity(ctx, p.entity_id);
    return p;
  });

  route(app, 'post', '/api/entities/:entityId/payments', 'payments.record', z.object({
    type: z.enum(['RECEIVE', 'SPEND']), contactId: zId, date: zDate, bankAccountId: zId, amount: zMoney, fxRate: zMoney.optional(),
    reference: z.string().nullable().optional(), allocations: z.array(z.object({ documentId: zId, amount: zMoney })).default([]),
  }), async ({ db, ctx, body, params }) => recordPayment(db, ctx, params.entityId, body));

  route(app, 'post', '/api/payments/:id/void', 'payments.record', undefined, async ({ db, ctx, params }) => { await voidPayment(db, ctx, params.id); return { ok: true }; });
}
