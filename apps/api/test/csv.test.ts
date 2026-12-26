// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { guessDateFormat, guessMapping, parseDate } from '../src/lib/csv.js';
import { login, signup } from './helpers.js';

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

describe('statement dates', () => {
  it('settles day or month first for the whole file', () => {
    expect(guessDateFormat(['05/03/2026', '13/03/2026'])).toEqual({ format: 'DMY', ambiguous: false });
    expect(guessDateFormat(['03/05/2026', '03/13/2026'])).toEqual({ format: 'MDY', ambiguous: false });
    expect(guessDateFormat(['03/05/2026', '04/06/2026'])).toEqual({ format: 'auto', ambiguous: true });
    expect(guessDateFormat(['2026-03-05'])).toEqual({ format: 'auto', ambiguous: false });
  });

  it('rejects dates that do not exist', () => {
    expect(parseDate('2026-02-30')).toBeNull();
    expect(parseDate('2028-02-29')).toBe('2028-02-29');
  });
});

describe('BNK-01 import preview', () => {
  const lineCount = async (s: any) => (await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`)).lines.length;

  it('guesses columns and shows the first five rows without saving anything', async () => {
    const s = await signup();
    const csv = ['Date,Description,Debit/Credit', ...Array.from({ length: 7 }, (_, i) => `2026-03-0${i + 1},Row ${i + 1},-${i + 1}.50`)].join('\n');
    const p = await s.post(`/api/bank-accounts/${s.bankAccountId}/import/preview`, { csv });
    expect(p).toMatchObject({ ready: true, rowCount: 7, errorCount: 0, warnings: [], header: ['Date', 'Description', 'Debit/Credit'] });
    expect(p.mapping).toEqual({ date: 0, amount: 2, debit: null, credit: null, description: 1, payee: null, reference: null, id: null });
    expect(p.rows).toHaveLength(5);
    expect(p.rows[0]).toMatchObject({ row: 2, date: '2026-03-01', description: 'Row 1', amount: '-1.50', error: null });
    expect(await lineCount(s)).toBe(0);
  });

  it('lets an unrecognized layout be mapped, and imports what was previewed', async () => {
    const s = await signup();
    const url = `/api/bank-accounts/${s.bankAccountId}/import`;
    const csv = 'When,What,Movement\n05/03/2026,Lunch,12.50\n13/03/2026,Refund,-3.00';
    expect(await s.post(`${url}/preview`, { csv })).toMatchObject({ ready: false, errorCount: 0, mapping: { date: null, amount: null } });
    const opts = { csv, mapping: { date: 0, description: 1, amount: 2 }, invertSign: true };
    const p = await s.post(`${url}/preview`, opts);
    expect(p).toMatchObject({ ready: true, dateFormat: 'DMY' });
    expect(await s.post(url, opts)).toMatchObject({ inserted: 2, errors: [] });
    const { lines } = await s.get(`/api/bank-accounts/${s.bankAccountId}/lines`);
    const pick = (l: any) => [l.date, l.description, Number(l.amount)];
    expect(lines.map(pick).sort()).toEqual(p.rows.map(pick).sort());
    expect(p.rows.map(pick)).toEqual([['2026-03-05', 'Lunch', -12.5], ['2026-03-13', 'Refund', 3]]);
  });

  it('null leaves out a guessed column, and a column outside the file is refused', async () => {
    const s = await signup();
    const url = `/api/bank-accounts/${s.bankAccountId}/import/preview`;
    const csv = 'Date,Description,Amount\n2026-03-10,X,5';
    expect((await s.post(url, { csv, mapping: { description: null } })).rows[0].description).toBeNull();
    expect((await s.raw('POST', url, { csv, mapping: { amount: 9 } })).status).toBe(400);
    expect((await s.raw('POST', url, { csv, mapping: { amount: -1 } })).status).toBe(400);
  });

  it('warns about ambiguous dates, repeated IDs and unreadable rows', async () => {
    const s = await signup();
    const csv = 'Date,Amount,Transaction ID\n03/04/2026,5,A\n03/05/2026,6,A\n,7,B';
    const p = await s.post(`/api/bank-accounts/${s.bankAccountId}/import/preview`, { csv });
    expect(p.warnings).toHaveLength(2);
    expect(p.errorCount).toBe(1);
    expect(p.rows[2].error).toMatch(/date/);
  });

  it('choosing different columns later does not import the same rows twice', async () => {
    const s = await signup();
    const url = `/api/bank-accounts/${s.bankAccountId}/import`;
    const csv = 'Date,Description,Amount,Name\n2026-03-11,Coffee,-4.50,Cafe\n2026-03-11,Coffee,-4.50,Cafe';
    expect(await s.post(url, { csv })).toMatchObject({ inserted: 2 });
    expect(await s.post(url, { csv, mapping: { payee: 3 } })).toMatchObject({ inserted: 0, duplicates: 2 });
    // A third identical purchase in a later file is new.
    expect(await s.post(url, { csv: `${csv}\n2026-03-11,Coffee,-4.50,Cafe`, mapping: { payee: 3 } })).toMatchObject({ inserted: 1, duplicates: 2 });
  });

  it('needs permission, and hides accounts of other organizations', async () => {
    const s = await signup();
    const other = await signup();
    const url = `/api/bank-accounts/${s.bankAccountId}/import/preview`;
    const csv = 'Date,Amount\n2026-03-10,5';
    expect((await other.raw('POST', url, { csv })).status).toBe(404);
    const email = `exec-${Date.now()}@example.test`;
    await s.post('/api/members', { email, name: 'Exec', role: 'EXECUTIVE', password: 'password123' });
    expect((await (await login(email, 'password123')).raw('POST', url, { csv })).status).toBe(403);
  });
});
