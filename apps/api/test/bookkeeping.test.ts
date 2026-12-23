// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterAll } from 'vitest';
import { signup, login, contact, getApp, today, type Session } from './helpers.js';
import { closePool } from '../src/lib/db.js';

const Y = today().slice(0, 4);
const d = (md: string) => `${Y}-${md}`;

afterAll(async () => {
  await (await getApp()).close();
  await closePool();
});

async function invoice(s: Session, contactId: string, lines: { amount: string; account: string; taxRateId?: string }[], extra: Record<string, unknown> = {}) {
  return s.post(`/api/entities/${s.entityId}/documents`, {
    type: 'INVOICE', contactId, date: d('03-01'), dueDate: d('03-08'), action: 'approve',
    lines: lines.map((l) => ({ description: 'Line', quantity: '1', unitPrice: l.amount, accountId: s.accounts[l.account], taxRateId: l.taxRateId ?? null })),
    ...extra,
  });
}

const balanceOf = (tb: any, code: string) => {
  const l = tb.lines.find((x: any) => x.code === code);
  return l ? (Number(l.debit) ? l.debit : `-${l.credit}`) : '0';
};

describe('E1.2 invoices, credit notes, payments (spec 6.3)', () => {
  it('approval posts one balanced JE: Dr AR / Cr revenue per line / Cr tax', async () => {
    const s = await signup();
    const c = await contact(s, 'Acme Corp');
    const taxRates = await s.get('/api/tax-rates');
    const ny = taxRates.find((t: any) => t.name.startsWith('Sales Tax')).id;
    const inv = await invoice(s, c.id, [{ amount: '199.99', account: '4000', taxRateId: ny }]);
    expect(inv.status).toBe('AWAITING_PAYMENT');
    expect(inv.tax_total).toBe('17.7500'); // spec 6.10
    expect(inv.total).toBe('217.7400');
    const full = await s.get(`/api/documents/${inv.id}`);
    const je = full.journal;
    expect(je.lines.map((l: any) => [l.account_code, l.base_debit, l.base_credit])).toEqual([
      ['1100', '217.7400', '0.0000'], ['4000', '0.0000', '199.9900'], ['2100', '0.0000', '17.7500']]);
  });

  it('partial payment, credit note, cash basis split', async () => {
    const s = await signup();
    const c = await contact(s, 'Beta LLC');
    const inv = await invoice(s, c.id, [{ amount: '600', account: '4200' }, { amount: '400', account: '4100' }]);
    expect(inv.number).toBe('INV-0001');
    // Payment 500: Dr Bank 500 / Cr AR 500; PARTIALLY_PAID, due 500
    const p = await s.post(`/api/entities/${s.entityId}/payments`, { type: 'RECEIVE', contactId: c.id, date: d('03-10'), bankAccountId: s.bankAccountId, amount: '500', allocations: [{ documentId: inv.id, amount: '500' }] });
    let doc = await s.get(`/api/documents/${inv.id}`);
    expect(doc.status).toBe('PARTIALLY_PAID');
    expect(doc.amount_due).toBe('500.0000');
    const pje = await s.get(`/api/journals/${p.journal_entry_id}`);
    expect(pje.lines.map((l: any) => [l.account_code, l.base_debit, l.base_credit])).toEqual([['1000', '500.0000', '0.0000'], ['1100', '0.0000', '500.0000']]);

    // Cash basis: payment 500 -> services 300, subscriptions 200
    const cash = await s.get(`/api/entities/${s.entityId}/reports/profit-and-loss?from=${d('01-01')}&to=${d('12-31')}&basis=CASH`);
    expect(cash.revenue.rows.map((r: any) => [r.code, r.total])).toEqual([['4100', '200.00'], ['4200', '300.00']]);
    const accrual = await s.get(`/api/entities/${s.entityId}/reports/profit-and-loss?from=${d('01-01')}&to=${d('12-31')}`);
    expect(accrual.revenue.total).toBe('1000.00');

    // Credit note 100: Dr Revenue 100 / Cr AR 100; allocation reduces due to 400 with no extra JE
    const cn = await s.post(`/api/entities/${s.entityId}/documents`, { type: 'CREDIT_NOTE', contactId: c.id, date: d('03-12'), action: 'approve', lines: [{ description: 'Discount', quantity: '1', unitPrice: '100', accountId: s.accounts['4200'] }] });
    const cnFull = await s.get(`/api/documents/${cn.id}`);
    expect(cnFull.journal.lines.map((l: any) => [l.account_code, l.base_debit, l.base_credit])).toEqual([['1100', '0.0000', '100.0000'], ['4200', '100.0000', '0.0000']]);
    const jesBefore = (await s.get(`/api/entities/${s.entityId}/journals`)).items.length;
    await s.post(`/api/documents/${cn.id}/allocate`, { documentId: inv.id, amount: '100', date: d('03-12') });
    expect((await s.get(`/api/entities/${s.entityId}/journals`)).items.length).toBe(jesBefore);
    doc = await s.get(`/api/documents/${inv.id}`);
    expect(doc.amount_due).toBe('400.0000');
    expect((await s.get(`/api/documents/${cn.id}`)).status).toBe('PAID');

    // Voiding a paid (or part-paid) invoice fails
    expect((await s.raw('POST', `/api/documents/${inv.id}/void`)).status).toBe(409);

    // TB and BS balance; aged AR shows 400 open
    const tb = await s.get(`/api/entities/${s.entityId}/reports/trial-balance?asOf=${d('12-31')}`);
    expect(tb.balanced).toBe(true);
    expect(balanceOf(tb, '1100')).toBe('400.00');
    const bs = await s.get(`/api/entities/${s.entityId}/reports/balance-sheet?asOf=${d('12-31')}`);
    expect(bs.balanced).toBe(true);
    const ar = await s.get(`/api/entities/${s.entityId}/reports/aged-receivables?asOf=${d('12-31')}`);
    expect(ar.total).toBe('400.00');
    expect(ar.totals.d90_plus).toBe('400.00');
    // aging as of before the payment: full 1,000 open and current
    const early = await s.get(`/api/entities/${s.entityId}/reports/aged-receivables?asOf=${d('03-05')}`);
    expect(early.totals.current).toBe('1000.00');
  });

  it('overpayment goes to Customer Credits', async () => {
    const s = await signup();
    const c = await contact(s, 'Gamma Inc');
    const inv = await invoice(s, c.id, [{ amount: '1000', account: '4000' }]);
    const p = await s.post(`/api/entities/${s.entityId}/payments`, { type: 'RECEIVE', contactId: c.id, date: d('03-10'), bankAccountId: s.bankAccountId, amount: '1200', allocations: [{ documentId: inv.id, amount: '1000' }] });
    const je = await s.get(`/api/journals/${p.journal_entry_id}`);
    expect(je.lines.map((l: any) => [l.account_code, l.base_debit, l.base_credit])).toEqual([
      ['1000', '1200.0000', '0.0000'], ['1100', '0.0000', '1000.0000'], ['2150', '0.0000', '200.0000']]);
    expect((await s.get(`/api/documents/${inv.id}`)).status).toBe('PAID');
  });

  it('void an unpaid invoice reverses its JE; voiding a payment reopens the invoice', async () => {
    const s = await signup();
    const c = await contact(s, 'Delta');
    const inv = await invoice(s, c.id, [{ amount: '250', account: '4000' }]);
    const p = await s.post(`/api/entities/${s.entityId}/payments`, { type: 'RECEIVE', contactId: c.id, date: d('03-10'), bankAccountId: s.bankAccountId, amount: '250', allocations: [{ documentId: inv.id, amount: '250' }] });
    await s.post(`/api/payments/${p.id}/void`);
    expect((await s.get(`/api/documents/${inv.id}`)).status).toBe('AWAITING_PAYMENT');
    await s.post(`/api/documents/${inv.id}/void`);
    expect((await s.get(`/api/documents/${inv.id}`)).status).toBe('VOIDED');
    const tb = await s.get(`/api/entities/${s.entityId}/reports/trial-balance?asOf=${d('12-31')}`);
    expect(tb.lines).toEqual([]);
  });

  it('segregation of duties: submitter cannot approve their own document', async () => {
    const s = await signup();
    const c = await contact(s, 'Vendor Co', 'supplier');
    const bill = await s.post(`/api/entities/${s.entityId}/documents`, { type: 'BILL', contactId: c.id, number: 'V-77', date: d('03-01'), action: 'submit',
      lines: [{ description: 'Hosting', quantity: '1', unitPrice: '300', accountId: s.accounts['6600'] }] });
    expect(bill.status).toBe('AWAITING_APPROVAL');
    expect((await s.raw('POST', `/api/documents/${bill.id}/approve`)).status).toBe(403);
    const email = `approver-${Date.now()}@example.test`;
    await s.post('/api/members', { email, name: 'Approver', role: 'APPROVER', password: 'password123' });
    const approver = await login(email, 'password123');
    await approver.post(`/api/documents/${bill.id}/approve`);
    const full = await s.get(`/api/documents/${bill.id}`);
    expect(full.status).toBe('AWAITING_PAYMENT');
    expect(full.journal.lines.map((l: any) => [l.account_code, l.base_debit, l.base_credit])).toEqual([['2000', '0.0000', '300.0000'], ['6600', '300.0000', '0.0000']]);
  });

  it('journal preview matches the posting', async () => {
    const s = await signup();
    const c = await contact(s, 'Preview Co');
    const prev = await s.post(`/api/entities/${s.entityId}/documents/preview`, { type: 'INVOICE', contactId: c.id, date: d('03-01'),
      lines: [{ quantity: '3', unitPrice: '33.33', discountPct: '10', accountId: s.accounts['4000'] }] });
    expect(prev.total).toBe('89.99');
    expect(prev.journal.map((l: any) => [l.accountCode, l.baseDebit, l.baseCredit])).toEqual([['1100', '89.99', '0.00'], ['4000', '0.00', '89.99']]);
  });
});

