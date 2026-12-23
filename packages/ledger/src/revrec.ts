// SPDX-License-Identifier: AGPL-3.0-only
import { D, dec, round, allocate, type DecimalInput, type Dec } from './money.js';
import { daysInclusive, addDays, endOfMonth, startOfMonth, addMonths, minDate, maxDate, daysInMonth } from './dates.js';

export interface ScheduleLine { periodStart: string; periodEnd: string; amount: Dec; days: number }

/** Iterate calendar months overlapping [start, end]. */
function months(start: string, end: string) {
  const out: { start: string; end: string; full: boolean; days: number; monthDays: number }[] = [];
  let m = startOfMonth(start);
  while (m <= end) {
    const s = maxDate(m, start);
    const e = minDate(endOfMonth(m), end);
    const [y, mo] = m.split('-').map(Number);
    const md = daysInMonth(y, mo);
    const days = daysInclusive(s, e);
    out.push({ start: m, end: endOfMonth(m), full: days === md, days, monthDays: md });
    m = addMonths(m, 1);
  }
  return out;
}

/**
 * Spec 6.5 ratable daily: amount x days-in-period / total days, rounded, last period absorbs rounding.
 */
export function ratableDaily(total: DecimalInput, start: string, end: string): ScheduleLine[] {
  const totalDays = daysInclusive(start, end);
  const ms = months(start, end);
  // round(total x days / totalDays) per period; allocate() lets the last period absorb rounding
  const amounts = allocate(total, ms.map((m) => m.days));
  void totalDays;
  return ms.map((m, i) => ({ periodStart: m.start, periodEnd: m.end, amount: amounts[i], days: m.days }));
}

/**
 * Spec 6.5 ratable monthly: full months get total/termMonths; partial months
 * prorated by days in that month; last period absorbs rounding.
 */
export function ratableMonthly(total: DecimalInput, start: string, end: string): ScheduleLine[] {
  const ms = months(start, end);
  const fullEquivalent = ms.reduce((s, m) => s.plus(dec(m.days).dividedBy(m.monthDays)), dec(0));
  const termMonths = fullEquivalent.toDecimalPlaces(0, D.ROUND_HALF_UP);
  const perMonth = dec(total).dividedBy(termMonths.isZero() ? fullEquivalent : termMonths);
  let running = dec(0);
  return ms.map((m, i) => {
    let amt: Dec;
    if (i === ms.length - 1) amt = round(dec(total).minus(running));
    else amt = round(m.full ? perMonth : perMonth.times(m.days).dividedBy(m.monthDays));
    running = running.plus(amt);
    return { periodStart: m.start, periodEnd: m.end, amount: amt, days: m.days };
  });
}

/** Relative standalone selling price allocation (ASC 606 step 4). */
export function allocateBySSP(transactionPrice: DecimalInput, ssps: DecimalInput[]): Dec[] {
  return allocate(transactionPrice, ssps);
}

/**
 * Prospective contract modification: remaining unrecognized consideration plus
 * the added amount is spread ratably over the remaining term from `effective`.
 */
export function prospectiveModification(
  original: ScheduleLine[],
  originalTotal: DecimalInput,
  originalStart: string,
  end: string,
  effective: string,
  addedAmount: DecimalInput,
): { recognizedBefore: Dec; remaining: Dec; remainingDays: number; schedule: ScheduleLine[] } {
  const beforeDays = daysInclusive(originalStart, addDays(effective, -1));
  const totalDays = daysInclusive(originalStart, end);
  const recognizedBefore = round(dec(originalTotal).times(beforeDays).dividedBy(totalDays));
  const remaining = dec(originalTotal).minus(recognizedBefore).plus(dec(addedAmount));
  const remainingDays = daysInclusive(effective, end);
  void original;
  // periods before the effective date keep their original daily-ratable amounts up to effective-1
  const pre = ratableDaily(recognizedBefore, originalStart, addDays(effective, -1));
  const post = ratableDaily(remaining, effective, end);
  // merge the month that contains the effective date
  const merged = new Map<string, ScheduleLine>();
  for (const l of [...pre, ...post]) {
    const ex = merged.get(l.periodStart);
    if (ex) merged.set(l.periodStart, { ...ex, amount: ex.amount.plus(l.amount), days: ex.days + l.days });
    else merged.set(l.periodStart, { ...l });
  }
  return { recognizedBefore, remaining, remainingDays, schedule: [...merged.values()] };
}

export interface Rollforward { opening: Dec; billings: Dec; recognized: Dec; adjustments: Dec; closing: Dec }
export function deferredRevenueRollforward(opening: DecimalInput, billings: DecimalInput, recognized: DecimalInput, adjustments: DecimalInput = 0): Rollforward {
  const o = dec(opening), b = dec(billings), r = dec(recognized), a = dec(adjustments);
  return { opening: o, billings: b, recognized: r, adjustments: a, closing: o.plus(b).minus(r).plus(a) };
}
