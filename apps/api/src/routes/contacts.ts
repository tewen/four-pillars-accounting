// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { route, zId, zMoney } from '../lib/route.js';
import { one, many, type Db } from '../lib/db.js';
import { conflict, notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { actor, type Ctx } from '../lib/context.js';

// Zod applies defaults even to omitted keys of a .partial() schema, so the fields shared with
// PATCH carry no defaults; only the create schema does.
const contactFields = z.object({
  name: z.string().trim().min(1),
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  email: z.string().email().nullable().optional().or(z.literal('').transform(() => null)),
  phone: z.string().nullable().optional(),
  address: z.record(z.string(), z.string()).optional(),
  currency: z.string().length(3).nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  defaultSalesAccountId: zId.nullable().optional(),
  defaultPurchaseAccountId: zId.nullable().optional(),
  aliases: z.array(z.string()).optional(),
});
const contactSchema = contactFields.extend({ isCustomer: z.boolean().default(false), isSupplier: z.boolean().default(false) });

const itemSchema = z.object({
  code: z.string().min(1), name: z.string().min(1), description: z.string().nullable().optional(),
  salesPrice: zMoney.nullable().optional(), salesAccountId: zId.nullable().optional(),
  purchasePrice: zMoney.nullable().optional(), purchaseAccountId: zId.nullable().optional(),
  taxRateId: zId.nullable().optional(),
});

/** Contact names are unique in an organization, ignoring case and extra spaces. */
async function assertUniqueName(db: Db, ctx: Ctx, name: string, exceptId: string | null = null) {
  // The lock makes simultaneous requests check one after the other, so both cannot pass.
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('contact-name:' || $1::text))`, [ctx.orgId]);
  const taken = await one(db, `SELECT name, status FROM contacts
    WHERE lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim($1), '\\s+', ' ', 'g')) AND id IS DISTINCT FROM $2::uuid LIMIT 1`, [name, exceptId]);
  if (taken) throw conflict(`A contact named "${taken.name}" already exists${taken.status === 'ARCHIVED' ? ' (archived)' : ''}`);
}

export default async function contactRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/contacts', 'read', undefined, async ({ db, ctx, query }) => many(db, `
    SELECT c.*,
      (SELECT coalesce(sum(amount_due),0) FROM documents d WHERE d.contact_id = c.id AND ($4::uuid[] IS NULL OR d.entity_id = ANY($4)) AND d.type = 'INVOICE' AND d.status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')) AS receivable,
      (SELECT coalesce(sum(amount_due),0) FROM documents d WHERE d.contact_id = c.id AND ($4::uuid[] IS NULL OR d.entity_id = ANY($4)) AND d.type = 'BILL' AND d.status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')) AS payable
    FROM contacts c
    WHERE ($1::text IS NULL OR c.name ILIKE '%' || $1 || '%' OR c.email ILIKE '%' || $1 || '%')
      AND ($2::text IS NULL OR ($2 = 'customers' AND c.is_customer) OR ($2 = 'suppliers' AND c.is_supplier))
      AND ($3::boolean OR c.status = 'ACTIVE')
    ORDER BY lower(c.name) LIMIT 2000`, [query.q || null, query.type || null, query.includeArchived === 'true', ctx.entityScope]));

  route(app, 'get', '/api/contacts/:id', 'read', undefined, async ({ db, ctx, params }) => {
    const c = await one(db, `SELECT * FROM contacts WHERE id = $1`, [params.id]);
    if (!c) throw notFound('Contact');
    const documents = await many(db, `SELECT id, type, number, reference, date, due_date, status, total, amount_due, currency, entity_id FROM documents WHERE contact_id = $1 AND status <> 'DELETED' AND ($2::uuid[] IS NULL OR entity_id = ANY($2)) ORDER BY date DESC LIMIT 200`, [params.id, ctx.entityScope]);
    return { ...c, documents };
  });

  route(app, 'post', '/api/contacts', 'contacts.edit', contactSchema, async ({ db, ctx, body }) => {
    await assertUniqueName(db, ctx, body.name);
    const c = await one(db, `INSERT INTO contacts (org_id, name, is_customer, is_supplier, email, phone, address, currency, payment_terms_days,
        default_sales_account_id, default_purchase_account_id, aliases, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [ctx.orgId, body.name, body.isCustomer, body.isSupplier, body.email ?? null, body.phone ?? null, JSON.stringify(body.address ?? {}),
        body.currency?.toUpperCase() ?? null, body.paymentTermsDays ?? 30, body.defaultSalesAccountId ?? null, body.defaultPurchaseAccountId ?? null, body.aliases ?? [], ctx.userId]);
    await audit(db, actor(ctx), 'contact.created', 'contact', c.id, null, c);
    return c;
  });

  route(app, 'patch', '/api/contacts/:id', 'contacts.edit', contactFields.partial().extend({ status: z.enum(['ACTIVE', 'ARCHIVED']).optional() }),
    async ({ db, ctx, body, params }) => {
      const before = await one(db, `SELECT * FROM contacts WHERE id = $1`, [params.id]);
      if (!before) throw notFound('Contact');
      // Only on a rename, so contacts that already share a name can still be edited.
      if (body.name !== undefined && body.name !== before.name) await assertUniqueName(db, ctx, body.name, params.id);
      const m = { ...before };
      const set = (k: string, v: unknown) => { if (v !== undefined) m[k] = v; };
      set('name', body.name); set('is_customer', body.isCustomer); set('is_supplier', body.isSupplier); set('email', body.email);
      set('phone', body.phone); set('currency', body.currency?.toUpperCase()); set('payment_terms_days', body.paymentTermsDays);
      set('default_sales_account_id', body.defaultSalesAccountId); set('default_purchase_account_id', body.defaultPurchaseAccountId);
      set('aliases', body.aliases); set('status', body.status);
      const after = await one(db, `UPDATE contacts SET name=$2, is_customer=$3, is_supplier=$4, email=$5, phone=$6, address=$7, currency=$8,
          payment_terms_days=$9, default_sales_account_id=$10, default_purchase_account_id=$11, aliases=$12, status=$13 WHERE id = $1 RETURNING *`,
        [params.id, m.name, m.is_customer, m.is_supplier, m.email, m.phone, JSON.stringify(body.address ?? before.address), m.currency,
          m.payment_terms_days, m.default_sales_account_id, m.default_purchase_account_id, m.aliases, m.status]);
      await audit(db, actor(ctx), 'contact.updated', 'contact', params.id, before, after);
      return after;
    });

  // ── Items (ITM-01) ──
  route(app, 'get', '/api/items', 'read', undefined, async ({ db, query }) =>
    many(db, `SELECT * FROM items WHERE ($1::boolean OR status = 'ACTIVE') ORDER BY code`, [query.includeArchived === 'true']));

  route(app, 'post', '/api/items', 'contacts.edit', itemSchema, async ({ db, ctx, body }) => {
    const i = await one(db, `INSERT INTO items (org_id, code, name, description, sales_price, sales_account_id, purchase_price, purchase_account_id, tax_rate_id, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [ctx.orgId, body.code, body.name, body.description ?? null, body.salesPrice ?? null, body.salesAccountId ?? null, body.purchasePrice ?? null,
        body.purchaseAccountId ?? null, body.taxRateId ?? null, ctx.userId]);
    await audit(db, actor(ctx), 'item.created', 'item', i.id, null, i);
    return i;
  });

  route(app, 'patch', '/api/items/:id', 'contacts.edit', itemSchema.partial().extend({ status: z.enum(['ACTIVE', 'ARCHIVED']).optional() }),
    async ({ db, ctx, body, params }) => {
      const before = await one(db, `SELECT * FROM items WHERE id = $1`, [params.id]);
      if (!before) throw notFound('Item');
      const pick = (v: unknown, cur: unknown) => (v === undefined ? cur : v);
      const after = await one(db, `UPDATE items SET code=$2, name=$3, description=$4, sales_price=$5, sales_account_id=$6, purchase_price=$7,
          purchase_account_id=$8, tax_rate_id=$9, status=$10 WHERE id = $1 RETURNING *`,
        [params.id, pick(body.code, before.code), pick(body.name, before.name), pick(body.description, before.description), pick(body.salesPrice, before.sales_price),
          pick(body.salesAccountId, before.sales_account_id), pick(body.purchasePrice, before.purchase_price), pick(body.purchaseAccountId, before.purchase_account_id),
          pick(body.taxRateId, before.tax_rate_id), pick(body.status, before.status)]);
      await audit(db, actor(ctx), 'item.updated', 'item', params.id, before, after);
      return after;
    });
}
