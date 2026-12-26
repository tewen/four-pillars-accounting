// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { signup, contact, getApp, today, type Session } from './helpers.js';
import { closePool } from '../src/lib/db.js';

const Y = today().slice(0, 4);
let s: Session;
let customer: any;
let other: any;

beforeAll(async () => {
  s = await signup();
  customer = await contact(s, 'Customer');
  other = await contact(s, 'Someone else');
});
afterAll(async () => {
  await (await getApp()).close();
  await closePool();
});

const invoice = (amount = '100', extra = {}) => s.post(`/api/entities/${s.entityId}/documents`, {
  type: 'INVOICE', contactId: customer.id, date: `${Y}-03-01`, action: 'approve',
  lines: [{ description: 'Work', unitPrice: amount, accountId: s.accounts['4000'] }], ...extra,
});
const pay = (body: any) => s.raw('POST', `/api/entities/${s.entityId}/payments`, {
  type: 'RECEIVE', contactId: customer.id, date: `${Y}-03-10`, bankAccountId: s.bankAccountId, amount: '100', ...body,
});

describe('payments that must be refused', () => {
  it.each<[string, (inv: any) => any, number]>([
    ['a zero amount', () => ({ amount: '0' }), 400],
    ['a negative amount', () => ({ amount: '-5' }), 400],
    ['more than the invoice is owed', (i) => ({ amount: '150', allocations: [{ documentId: i.id, amount: '101' }] }), 400],
    ['more applied than was paid', (i) => ({ amount: '50', allocations: [{ documentId: i.id, amount: '60' }] }), 400],
    ['the same invoice twice', (i) => ({ amount: '120', allocations: [{ documentId: i.id, amount: '60' }, { documentId: i.id, amount: '60' }] }), 400],
    ["another contact's invoice", (i) => ({ contactId: other.id, allocations: [{ documentId: i.id, amount: '100' }] }), 400],
    ['money spent against an invoice', (i) => ({ type: 'SPEND', allocations: [{ documentId: i.id, amount: '100' }] }), 400],
  ])('%s', async (_name, body, status) => {
    const inv = await invoice();
    const r = await pay(body(inv));
    expect(r.status).toBe(status);
    expect(await s.get(`/api/documents/${inv.id}`)).toMatchObject({ status: 'AWAITING_PAYMENT', amount_due: '100.0000', payments: [] });
  });

  it('a draft, a paid invoice, and a locked period', async () => {
    const draft = await invoice('100', { action: 'save' });
    expect((await pay({ allocations: [{ documentId: draft.id, amount: '100' }] })).status).toBe(409);
    const inv = await invoice();
    expect((await pay({ allocations: [{ documentId: inv.id, amount: '100' }] })).status).toBe(200);
    expect((await pay({ allocations: [{ documentId: inv.id, amount: '100' }] })).status).toBe(409);
    const april = (await s.get(`/api/entities/${s.entityId}/periods`)).find((p: any) => p.start_date === `${Y}-04-01`);
    await s.patch(`/api/periods/${april.id}`, { status: 'LOCKED', reason: 'Closed' });
    expect((await pay({ date: `${Y}-04-10` })).status).toBe(423);
  });

  it("another organization's bank account, invoice or payment", async () => {
    const b = await signup();
    const inv = await invoice();
    expect((await pay({ bankAccountId: b.bankAccountId })).status).toBe(400);
    const theirs = await contact(b, 'Theirs');
    const r = await b.raw('POST', `/api/entities/${b.entityId}/payments`, { type: 'RECEIVE', contactId: theirs.id, date: `${Y}-03-10`, bankAccountId: b.bankAccountId, amount: '100', allocations: [{ documentId: inv.id, amount: '100' }] });
    expect(r.status).toBe(400);
    const p = (await pay({})).body;
    expect((await b.raw('GET', `/api/payments/${p.id}`)).status).toBe(404);
    expect((await b.raw('POST', `/api/payments/${p.id}/void`)).status).toBe(404);
  });
});

