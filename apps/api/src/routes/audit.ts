// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId } from '../lib/route.js';
import { many, one } from '../lib/db.js';
import { verifyAuditChain, audit } from '../lib/audit.js';
import { actor } from '../lib/context.js';

export default async function auditRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/audit', 'read', undefined, async ({ db, query }) => many(db, `
    SELECT a.id, a.seq, a.action, a.object_type, a.object_id, a.before, a.after, a.at, a.actor_type, a.hash, u.name AS actor_name
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
     WHERE ($1::text IS NULL OR a.object_type = $1) AND ($2::uuid IS NULL OR a.object_id = $2) AND ($3::bigint IS NULL OR a.seq < $3)
     ORDER BY a.seq DESC LIMIT 200`, [query.objectType || null, query.objectId || null, query.cursor ? Number(query.cursor) : null]));

  route(app, 'get', '/api/audit/verify', 'read', undefined, async ({ db, ctx }) => verifyAuditChain(db, ctx.orgId));

  route(app, 'get', '/api/notes', 'read', undefined, async ({ db, query }) => many(db, `
    SELECT n.*, u.name AS author_name FROM notes n LEFT JOIN users u ON u.id = n.created_by WHERE n.object_type = $1 AND n.object_id = $2 ORDER BY n.created_at`,
    [query.objectType, query.objectId]));

  route(app, 'post', '/api/notes', 'read', z.object({ objectType: z.string().min(1), objectId: zId, body: z.string().min(1).max(5000) }), async ({ db, ctx, body }) => {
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
