// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assertEntity } from '../lib/session.js';
import { route, zId } from '../lib/route.js';
import { one, many } from '../lib/db.js';
import { notFound, conflict, badRequest } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { actor } from '../lib/context.js';

const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;

export default async function settingsRoutes(app: FastifyInstance) {
  // ── Chart of accounts (COA-01) ──
  route(app, 'get', '/api/accounts', 'read', undefined, async ({ db, ctx, query }) => {
    const balancesFor = query.entityId;
    if (balancesFor) assertEntity(ctx, balancesFor);
    return many(db, `
      SELECT a.*, ba.id AS bank_account_id,
        ${balancesFor ? `(SELECT coalesce(sum(l.base_debit - l.base_credit),0) FROM journal_lines l WHERE l.account_id = a.id AND l.entity_id = $2)` : 'NULL'} AS balance,
        EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = a.id) AS has_postings
      FROM accounts a LEFT JOIN bank_accounts ba ON ba.account_id = a.id
      WHERE ($1::boolean OR a.status = 'ACTIVE') ORDER BY a.code`, balancesFor ? [query.includeArchived === 'true', balancesFor] : [query.includeArchived === 'true']);
  });

  route(app, 'post', '/api/accounts', 'accounts.manage', z.object({
    code: z.string().min(1).max(20), name: z.string().min(1), type: z.enum(ACCOUNT_TYPES), subtype: z.string().nullable().optional(),
    description: z.string().nullable().optional(), parentId: zId.nullable().optional(), defaultTaxRateId: zId.nullable().optional(),
  }), async ({ db, ctx, body }) => {
    const a = await one(db, `INSERT INTO accounts (org_id, code, name, type, subtype, description, parent_id, default_tax_rate_id, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [ctx.orgId, body.code, body.name, body.type, body.subtype ?? null, body.description ?? null, body.parentId ?? null, body.defaultTaxRateId ?? null, ctx.userId]);
    await audit(db, actor(ctx), 'account.created', 'account', a.id, null, a);
    return a;
  });

  route(app, 'patch', '/api/accounts/:id', 'accounts.manage', z.object({
    code: z.string().min(1).max(20).optional(), name: z.string().min(1).optional(), type: z.enum(ACCOUNT_TYPES).optional(),
    description: z.string().nullable().optional(), defaultTaxRateId: zId.nullable().optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  }), async ({ db, ctx, body, params }) => {
    const before = await one(db, `SELECT * FROM accounts WHERE id = $1`, [params.id]);
    if (!before) throw notFound('Account');
    const after = await one(db, `UPDATE accounts SET code = coalesce($2, code), name = coalesce($3, name), type = coalesce($4, type),
      description = CASE WHEN $5::boolean THEN $6 ELSE description END, default_tax_rate_id = CASE WHEN $7::boolean THEN $8::uuid ELSE default_tax_rate_id END,
      status = coalesce($9, status) WHERE id = $1 RETURNING *`,
      [params.id, body.code ?? null, body.name ?? null, body.type ?? null, body.description !== undefined, body.description ?? null,
        body.defaultTaxRateId !== undefined, body.defaultTaxRateId ?? null, body.status ?? null]);
    await audit(db, actor(ctx), body.status === 'ARCHIVED' ? 'account.archived' : 'account.updated', 'account', params.id, before, after);
    return after;
  });

  route(app, 'delete', '/api/accounts/:id', 'accounts.manage', undefined, async ({ db, ctx, params }) => {
    const before = await one(db, `SELECT * FROM accounts WHERE id = $1`, [params.id]);
    if (!before) throw notFound('Account');
    await db.query(`DELETE FROM accounts WHERE id = $1`, [params.id]);
    await audit(db, actor(ctx), 'account.deleted', 'account', params.id, before, null);
  });

  // ── Dimensions (DIM-01) ──
  route(app, 'get', '/api/dimensions', 'read', undefined, async ({ db }) => many(db, `
    SELECT d.*, coalesce((SELECT jsonb_agg(v ORDER BY v.code) FROM dimension_values v WHERE v.dimension_id = d.id), '[]') AS values
      FROM dimensions d ORDER BY d.name`));

  route(app, 'post', '/api/dimensions', 'accounts.manage', z.object({
    name: z.string().min(1), requiredForAccountTypes: z.array(z.enum(ACCOUNT_TYPES)).default([]),
    values: z.array(z.object({ code: z.string().min(1), name: z.string().min(1) })).default([]),
  }), async ({ db, ctx, body }) => {
    const d = await one(db, `INSERT INTO dimensions (org_id, name, required_for_account_types, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [ctx.orgId, body.name, body.requiredForAccountTypes, ctx.userId]);
    for (const v of body.values) {
      await db.query(`INSERT INTO dimension_values (org_id, dimension_id, code, name, created_by) VALUES ($1,$2,$3,$4,$5)`, [ctx.orgId, d.id, v.code, v.name, ctx.userId]);
    }
    await audit(db, actor(ctx), 'dimension.created', 'dimension', d.id, null, body);
    return d;
  });

  route(app, 'patch', '/api/dimensions/:id', 'accounts.manage', z.object({
    name: z.string().min(1).optional(), requiredForAccountTypes: z.array(z.enum(ACCOUNT_TYPES)).optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  }), async ({ db, ctx, body, params }) => {
    const before = await one(db, `SELECT * FROM dimensions WHERE id = $1`, [params.id]);
    if (!before) throw notFound('Dimension');
    const after = await one(db, `UPDATE dimensions SET name = coalesce($2,name), required_for_account_types = coalesce($3, required_for_account_types), status = coalesce($4,status) WHERE id = $1 RETURNING *`,
      [params.id, body.name ?? null, body.requiredForAccountTypes ?? null, body.status ?? null]);
    await audit(db, actor(ctx), 'dimension.updated', 'dimension', params.id, before, after);
    return after;
  });

  route(app, 'post', '/api/dimensions/:id/values', 'accounts.manage', z.object({ code: z.string().min(1), name: z.string().min(1), parentId: zId.nullable().optional() }),
    async ({ db, ctx, body, params }) => {
      if (!(await one(db, `SELECT 1 FROM dimensions WHERE id = $1`, [params.id]))) throw notFound('Dimension');
      const v = await one(db, `INSERT INTO dimension_values (org_id, dimension_id, code, name, parent_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [ctx.orgId, params.id, body.code, body.name, body.parentId ?? null, ctx.userId]);
      await audit(db, actor(ctx), 'dimension_value.created', 'dimension_value', v.id, null, v);
      return v;
    });

  route(app, 'patch', '/api/dimension-values/:id', 'accounts.manage', z.object({ name: z.string().min(1).optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional() }),
    async ({ db, ctx, body, params }) => {
      const after = await one(db, `UPDATE dimension_values SET name = coalesce($2,name), status = coalesce($3,status) WHERE id = $1 RETURNING *`, [params.id, body.name ?? null, body.status ?? null]);
      if (!after) throw notFound('Dimension value');
      await audit(db, actor(ctx), 'dimension_value.updated', 'dimension_value', params.id, null, after);
      return after;
    });

  // ── Tax rates (TAX-01, manual rates) ──
  const component = z.object({ name: z.string().min(1), rate: z.string().regex(/^\d+(\.\d+)?$/), isCompound: z.boolean().default(false) });
  route(app, 'get', '/api/tax-rates', 'read', undefined, async ({ db }) => many(db, `SELECT * FROM tax_rates ORDER BY name`));
  route(app, 'post', '/api/tax-rates', 'settings.manage', z.object({
    name: z.string().min(1), type: z.enum(['OUTPUT', 'INPUT', 'EXEMPT', 'REVERSE_CHARGE']).default('OUTPUT'),
    components: z.array(component).default([]), liabilityAccountId: zId.nullable().optional(),
  }), async ({ db, ctx, body }) => {
    if (body.components.length && !body.liabilityAccountId) throw badRequest('A liability account is required when the rate has components', 'liabilityAccountId');
    const t = await one(db, `INSERT INTO tax_rates (org_id, name, type, components, liability_account_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [ctx.orgId, body.name, body.type, JSON.stringify(body.components), body.liabilityAccountId ?? null, ctx.userId]);
    await audit(db, actor(ctx), 'tax_rate.created', 'tax_rate', t.id, null, t);
    return t;
  });
  route(app, 'patch', '/api/tax-rates/:id', 'settings.manage', z.object({ name: z.string().optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional() }),
    async ({ db, ctx, body, params }) => {
      const t = await one(db, `UPDATE tax_rates SET name = coalesce($2,name), status = coalesce($3,status) WHERE id = $1 RETURNING *`, [params.id, body.name ?? null, body.status ?? null]);
      if (!t) throw notFound('Tax rate');
      await audit(db, actor(ctx), 'tax_rate.updated', 'tax_rate', t.id, null, t);
      return t;
    });
  void conflict;
}
