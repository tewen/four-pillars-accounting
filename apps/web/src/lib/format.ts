// SPDX-License-Identifier: AGPL-3.0-only
import { dec } from '@fourpillars/ledger';

/** Format a decimal string as money without going through floats. */
export function money(v: string | number | null | undefined, currency?: string) {
  if (v === null || v === undefined || v === '') return '';
  const d = dec(v as any).toDecimalPlaces(2);
  const neg = d.isNegative();
  const [i, f] = d.abs().toFixed(2).split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const s = `${grouped}.${f}`;
  const ccy = currency && currency.trim() !== 'USD' ? `${currency.trim()} ` : '';
  return neg ? `(${ccy}${s})` : `${ccy}${s}`;
}

export function date(v: string | null | undefined) {
  if (!v) return '';
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function dateTime(v: string | null | undefined) {
  if (!v) return '';
  return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export const todayISO = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
};

export const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Draft', AWAITING_APPROVAL: 'Awaiting approval', AWAITING_PAYMENT: 'Awaiting payment', PARTIALLY_PAID: 'Partly paid',
  PAID: 'Paid', VOIDED: 'Voided', DELETED: 'Deleted', POSTED: 'Posted', REVERSED: 'Reversed', OPEN: 'Open', SOFT_LOCKED: 'Soft locked', LOCKED: 'Locked',
  RECONCILED: 'Reconciled', UNRECONCILED: 'Unreconciled',
};

export const DOC_LABEL: Record<string, string> = { INVOICE: 'Invoice', BILL: 'Bill', CREDIT_NOTE: 'Credit note', SUPPLIER_CREDIT: 'Supplier credit' };

export const SOURCE_LABEL: Record<string, string> = {
  MANUAL: 'Manual journal', INVOICE: 'Invoice', BILL: 'Bill', CREDIT_NOTE: 'Credit note', SUPPLIER_CREDIT: 'Supplier credit',
  PAYMENT: 'Payment', BANK_TRANSACTION: 'Bank transaction', TRANSFER: 'Transfer',
};

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