describe('E1.4 / E1.5 bank import and reconciliation (spec 6.2)', () => {
  const csv = (rows: string[]) => ['Date,Description,Amount,Reference', ...rows].join('\n');

  it('import dedupes on replay and suggests INV-1042 with score 116', async () => {
    const s = await signup();
    const acme = await contact(s, 'Acme Corp');
    const i1042 = await invoice(s, acme.id, [{ amount: '1500', account: '4000' }], { number: 'INV-1042', dueDate: d('03-08') });
    await invoice(s, acme.id, [{ amount: '1500', account: '4000' }], { number: 'INV-1050', dueDate: d('03-12') });
    const file = csv([`${d('03-10')},ACME CORP INV-1042,1500.00,`, `${d('03-11')},Coffee shop,-4.50,`, `${d('03-11')},Coffee shop,-4.50,`]);
    const r1 = await s.post(`/api/bank-accounts/${s.bankAccountId}/import`, { csv: file });
    expect(r1).toMatchObject({ inserted: 3, duplicates: 0 });
    const r2 = await s.post(`/api/bank-accounts/${s.bankAccountId}/import`, { csv: file });
    expect(r2).toMatchObject({ inserted: 0, duplicates: 3 });

    const { lines } = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`);
    const acmeLine = lines.find((l: any) => l.amount === '1500.0000');
    expect(acmeLine.suggestions[0].score).toBe(116);
    expect(acmeLine.suggestions[0].items[0].id).toBe(i1042.id);
    expect(acmeLine.suggestions.find((x: any) => x.score === 96)).toBeTruthy();

    // accept the suggestion -> payment created, invoice PAID, line RECONCILED
    await s.post(`/api/bank-lines/${acmeLine.id}/reconcile`, { action: 'match', targets: [{ type: 'DOCUMENT', id: i1042.id }] });
    expect((await s.get(`/api/documents/${i1042.id}`)).status).toBe('PAID');

    // cash-code the coffee lines
    const coffee = lines.filter((l: any) => l.amount === '-4.5000');
    for (const l of coffee) await s.post(`/api/bank-lines/${l.id}/reconcile`, { action: 'create', accountId: s.accounts['6800'], description: 'Coffee' });
    const after = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`);
    expect(after.lines).toHaveLength(0);
    const banks = await s.get(`/api/entities/${s.entityId}/bank-accounts`);
    // reconciled ledger balance equals statement balance
    expect(banks[0].ledger_balance).toBe(banks[0].statement_balance);
    expect(Number(banks[0].ledger_balance)).toBe(1491);

    // a line is RECONCILED only when links sum exactly to its amount
    await s.post(`/api/bank-accounts/${s.bankAccountId}/import`, { csv: csv([`${d('03-15')},ACME CORP,2000.00,`]) });
    const { lines: l3 } = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`);
    const open1050 = (await s.get(`/api/entities/${s.entityId}/documents?type=INVOICE&status=OPEN`)).items[0];
    const bad = await s.raw('POST', `/api/bank-lines/${l3[0].id}/reconcile`, { action: 'match', targets: [{ type: 'DOCUMENT', id: open1050.id }] });
    expect(bad.status).toBe(400);
    expect((await s.get(`/api/documents/${open1050.id}`)).status).toBe('AWAITING_PAYMENT'); // rolled back

    // unreconcile removes links, not postings
    const rec = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines?state=RECONCILED`);
    const jesBefore = (await s.get(`/api/entities/${s.entityId}/journals`)).items.length;
    await s.post(`/api/bank-lines/${rec.lines[0].id}/unreconcile`);
    expect((await s.get(`/api/entities/${s.entityId}/journals`)).items.length).toBe(jesBefore);
  });

  it('one-to-many: 2,250 from Beta LLC matches {1,000, 1,250}', async () => {
    const s = await signup();
    const beta = await contact(s, 'Beta LLC');
    const a = await invoice(s, beta.id, [{ amount: '1000', account: '4000' }]);
    const b = await invoice(s, beta.id, [{ amount: '1250', account: '4000' }]);
    await invoice(s, beta.id, [{ amount: '900', account: '4000' }]);
    await s.post(`/api/bank-accounts/${s.bankAccountId}/import`, { csv: csv([`${d('05-01')},Beta LLC,2250.00,`]) });
    const { lines } = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`);
    const sug = lines[0].suggestions[0];
    expect(sug.kind).toBe('MULTI');
    expect(sug.items.map((i: any) => i.id).sort()).toEqual([a.id, b.id].sort());
    await s.post(`/api/bank-lines/${lines[0].id}/reconcile`, { action: 'match', targets: sug.items.map((i: any) => ({ type: i.type, id: i.id })) });
    expect((await s.get(`/api/documents/${a.id}`)).status).toBe('PAID');
    expect((await s.get(`/api/documents/${b.id}`)).status).toBe('PAID');
  });

  it('transfers match on both sides', async () => {
    const s = await signup();
    const savings = await s.post(`/api/entities/${s.entityId}/bank-accounts`, { name: 'Savings', code: '1010' });
    await s.post(`/api/bank-accounts/${s.bankAccountId}/import`, { csv: csv([`${d('04-01')},Transfer to savings,-1000.00,`]) });
    await s.post(`/api/bank-accounts/${savings.id}/import`, { csv: csv([`${d('04-01')},Transfer from checking,1000.00,`]) });
    const { lines } = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`);
    await s.post(`/api/bank-lines/${lines[0].id}/reconcile`, { action: 'transfer', toBankAccountId: savings.id });
    const sv = await s.get(`/api/bank-accounts/${savings.id}/lines`);
    expect(sv.lines[0].suggestions[0].items[0].type).toBe('JOURNAL_ENTRY');
    await s.post(`/api/bank-lines/${sv.lines[0].id}/reconcile`, { action: 'match', targets: [{ type: 'JOURNAL_ENTRY', id: sv.lines[0].suggestions[0].items[0].id }] });
    const banks = await s.get(`/api/entities/${s.entityId}/bank-accounts`);
    expect(banks.map((b: any) => b.unreconciled_count)).toEqual([0, 0]);
  });
});

