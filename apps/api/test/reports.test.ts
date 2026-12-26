// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterAll } from 'vitest';
import { signup, contact, getApp, today, type Session } from './helpers.js';
import { closePool } from '../src/lib/db.js';

const Y = Number(today().slice(0, 4));
const d = (md: string, year = Y) => `${year}-${md}`;

afterAll(async () => {
  await (await getApp()).close();
  await closePool();
});

const report = (s: Session, name: string, query: string) => s.get(`/api/entities/${s.entityId}/reports/${name}?${query}`);
const journal = (s: Session, date: string, debit: string, credit: string, amount: string, dimensions = {}) =>
  s.post(`/api/entities/${s.entityId}/journals`, { date, lines: [{ accountId: s.accounts[debit], debit: amount }, { accountId: s.accounts[credit], credit: amount, dimensions }] });
const doc = (s: Session, type: string, contactId: string, amount: string, extra = {}) =>
  s.post(`/api/entities/${s.entityId}/documents`, {
    type, contactId, date: d('03-01'), dueDate: type.includes('CREDIT') ? null : d('03-08'), action: 'approve',
    lines: [{ description: 'Line', unitPrice: amount, accountId: s.accounts[/INVOICE|CREDIT_NOTE/.test(type) ? '4000' : '6600'] }], ...extra,
  });
const pay = (s: Session, type: string, contactId: string, documentId: string, amount: string, date: string) =>
  s.post(`/api/entities/${s.entityId}/payments`, { type, contactId, date, bankAccountId: s.bankAccountId, amount, allocations: [{ documentId, amount }] });

describe('general ledger', () => {
  it('carries the opening balance into a running and closing balance', async () => {
    const s = await signup();
    await journal(s, d('01-10'), '1000', '4000', '500');
    await journal(s, d('02-01'), '1000', '4000', '7'); // first day of the range: a row, not opening balance
    await journal(s, d('02-10'), '6600', '1000', '120');
    await journal(s, d('03-10'), '1000', '4000', '99'); // after the range
    const gl = await report(s, 'general-ledger', `from=${d('02-01')}&to=${d('02-28')}&accountId=${s.accounts['1000']}`);
    expect(gl.accounts).toHaveLength(1);
    const [bank] = gl.accounts;
    expect([bank.openingBalance, bank.closingBalance]).toEqual(['500.00', '387.00']);
    expect(bank.rows.map((r: any) => [r.debit, r.credit, r.balance])).toEqual([['7.00', '0.00', '507.00'], ['0.00', '120.00', '387.00']]);

    const all = await report(s, 'general-ledger', `from=${d('02-01')}&to=${d('02-28')}`);
    expect(all.accounts.map((a: any) => a.code)).toEqual(['1000', '4000', '6600']); // in code order
  });
});

describe('balance sheet', () => {
  it('moves the profit of earlier years into retained earnings', async () => {
    const s = await signup();
    await s.post(`/api/entities/${s.entityId}/periods/generate`, { fiscalYearStartYear: Y - 1 });
    await journal(s, d('11-10', Y - 1), '1000', '4000', '300');
    await journal(s, d('01-10'), '1000', '4000', '200');
    await journal(s, d('01-11'), '6600', '1000', '50');
    const bs = await report(s, 'balance-sheet', `asOf=${d('12-31')}`);
    expect(bs.equity.rows.map((r: any) => [r.name, r.balance])).toEqual([['Retained Earnings', '300.00'], ['Current Year Earnings', '150.00']]);
    expect([bs.assets.total, bs.totalLiabilitiesAndEquity, bs.balanced]).toEqual(['450.00', '450.00', true]);

    const before = await report(s, 'balance-sheet', `asOf=${d('12-31', Y - 1)}`);
    expect(before.equity.rows.map((r: any) => [r.name, r.balance])).toEqual([['Current Year Earnings', '300.00']]);
  });
});

describe('aged payables', () => {
  it('puts bills in the right bucket on its first and last day, and nets supplier credits', async () => {
    const s = await signup();
    const c = await contact(s, 'Supplier', 'supplier');
    await doc(s, 'BILL', c.id, '100');
    const bucket = async (asOf: string) => {
      const r = await report(s, 'aged-payables', `asOf=${asOf}`);
      return Object.entries(r.totals).filter(([, v]) => v !== '0.00').map(([k, v]) => `${k} ${v}`);
    };
    expect(await bucket(d('02-28'))).toEqual([]); // not billed yet
    expect(await bucket(d('03-08'))).toEqual(['current 100.00']);
    expect(await bucket(d('03-09'))).toEqual(['d1_30 100.00']);
    expect(await bucket(d('04-07'))).toEqual(['d1_30 100.00']);
    expect(await bucket(d('04-08'))).toEqual(['d31_60 100.00']);
    expect(await bucket(d('05-07'))).toEqual(['d31_60 100.00']);
    expect(await bucket(d('05-08'))).toEqual(['d61_90 100.00']);
    expect(await bucket(d('06-07'))).toEqual(['d90_plus 100.00']);
    await doc(s, 'SUPPLIER_CREDIT', c.id, '30');
    const r = await report(s, 'aged-payables', `asOf=${d('03-20')}`);
    expect(r.total).toBe('70.00');
    expect((await report(s, 'trial-balance', `asOf=${d('03-20')}`)).lines.find((l: any) => l.code === '2000').credit).toBe('70.00');
    expect((await report(s, 'aged-receivables', `asOf=${d('03-20')}`)).rows).toEqual([]);
  });
});

