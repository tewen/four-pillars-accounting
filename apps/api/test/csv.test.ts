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

describe('BNK-01 import with a signed debit/credit column', () => {
  it('keeps signs, includes rows without a balance, and skips rows already imported', async () => {
    const s = await signup();
    const csv = [
      'Date,Description,Debit/Credit,Balance,Name',
      '2026-03-12,"TOWN OFFICE, PURCHASE",-1000.0,9250.5,TOWN OFFICE',
      '2026-03-11,Outbound Check 101,-55.25,,',
      '2026-03-10,Mobile Deposit abc123,305.75,,',
    ].join('\r\n') + '\r\n';
    const url = `/api/bank-accounts/${s.bankAccountId}`;
    expect(await s.post(`${url}/import`, { csv })).toMatchObject({ inserted: 3, duplicates: 0, errors: [] });
    const { lines } = await s.get(`${url}/lines`);
    const amounts = Object.fromEntries(lines.map((l: any) => [l.description, Number(l.amount)]));
    expect(amounts).toEqual({ 'TOWN OFFICE, PURCHASE': -1000, 'Outbound Check 101': -55.25, 'Mobile Deposit abc123': 305.75 });
    expect(await s.post(`${url}/import`, { csv })).toMatchObject({ inserted: 0, duplicates: 3 });
  });
});
