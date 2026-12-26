// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { account, me, openApp } from './helpers';

const tile = { open_count: 0, open_total: '0', overdue_count: 0, overdue_total: '0', draft_count: 0, awaiting_approval_count: 0 };
const dashboard = (over = {}) => ({ body: { banks: [], invoices: tile, bills: tile, cashflow: [], yearToDate: { from: '2026-01-01', revenue: '0', expenses: '0', netIncome: '0' }, ...over } });
const DASH = 'GET /api/entities/e1/dashboard';
const change = (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

describe('app shell', () => {
  it('shows what needs attention on the dashboard', async () => {
    openApp('/', { [DASH]: dashboard({
      banks: [{ id: 'b1', name: 'Checking', currency: 'USD', ledger_balance: '1000.00', statement_balance: '900.00', to_reconcile: 1 }],
      invoices: { ...tile, open_count: 2, open_total: '800', overdue_count: 1, overdue_total: '600' }, cashflow: [{ month: '2026-03', cashIn: '400.10', cashOut: '500.30' }] }) });
    await screen.findByText('1 item to reconcile');
    screen.getByText('600.00 overdue');
    screen.getByText('(100.20)');
  });

  it('asks to sign in without a session', async () => {
    openApp('/', { 'GET /api/auth/me': { status: 401, body: { error: { message: 'Not signed in' } } }, 'GET /api/auth/config': { body: { signupOpen: false } } });
    await screen.findByLabelText(/password/i);
  });

  it('remembers the chosen entity', async () => {
    const two = me({ entities: [me().entities[0], { ...me().entities[0], id: 'e2', name: 'Second Co' }] });
    const calls = openApp('/', { [DASH]: dashboard(), 'GET /api/entities/e2/dashboard': dashboard() }, two);
    change(await screen.findByLabelText('Entity'), 'e2');
    await screen.findByRole('heading', { name: 'Second Co' });
    expect(calls.map((c) => c.route)).toContain('GET /api/entities/e2/dashboard');
    expect(localStorage.getItem('fp.entity.o1')).toBe('e2');
  });

  it('explains when a member has no entity', async () => {
    openApp('/', {}, me({ entities: [] }));
    await screen.findByText(/do not have access to any entity/);
  });

  it('searches with the "/" key and opens a result', async () => {
    openApp('/payments', { 'GET /api/entities/e1/payments': { body: [] }, 'GET /api/search?q=ac': { body: [{ kind: 'contact', id: 'c1', title: 'Acme', subtitle: 'Customer' }] }, 'GET /api/contacts': { body: [] },
      'GET /api/contacts/c1': { body: { id: 'c1', name: 'Acme', documents: [], payment_terms_days: 30 } } });
    const box = await screen.findByLabelText('Search');
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(box);
    change(box, 'ac');
    fireEvent.mouseDown(await screen.findByText('Acme'));
    await screen.findByRole('dialog', { name: 'Acme' });
  });

  it('stops when another tab switched organization', async () => {
    openApp('/', {}, me({ org: { id: 'o2', name: 'Other Co', reporting_currency: 'USD' } }));
    await screen.findByText('You switched to Other Co in another tab.');
  });
});

describe('payments', () => {
  it('shows money out as negative', async () => {
    openApp('/payments', { 'GET /api/entities/e1/payments': { body: [{ id: 'p1', type: 'SPEND', date: '2026-03-01', contact_name: 'Host Co', bank_account_name: 'Checking', status: 'POSTED', reconciled: true, amount: '80.0000', overpayment: '5.0000', currency: 'USD', allocations: [{ documentId: 'd1', number: 'V-1' }] }] } });
    await screen.findByText('(80.00)');
    screen.getByText('+ overpayment');
    screen.getByText('Reconciled');
  });
});

describe('contacts', () => {
  it('saves a new contact with clean values', async () => {
    const calls = openApp('/contacts', { 'GET /api/contacts': { body: [] }, 'POST /api/contacts': { body: { id: 'c2' } } });
    fireEvent.click(await screen.findByText('+ New contact'));
    change(screen.getByLabelText('Name'), 'New Co');
    change(screen.getByLabelText(/aliases/), 'NEWCO, , New Company ');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.route === 'POST /api/contacts')!.body).toMatchObject({ name: 'New Co', email: null, isCustomer: true, isSupplier: false, paymentTermsDays: 30, aliases: ['NEWCO', 'New Company'] });
  });
});

