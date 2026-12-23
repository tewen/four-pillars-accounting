// SPDX-License-Identifier: AGPL-3.0-only
import { dec, round, type DecimalInput, type Dec } from './money.js';
import { addMonths } from './dates.js';

/** Spec 6.6: straight-line prepaid/accrual amortization by month, last absorbs rounding. */
export function amortize(total: DecimalInput, firstMonth: string, months: number): { month: string; amount: Dec; remaining: Dec }[] {
  const t = dec(total);
  const per = round(t.dividedBy(months));
  let running = dec(0);
  const out = [];
  for (let i = 0; i < months; i++) {
    const amount = i === months - 1 ? t.minus(running) : per;
    running = running.plus(amount);
    out.push({ month: addMonths(firstMonth, i).slice(0, 7), amount, remaining: t.minus(running) });
  }
  return out;
}

/** Spec 6.7 straight line, full-month convention. */
export function straightLine(cost: DecimalInput, salvage: DecimalInput, lifeMonths: number): Dec[] {
  const base = dec(cost).minus(dec(salvage));
  const per = round(base.dividedBy(lifeMonths));
  let running = dec(0);
  return Array.from({ length: lifeMonths }, (_, i) => {
    const amt = i === lifeMonths - 1 ? base.minus(running) : per;
    running = running.plus(amt);
    return amt;
  });
}

/**
 * Spec 6.7 double-declining balance per year (rate = 2 / life), switching to
 * straight line over remaining life when that is larger; never below salvage.
 */
export function doubleDeclining(cost: DecimalInput, salvage: DecimalInput, lifeYears: number): Dec[] {
  const rate = dec(2).dividedBy(lifeYears);
  const s = dec(salvage);
  let book = dec(cost);
  const out: Dec[] = [];
  let switched = false;
  for (let y = 0; y < lifeYears; y++) {
    const remainingYears = lifeYears - y;
    const sl = book.minus(s).dividedBy(remainingYears);
    const ddb = book.times(rate);
    let amt = switched || sl.gt(ddb) ? sl : ddb;
    if (sl.gt(ddb)) switched = true;
    if (book.minus(amt).lt(s)) amt = book.minus(s);
    amt = y === lifeYears - 1 ? book.minus(s) : round(amt);
    out.push(amt);
    book = book.minus(amt);
  }
  return out;
}
