// SPDX-License-Identifier: AGPL-3.0-only
import { Decimal } from 'decimal.js';

/**
 * All money math goes through Decimal. Amounts travel as decimal strings.
 * Rounding: half away from zero (ROUND_HALF_UP in decimal.js semantics).
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;
export type DecimalInput = string | number | Dec;

export const ZERO = new D(0);

export function dec(v: DecimalInput | null | undefined): Dec {
  if (v === null || v === undefined || v === '') return new D(0);
  return new D(v as any);
}

/** Round to currency decimals (default 2), half away from zero. */
export function round(v: DecimalInput, decimals = 2): Dec {
  return dec(v).toDecimalPlaces(decimals, D.ROUND_HALF_UP);
}

export function sum(values: DecimalInput[]): Dec {
  return values.reduce<Dec>((acc, v) => acc.plus(dec(v)), new D(0));
}

/** Format to fixed decimal string (for storage / JSON). */
export function fmt(v: DecimalInput, decimals = 2): string {
  return round(v, decimals).toFixed(decimals);
}

/**
 * Split `total` across `weights` proportionally, rounding each share and
 * letting the last share absorb the residual so shares sum exactly to total.
 */
export function allocate(total: DecimalInput, weights: DecimalInput[], decimals = 2): Dec[] {
  const t = dec(total);
  const w = weights.map(dec);
  const wsum = sum(w);
  if (w.length === 0) return [];
  if (wsum.isZero()) throw new Error('allocate: weights sum to zero');
  const out: Dec[] = [];
  let running = new D(0);
  w.forEach((wi, i) => {
    if (i === w.length - 1) {
      out.push(round(t.minus(running), decimals));
    } else {
      const share = round(t.times(wi).dividedBy(wsum), decimals);
      out.push(share);
      running = running.plus(share);
    }
  });
  return out;
}
