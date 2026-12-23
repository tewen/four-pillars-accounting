// SPDX-License-Identifier: AGPL-3.0-only
import { dec, round, type DecimalInput, type Dec } from './money.js';

/** Spec 6.4: functional amount = round(foreign x rate). */
export function toFunctional(foreign: DecimalInput, rate: DecimalInput): Dec {
  return round(dec(foreign).times(dec(rate)));
}

/** Unrealized revaluation of an open monetary balance: positive = gain on an asset. */
export function unrealized(foreignOpen: DecimalInput, bookedFunctional: DecimalInput, closingRate: DecimalInput): Dec {
  return toFunctional(foreignOpen, closingRate).minus(dec(bookedFunctional));
}

/** Realized gain (+) / loss (-) on settlement of a receivable. */
export function realized(foreignSettled: DecimalInput, bookedFunctional: DecimalInput, settlementRate: DecimalInput): Dec {
  return toFunctional(foreignSettled, settlementRate).minus(dec(bookedFunctional));
}

/**
 * Spec 6.8 current-rate method (ASC 830). Returns translated amounts and CTA
 * (the plug that keeps assets = liabilities + equity in reporting currency).
 */
export function translate(input: {
  assets: DecimalInput; liabilities: DecimalInput; equity: { amount: DecimalInput; historicalRate: DecimalInput }[];
  netIncome: DecimalInput; closingRate: DecimalInput; averageRate: DecimalInput;
}) {
  const assets = toFunctional(input.assets, input.closingRate);
  const liabilities = toFunctional(input.liabilities, input.closingRate);
  const equity = input.equity.reduce((s, e) => s.plus(toFunctional(e.amount, e.historicalRate)), dec(0));
  const netIncome = toFunctional(input.netIncome, input.averageRate);
  const cta = assets.minus(liabilities).minus(equity).minus(netIncome);
  return { assets, liabilities, equity, netIncome, cta };
}
