// SPDX-License-Identifier: AGPL-3.0-only
import { dec, round, sum, statusAfterPayment } from '@fourpillars/ledger';
import { type Db, one, many } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { actor, type Ctx } from '../lib/context.js';
import { postEntry, reverseEntry, systemAccountId, type EntryLineInput } from './ledger.js';

export interface PaymentInput {
  type: 'RECEIVE' | 'SPEND';
  contactId: string;
  date: string;
  bankAccountId: string;
  amount: string;
  fxRate?: string;
  reference?: string | null;
  allocations: { documentId: string; amount: string }[];
}

/**
 * AR-02 / spec 6.3: record a payment, allocate to open documents, post one JE.
 * Overpayments go to Customer Credits (receive) or Supplier Prepayments (spend).
 * Foreign-currency settlement differences post to realized FX gain/loss (6.4).
 */
export async function recordPayment(db: Db, ctx: Ctx, entityId: string, input: PaymentInput) {
  const bank = await one(db, `SELECT * FROM bank_accounts WHERE id = $1 AND entity_id = $2`, [input.bankAccountId, entityId]);
  if (!bank) throw badRequest('Bank account not found in this entity', 'bankAccountId');
  const entity = await one(db, `SELECT functional_currency FROM entities WHERE id = $1`, [entityId]);
  const currency = bank.currency.trim();
  const functional = entity.functional_currency.trim();
  if (currency !== functional && !input.fxRate) throw badRequest(`Exchange rate required for ${currency}`, 'fxRate');
  const fxRate = currency === functional ? '1' : input.fxRate!;
  const amount = round(dec(input.amount));
  if (amount.lte(0)) throw badRequest('Amount must be positive', 'amount');

  const docType = input.type === 'RECEIVE' ? 'INVOICE' : 'BILL';
  const docs = input.allocations.length
    ? await many(db, `SELECT * FROM documents WHERE id = ANY($1::uuid[]) FOR UPDATE`, [input.allocations.map((a) => a.documentId)])
    : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  if (new Set(input.allocations.map((a) => a.documentId)).size !== input.allocations.length) throw badRequest('Each document can be listed only once', 'allocations');
  for (const a of input.allocations) {
    const d = byId.get(a.documentId);
    if (!d || d.entity_id !== entityId) throw badRequest('Document not found', 'allocations');
    if (d.type !== docType) throw badRequest(`${input.type === 'RECEIVE' ? 'Received' : 'Spent'} money can only be applied to ${docType.toLowerCase()}s`, 'allocations');
    if (d.contact_id !== input.contactId) throw badRequest(`${d.number ?? 'Document'} belongs to a different contact`, 'allocations');
    if (!['AWAITING_PAYMENT', 'PARTIALLY_PAID'].includes(d.status)) throw conflict(`${d.number ?? 'Document'} is not awaiting payment (status ${d.status})`);
    if (d.currency.trim() !== currency) throw badRequest(`${d.number ?? 'Document'} is in ${d.currency}; pay it from a ${d.currency} account`, 'allocations');
    if (dec(a.amount).lte(0) || dec(a.amount).gt(dec(d.amount_due))) throw badRequest(`Allocation to ${d.number ?? 'document'} must be between 0 and ${d.amount_due}`, 'allocations');
  }
  const allocated = sum(input.allocations.map((a) => a.amount));
  if (allocated.gt(amount)) throw badRequest('Allocations exceed the payment amount', 'allocations');
  const overpayment = amount.minus(allocated);

  const p = await one(db, `INSERT INTO payments (org_id, entity_id, type, contact_id, date, bank_account_id, amount, currency, fx_rate, overpayment, reference, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [ctx.orgId, entityId, input.type, input.contactId, input.date, bank.id, amount.toFixed(2), currency, fxRate, overpayment.toFixed(2), input.reference ?? null, ctx.userId]);

  const receive = input.type === 'RECEIVE';
  const control = await systemAccountId(db, ctx.orgId, receive ? 'AR' : 'AP');
  const lines: EntryLineInput[] = [
    { accountId: bank.account_id, [receive ? 'debit' : 'credit']: amount.toFixed(2), currency, fxRate, contactId: input.contactId, description: input.reference ?? null },
  ];
  for (const a of input.allocations) {
    const d = byId.get(a.documentId)!;
    lines.push({ accountId: control, [receive ? 'credit' : 'debit']: dec(a.amount).toFixed(2), currency, fxRate: d.fx_rate, contactId: input.contactId, description: d.number ?? d.reference });
  }
  if (overpayment.gt(0)) {
    const acct = await systemAccountId(db, ctx.orgId, receive ? 'CUSTOMER_CREDITS' : 'SUPPLIER_PREPAYMENTS');
    lines.push({ accountId: acct, [receive ? 'credit' : 'debit']: overpayment.toFixed(2), currency, fxRate, contactId: input.contactId, description: 'Overpayment' });
  }
  const je = await postEntry(db, ctx, {
    entityId, date: input.date, memo: `${receive ? 'Payment received' : 'Payment sent'}${input.reference ? ` · ${input.reference}` : ''}`,
    sourceType: 'PAYMENT', sourceId: p.id, lines, residualSubtype: currency !== functional ? 'FX_GAIN_LOSS' : undefined,
  });
  await db.query(`UPDATE payments SET journal_entry_id = $2 WHERE id = $1`, [p.id, je.id]);

  for (const a of input.allocations) {
    const d = byId.get(a.documentId)!;
    const paid = dec(d.amount_paid).plus(dec(a.amount));
    const s = statusAfterPayment(d.total, paid, d.amount_credited);
    await db.query(`INSERT INTO payment_allocations (org_id, payment_id, document_id, amount, base_amount, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [ctx.orgId, p.id, d.id, dec(a.amount).toFixed(2), round(dec(a.amount).times(dec(d.fx_rate))).toFixed(2), ctx.userId]);
    await db.query(`UPDATE documents SET amount_paid = $2, amount_due = $3, status = $4 WHERE id = $1`, [d.id, paid.toFixed(2), s.amountDue.toFixed(2), s.status]);
  }
  await audit(db, actor(ctx), 'payment.recorded', 'payment', p.id, null, { amount: amount.toFixed(2), allocations: input.allocations, overpayment: overpayment.toFixed(2) });
  return { ...p, journal_entry_id: je.id };
}