describe('chart of accounts', () => {
  const rows = [account('a2', '2000', 'Payable', 'LIABILITY', { is_system: true, balance: '-70.0000' }), account('a6', '6600', 'Hosting', 'EXPENSE', { has_postings: true, balance: '20.0000' }), account('a7', '6700', 'Unused', 'EXPENSE')];
  const url = 'GET /api/accounts?entityId=e1&includeArchived=false';
  const actions = (name: string) => [...screen.getByText(name).closest('tr')!.querySelectorAll('button')].map((b) => b.textContent);

  it('protects system accounts, archives used ones and deletes only unused ones', async () => {
    const calls = openApp('/accounts', { [url]: { body: rows }, 'DELETE /api/accounts/a7': { status: 409, body: { error: { message: 'Still in use' } } } });
    await screen.findByText('Payable');
    screen.getByText('70.00'); // a liability's credit balance reads as positive
    expect([actions('Payable'), actions('Hosting'), actions('Unused')]).toEqual([[], ['Edit', 'Archive'], ['Edit', 'Delete']]);
    fireEvent.click(screen.getByText('Delete'));
    expect((await screen.findByRole('alert')).textContent).toBe('Still in use');
    expect(calls.map((c) => c.route)).toContain('DELETE /api/accounts/a7');
  });

  it('offers no changes without permission', async () => {
    openApp('/accounts', { [url]: { body: rows } }, me({ permissions: ['read'] }));
    await screen.findByText('Unused');
    expect(actions('Unused')).toEqual([]);
    expect(screen.queryByText('+ Add account')).toBeNull();
  });
});

describe('settings', () => {
  it('turns a tax percentage into an exact fraction', async () => {
    const liability = account('a2', '2100', 'Sales Tax', 'LIABILITY');
    const calls = openApp('/settings/tax', { 'GET /api/accounts': { body: [liability] }, 'POST /api/tax-rates': { body: {} }, 'GET /api/tax-rates': { body: [{ id: 't1', name: 'NY', status: 'ACTIVE', components: [{ name: 'NY', rate: '0.08875' }] }] } });
    await screen.findByText('NY 8.875%');
    await screen.findByRole('option', { name: '2100 · Sales Tax' });
    change(screen.getByLabelText('Name'), 'CA');
    change(screen.getByLabelText('Rate (%)'), '7.25');
    change(screen.getByLabelText('Liability account'), 'a2');
    fireEvent.click(screen.getByRole('button', { name: 'Add tax rate' }));
    await waitFor(() => expect(calls.find((c) => c.route === 'POST /api/tax-rates')?.body).toMatchObject({ name: 'CA', liabilityAccountId: 'a2', components: [{ rate: '0.0725' }] }));
  });

  it('locks a period only with a reason', async () => {
    const calls = openApp('/settings/periods', { 'GET /api/entities/e1/periods': { body: [{ id: 'p1', name: 'Mar 2026', start_date: '2026-03-01', end_date: '2026-03-31', status: 'OPEN' }] }, 'PATCH /api/periods/p1': { body: {} } });
    fireEvent.click(await screen.findByRole('button', { name: 'Lock' }));
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' });
    expect(confirm.disabled).toBe(true);
    change(screen.getByLabelText(/^Reason/), 'Closed');
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.route === 'PATCH /api/periods/p1')!.body).toEqual({ status: 'LOCKED', reason: 'Closed' });
  });
});

describe('audit log', () => {
  const routes = {
    'GET /api/audit': { body: [{ id: 'x1', at: '2026-03-01T10:00:00Z', actor_name: 'Owner', action: 'journal.posted', object_type: 'journal_entry', object_id: 'j1' }] },
    'GET /api/audit/verify': { body: { ok: true, checked: 1 } },
  };

  it('is shown to members with access to every entity', async () => {
    openApp('/settings/audit', routes);
    await screen.findByText('journal.posted');
    screen.getByRole('button', { name: 'Audit log' });
  });

  it('is hidden from members limited to some entities, and never requested', async () => {
    const calls = openApp('/settings/audit', routes, me({ entityLimited: true }));
    await screen.findByText(/only members with access to every entity/);
    expect(screen.queryByRole('button', { name: 'Audit log' })).toBeNull();
    expect(calls.filter((c) => c.route.includes('/api/audit'))).toEqual([]);
  });
});

describe('organizations', () => {
  it('shows why switching failed', async () => {
    const orgs = [{ id: 'o1', name: 'Test Co', role: 'OWNER' }, { id: 'o3', name: 'Third Co', role: 'OWNER' }];
    openApp('/payments', { 'GET /api/entities/e1/payments': { body: [] }, 'POST /api/auth/switch-org': { status: 403, body: { error: { message: 'No longer a member' } } } }, me({ orgs }));
    change(await screen.findByLabelText('Organization'), 'o3');
    expect((await screen.findByRole('alert')).textContent).toBe('No longer a member');
  });
});