describe('spec 6.4 multi-currency settlement', () => {
  it('EUR invoice at 1.10 settled at 1.08 books a 20 realized loss', async () => {
    const s = await signup();
    const eurBank = await s.post(`/api/entities/${s.entityId}/bank-accounts`, { name: 'EUR Account', code: '1020', currency: 'EUR' });
    const c = await contact(s, 'Euro GmbH');
    const inv = await invoice(s, c.id, [{ amount: '1000', account: '4000' }], { currency: 'EUR', fxRate: '1.10', date: d('01-20') });
    const full = await s.get(`/api/documents/${inv.id}`);
    expect(full.journal.lines[0].base_debit).toBe('1100.0000');
    const p = await s.post(`/api/entities/${s.entityId}/payments`, { type: 'RECEIVE', contactId: c.id, date: d('02-15'), bankAccountId: eurBank.id, amount: '1000', fxRate: '1.08', allocations: [{ documentId: inv.id, amount: '1000' }] });
    const je = await s.get(`/api/journals/${p.journal_entry_id}`);
    expect(je.lines.map((l: any) => [l.account_code, l.base_debit, l.base_credit])).toEqual([
      ['1020', '1080.0000', '0.0000'], ['1100', '0.0000', '1100.0000'], ['8000', '20.0000', '0.0000']]);
  });
});

describe('partial updates leave omitted fields alone', () => {
  it('archiving a contact keeps its customer and supplier flags', async () => {
    const s = await signup();
    const c = await s.post('/api/contacts', { name: 'Both Ways Ltd', isCustomer: true, isSupplier: true });
    const after = await s.patch(`/api/contacts/${c.id}`, { status: 'ARCHIVED' });
    expect(after).toMatchObject({ status: 'ARCHIVED', is_customer: true, is_supplier: true });
  });

  it('updating a draft reference keeps its lines, tax treatment and total', async () => {
    const s = await signup();
    const c = await contact(s, 'Draft Co');
    const doc = await invoice(s, c.id, [{ amount: '250', account: '4000' }], { action: 'save', lineAmountType: 'NO_TAX' });
    await s.put(`/api/documents/${doc.id}`, { reference: 'PO-77' });
    const after = await s.get(`/api/documents/${doc.id}`);
    expect(after).toMatchObject({ status: 'DRAFT', reference: 'PO-77', line_amount_type: 'NO_TAX', total: '250.0000' });
    expect(after.lines).toHaveLength(1);
  });
});
