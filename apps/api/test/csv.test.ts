// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { guessMapping } from '../src/lib/csv.js';
import { signup } from './helpers.js';

describe('CSV column detection', () => {
  it('reads one signed debit/credit column as the amount', () => {
    for (const name of ['Debit/Credit', 'debit / credit', 'Credit/Debit']) {
      expect(guessMapping(['Date', 'Description', name, 'Balance'])).toEqual({ date: 0, description: 1, amount: 2 });
    }
  });

  it('prefers a real amount column, since debit/credit may then only hold the words', () => {
    expect(guessMapping(['Date', 'Debit/Credit', 'Amount']).amount).toBe(2);
  });

  it('prefers separate debit and credit columns', () => {
    const m = guessMapping(['Date', 'Debit/Credit', 'Debit', 'Credit']);
    expect(m).toMatchObject({ debit: 2, credit: 3 });
    expect(m.amount).toBeUndefined();
  });
});

/**
 * One made-up sample per bank layout we support. To add a bank, add its header and a few rows here.
 * Every sample holds the same three transactions, so only the layout differs.
 */
const FORMATS: { name: string; dateFormat?: string; invertSign?: boolean; rows: string[] }[] = [
  { name: 'signed amount', rows: [
    'Date,Description,Amount',
    '2026-03-12,"TOWN OFFICE, PURCHASE",-1000.00', '2026-03-11,Outbound Check 101,-55.25', '2026-03-10,Mobile Deposit abc123,305.75'] },
  { name: 'signed Debit/Credit, with balance missing on some rows', rows: [
    'Date,Description,Debit/Credit,Balance,Name,Additional information',
    '2026-03-12,"TOWN OFFICE, PURCHASE",-1000.0,9250.5,TOWN OFFICE,PURCHASE', '2026-03-11,Outbound Check 101,-55.25,,,', '2026-03-10,Mobile Deposit abc123,305.75,,,'] },
  { name: 'separate debit and credit columns', rows: [
    'Posting Date,Details,Debit,Credit',
    '03/12/2026,"TOWN OFFICE, PURCHASE",1000.00,', '03/11/2026,Outbound Check 101,55.25,', '03/10/2026,Mobile Deposit abc123,,305.75'] },
  { name: 'currency symbols and parentheses', rows: [
    'Transaction Date,Description,Amount',
    '03/12/2026,"TOWN OFFICE, PURCHASE","($1,000.00)"', '03/11/2026,Outbound Check 101,($55.25)', '03/10/2026,Mobile Deposit abc123,$305.75'] },
  { name: 'day-first dates', dateFormat: 'DMY', rows: [
    'Date,Narrative,Paid out,Paid in',
    '12/03/2026,"TOWN OFFICE, PURCHASE",1000.00,', '11/03/2026,Outbound Check 101,55.25,', '10/03/2026,Mobile Deposit abc123,,305.75'] },
  { name: 'card statement with spending as positive', invertSign: true, rows: [
    'Trans Date,Description,Amount',
    '2026-03-12,"TOWN OFFICE, PURCHASE",1000.00', '2026-03-11,Outbound Check 101,55.25', '2026-03-10,Mobile Deposit abc123,-305.75'] },
];

describe('BNK-01 bank CSV layouts', () => {
  it.each(FORMATS)('imports: $name', async ({ rows, dateFormat, invertSign }) => {
    const s = await signup();
    const url = `/api/bank-accounts/${s.bankAccountId}`;
    const body = { csv: rows.join('\r\n') + '\r\n', dateFormat, invertSign };
    expect(await s.post(`${url}/import`, body)).toMatchObject({ inserted: 3, duplicates: 0, errors: [] });
    const { lines } = await s.get(`${url}/lines`);
    const got = lines.map((l: any) => [l.date, l.description, Number(l.amount)]).sort();
    expect(got).toEqual([
      ['2026-03-10', 'Mobile Deposit abc123', 305.75],
      ['2026-03-11', 'Outbound Check 101', -55.25],
      ['2026-03-12', 'TOWN OFFICE, PURCHASE', -1000],
    ]);
    expect(await s.post(`${url}/import`, body)).toMatchObject({ inserted: 0, duplicates: 3 });
  });

  it('names the columns it found when a layout is not supported', async () => {
    const s = await signup();
    const r = await s.raw('POST', `/api/bank-accounts/${s.bankAccountId}/import`, { csv: 'Date,Description,Movement\n2026-03-10,X,5' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toBe('Could not find an amount column (or debit/credit columns). Columns in this file: Date, Description, Movement');
    expect((await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`)).lines).toEqual([]);
  });
});
