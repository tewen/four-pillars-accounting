// SPDX-License-Identifier: AGPL-3.0-only
import { dec, round, sum, fmt, type DecimalInput, type Dec } from './money.js';

export interface DraftLine {
  accountId: string;
  debit?: DecimalInput;
  credit?: DecimalInput;
  currency?: string;
  /** units of functional currency per 1 unit of transaction currency */
  fxRate?: DecimalInput;
  description?: string | null;
  contactId?: string | null;
  dimensions?: Record<string, string>;
}

export interface PostedLine {
  accountId: string;
  debit: string;
  credit: string;
  currency: string;
  fxRate: string;
  baseDebit: string;
  baseCredit: string;
  description: string | null;
  contactId: string | null;
  dimensions: Record<string, string>;
  isRounding?: boolean;
}

export class PostingError extends Error {
  constructor(message: string, public readonly field?: string) {
    super(message);
    this.name = 'PostingError';
  }
}

export interface PrepareOptions {
  functionalCurrency: string;
  roundingAccountId?: string;
  /** maximum absolute base-currency residual that may be posted to rounding */
  maxRounding?: DecimalInput;
  /**
   * When set, any functional-currency residual (e.g. realized FX on settlement)
   * posts here with no tolerance instead of to Rounding.
   */
  residualAccountId?: string;
  residualDescription?: string;
}

/**
 * Spec 6.1: validate a set of lines and compute functional-currency amounts.
 * - each line has exactly one non-zero, non-negative side
 * - debits equal credits per transaction currency
 * - base = round(amount x rate, 2) per line; any residual posts to Rounding
 */
export function prepareEntry(lines: DraftLine[], opts: PrepareOptions): PostedLine[] {
  if (lines.length < 2) throw new PostingError('A journal entry needs at least two lines', 'lines');
  const out: PostedLine[] = lines.map((l, i) => {
    const debit = round(dec(l.debit), 4);
    const credit = round(dec(l.credit), 4);
    if (debit.isNegative() || credit.isNegative())
      throw new PostingError(`Line ${i + 1}: amounts must not be negative`, `lines.${i}`);
    if (debit.isZero() === credit.isZero())
      throw new PostingError(`Line ${i + 1}: exactly one of debit or credit must be non-zero`, `lines.${i}`);
    const currency = (l.currency ?? opts.functionalCurrency).toUpperCase();
    const rate = currency === opts.functionalCurrency ? dec(1) : dec(l.fxRate ?? 0);
    if (rate.lte(0)) throw new PostingError(`Line ${i + 1}: exchange rate required for ${currency}`, `lines.${i}.fxRate`);
    return {
      accountId: l.accountId,
      debit: debit.toFixed(4),
      credit: credit.toFixed(4),
      currency,
      fxRate: rate.toFixed(10),
      baseDebit: fmt(debit.times(rate)),
      baseCredit: fmt(credit.times(rate)),
      description: l.description ?? null,
      contactId: l.contactId ?? null,
      dimensions: l.dimensions ?? {},
    };
  });

  // balanced per transaction currency
  const byCcy = new Map<string, Dec>();
  for (const l of out) {
    byCcy.set(l.currency, (byCcy.get(l.currency) ?? dec(0)).plus(l.debit).minus(l.credit));
  }
  for (const [ccy, diff] of byCcy) {
    if (!diff.isZero()) throw new PostingError(`Entry does not balance in ${ccy}: off by ${diff.toFixed(2)}`, 'lines');
  }

  // balanced in functional currency, residual to rounding
  const baseDiff = sum(out.map((l) => l.baseDebit)).minus(sum(out.map((l) => l.baseCredit)));
  if (!baseDiff.isZero()) {
    const max = dec(opts.maxRounding ?? '1.00');
    const target = opts.residualAccountId ?? opts.roundingAccountId;
    if (!opts.residualAccountId && baseDiff.abs().gt(max)) throw new PostingError(`Functional-currency imbalance ${baseDiff.toFixed(2)} exceeds rounding tolerance`, 'lines');
    if (!target) throw new PostingError('Rounding account not configured', 'lines');
    const isCredit = baseDiff.isPositive();
    out.push({
      accountId: target,
      debit: '0.0000',
      credit: '0.0000',
      currency: opts.functionalCurrency,
      fxRate: '1.0000000000',
      baseDebit: isCredit ? '0.00' : fmt(baseDiff.abs()),
      baseCredit: isCredit ? fmt(baseDiff.abs()) : '0.00',
      description: opts.residualAccountId ? (opts.residualDescription ?? 'Realized FX gain/loss') : 'FX rounding',
      contactId: null,
      dimensions: {},
      isRounding: true,
    });
  }
  return out;
}

/** Swap debit and credit on every line: a correction is reversal + new entry. */
export function reverseLines<T extends { debit: string; credit: string; baseDebit: string; baseCredit: string }>(lines: T[]): T[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit, baseDebit: l.baseCredit, baseCredit: l.baseDebit }));
}

export interface BalanceLine { date: string; debit: DecimalInput; credit: DecimalInput }
/** Balance at D = sum of posted lines dated <= D (debit-positive). */
export function balanceAt(lines: BalanceLine[], asOf: string): Dec {
  return sum(lines.filter((l) => l.date <= asOf).map((l) => dec(l.debit).minus(dec(l.credit))));
}