export async function voidPayment(db: Db, ctx: Ctx, id: string) {
  const p = await one(db, `SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [id]);
  if (!p) throw notFound('Payment');
  if (ctx.entityScope && !ctx.entityScope.includes(p.entity_id)) throw notFound('Payment');
  if (p.status !== 'POSTED') throw conflict('Payment is already voided');
  const linked = await one(db, `SELECT 1 FROM match_links WHERE journal_entry_id = $1`, [p.journal_entry_id]);
  if (linked) throw conflict('This payment is reconciled to a bank line; unreconcile it first');
  const rev = await reverseEntry(db, ctx, p.journal_entry_id, null, 'Void payment');
  const allocs = await many(db, `SELECT * FROM payment_allocations WHERE payment_id = $1`, [id]);
  for (const a of allocs) {
    const d = await one(db, `SELECT * FROM documents WHERE id = $1 FOR UPDATE`, [a.document_id]);
    const paid = dec(d.amount_paid).minus(dec(a.amount));
    const s = statusAfterPayment(d.total, paid, d.amount_credited);
    await db.query(`UPDATE documents SET amount_paid = $2, amount_due = $3, status = $4 WHERE id = $1`, [d.id, paid.toFixed(2), s.amountDue.toFixed(2), s.status]);
  }
  await db.query(`UPDATE payments SET status = 'VOIDED', void_journal_entry_id = $2 WHERE id = $1`, [id, rev.id]);
  await audit(db, actor(ctx), 'payment.voided', 'payment', id, { status: 'POSTED' }, { status: 'VOIDED' });
}
