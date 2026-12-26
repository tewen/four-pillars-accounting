// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { me, openApp } from './helpers';

const PREVIEW = 'POST /api/entities/e1/documents/preview';
const CREATE = 'POST /api/entities/e1/documents';
const totals = { subtotal: '42.00', taxTotal: '0.00', total: '42.00', lines: [{ lineAmount: '42.00' }], journal: [
  { accountCode: '1100', accountName: 'Accounts Receivable', baseDebit: '42.00', baseCredit: '0' }, { accountCode: '4000', accountName: 'Sales', baseDebit: '0', baseCredit: '42.00' }] };
const invoice = (over = {}) => ({
  id: 'd1', type: 'INVOICE', number: 'INV-0001', status: 'AWAITING_PAYMENT', contact_id: 'c1', contact_name: 'Acme', date: '2026-03-01', due_date: '2026-03-31', currency: 'USD', fx_rate: '1',
  line_amount_type: 'EXCLUSIVE', subtotal: '100.0000', tax_total: '0.0000', total: '100.0000', amount_due: '100.0000', amount_paid: '0.0000', amount_credited: '0.0000',
  lines: [{ description: 'Work', quantity: '1.0000', unit_price: '100.0000', discount_pct: '0', account_id: 'a4', line_amount: '100.0000' }], payments: [], credits: [], history: [], duplicates: [], journal: null, ...over });
