// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { me, openApp } from './helpers';

const R = 'GET /api/entities/e1/reports';
const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent);
const rowOf = (text: string) => cells(screen.getByText(text).closest('tr')!);
const change = (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

afterEach(() => { vi.useRealTimers(); });

describe('reports', () => {
  it('profit and loss switches to cash basis and to columns per dimension', async () => {
    const pl = (over = {}) => ({ body: { columns: [{ id: null, name: 'Total' }], revenue: { rows: [{ accountId: 'a4', code: '4000', name: 'Sales', values: ['900.00'], total: '900.00' }], totals: ['900.00'], total: '900.00' },
      expenses: { rows: [], totals: ['0.00'], total: '0.00' }, netIncome: ['900.00'], netIncomeTotal: '900.00', ...over } });
    const q = `${R}/profit-and-loss?from=2026-01-01&to=2026-06-30`;
    const y = new Date().getFullYear();
    const calls = openApp('/reports/profit-and-loss', {
      'GET /api/dimensions': { body: [{ id: 'dm', name: 'Team', status: 'ACTIVE', values: [] }] },
      [`${q}&basis=ACCRUAL`]: pl(), [`${q}&basis=CASH`]: pl({ netIncomeTotal: '-1250.50' }),
      [`${q}&basis=CASH&groupBy=dm`]: pl({ columns: [{ id: 'v', name: 'Alpha' }, { id: null, name: 'Unassigned' }], netIncome: ['600.00', '300.00'], revenue: { rows: [], totals: ['600.00', '300.00'], total: '900.00' }, expenses: { rows: [], totals: ['0.00', '0.00'], total: '0.00' } }),
    });
    change(await screen.findByLabelText('From'), '2026-01-01');
    change(screen.getByLabelText('To'), '2026-06-30');
    await screen.findByText('4000 · Sales');
    expect(calls.find((c) => c.route.startsWith(R))!.route).toContain(`from=${y}-01-01`);
    change(screen.getByLabelText('Basis'), 'CASH');
    await screen.findByText('(1,250.50)');
    change(screen.getByLabelText('Columns by'), 'dm');
    await screen.findByText('Alpha');
    expect(rowOf('Net income')).toEqual(['Net income', '600.00', '300.00', '900.00']);
  });

  it.each([['2026-03-15', '2025-07-01'], ['2026-07-01', '2026-07-01']])('on %s a July fiscal year starts on %s', async (today, from) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) });
    const calls = openApp('/reports/general-ledger', {}, me({ entities: [{ ...me().entities[0], fiscal_year_start_month: 7 }] }));
    await screen.findByRole('alert');
    expect(calls.find((c) => c.route.startsWith(R))!.route).toContain(`from=${from}&to=${today}`);
  });

  it.each([[true, 'Balanced'], [false, 'Out of balance']])('trial balance shows whether it balances (%s)', async (balanced, label) => {
    const url = `${R}/trial-balance?asOf=2026-06-30`;
    openApp('/reports/trial-balance', { [url]: { body: { balanced, totalDebit: '10.00', totalCredit: '10.00', lines: [{ accountId: 'a1', code: '1000', name: 'Checking', debit: '10.00', credit: '0.00' }] } } });
    change(await screen.findByLabelText('As of'), '2026-06-30');
    await screen.findByText(label);
    expect(rowOf('1000 · Checking')).toEqual(['1000 · Checking', '10.00', '']);
  });

  it('general ledger shows opening, running and closing balances for the linked account', async () => {
    openApp('/reports/general-ledger?accountId=a1&from=2026-02-01&to=2026-02-28', { [`${R}/general-ledger?from=2026-02-01&to=2026-02-28&accountId=a1`]: { body: { accounts: [{ accountId: 'a1', code: '1000', name: 'Checking', openingBalance: '500.00', closingBalance: '380.00',
      rows: [{ date: '2026-02-10', number: 2, journalEntryId: 'j2', sourceType: 'BILL', sourceId: 'd2', contact: 'Host Co', description: 'Hosting', debit: '0.00', credit: '120.00', balance: '380.00' }] }] } } });
    await screen.findByText('Closing balance');
    expect(rowOf('Opening balance')).toEqual(['Opening balance', '500.00']);
    expect(rowOf('#2').slice(3)).toEqual(['Host Co · Hosting', '', '120.00', '380.00']);
    expect(screen.getByRole('link', { name: 'Bill' }).getAttribute('href')).toBe('/documents/d2');
  });

  it('aged receivables shows each bucket', async () => {
    const buckets = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];
    const row = { current: '0.00', d1_30: '75.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '5.00' };
    openApp('/reports/aged-receivables', { [`${R}/aged-receivables?asOf=2026-06-30`]: { body: { buckets, totals: row, total: '80.00', rows: [{ contactId: 'c1', name: 'Acme', total: '80.00', buckets: row }] } } });
    change(await screen.findByLabelText('As of'), '2026-06-30');
    await screen.findByText('Acme');
    expect(rowOf('Acme')).toEqual(['Acme', '', '75.00', '', '', '5.00', '80.00']);
  });
});