describe('payment list and voiding', () => {
  it('lists allocations, and a payment can be voided only once', async () => {
    const inv = await invoice('70');
    const p = (await pay({ amount: '70', reference: 'CHK 9', allocations: [{ documentId: inv.id, amount: '70' }] })).body;
    const listed = (await s.get(`/api/entities/${s.entityId}/payments?type=RECEIVE`)).find((x: any) => x.id === p.id);
    expect(listed).toMatchObject({ contact_name: 'Customer', reconciled: false, allocations: [{ documentId: inv.id, number: inv.number, amount: 70 }] });
    expect((await s.get(`/api/entities/${s.entityId}/payments?type=SPEND`)).map((x: any) => x.id)).not.toContain(p.id);
    await s.post(`/api/payments/${p.id}/void`);
    expect((await s.raw('POST', `/api/payments/${p.id}/void`)).status).toBe(409);
    expect((await s.get(`/api/payments/${p.id}`)).status).toBe('VOIDED');
  });
});

describe('bank lines', () => {
  const bankLine = async (amount: string, description: string) => {
    await s.post(`/api/bank-accounts/${s.bankAccountId}/import`, { csv: `Date,Description,Amount\n${Y}-05-04,${description},${amount}` });
    return (await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`)).lines.find((l: any) => l.description === description);
  };
  const reconcile = (id: string, body: any) => s.raw('POST', `/api/bank-lines/${id}/reconcile`, body);
  const journalOf = async (lineId: string) => {
    const done = (await s.get(`/api/bank-accounts/${s.bankAccountId}/lines?state=RECONCILED`)).lines.find((l: any) => l.id === lineId);
    return s.get(`/api/journals/${done.matches[0].journalEntryId}`);
  };

  it('splits the tax out of a coded line', async () => {
    const t = await s.post('/api/tax-rates', { name: 'Ten', components: [{ name: 'Ten', rate: '0.1' }], liabilityAccountId: s.accounts['2100'] });
    const line = await bankLine('110.00', 'Counter sale');
    expect((await reconcile(line.id, { action: 'create', accountId: s.accounts['4000'], taxRateId: t.id })).status).toBe(200);
    expect((await journalOf(line.id)).lines.map((l: any) => [l.account_code, Number(l.base_debit), Number(l.base_credit)])).toEqual([['1000', 110, 0], ['2100', 0, 10], ['4000', 0, 100]]);
    expect((await reconcile(line.id, { action: 'create', accountId: s.accounts['4000'] })).status).toBe(409);
  });

  it('a matched payment cannot be voided until the line is unreconciled', async () => {
    const inv = await invoice('77');
    const line = await bankLine('77.00', 'Customer paid');
    expect((await reconcile(line.id, { action: 'match', targets: [{ type: 'DOCUMENT', id: inv.id }] })).status).toBe(200);
    const [p] = (await s.get(`/api/documents/${inv.id}`)).payments;
    expect((await s.raw('POST', `/api/payments/${p.id}/void`)).status).toBe(409);
    await s.post(`/api/bank-lines/${line.id}/unreconcile`);
    await s.post(`/api/payments/${p.id}/void`);
    expect((await s.get(`/api/documents/${inv.id}`)).status).toBe('AWAITING_PAYMENT');
  });

  it('one payment cannot explain two bank lines', async () => {
    const p = (await pay({ amount: '33' })).body;
    const target = { action: 'match', targets: [{ type: 'JOURNAL_ENTRY', id: p.journal_entry_id }] };
    const [first, second] = [await bankLine('33.00', 'Deposit one'), await bankLine('33.00', 'Deposit two')];
    expect((await reconcile(first.id, target)).status).toBe(200);
    expect((await reconcile(second.id, target)).status).toBeGreaterThanOrEqual(400);
  });
});
