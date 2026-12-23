// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId, zDate, zMoney, zDims } from '../lib/route.js';
import { one, many } from '../lib/db.js';
import { notFound } from '../lib/errors.js';
import { assertEntity } from '../lib/session.js';
import { createDocument, updateDocument, submitDocument, approveDocument, voidDocument, deleteDocument, allocateCredit, previewPosting, type DocInput } from '../services/documents.js';
import { entryWithLines } from '../services/ledger.js';

const DOC_TYPES = ['INVOICE', 'BILL', 'CREDIT_NOTE', 'SUPPLIER_CREDIT'] as const;
const lineSchema = z.object({
  itemId: zId.nullable().optional(), description: z.string().nullable().optional(),
  quantity: zMoney.default('1'), unitPrice: zMoney.default('0'), discountPct: zMoney.optional(),
  accountId: zId.nullable().optional(), taxRateId: zId.nullable().optional(), dimensions: zDims,
});
const zAction = z.enum(['save', 'submit', 'approve']).default('save');
// Zod applies defaults even to omitted keys of a .partial() schema, so the fields shared with
// PUT carry no defaults; only the create schema does.
const docFields = z.object({
  type: z.enum(DOC_TYPES), contactId: zId, date: zDate, dueDate: zDate.nullable().optional(), number: z.string().nullable().optional(),
  reference: z.string().nullable().optional(), currency: z.string().length(3).optional(), fxRate: zMoney.optional(),
  lineAmountType: z.enum(['EXCLUSIVE', 'INCLUSIVE', 'NO_TAX']), notes: z.string().nullable().optional(),
  lines: z.array(lineSchema),
});
const docSchema = docFields.extend({
  lineAmountType: docFields.shape.lineAmountType.default('EXCLUSIVE'),
  lines: docFields.shape.lines.default([]),
  action: zAction,
});