describe('cash basis', () => {
  const cash = (s: Session, from: string, to: string, extra = '') => report(s, 'profit-and-loss', `from=${from}&to=${to}&basis=CASH${extra}`);

  it('counts bills and invoices when paid, not when issued, and drops voided payments', async () => {
    const s = await signup();
    const customer = await contact(s, 'Customer');
    const supplier = await contact(s, 'Supplier', 'supplier');
    const inv = await doc(s, 'INVOICE', customer.id, '1000');
    const bill = await doc(s, 'BILL', supplier.id, '400');
    await journal(s, d('03-02'), '1000', '4000', '10'); // no document: counts on its own date
    await pay(s, 'RECEIVE', customer.id, inv.id, '250', d('04-05'));
    const spent = await pay(s, 'SPEND', supplier.id, bill.id, '100', d('04-06'));
    const totals = async (from: string, to: string) => { const r = await cash(s, from, to); return [r.revenue.total, r.expenses.total, r.netIncomeTotal]; };
    expect(await totals(d('03-01'), d('03-31'))).toEqual(['10.00', '0.00', '10.00']);
    expect(await totals(d('04-01'), d('04-30'))).toEqual(['250.00', '100.00', '150.00']);
    await s.post(`/api/payments/${spent.id}/void`);
    expect(await totals(d('04-01'), d('04-30'))).toEqual(['250.00', '0.00', '250.00']);
  });

  it('counts a credit note on the day it is applied', async () => {
    const s = await signup();
    const c = await contact(s, 'Customer');
    const inv = await doc(s, 'INVOICE', c.id, '1000');
    const credit = await doc(s, 'CREDIT_NOTE', c.id, '100');
    await s.post(`/api/documents/${credit.id}/allocate`, { documentId: inv.id, amount: '100', date: d('04-02') });
    await pay(s, 'RECEIVE', c.id, inv.id, '900', d('05-05'));
    expect((await cash(s, d('04-01'), d('04-30'))).revenue.total).toBe('0.00'); // 100 of the invoice less 100 credit
    expect((await cash(s, d('05-01'), d('05-31'))).revenue.total).toBe('900.00');
  });

  it('groups and filters by dimension like the accrual report', async () => {
    const s = await signup();
    const c = await contact(s, 'Customer');
    const dim = await s.post('/api/dimensions', { name: 'Team', values: [{ code: 'A', name: 'Alpha' }, { code: 'B', name: 'Beta' }] });
    const values = Object.fromEntries((await s.get('/api/dimensions')).find((x: any) => x.id === dim.id).values.map((v: any) => [v.code, v.id]));
    const line = (unitPrice: string, v?: string) => ({ description: 'L', unitPrice, accountId: s.accounts['4000'], dimensions: v ? { [dim.id]: values[v] } : {} });
    const inv = await doc(s, 'INVOICE', c.id, '0', { lines: [line('600', 'A'), line('300', 'B'), line('100')] });
    await pay(s, 'RECEIVE', c.id, inv.id, '500', d('03-10'));
    const range = [d('01-01'), d('12-31')] as const;
    const grouped = await cash(s, ...range, `&groupBy=${dim.id}`);
    expect(grouped.columns.map((x: any) => x.name)).toEqual(['Alpha', 'Beta', 'Unassigned']);
    expect(grouped.netIncome).toEqual(['300.00', '150.00', '50.00']);
    expect((await cash(s, ...range, `&dim.${dim.id}=${values.B}`)).netIncomeTotal).toBe('150.00');
    expect((await report(s, 'profit-and-loss', `from=${range[0]}&to=${range[1]}&dim.${dim.id}=${values.B}`)).netIncomeTotal).toBe('300.00');
  });
});

describe('dashboard', () => {
  it('totals what is open, overdue and waiting, and the cash that moved', async () => {
    const s = await signup();
    const customer = await contact(s, 'Customer');
    const supplier = await contact(s, 'Supplier', 'supplier');
    const inv = await doc(s, 'INVOICE', customer.id, '1000');
    await doc(s, 'INVOICE', customer.id, '200', { dueDate: d('03-31') });
    await doc(s, 'INVOICE', customer.id, '5', { action: 'save' });
    await doc(s, 'BILL', supplier.id, '80', { action: 'submit' });
    await pay(s, 'RECEIVE', customer.id, inv.id, '400', d('03-10'));
    const dash = await s.get(`/api/entities/${s.entityId}/dashboard?today=${d('03-20')}`);
    expect(dash.invoices).toMatchObject({ open_count: 2, overdue_count: 1, draft_count: 1 });
    expect([dash.invoices.open_total, dash.invoices.overdue_total].map(Number)).toEqual([800, 600]);
    expect(dash.bills).toMatchObject({ open_count: 0, awaiting_approval_count: 1 });
    expect(dash.cashflow).toEqual([{ month: d('03'), cashIn: '400.00', cashOut: '0.00' }]);
    expect(dash.yearToDate).toEqual({ from: d('01-01'), revenue: '1200.00', expenses: '0.00', netIncome: '1200.00' });
    expect(dash.banks[0]).toMatchObject({ ledger_balance: '400.00', statement_balance: '0.00', to_reconcile: 0 });
  });
});

describe('report dates', () => {
  it.each(['yesterday', `${Y}-02-30`])('refuses %s', async (asOf) => {
    const s = await signup();
    expect((await s.raw('GET', `/api/entities/${s.entityId}/reports/trial-balance?asOf=${asOf}`)).status).toBe(400);
  });
});