const notes = { 'GET /api/notes?objectType=document&objectId=d1': { body: [] } };
const existing = (over = {}) => ({ 'GET /api/documents/d1': { body: invoice(over) }, ...notes });
const change = (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
const button = (name: string | RegExp) => screen.queryByRole('button', { name });

describe('new invoice', () => {
  const start = async (reply = {}) => {
    const calls = openApp('/documents/new/INVOICE', { [PREVIEW]: { body: totals }, [CREATE]: { body: { id: 'd1' } }, ...existing(), ...reply });
    await screen.findByText('New invoice');
    await screen.findByRole('option', { name: 'Acme' });
    change(screen.getByLabelText('Date'), '2026-03-01');
    change(screen.getByLabelText('Contact'), 'c1');
    change(screen.getAllByLabelText('Description')[0], 'Work');
    change(screen.getAllByLabelText('Unit price')[0], '12*3.5');
    return calls;
  };

  it('fills in the contact defaults and previews the journal', async () => {
    await start();
    expect(screen.getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-03-11'); // 10 day terms
    expect(screen.getAllByLabelText<HTMLInputElement>('Unit price')[0].value).toBe('42');
    await screen.findByText('1100 · Accounts Receivable');
  });

  it('approves only the lines that were filled in', async () => {
    const calls = await start();
    fireEvent.click(button('Approve')!);
    await screen.findByText('Invoice INV-0001');
    const sent = calls.find((c) => c.route === CREATE)!.body;
    expect(sent).toMatchObject({ type: 'INVOICE', contactId: 'c1', date: '2026-03-01', dueDate: '2026-03-11', action: 'approve' });
    expect(sent.lines).toEqual([{ itemId: null, description: 'Work', quantity: '1', unitPrice: '42', discountPct: '0', accountId: 'a4', taxRateId: null, dimensions: {} }]);
  });

  it('keeps what was typed when saving fails', async () => {
    await start({ [CREATE]: { status: 423, body: { error: { message: 'Period March is locked' } } } });
    fireEvent.click(button('Save draft')!);
    expect((await screen.findByRole('alert')).textContent).toBe('Period March is locked');
    expect(screen.getAllByLabelText<HTMLInputElement>('Description')[0].value).toBe('Work');
  });
});

describe('approved invoice', () => {
  const PAY = 'POST /api/entities/e1/payments';
  const banks = { 'GET /api/entities/e1/bank-accounts': { body: [{ id: 'b2', name: 'Euro account', currency: 'EUR' }, { id: 'b1', name: 'Checking', currency: 'USD' }] } };

  it('holds the excess of an overpayment and applies only what is due', async () => {
    const calls = openApp('/documents/d1', { ...existing(), ...banks, [PAY]: { body: {} } });
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment' }));
    const dialog = within(screen.getByRole('dialog'));
    await dialog.findByRole('option', { name: 'Checking' });
    expect(dialog.queryByRole('option', { name: 'Euro account' })).toBeNull();
    change(dialog.getByLabelText(/^Amount/), '120');
    dialog.getByText(/20\.00 more than the amount due will be held as a customer credit/);
    fireEvent.click(dialog.getByRole('button', { name: 'Record payment' }));
    await screen.findByText('Payment recorded');
    expect(calls.find((c) => c.route === PAY)!.body).toMatchObject({ type: 'RECEIVE', contactId: 'c1', bankAccountId: 'b1', amount: '120', allocations: [{ documentId: 'd1', amount: '100.0000' }] });
  });

  it('cannot be edited, and is voided only after confirming', async () => {
    const VOID = 'POST /api/documents/d1/void';
    const calls = openApp('/documents/d1', { ...existing(), [VOID]: { body: { ok: true } } });
    const answer = vi.fn(() => false);
    vi.stubGlobal('confirm', answer);
    fireEvent.click(await screen.findByRole('button', { name: 'Void' }));
    expect(button('Save draft')).toBeNull();
    expect(screen.queryByLabelText('Unit price')).toBeNull();
    expect(calls.map((c) => c.route)).not.toContain(VOID);
    answer.mockReturnValue(true);
    fireEvent.click(button('Void')!);
    await screen.findByText('Voided');
    expect(calls.map((c) => c.route)).toContain(VOID);
  });

  it('with a payment cannot be voided', async () => {
    openApp('/documents/d1', existing({ status: 'PARTIALLY_PAID', amount_paid: '40.0000', amount_due: '60.0000' }));
    await screen.findByText('Amount due');
    expect(button('Record payment')).not.toBeNull();
    expect(button('Void')).toBeNull();
  });

  it('shows no actions to someone who can only read', async () => {
    openApp('/documents/d1', existing(), me({ permissions: ['read'] }));
    await screen.findByText('Amount due');
    expect([button('Record payment'), button('Void'), button('Approve')]).toEqual([null, null, null]);
  });
});

describe('credit note and bill', () => {
  it('applies no more of a credit than the invoice needs', async () => {
    const APPLY = 'POST /api/documents/d1/allocate';
    const calls = openApp('/documents/d1', { ...existing({ type: 'CREDIT_NOTE', number: 'CN-1' }), [APPLY]: { body: { ok: true } },
      'GET /api/entities/e1/documents?type=INVOICE&status=OPEN&contactId=c1': { body: { items: [{ id: 'd9', number: 'INV-9', amount_due: '30.0000' }] } } });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply credit' }));
    await screen.findByRole('option', { name: /INV-9/ });
    change(screen.getByLabelText('Apply to'), 'd9');
    fireEvent.click(button('Apply')!);
    await screen.findByText('Credit applied');
    expect(calls.find((c) => c.route === APPLY)!.body).toEqual({ documentId: 'd9', amount: '30.0000' });
  });

  it('warns about a possible duplicate bill', async () => {
    openApp('/documents/d1', existing({ type: 'BILL', duplicates: [{ id: 'd2', number: 'V-7', date: '2026-03-02', total: '100.0000' }] }));
    expect((await screen.findByText(/Possible duplicate of/)).textContent).toContain('V-7');
  });
});

describe('sales list', () => {
  it('counts each tab and filters by it', async () => {
    const list = (items: any[]) => ({ body: { items, overdue: { count: 1, total: '60.00' }, tabs: [{ status: 'DRAFT', count: 2, total: '5.00' }, { status: 'AWAITING_PAYMENT', count: 1, total: '100.10' }, { status: 'PARTIALLY_PAID', count: 1, total: '60.20' }] } });
    const url = 'GET /api/entities/e1/documents?type=INVOICE%2CCREDIT_NOTE';
    openApp('/sales', { [url]: list([invoice({ overdue: true })]), [`${url}&status=DRAFT`]: list([]) });
    await screen.findByText('INV-0001');
    expect(screen.getAllByRole('tab').slice(0, 5).map((t) => t.textContent)).toEqual(['All (4)', 'Draft (2)5.00', 'Awaiting approval (0)', 'Awaiting payment (2)160.30', 'Overdue (1)60.00']);
    fireEvent.click(screen.getByRole('tab', { name: /^Draft/ }));
    await waitFor(() => screen.getByText('Nothing here yet.'));
  });
});