export default async function documentRoutes(app: FastifyInstance) {
  // Status-tabbed list with counts and totals (UX principle 2)
  route(app, 'get', '/api/entities/:entityId/documents', 'read', undefined, async ({ db, params, query }) => {
    const types = (query.type ?? 'INVOICE').split(',');
    const status = query.status || null;
    const items = await many(db, `
      SELECT d.id, d.type, d.number, d.reference, d.date, d.due_date, d.status, d.currency, d.total, d.amount_due, d.amount_paid, d.contact_id, c.name AS contact_name,
             (d.due_date < current_date AND d.status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')) AS overdue
        FROM documents d JOIN contacts c ON c.id = d.contact_id
       WHERE d.entity_id = $1 AND d.type = ANY($2::text[]) AND d.status <> 'DELETED'
         AND ($3::text IS NULL OR ($3 = 'OPEN' AND d.status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')) OR ($3 = 'OVERDUE' AND d.status IN ('AWAITING_PAYMENT','PARTIALLY_PAID') AND d.due_date < current_date) OR d.status = $3)
         AND ($4::text IS NULL OR d.number ILIKE '%' || $4 || '%' OR d.reference ILIKE '%' || $4 || '%' OR c.name ILIKE '%' || $4 || '%')
         AND ($5::uuid IS NULL OR d.contact_id = $5)
       ORDER BY d.date DESC, d.number DESC NULLS LAST LIMIT 500`, [params.entityId, types, status, query.q || null, query.contactId || null]);
    const tabs = await many(db, `SELECT status, count(*) AS count, coalesce(sum(CASE WHEN status IN ('AWAITING_PAYMENT','PARTIALLY_PAID') THEN amount_due ELSE total END),0) AS total
        FROM documents WHERE entity_id = $1 AND type = ANY($2::text[]) AND status <> 'DELETED' GROUP BY status`, [params.entityId, types]);
    const overdue = await one(db, `SELECT count(*) AS count, coalesce(sum(amount_due),0) AS total FROM documents WHERE entity_id = $1 AND type = ANY($2::text[])
        AND status IN ('AWAITING_PAYMENT','PARTIALLY_PAID') AND due_date < current_date`, [params.entityId, types]);
    return { items, tabs, overdue };
  });

  route(app, 'get', '/api/documents/:id', 'read', undefined, async ({ db, ctx, params }) => {
    const d = await one(db, `SELECT d.*, c.name AS contact_name, c.email AS contact_email, su.name AS submitted_by_name, ap.name AS approved_by_name
        FROM documents d JOIN contacts c ON c.id = d.contact_id LEFT JOIN users su ON su.id = d.submitted_by LEFT JOIN users ap ON ap.id = d.approved_by WHERE d.id = $1`, [params.id]);
    if (!d) throw notFound('Document');
    assertEntity(ctx, d.entity_id);
    const lines = await many(db, `SELECT * FROM document_lines WHERE document_id = $1 ORDER BY line_no`, [params.id]);
    const payments = await many(db, `SELECT p.id, p.date, p.type, p.status, p.reference, pa.amount, p.journal_entry_id FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id WHERE pa.document_id = $1 ORDER BY p.date`, [params.id]);
    const credits = await many(db, `SELECT ca.*, cn.number AS credit_number, doc.number AS document_number FROM credit_allocations ca JOIN documents cn ON cn.id = ca.credit_id JOIN documents doc ON doc.id = ca.document_id
        WHERE ca.document_id = $1 OR ca.credit_id = $1 ORDER BY ca.date`, [params.id]);
    const history = await many(db, `SELECT a.action, a.at, a.after, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.object_id = $1 ORDER BY a.seq`, [params.id]);
    const journal = d.journal_entry_id ? await entryWithLines(db, d.journal_entry_id) : null;
    // AP-01 duplicate check: (vendor, number) and (vendor, amount, date +/- 3 days)
    const duplicates = d.type === 'BILL' ? await many(db, `SELECT id, number, date, total, status FROM documents WHERE type = 'BILL' AND contact_id = $1 AND id <> $2 AND status NOT IN ('DELETED','VOIDED')
        AND ((number IS NOT NULL AND number = $3) OR (total = $4 AND date BETWEEN $5::date - 3 AND $5::date + 3))`, [d.contact_id, d.id, d.number, d.total, d.date]) : [];
    return { ...d, lines, payments, credits, history, journal, duplicates };
  });

  route(app, 'post', '/api/entities/:entityId/documents/preview', 'read', docSchema, async ({ db, ctx, body, params }) =>
    previewPosting(db, ctx, params.entityId, body as DocInput));

  route(app, 'post', '/api/entities/:entityId/documents', 'read', docSchema, async ({ db, ctx, body, params }) => {
    const d = await createDocument(db, ctx, params.entityId, body as DocInput);
    if (body.action === 'submit') await submitDocument(db, ctx, d.id);
    if (body.action === 'approve') await approveDocument(db, ctx, d.id);
    return one(db, `SELECT * FROM documents WHERE id = $1`, [d.id]);
  });

  route(app, 'put', '/api/documents/:id', 'read', docFields.partial().extend({ action: zAction }), async ({ db, ctx, body, params }) => {
    await updateDocument(db, ctx, params.id, body as Partial<DocInput>);
    const d = await one(db, `SELECT status FROM documents WHERE id = $1`, [params.id]);
    if (body.action === 'submit' && d.status === 'DRAFT') await submitDocument(db, ctx, params.id);
    if (body.action === 'approve') await approveDocument(db, ctx, params.id);
    return one(db, `SELECT * FROM documents WHERE id = $1`, [params.id]);
  });

  route(app, 'post', '/api/documents/:id/submit', 'read', undefined, async ({ db, ctx, params }) => { await submitDocument(db, ctx, params.id); return { ok: true }; });
  route(app, 'post', '/api/documents/:id/approve', 'read', undefined, async ({ db, ctx, params }) => { const je = await approveDocument(db, ctx, params.id); return { ok: true, journalEntryId: je.id }; });
  route(app, 'post', '/api/documents/:id/void', 'read', undefined, async ({ db, ctx, params }) => { await voidDocument(db, ctx, params.id); return { ok: true }; });
  route(app, 'delete', '/api/documents/:id', 'read', undefined, async ({ db, ctx, params }) => { await deleteDocument(db, ctx, params.id); });
  route(app, 'post', '/api/documents/:id/allocate', 'read', z.object({ documentId: zId, amount: zMoney, date: zDate.optional() }),
    async ({ db, ctx, body, params }) => { await allocateCredit(db, ctx, params.id, body.documentId, body.amount, body.date); return { ok: true }; });
}
