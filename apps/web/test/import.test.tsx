// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ImportModal } from '../src/pages/Bank';
import { mockApi, renderApp } from './helpers';

const PREVIEW = 'POST /api/bank-accounts/b1/import/preview';
const IMPORT = 'POST /api/bank-accounts/b1/import';
const none = { date: null, amount: null, debit: null, credit: null, description: null, payee: null, reference: null, id: null };
const guess = { ...none, date: 0, description: 1, amount: 2 };
const row = { row: 2, date: '2026-03-12', description: 'Town office', amount: '-1000.00', payee: null, reference: null, error: null };
const preview = (over = {}) => ({ header: ['When', 'What', 'Movement', 'Who'], mapping: guess, dateFormat: 'auto', ready: true, warnings: [], rowCount: 7, errorCount: 0, rows: [row], ...over });
const csv = 'When,What,Movement,Who\n2026-03-12,Town office,-1000.00,Clerk';

function open() {
  renderApp(<ImportModal bank={{ id: 'b1', name: 'Checking' }} onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('Pasted CSV'), { target: { value: csv } });
  fireEvent.click(screen.getByText('Continue'));
}
const select = (label: string) => screen.getByLabelText<HTMLSelectElement>(label);
const importButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Import \d/ });

describe('statement import', () => {
  it('shows the guessed columns and a preview, and imports only after confirmation', async () => {
    const calls = mockApi({ [PREVIEW]: { body: preview() }, [IMPORT]: { body: { inserted: 7, duplicates: 0, errors: [] } } });
    open();
    await screen.findByText('First five rows, as they will be imported');
    expect(select('Date').selectedOptions[0].text).toBe('When');
    expect(select('Amount').selectedOptions[0].text).toBe('Movement');
    const cells = within(screen.getByRole('table')).getAllByRole('cell').map((c) => c.textContent);
    expect(cells.slice(1)).toEqual(['Town office', '', '1,000.00']); // money out
    expect(calls.map((c) => c.route)).toEqual([PREVIEW]);

    await waitFor(() => expect(importButton().disabled).toBe(false));
    fireEvent.click(importButton());
    expect((await screen.findByRole('status')).textContent).toMatch(/Imported 7 new lines/);
    expect(calls.at(-1)).toEqual({ route: IMPORT, body: { csv, mapping: guess, dateFormat: 'auto', invertSign: false } });
  });

  it('updates the preview when a column changes, and imports with that choice', async () => {
    const calls = mockApi({
      [PREVIEW]: (b) => ({ body: b.mapping?.payee === 3 ? preview({ mapping: b.mapping, rows: [{ ...row, payee: 'Clerk' }] }) : preview() }),
      [IMPORT]: { body: { inserted: 1, duplicates: 0, errors: [] } },
    });
    open();
    await screen.findByText('Town office');
    fireEvent.change(select('Payee'), { target: { value: '3' } });
    await screen.findByText('Clerk');
    await waitFor(() => expect(importButton().disabled).toBe(false));
    fireEvent.click(importButton());
    await screen.findByRole('status');
    expect(calls.at(-1)!.body.mapping).toEqual({ ...guess, payee: 3 });
  });

  it('cannot import until the date and amount are chosen', async () => {
    mockApi({ [PREVIEW]: { body: preview({ mapping: { ...none, date: 0 }, ready: false }) } });
    open();
    await screen.findByText('Choose the date and amount columns to continue.');
    expect(importButton().disabled).toBe(true);
  });

  it('offers separate columns for money in and out', async () => {
    const calls = mockApi({ [PREVIEW]: (b) => ({ body: preview(b.mapping ? { mapping: b.mapping, ready: false } : {}) }) });
    open();
    await screen.findByText('Town office');
    fireEvent.change(select('Amounts are in'), { target: { value: 'split' } });
    expect(screen.queryByLabelText('Amount')).toBeNull();
    fireEvent.change(select('Money out'), { target: { value: '2' } });
    await waitFor(() => expect(calls.at(-1)!.body.mapping).toEqual({ ...guess, amount: null, debit: 2 }));
  });

  it('shows warnings and why a file could not be read', async () => {
    mockApi({ [PREVIEW]: { body: preview({ warnings: ['Check the dates.'], errorCount: 2 }) } });
    open();
    await screen.findByText('Check the dates.');
    expect(screen.queryByText(/2 rows will be skipped/)).not.toBeNull();
    expect(importButton().textContent).toBe('Import 5 rows');
  });

  it('stays on the first step when the file is not a statement', async () => {
    mockApi({ [PREVIEW]: { status: 400, body: { error: { message: 'The file needs a header row' } } } });
    open();
    expect((await screen.findByRole('alert')).textContent).toBe('The file needs a header row');
    expect(screen.queryByLabelText('Statement file')).not.toBeNull();
  });
});
