// SPDX-License-Identifier: AGPL-3.0-only
import { dec, allocate, type DecimalInput, type Dec } from './money.js';

export type DocStatus = 'DRAFT' | 'AWAITING_APPROVAL' | 'AWAITING_PAYMENT' | 'PARTIALLY_PAID' | 'PAID' | 'VOIDED' | 'DELETED';

/** Status after payments/credits are applied (spec AR-01 state machine). */
export function statusAfterPayment(total: DecimalInput, paid: DecimalInput, credited: DecimalInput = 0): { status: DocStatus; amountDue: Dec } {
  const due = dec(total).minus(dec(paid)).minus(dec(credited));
  if (due.isNegative()) throw new Error('Allocation exceeds amount due');
  if (due.isZero()) return { status: 'PAID', amountDue: due };
  if (dec(paid).plus(dec(credited)).isZero()) return { status: 'AWAITING_PAYMENT', amountDue: due };
  return { status: 'PARTIALLY_PAID', amountDue: due };
}

/**
 * Split a received amount across open documents in order. Any remainder is an
 * overpayment (posted to Customer Credits / Supplier Prepayments).
 */
export function applyPayment(amount: DecimalInput, openAmounts: DecimalInput[]): { allocations: Dec[]; overpayment: Dec } {
  let remaining = dec(amount);
  const allocations = openAmounts.map((o) => {
    const take = Dec_min(remaining, dec(o));
    remaining = remaining.minus(take);
    return take;
  });
  return { allocations, overpayment: remaining };
}
function Dec_min(a: Dec, b: Dec) { return a.lt(b) ? a : b; }

/**
 * Spec 6.3 cash basis: revenue per line = line x (allocated payment / invoice total).
 * Derived from payments, never a second ledger.
 */
export function cashBasisSplit(lineAmounts: DecimalInput[], invoiceTotal: DecimalInput, payment: DecimalInput): Dec[] {
  const ratio = dec(payment).dividedBy(dec(invoiceTotal));
  const target = dec(lineAmounts.reduce<Dec>((s, l) => s.plus(dec(l)), dec(0))).times(ratio);
  return allocate(target, lineAmounts);
}
