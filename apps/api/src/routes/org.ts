// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId } from '../lib/route.js';
import { one, many } from '../lib/db.js';
import { badRequest, notFound, conflict, forbidden } from '../lib/errors.js';
import { createEntity, generateFiscalYear } from '../services/setup.js';
import { audit } from '../lib/audit.js';
import { actor } from '../lib/context.js';
import { assertEntity } from '../lib/session.js';
import { ROLES } from '../lib/rbac.js';
import { canCreateUsers, hashPassword } from './auth.js';

export default async function orgRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/entities', 'read', undefined, async ({ db, ctx }) => {
    const rows = await many(db, `SELECT * FROM entities ORDER BY created_at`);
    return ctx.entityScope ? rows.filter((r) => ctx.entityScope!.includes(r.id)) : rows;
  });

  route(app, 'post', '/api/entities', 'entities.manage', z.object({
    name: z.string().min(1), legalName: z.string().optional(), functionalCurrency: z.string().length(3).optional(),
    fiscalYearStartMonth: z.number().int().min(1).max(12).optional(), timezone: z.string().optional(),
    parentEntityId: zId.nullable().optional(), ownershipPct: z.string().optional(),
  }), async ({ db, ctx, body }) => createEntity(db, ctx.orgId, ctx.userId, { ...body, createBankAccount: false }));

  route(app, 'patch', '/api/entities/:entityId', 'entities.manage', z.object({
    name: z.string().min(1).optional(), legalName: z.string().optional(), functionalCurrency: z.string().length(3).optional(),
    timezone: z.string().optional(),
  }), async ({ db, ctx, body, params }) => {
    const before = await one(db, `SELECT * FROM entities WHERE id = $1`, [params.entityId]);
    if (!before) throw notFound('Entity');
    const after = await one(db, `UPDATE entities SET name = coalesce($2,name), legal_name = coalesce($3,legal_name),
      functional_currency = coalesce($4,functional_currency), timezone = coalesce($5,timezone) WHERE id = $1 RETURNING *`,
      [params.entityId, body.name, body.legalName, body.functionalCurrency?.toUpperCase(), body.timezone]);
    await audit(db, actor(ctx), 'entity.updated', 'entity', params.entityId, before, after);
    return after;
  });

  route(app, 'get', '/api/entities/:entityId/periods', 'read', undefined, async ({ db, params }) =>
    many(db, `SELECT p.*, u.name AS locked_by_name FROM periods p LEFT JOIN users u ON u.id = p.locked_by WHERE entity_id = $1 ORDER BY start_date DESC`, [params.entityId]));

  route(app, 'post', '/api/entities/:entityId/periods/generate', 'periods.lock', z.object({ fiscalYearStartYear: z.number().int().min(1990).max(2100) }),
    async ({ db, ctx, body, params }) => {
      const e = await one(db, `SELECT fiscal_year_start_month FROM entities WHERE id = $1`, [params.entityId]);
      if (!e) throw notFound('Entity');
      const created = await generateFiscalYear(db, ctx.orgId, params.entityId, ctx.userId, body.fiscalYearStartYear, e.fiscal_year_start_month);
      return { created };
    });

  // GL-02: lock changes by Owner/Controller with reason
  route(app, 'patch', '/api/periods/:id', 'periods.lock', z.object({ status: z.enum(['OPEN', 'SOFT_LOCKED', 'LOCKED']), reason: z.string().optional() }),
    async ({ db, ctx, body, params }) => {
      const p = await one(db, `SELECT * FROM periods WHERE id = $1`, [params.id]);
      if (!p) throw notFound('Period');
      assertEntity(ctx, p.entity_id);
      if (body.status !== 'OPEN' && !body.reason?.trim()) throw badRequest('A reason is required to lock a period', 'reason');
      const after = await one(db, `UPDATE periods SET status = $2, lock_reason = $3, locked_by = CASE WHEN $2 = 'OPEN' THEN NULL ELSE $4::uuid END,
        locked_at = CASE WHEN $2 = 'OPEN' THEN NULL ELSE now() END WHERE id = $1 RETURNING *`, [params.id, body.status, body.reason ?? null, ctx.userId]);
      await audit(db, actor(ctx), 'period.status_changed', 'period', p.id, { status: p.status }, { status: body.status, reason: body.reason ?? null });
      return after;
    });

  route(app, 'get', '/api/members', 'read', undefined, async ({ db }) =>
    many(db, `SELECT m.id, m.role, m.entity_scope, m.created_at, u.id AS user_id, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY m.created_at`));

  // Simple invite for self-hosting: creates the user with a temporary password if new.
  route(app, 'post', '/api/members', 'members.manage', z.object({
    email: z.string().email().transform((s) => s.toLowerCase()), name: z.string().min(1), role: z.enum(ROLES as [string, ...string[]]),
    password: z.string().min(8).optional(), entityScope: z.array(zId).nullable().optional(),
  }), async ({ db, ctx, body }) => {
    let u = await one(db, `SELECT id FROM users WHERE email = $1`, [body.email]);
    if (!u) {
      if (!(await canCreateUsers(ctx.userId, db))) throw forbidden('Only a super admin can create accounts. You can add people who already have one.');
      if (!body.password) throw badRequest('Password is required for a new user', 'password');
      u = await one(db, `INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id`, [body.email, body.name, await hashPassword(body.password)]);
    }
    const exists = await one(db, `SELECT 1 FROM memberships WHERE user_id = $1`, [u.id]);
    if (exists) throw conflict('That user is already a member');
    const m = await one(db, `INSERT INTO memberships (org_id, user_id, role, entity_scope, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [ctx.orgId, u.id, body.role, body.entityScope ?? null, ctx.userId]);
    await audit(db, actor(ctx), 'member.added', 'membership', m.id, null, { email: body.email, role: body.role, entityScope: body.entityScope ?? null });
    return m;
  });

  route(app, 'patch', '/api/members/:id', 'members.manage', z.object({ role: z.enum(ROLES as [string, ...string[]]).optional(), entityScope: z.array(zId).nullable().optional() }),
    async ({ db, ctx, body, params }) => {
      const before = await one(db, `SELECT * FROM memberships WHERE id = $1`, [params.id]);
      if (!before) throw notFound('Member');
      if (before.user_id === ctx.userId && body.role && body.role !== 'OWNER') throw badRequest('You cannot change your own role');
      const after = await one(db, `UPDATE memberships SET role = coalesce($2, role), entity_scope = CASE WHEN $4 THEN $3::uuid[] ELSE entity_scope END WHERE id = $1 RETURNING *`,
        [params.id, body.role ?? null, body.entityScope ?? null, body.entityScope !== undefined]);
      await audit(db, actor(ctx), 'member.updated', 'membership', params.id, before, after);
      return after;
    });
}
