// SPDX-License-Identifier: AGPL-3.0-only
import { dec, type DecimalInput, type Dec } from './money.js';
import { daysBetween } from './dates.js';

export type AgingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export const AGING_BUCKETS: AgingBucket[] = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];

/** Spec 6.9 aged AR/AP bucket by days past due at the as-of date. */
export function agingBucket(dueDate: string, asOf: string): AgingBucket {
  const overdue = daysBetween(dueDate, asOf);
  if (overdue <= 0) return 'current';
  if (overdue <= 30) return 'd1_30';
  if (overdue <= 60) return 'd31_60';
  if (overdue <= 90) return 'd61_90';
  return 'd90_plus';
}

/** Spec 6.9 indirect cash flow, operating section. Increases in assets reduce cash. */
export function operatingCashFlow(input: { netIncome: DecimalInput; nonCash: DecimalInput[]; assetIncreases: DecimalInput[]; liabilityIncreases: DecimalInput[] }): Dec {
  return dec(input.netIncome)
    .plus(input.nonCash.reduce<Dec>((s, v) => s.plus(dec(v)), dec(0)))
    .minus(input.assetIncreases.reduce<Dec>((s, v) => s.plus(dec(v)), dec(0)))
    .plus(input.liabilityIncreases.reduce<Dec>((s, v) => s.plus(dec(v)), dec(0)));
}

/** Normal balance sign: assets/expenses debit-positive; others credit-positive. */
export function naturalBalance(type: string, debitMinusCredit: DecimalInput): Dec {
  return type === 'ASSET' || type === 'EXPENSE' ? dec(debitMinusCredit) : dec(debitMinusCredit).negated();
}
