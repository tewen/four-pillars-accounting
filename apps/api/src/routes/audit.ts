// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId } from '../lib/route.js';
import { many, one, type Db } from '../lib/db.js';
import { assertAllEntities, assertEntity } from '../lib/session.js';
import { notFound } from '../lib/errors.js';
import { verifyAuditChain, audit } from '../lib/audit.js';
import { actor, type Ctx } from '../lib/context.js';

// How to find the entity a noted record belongs to. NULL means the whole organization shares it.
const RECORD_ENTITY: Record<string, string> = {
  entity: 'SELECT id AS entity_id FROM entities WHERE id = $1',
  period: 'SELECT entity_id FROM periods WHERE id = $1',
  journal_entry: 'SELECT entity_id FROM journal_entries WHERE id = $1',
  document: 'SELECT entity_id FROM documents WHERE id = $1',
  payment: 'SELECT entity_id FROM payments WHERE id = $1',
  bank_account: 'SELECT entity_id FROM bank_accounts WHERE id = $1',
  bank_statement_line: 'SELECT entity_id FROM bank_statement_lines WHERE id = $1',
  contact: 'SELECT NULL AS entity_id FROM contacts WHERE id = $1',
  account: 'SELECT NULL AS entity_id FROM accounts WHERE id = $1',
  item: 'SELECT NULL AS entity_id FROM items WHERE id = $1',
  dimension: 'SELECT NULL AS entity_id FROM dimensions WHERE id = $1',
  dimension_value: 'SELECT NULL AS entity_id FROM dimension_values WHERE id = $1',
  tax_rate: 'SELECT NULL AS entity_id FROM tax_rates WHERE id = $1',
};

/** Members limited to some entities get 404 for records of the others, and for types not listed above. */
async function assertRecord(db: Db, ctx: Ctx, objectType: string, objectId: string) {
  if (!ctx.entityScope) return;
  const sql = Object.hasOwn(RECORD_ENTITY, objectType) ? RECORD_ENTITY[objectType] : null;
  const record = sql ? await one(db, sql, [objectId]) : null;
  if (!record) throw notFound('Record');
  if (record.entity_id) assertEntity(ctx, record.entity_id);
}

export default async function auditRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/audit', 'read', undefined, async ({ db, ctx, query }) => {
    assertAllEntities(ctx);
    return many(db, `
    SELECT a.id, a.seq, a.action, a.object_type, a.object_id, a.before, a.after, a.at, a.actor_type, a.hash, u.name AS actor_name
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
     WHERE ($1::text IS NULL OR a.object_type = $1) AND ($2::uuid IS NULL OR a.object_id = $2) AND ($3::bigint IS NULL OR a.seq < $3)
     ORDER BY a.seq DESC LIMIT 200`, [query.objectType || null, query.objectId || null, query.cursor ? Number(query.cursor) : null]);
  });

  route(app, 'get', '/api/audit/verify', 'read', undefined, async ({ db, ctx }) => {
    assertAllEntities(ctx);
    return verifyAuditChain(db, ctx.orgId);
  });

  route(app, 'get', '/api/notes', 'read', undefined, async ({ db, ctx, query }) => {
    await assertRecord(db, ctx, query.objectType, query.objectId);
    return many(db, `
    SELECT n.*, u.name AS author_name FROM notes n LEFT JOIN users u ON u.id = n.created_by WHERE n.object_type = $1 AND n.object_id = $2 ORDER BY n.created_at`,
    [query.objectType, query.objectId]);
  });

  route(app, 'post', '/api/notes', 'read', z.object({ objectType: z.string().min(1), objectId: zId, body: z.string().min(1).max(5000) }), async ({ db, ctx, body }) => {
    await assertRecord(db, ctx, body.objectType, body.objectId);
    const n = await one(db, `INSERT INTO notes (org_id, object_type, object_id, body, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [ctx.orgId, body.objectType, body.objectId, body.body, ctx.userId]);
    await audit(db, actor(ctx), 'note.added', body.objectType, body.objectId, null, { body: body.body });
    return n;
  });

  // "/" global search (UX principle 3)
  route(app, 'get', '/api/search', 'read', undefined, async ({ db, ctx, query }) => {
    const q = (query.q ?? '').trim();
    if (!q) return [];
    const scope = ctx.entityScope;
    const contacts = await many(db, `SELECT id, name, is_customer, is_supplier FROM contacts WHERE name ILIKE '%' || $1 || '%' ORDER BY lower(name) LIMIT 8`, [q]);
    const docs = await many(db, `SELECT d.id, d.type, d.number, d.reference, d.total, d.status, d.entity_id, c.name AS contact_name FROM documents d JOIN contacts c ON c.id = d.contact_id
      WHERE d.status <> 'DELETED' AND (d.number ILIKE '%' || $1 || '%' OR d.reference ILIKE '%' || $1 || '%' OR c.name ILIKE '%' || $1 || '%') ORDER BY d.date DESC LIMIT 10`, [q]);
    const accounts = await many(db, `SELECT id, code, name, type FROM accounts WHERE status = 'ACTIVE' AND (code ILIKE $1 || '%' OR name ILIKE '%' || $1 || '%') ORDER BY code LIMIT 8`, [q]);
    return [
      ...contacts.map((c) => ({ kind: 'contact', id: c.id, title: c.name, subtitle: [c.is_customer && 'Customer', c.is_supplier && 'Supplier'].filter(Boolean).join(' · ') })),
      ...docs.filter((d) => !scope || scope.includes(d.entity_id)).map((d) => ({ kind: 'document', id: d.id, title: `${d.number ?? d.reference ?? '(no number)'} · ${d.contact_name}`, subtitle: `${d.type} · ${d.status} · ${d.total}` })),
      ...accounts.map((a) => ({ kind: 'account', id: a.id, title: `${a.code} ${a.name}`, subtitle: a.type })),
    ];
  });
}
