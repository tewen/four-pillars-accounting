// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId, zDate, zMoney, zDims } from '../lib/route.js';
import { many } from '../lib/db.js';
import { notFound } from '../lib/errors.js';
import { postEntry, reverseEntry, verifyLedgerChain, entryWithLines } from '../services/ledger.js';
import { assertEntity } from '../lib/session.js';

const lineSchema = z.object({
  accountId: zId,
  debit: zMoney.optional(),
  credit: zMoney.optional(),
  currency: z.string().length(3).optional(),
  fxRate: zMoney.optional(),
  description: z.string().nullable().optional(),
  contactId: zId.nullable().optional(),
  taxRateId: zId.nullable().optional(),
  dimensions: zDims,
});

export default async function journalRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/entities/:entityId/journals', 'read', undefined, async ({ db, params, query }) => {
    const limit = Math.min(Number(query.limit ?? 100), 500);
    // P6: cursor pagination on journal number (descending)
    const rows = await many(db, `
      SELECT e.id, e.number, e.date, e.memo, e.source_type, e.source_id, e.status, e.reverses_id, e.reversed_by_id, e.posted_at,
             (SELECT sum(base_debit) FROM journal_lines l WHERE l.journal_entry_id = e.id) AS total
        FROM journal_entries e
       WHERE e.entity_id = $1 AND ($2::bigint IS NULL OR e.number < $2)
         AND ($3::text IS NULL OR e.source_type = $3)
         AND ($4::text IS NULL OR e.memo ILIKE '%' || $4 || '%' OR e.number::text = $4)
       ORDER BY e.number DESC NULLS FIRST LIMIT $5`,
      [params.entityId, query.cursor ? Number(query.cursor) : null, query.sourceType || null, query.q || null, limit]);
    return { items: rows, nextCursor: rows.length === limit ? String(rows[rows.length - 1].number) : null };
  });

  route(app, 'get', '/api/journals/:id', 'read', undefined, async ({ db, ctx, params }) => {
    const je = await entryWithLines(db, params.id);
    if (!je) throw notFound('Journal entry');
    assertEntity(ctx, je.entity_id);
    return je;
  });

  // Manual journal: validates and posts in one step.
  route(app, 'post', '/api/entities/:entityId/journals', 'journals.post', z.object({
    date: zDate, memo: z.string().nullable().optional(), autoReverseDate: zDate.nullable().optional(), lines: z.array(lineSchema).min(2),
  }), async ({ db, ctx, body, params }) => {
    const r = await postEntry(db, ctx, { entityId: params.entityId, date: body.date, memo: body.memo, autoReverseDate: body.autoReverseDate, sourceType: 'MANUAL', lines: body.lines });
    if (body.autoReverseDate) {
      await reverseEntry(db, ctx, r.id, body.autoReverseDate, `Auto-reversal of #${r.number}`);
    }
    return entryWithLines(db, r.id);
  });

  route(app, 'post', '/api/journals/:id/reverse', 'journals.post', z.object({ date: zDate.nullable().optional(), memo: z.string().nullable().optional() }),
    async ({ db, ctx, body, params }) => {
      const je = await entryWithLines(db, params.id);
      if (!je) throw notFound('Journal entry');
      assertEntity(ctx, je.entity_id);
      const r = await reverseEntry(db, ctx, params.id, body.date, body.memo);
      return entryWithLines(db, r.id);
    });

  route(app, 'get', '/api/entities/:entityId/journals/verify', 'read', undefined, async ({ db, params }) => verifyLedgerChain(db, params.entityId));
}
