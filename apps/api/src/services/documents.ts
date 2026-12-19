// SPDX-License-Identifier: AGPL-3.0-only
import { computeTax, dec, round, sum, statusAfterPayment, prepareEntry, addDays, type TaxComponent } from '@fourpillars/ledger';
import { type Db, one, many } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { actor, type Ctx } from '../lib/context.js';
import { require as requirePerm } from '../lib/rbac.js';
import { postEntry, reverseEntry, nextNumber, systemAccountId, type EntryLineInput } from './ledger.js';

export type DocType = 'INVOICE' | 'BILL' | 'CREDIT_NOTE' | 'SUPPLIER_CREDIT';
export const isSales = (t: DocType) => t === 'INVOICE' || t === 'CREDIT_NOTE';
export const isCredit = (t: DocType) => t === 'CREDIT_NOTE' || t === 'SUPPLIER_CREDIT';
const OPEN = ['AWAITING_PAYMENT', 'PARTIALLY_PAID'];

export function permFor(type: DocType, action: 'edit' | 'approve') {
  return `${isSales(type) ? 'sales' : 'purchases'}.${action}` as const;
}

export interface DocLineInput {
  itemId?: string | null; description?: string | null; quantity: string; unitPrice: string; discountPct?: string;
  accountId?: string | null; taxRateId?: string | null; dimensions?: Record<string, string>;
}
export interface DocInput {
  type: DocType; contactId: string; date: string; dueDate?: string | null; number?: string | null; reference?: string | null;
  currency?: string; fxRate?: string; lineAmountType?: 'EXCLUSIVE' | 'INCLUSIVE' | 'NO_TAX'; notes?: string | null; lines: DocLineInput[];
}

/** Compute line amounts, tax and totals (spec 6.10). */
export async function computeDocument(db: Db, input: Pick<DocInput, 'lineAmountType' | 'lines'>) {
  const taxIds = [...new Set(input.lines.map((l) => l.taxRateId).filter(Boolean))] as string[];
  const rates = taxIds.length ? await many(db, `SELECT * FROM tax_rates WHERE id = ANY($1::uuid[])`, [taxIds]) : [];
  const rateMap = new Map(rates.map((r) => [r.id, r]));
  const mode = input.lineAmountType ?? 'EXCLUSIVE';
  const lines = input.lines.map((l) => {
    const gross = round(dec(l.quantity).times(dec(l.unitPrice)).times(dec(1).minus(dec(l.discountPct ?? 0).dividedBy(100))));
    const rate = l.taxRateId ? rateMap.get(l.taxRateId) : null;
    if (l.taxRateId && !rate) throw badRequest('Unknown tax rate', 'lines.taxRateId');
    const comps: TaxComponent[] = rate ? rate.components : [];
    const t = computeTax(gross, comps, mode);
    return { ...l, lineAmount: t.net, taxAmount: t.tax, liabilityAccountId: rate?.liability_account_id ?? null };
  });
  const subtotal = sum(lines.map((l) => l.lineAmount));
  const taxTotal = sum(lines.map((l) => l.taxAmount));
  return { lines, subtotal, taxTotal, total: subtotal.plus(taxTotal) };
}

/** AR-01 / AP-01 postings. Returns journal lines for the approved document. */
export async function buildPosting(db: Db, orgId: string, doc: any, computed: Awaited<ReturnType<typeof computeDocument>>): Promise<EntryLineInput[]> {
  const type = doc.type as DocType;
  const control = await systemAccountId(db, orgId, isSales(type) ? 'AR' : 'AP');
  // +1: the control account is debited (invoice, supplier credit); -1: credited (bill, credit note)
  const controlDebit = type === 'INVOICE' || type === 'SUPPLIER_CREDIT';
  const side = (amount: string, debit: boolean) => (debit ? { debit: amount } : { credit: amount });
  const base = { currency: doc.currency.trim(), fxRate: String(doc.fx_rate ?? doc.fxRate ?? '1') };
  const out: EntryLineInput[] = [];
  if (computed.total.gt(0)) out.push({ accountId: control, ...side(computed.total.toFixed(2), controlDebit), ...base, contactId: doc.contact_id, description: doc.number ?? doc.reference ?? null });
  const taxByAccount = new Map<string, any>();
  for (const l of computed.lines) {
    if (!l.lineAmount.isZero()) {
      if (!l.accountId) throw badRequest('Every line with an amount needs an account', 'lines.accountId');
      const negative = l.lineAmount.isNegative();
      out.push({ accountId: l.accountId, ...side(l.lineAmount.abs().toFixed(2), negative ? controlDebit : !controlDebit), ...base,
        contactId: doc.contact_id, description: l.description ?? null, taxRateId: l.taxRateId ?? null, dimensions: l.dimensions ?? {} });
    }
    if (!l.taxAmount.isZero()) {
      if (!l.liabilityAccountId) throw badRequest('Tax rate has no liability account', 'lines.taxRateId');
      taxByAccount.set(l.liabilityAccountId, (taxByAccount.get(l.liabilityAccountId) ?? dec(0)).plus(l.taxAmount));
    }
  }
  for (const [acct, amt] of taxByAccount) out.push({ accountId: acct, ...side(amt.abs().toFixed(2), amt.isNegative() ? controlDebit : !controlDebit), ...base, contactId: doc.contact_id, description: 'Tax' });
  return out;
}

