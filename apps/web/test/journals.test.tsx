// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { me, openApp } from './helpers';

const LIST = 'GET /api/entities/e1/journals';
const POST = 'POST /api/entities/e1/journals';
const verify = { 'GET /api/entities/e1/journals/verify': { body: { ok: true, checked: 3 } } };
const entry = (over = {}) => ({ id: 'j1', number: 7, date: '2026-03-01', memo: 'Accrual', status: 'POSTED', source_type: 'MANUAL', posted_at: '2026-03-01T10:00:00Z', hash: 'abc', reverses_id: null, reversed_by_id: null,
  lines: [{ id: 'l1', account_id: 'a6', account_code: '6600', account_name: 'Hosting', currency: 'USD', fx_rate: '1', debit: '50', credit: '0', base_debit: '50.0000', base_credit: '0' },
    { id: 'l2', account_id: 'a1', account_code: '1000', account_name: 'Checking', currency: 'USD', fx_rate: '1', debit: '0', credit: '50', base_debit: '0', base_credit: '50.0000' }], ...over });
const change = (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

describe('new manual journal', () => {
  const postButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Post journal' });
  const start = async (reply = {}) => {
    const calls = openApp('/journals', { [LIST]: { body: { items: [], nextCursor: null } }, ...verify, [POST]: { body: { id: 'j1' } }, 'GET /api/journals/j1': { body: entry() }, ...reply });
    fireEvent.click(await screen.findByText('+ New journal'));
    await screen.findAllByRole('option', { name: '6600 · Hosting' });
    const [first, second] = screen.getAllByLabelText('Account');
    change(first, 'a6'); change(second, 'a1');
    change(screen.getAllByLabelText('Debit')[0], '50');
    return calls;
  };

  it('can be posted only when debits equal credits', async () => {
    const calls = await start();
    screen.getByText('Out of balance by 50.00');
    expect(postButton().disabled).toBe(true);
    change(screen.getAllByLabelText('Credit')[1], '50');
    expect(screen.queryByText(/Out of balance/)).toBeNull();
    fireEvent.click(postButton());
    await screen.findByText(/Journal #7/);
    expect(calls.find((c) => c.route === POST)!.body.lines).toEqual([
      { accountId: 'a6', debit: '50', description: null, contactId: null, dimensions: {} }, { accountId: 'a1', credit: '50', description: null, contactId: null, dimensions: {} }]);
  });

  it('keeps one side per line and shows why posting failed', async () => {
    await start({ [POST]: { status: 423, body: { error: { message: 'Period is locked' } } } });
    change(screen.getAllByLabelText('Credit')[0], '10');
    expect(screen.getAllByLabelText<HTMLInputElement>('Debit')[0].value).toBe('');
    change(screen.getAllByLabelText('Debit')[1], '10');
    fireEvent.click(postButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Period is locked');
  });
});

describe('journal list', () => {
  it('warns when the ledger chain is broken, and loads more', async () => {
    openApp('/journals', { [LIST]: { body: { items: [entry()], nextCursor: '7' } }, [`${LIST}?cursor=7`]: { body: { items: [entry({ id: 'j0', number: 6, memo: 'Older' })], nextCursor: null } },
      'GET /api/entities/e1/journals/verify': { body: { ok: false, brokenAt: { number: 4 } } } });
    await screen.findByText('Chain broken at #4');
    fireEvent.click(await screen.findByText('Load more'));
    await screen.findByText('Older');
    screen.getByText('Accrual');
  });
});

describe('journal entry', () => {
  beforeEach(() => { vi.stubGlobal('confirm', () => true); });
  const reverse = () => screen.queryByRole('button', { name: 'Reverse' });

  it('reverses a manual entry and opens the reversal', async () => {
    openApp('/journals/j1', { 'GET /api/journals/j1': { body: entry() }, 'POST /api/journals/j1/reverse': { body: { id: 'j2' } }, 'GET /api/journals/j2': { body: entry({ id: 'j2', number: 8, reverses_id: 'j1' }) } });
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse' }));
    await screen.findByText(/Journal #8/);
    expect(reverse()).toBeNull(); // a reversal is not itself reversed
  });

  it.each([['an invoice entry', { source_type: 'INVOICE', source_id: 'd1' }, undefined], ['a reversed entry', { status: 'REVERSED' }, undefined], ['without permission', {}, me({ permissions: ['read'] })]])('does not offer to reverse: %s', async (_n, over, user) => {
    openApp('/journals/j1', { 'GET /api/journals/j1': { body: entry(over) } }, user);
    await screen.findByText(/Journal #7/);
    expect(reverse()).toBeNull();
  });
});
