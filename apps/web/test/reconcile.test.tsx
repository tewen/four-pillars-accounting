// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { me, openApp } from './helpers';

const LINES = 'GET /api/bank-accounts/b1/lines?state=UNRECONCILED';
const item = (id: string, number: string, amount: string) => ({ id, type: 'DOCUMENT', number, amount, contactName: 'Acme', date: '2026-03-01' });
const line = (id: string, amount: string, over = {}) => ({ id, date: '2026-03-10', description: `Line ${id}`, amount, suggestions: [], ...over });
const strong = (id: string) => line(id, '100.0000', { suggestions: [{ score: 116, reason: 'Same amount', items: [item(`d-${id}`, `INV-${id}`, '100.0000')] }] });
const open = (lines: any[], openItems: any[] = [], routes = {}, user?: any) =>
  openApp('/bank/b1', { [LINES]: { body: { bank: { id: 'b1', name: 'Checking', currency: 'USD' }, lines, openItems } }, ...routes }, user);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const REC = (id: string) => `POST /api/bank-lines/${id}/reconcile`;

describe('reconcile', () => {
  it('accepts a suggested match', async () => {
    const calls = open([strong('1')], [], { [REC('1')]: { body: {} } });
    await screen.findByText('INV-1');
    click('OK');
    expect((await screen.findByRole('status')).textContent).toBe('Matched');
    expect(calls.find((c) => c.route === REC('1'))!.body).toEqual({ action: 'match', targets: [{ type: 'DOCUMENT', id: 'd-1' }] });
  });

  it('says how many strong matches could not be reconciled', async () => {
    open([strong('1'), strong('2'), line('3', '5.0000')], [], { [REC('1')]: { body: {} }, [REC('2')]: { status: 409, body: { error: { message: 'Taken' } } } });
    await screen.findByText('INV-1');
    click('Accept 2 strong matches');
    expect((await screen.findByRole('status')).textContent).toBe('Reconciled 1 of 2 lines. Match the rest one at a time.');
  });

  it('matches several open items only when they add up to the line', async () => {
    const calls = open([line('1', '100.0000')], [item('x', 'INV-X', '60.1000'), item('y', 'INV-Y', '39.9000'), item('z', 'BILL-Z', '-100.0000')], { [REC('1')]: { body: {} } });
    await screen.findByText(/Line 1/);
    click('Find & match');
    expect(screen.queryByText('BILL-Z')).toBeNull(); // money out cannot explain money in
    const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Reconcile' });
    fireEvent.click(screen.getByLabelText('Select INV-X'));
    screen.getByText('Selected 60.10 · difference 39.90');
    expect(submit().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Select INV-Y'));
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    await screen.findByRole('status');
    expect(calls.find((c) => c.route === REC('1'))!.body.targets.map((t: any) => t.id)).toEqual(['x', 'y']);
  });

  it('codes a line to an account, and shows why that failed', async () => {
    const calls = open([line('1', '-20.0000')], [], { [REC('1')]: { status: 423, body: { error: { message: 'Period is locked' } } } });
    const box = await screen.findByRole('combobox', { name: 'Account' });
    const ok = () => screen.getByRole<HTMLButtonElement>('button', { name: 'OK' });
    expect(ok().disabled).toBe(true);
    fireEvent.focus(box);
    fireEvent.click(await screen.findByRole('option', { name: '6600 · Hosting' }));
    fireEvent.click(ok());
    expect((await screen.findByRole('alert')).textContent).toBe('Period is locked');
    expect(calls.find((c) => c.route === REC('1'))!.body).toEqual({ action: 'create', accountId: 'a6', contactId: null, description: 'Line 1', taxRateId: null });
  });

  it('records a transfer to another account', async () => {
    const calls = open([line('1', '-20.0000')], [], { [REC('1')]: { body: {} }, 'GET /api/entities/e1/bank-accounts': { body: [{ id: 'b1', name: 'Checking' }, { id: 'b2', name: 'Savings' }] } });
    await screen.findByText(/Line 1/);
    click('Transfer');
    const option = await screen.findByRole('option', { name: 'Savings' });
    expect(screen.queryByRole('option', { name: 'Checking' })).toBeNull();
    fireEvent.change(option.closest('select')!, { target: { value: 'b2' } });
    click('OK');
    await screen.findByRole('status');
    expect(calls.find((c) => c.route === REC('1'))!.body).toEqual({ action: 'transfer', toBankAccountId: 'b2' });
  });

  it('undoes a reconciled line', async () => {
    const calls = open([], [], { 'GET /api/bank-accounts/b1/lines?state=RECONCILED': { body: { bank: { id: 'b1', name: 'Checking' }, openItems: [], lines: [line('1', '5.0000', { matches: [{ journalEntryId: 'j1', sourceType: 'PAYMENT', number: 3 }] })] } }, 'POST /api/bank-lines/1/unreconcile': { body: {} } });
    await screen.findByText(/Nothing to reconcile/);
    click('Reconciled');
    fireEvent.click(await screen.findByText('Unreconcile'));
    await screen.findByText('Unreconciled (postings kept)');
    expect(calls.map((c) => c.route)).toContain('POST /api/bank-lines/1/unreconcile');
  });

  it('offers nothing to someone who can only read', async () => {
    open([strong('1')], [], {}, me({ permissions: ['read'] }));
    await waitFor(() => screen.getByRole('heading', { name: 'Checking' }));
    expect(screen.queryByText('INV-1')).toBeNull();
    expect(screen.queryByRole('button', { name: /Accept|OK|Import/ })).toBeNull();
  });
});

describe('contact and account search', () => {
  const contacts = { 'GET /api/contacts': { body: [{ id: 'c1', name: 'Acme Hosting' }, { id: 'c2', name: 'Beta Ltd' }] } };
  const box = (name: string) => screen.getByRole<HTMLInputElement>('combobox', { name });
  const options = () => [...document.querySelectorAll('.combo-option')].map((o) => o.textContent);
  const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
  const start = async (over = {}, user?: any, amount = '-20.0000') => {
    const calls = open([line('1', amount)], [], { ...contacts, [REC('1')]: { body: {} }, ...over }, user);
    fireEvent.focus(await screen.findByRole('combobox', { name: 'Contact' }));
    await screen.findByRole('option', { name: 'Beta Ltd' });
    return calls;
  };

  it('filters by any part of the name, and by account code', async () => {
    await start();
    expect(options()).toEqual(['Acme Hosting', 'Beta Ltd']);
    type('Contact', 'HOST');
    expect(options()[0]).toBe('Acme Hosting');
    expect(options()).not.toContain('Beta Ltd');
    fireEvent.blur(box('Contact'));
    fireEvent.focus(box('Account'));
    expect(options()).toHaveLength(3);
    type('Account', '660');
    expect(options()).toEqual(['6600 · Hosting']);
    type('Account', '6600 host');
    expect(options()).toEqual(['6600 · Hosting']);
    type('Account', '4000 host'); // every word has to match
    expect(options()).toEqual([]);
    type('Account', 'zzz');
    expect(options()).toEqual([]); // accounts cannot be added here
    screen.getByText('No matches');
  });

  it('works from the keyboard', async () => {
    const calls = await start();
    fireEvent.keyDown(box('Contact'), { key: 'ArrowDown' });
    fireEvent.keyDown(box('Contact'), { key: 'Enter' });
    expect(box('Contact').value).toBe('Beta Ltd');
    expect(options()).toEqual([]);
    type('Account', 'host');
    fireEvent.keyDown(box('Account'), { key: 'Enter' });
    click('OK');
    await screen.findByRole('status');
    expect(calls.find((c) => c.route === REC('1'))!.body).toMatchObject({ contactId: 'c2', accountId: 'a6' });
  });

  it('keeps only a real selection when leaving, and can be cleared', async () => {
    await start();
    fireEvent.click(screen.getByRole('option', { name: 'Beta Ltd' }));
    type('Contact', 'Acm');
    fireEvent.blur(box('Contact'));
    expect(box('Contact').value).toBe('Beta Ltd');
    type('Contact', 'Acm');
    fireEvent.keyDown(box('Contact'), { key: 'Escape' });
    expect([box('Contact').value, options()]).toEqual(['Beta Ltd', []]);
    type('Contact', '');
    fireEvent.blur(box('Contact'));
    expect(box('Contact').value).toBe('');
  });

  it.each([['-20.0000', 'supplier', { isCustomer: false, isSupplier: true }], ['20.0000', 'customer', { isCustomer: true, isSupplier: false }]])('adds a contact for %s as a %s and selects it', async (amount, kind, flags) => {
    let saved = false;
    const calls = await start({
      'POST /api/contacts': () => { saved = true; return { body: { id: 'c9', name: 'New Co' } }; },
      'GET /api/contacts': () => ({ body: [{ id: 'c2', name: 'Beta Ltd' }, ...(saved ? [{ id: 'c9', name: 'New Co' }] : [])] }),
    }, undefined, amount);
    type('Contact', '  New   Co ');
    fireEvent.click(screen.getByRole('option', { name: `+ Add “New Co” as a new ${kind}` }));
    await waitFor(() => expect(box('Contact').value).toBe('New Co'));
    expect(calls.find((c) => c.route === 'POST /api/contacts')!.body).toEqual({ name: 'New Co', ...flags });
    type('Account', '6600');
    fireEvent.click(screen.getByRole('option', { name: '6600 · Hosting' }));
    click('OK');
    await screen.findByRole('status');
    expect(calls.find((c) => c.route === REC('1'))!.body.contactId).toBe('c9');
  });

  it('does not offer to add a name that is already there', async () => {
    await start();
    type('Contact', ' beta  LTD ');
    expect(options()).toEqual(['Beta Ltd']);
  });

  it('shows why a contact could not be added', async () => {
    await start({ 'POST /api/contacts': { status: 409, body: { error: { message: 'A contact named "Zed" already exists (archived)' } } } });
    type('Contact', 'Zed');
    fireEvent.click(screen.getByRole('option', { name: /Add “Zed”/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('already exists');
    expect(box('Contact').value).toBe('');
  });

  it('does not offer adding without permission', async () => {
    await start({}, me({ permissions: ['read', 'bank.code'] }));
    type('Contact', 'Zed');
    expect(options()).toEqual([]);
  });
});