async function loadDoc(db: Db, ctx: Ctx, id: string) {
  const d = await one(db, `SELECT * FROM documents WHERE id = $1 FOR UPDATE`, [id]);
  if (!d) throw notFound('Document');
  if (ctx.entityScope && !ctx.entityScope.includes(d.entity_id)) throw notFound('Document');
  return d;
}

function docLinesFromRows(rows: any[]): DocLineInput[] {
  return rows.map((r) => ({ itemId: r.item_id, description: r.description, quantity: r.quantity, unitPrice: r.unit_price, discountPct: r.discount_pct, accountId: r.account_id, taxRateId: r.tax_rate_id, dimensions: r.dimensions }));
}

async function writeLines(db: Db, ctx: Ctx, docId: string, computed: Awaited<ReturnType<typeof computeDocument>>) {
  await db.query(`DELETE FROM document_lines WHERE document_id = $1`, [docId]);
  let n = 0;
  for (const l of computed.lines) {
    await db.query(`INSERT INTO document_lines (org_id, document_id, line_no, item_id, description, quantity, unit_price, discount_pct, account_id, tax_rate_id, line_amount, tax_amount, dimensions, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [ctx.orgId, docId, ++n, l.itemId ?? null, l.description ?? null, l.quantity, l.unitPrice, l.discountPct ?? '0', l.accountId ?? null, l.taxRateId ?? null,
        l.lineAmount.toFixed(2), l.taxAmount.toFixed(2), JSON.stringify(l.dimensions ?? {}), ctx.userId]);
  }
}

export async function createDocument(db: Db, ctx: Ctx, entityId: string, input: DocInput) {
  requirePerm(ctx.role, permFor(input.type, 'edit'));
  const entity = await one(db, `SELECT * FROM entities WHERE id = $1`, [entityId]);
  if (!entity) throw notFound('Entity');
  const contact = await one(db, `SELECT * FROM contacts WHERE id = $1`, [input.contactId]);
  if (!contact) throw badRequest('Contact not found', 'contactId');
  const currency = (input.currency ?? contact.currency ?? entity.functional_currency).toUpperCase().trim();
  const functional = entity.functional_currency.trim();
  if (currency !== functional && !input.fxRate) throw badRequest(`Exchange rate required for ${currency}`, 'fxRate');
  const computed = await computeDocument(db, input);
  let number = input.number ?? null;
  if (!number && (input.type === 'INVOICE' || input.type === 'CREDIT_NOTE')) {
    const n = await nextNumber(db, ctx.orgId, entityId, input.type);
    number = `${input.type === 'INVOICE' ? 'INV' : 'CN'}-${String(n).padStart(4, '0')}`;
  }
  const dueDate = input.dueDate ?? (isCredit(input.type) ? null : addDays(input.date, contact.payment_terms_days ?? 30));
  const d = await one(db, `INSERT INTO documents (org_id, entity_id, type, contact_id, number, reference, date, due_date, currency, fx_rate, line_amount_type,
      subtotal, tax_total, total, amount_due, notes, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15,$16) RETURNING *`,
    [ctx.orgId, entityId, input.type, input.contactId, number, input.reference ?? null, input.date, dueDate, currency,
      currency === functional ? '1' : input.fxRate, input.lineAmountType ?? 'EXCLUSIVE', computed.subtotal.toFixed(2), computed.taxTotal.toFixed(2), computed.total.toFixed(2),
      input.notes ?? null, ctx.userId]);
  await writeLines(db, ctx, d.id, computed);
  await audit(db, actor(ctx), 'document.created', 'document', d.id, null, { type: d.type, number: d.number, total: d.total });
  return d;
}

export async function updateDocument(db: Db, ctx: Ctx, id: string, input: Partial<DocInput>) {
  const d = await loadDoc(db, ctx, id);
  requirePerm(ctx.role, permFor(d.type, 'edit'));
  if (!['DRAFT', 'AWAITING_APPROVAL'].includes(d.status)) throw conflict('Only draft or awaiting-approval documents can be edited');
  const lines = input.lines ?? docLinesFromRows(await many(db, `SELECT * FROM document_lines WHERE document_id = $1 ORDER BY line_no`, [id]));
  const lineAmountType = input.lineAmountType ?? d.line_amount_type;
  const computed = await computeDocument(db, { lineAmountType, lines });
  const after = await one(db, `UPDATE documents SET contact_id = coalesce($2, contact_id), date = coalesce($3, date), due_date = coalesce($4, due_date),
      reference = CASE WHEN $5::boolean THEN $6 ELSE reference END, number = coalesce($7, number), line_amount_type = $8,
      notes = CASE WHEN $9::boolean THEN $10 ELSE notes END, fx_rate = coalesce($11, fx_rate),
      subtotal = $12, tax_total = $13, total = $14, amount_due = $14 WHERE id = $1 RETURNING *`,
    [id, input.contactId ?? null, input.date ?? null, input.dueDate ?? null, input.reference !== undefined, input.reference ?? null, input.number ?? null,
      lineAmountType, input.notes !== undefined, input.notes ?? null, input.fxRate ?? null, computed.subtotal.toFixed(2), computed.taxTotal.toFixed(2), computed.total.toFixed(2)]);
  await writeLines(db, ctx, id, computed);
  await audit(db, actor(ctx), 'document.updated', 'document', id, { total: d.total, status: d.status }, { total: after.total });
  return after;
}

export async function submitDocument(db: Db, ctx: Ctx, id: string) {
  const d = await loadDoc(db, ctx, id);
  requirePerm(ctx.role, permFor(d.type, 'edit'));
  if (d.status !== 'DRAFT') throw conflict('Only drafts can be submitted for approval');
  await db.query(`UPDATE documents SET status = 'AWAITING_APPROVAL', submitted_by = $2, submitted_at = now() WHERE id = $1`, [id, ctx.userId]);
  await audit(db, actor(ctx), 'document.submitted', 'document', id, { status: d.status }, { status: 'AWAITING_APPROVAL' });
}

/** Approval posts exactly one balanced journal entry. */
export async function approveDocument(db: Db, ctx: Ctx, id: string) {
  const d = await loadDoc(db, ctx, id);
  requirePerm(ctx.role, permFor(d.type, 'approve'));
  if (!['DRAFT', 'AWAITING_APPROVAL'].includes(d.status)) throw conflict(`Cannot approve a document in status ${d.status}`);
  // S4 segregation of duties: whoever submitted for approval cannot approve
  if (d.status === 'AWAITING_APPROVAL' && d.submitted_by === ctx.userId) throw forbidden('You submitted this document, so someone else must approve it');
  const lines = docLinesFromRows(await many(db, `SELECT * FROM document_lines WHERE document_id = $1 ORDER BY line_no`, [id]));
  if (!lines.length) throw badRequest('Add at least one line before approving');
  const computed = await computeDocument(db, { lineAmountType: d.line_amount_type, lines });
  if (!computed.total.gt(0)) throw badRequest('Total must be greater than zero to approve');
  const jeLines = await buildPosting(db, ctx.orgId, d, computed);
  const je = await postEntry(db, ctx, { entityId: d.entity_id, date: d.date, memo: `${labelFor(d.type)} ${d.number ?? d.reference ?? ''}`.trim(), sourceType: d.type, sourceId: d.id, lines: jeLines });
  await db.query(`UPDATE documents SET status = 'AWAITING_PAYMENT', journal_entry_id = $2, approved_by = $3, approved_at = now(), amount_due = total WHERE id = $1`, [id, je.id, ctx.userId]);
  await audit(db, actor(ctx), 'document.approved', 'document', id, { status: d.status }, { status: 'AWAITING_PAYMENT', journalEntryId: je.id });
  return je;
}

export async function voidDocument(db: Db, ctx: Ctx, id: string) {
  const d = await loadDoc(db, ctx, id);
  requirePerm(ctx.role, permFor(d.type, 'approve'));
  if (d.status !== 'AWAITING_PAYMENT') throw conflict(d.status === 'PAID' || d.status === 'PARTIALLY_PAID' ? 'Documents with payments or credits cannot be voided; remove them first' : `Cannot void a document in status ${d.status}`);
  if (dec(d.amount_paid).gt(0) || dec(d.amount_credited).gt(0)) throw conflict('Documents with payments or credits cannot be voided');
  const rev = await reverseEntry(db, ctx, d.journal_entry_id, null, `Void ${labelFor(d.type)} ${d.number ?? ''}`.trim());
  await db.query(`UPDATE documents SET status = 'VOIDED', void_journal_entry_id = $2, amount_due = 0 WHERE id = $1`, [id, rev.id]);
  await audit(db, actor(ctx), 'document.voided', 'document', id, { status: d.status }, { status: 'VOIDED', reversalId: rev.id });
}

export async function deleteDocument(db: Db, ctx: Ctx, id: string) {
  const d = await loadDoc(db, ctx, id);
  requirePerm(ctx.role, permFor(d.type, 'edit'));
  if (!['DRAFT', 'AWAITING_APPROVAL'].includes(d.status)) throw conflict('Only drafts can be deleted; void approved documents instead');
  await db.query(`UPDATE documents SET status = 'DELETED', amount_due = 0 WHERE id = $1`, [id]);
  await audit(db, actor(ctx), 'document.deleted', 'document', id, { status: d.status }, { status: 'DELETED' });
}

/** Spec 6.3: credit note allocation reduces amount due; no extra journal entry. */
export async function allocateCredit(db: Db, ctx: Ctx, creditId: string, documentId: string, amount: string, date?: string) {
  const c = await loadDoc(db, ctx, creditId);
  const d = await loadDoc(db, ctx, documentId);
  requirePerm(ctx.role, permFor(c.type, 'approve'));
  const expected = c.type === 'CREDIT_NOTE' ? 'INVOICE' : c.type === 'SUPPLIER_CREDIT' ? 'BILL' : null;
  if (!expected) throw badRequest('Only credit notes can be allocated');
  if (d.type !== expected) throw badRequest(`A ${labelFor(c.type).toLowerCase()} can only be applied to a ${labelFor(expected).toLowerCase()}`);
  if (c.contact_id !== d.contact_id) throw badRequest('Credit and document must be for the same contact');
  if (c.currency !== d.currency || c.entity_id !== d.entity_id) throw badRequest('Credit and document must share entity and currency');
  if (!OPEN.includes(c.status) || !OPEN.includes(d.status)) throw conflict('Both credit and document must be approved and open');
  const a = dec(amount);
  if (a.lte(0)) throw badRequest('Amount must be positive', 'amount');
  if (a.gt(dec(c.amount_due)) || a.gt(dec(d.amount_due))) throw badRequest('Amount exceeds what is open on the credit or the document', 'amount');
  await db.query(`INSERT INTO credit_allocations (org_id, credit_id, document_id, date, amount, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
    [ctx.orgId, creditId, documentId, date ?? new Date().toISOString().slice(0, 10), a.toFixed(2), ctx.userId]);
  for (const doc of [c, d]) {
    const credited = dec(doc.amount_credited).plus(a);
    const s = statusAfterPayment(doc.total, doc.amount_paid, credited);
    await db.query(`UPDATE documents SET amount_credited = $2, amount_due = $3, status = $4 WHERE id = $1`, [doc.id, credited.toFixed(2), s.amountDue.toFixed(2), s.status]);
  }
  await audit(db, actor(ctx), 'credit.allocated', 'document', creditId, null, { documentId, amount: a.toFixed(2) });
}

export function labelFor(t: string) {
  return ({ INVOICE: 'Invoice', BILL: 'Bill', CREDIT_NOTE: 'Credit note', SUPPLIER_CREDIT: 'Supplier credit' } as Record<string, string>)[t] ?? t;
}

/** UX principle 6: journal preview for any document state (no writes). */
export async function previewPosting(db: Db, ctx: Ctx, entityId: string, input: DocInput) {
  const entity = await one(db, `SELECT functional_currency FROM entities WHERE id = $1`, [entityId]);
  if (!entity) throw notFound('Entity');
  const computed = await computeDocument(db, input);
  const doc = { type: input.type, currency: (input.currency ?? entity.functional_currency).trim(), fx_rate: input.fxRate ?? '1', contact_id: input.contactId, number: input.number };
  const totals = { subtotal: computed.subtotal.toFixed(2), taxTotal: computed.taxTotal.toFixed(2), total: computed.total.toFixed(2), lines: computed.lines.map((l) => ({ lineAmount: l.lineAmount.toFixed(2), taxAmount: l.taxAmount.toFixed(2) })) };
  if (!computed.total.gt(0) || computed.lines.some((l) => !l.lineAmount.isZero() && !l.accountId)) return { ...totals, journal: [] };
  const jeLines = await buildPosting(db, ctx.orgId, doc, computed);
  const rounding = await systemAccountId(db, ctx.orgId, 'ROUNDING');
  const prepared = prepareEntry(jeLines, { functionalCurrency: entity.functional_currency.trim(), roundingAccountId: rounding });
  const accts = await many(db, `SELECT id, code, name FROM accounts WHERE id = ANY($1::uuid[])`, [prepared.map((l) => l.accountId)]);
  const am = new Map(accts.map((a) => [a.id, a]));
  return { ...totals, journal: prepared.map((l) => ({ ...l, accountCode: am.get(l.accountId)?.code, accountName: am.get(l.accountId)?.name })) };
}
