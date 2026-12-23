// SPDX-License-Identifier: AGPL-3.0-only
import { dec, round, type DecimalInput, type Dec } from './money.js';

export interface TaxComponent { name: string; rate: DecimalInput; isCompound?: boolean }
export type LineAmountType = 'EXCLUSIVE' | 'INCLUSIVE' | 'NO_TAX';

export interface TaxResult { net: Dec; tax: Dec; gross: Dec; components: { name: string; amount: Dec }[] }

/**
 * Spec 6.10. Rates are fractions (0.08875 = 8.875%).
 * Compound components apply on net plus prior components.
 */
export function computeTax(amount: DecimalInput, components: TaxComponent[], mode: LineAmountType, decimals = 2): TaxResult {
  const a = dec(amount);
  if (mode === 'NO_TAX' || components.length === 0) return { net: round(a, decimals), tax: dec(0), gross: round(a, decimals), components: [] };
  if (mode === 'EXCLUSIVE') {
    const net = round(a, decimals);
    const comps = exclusiveComponents(net, components, decimals);
    const tax = comps.reduce((s, c) => s.plus(c.amount), dec(0));
    return { net, tax, gross: net.plus(tax), components: comps };
  }
  // INCLUSIVE: find effective multiplier then back out net
  const gross = round(a, decimals);
  let multiplier = dec(1);
  let base = dec(1);
  for (const c of components) {
    const r = dec(c.rate);
    const part = c.isCompound ? multiplier.times(r) : base.times(r);
    multiplier = multiplier.plus(part);
  }
  const effective = multiplier.minus(1);
  const tax = round(gross.times(effective).dividedBy(multiplier), decimals);
  const net = gross.minus(tax);
  // apportion component amounts by their share of effective rate
  const raw = exclusiveComponents(net, components, 10);
  const rawTotal = raw.reduce((s, c) => s.plus(c.amount), dec(0));
  let running = dec(0);
  const comps = raw.map((c, i) => {
    const amt = i === raw.length - 1 ? tax.minus(running) : round(rawTotal.isZero() ? 0 : tax.times(c.amount).dividedBy(rawTotal), decimals);
    running = running.plus(amt);
    return { name: c.name, amount: amt };
  });
  return { net, tax, gross, components: comps };
}

function exclusiveComponents(net: Dec, components: TaxComponent[], decimals: number) {
  const out: { name: string; amount: Dec }[] = [];
  let running = net;
  for (const c of components) {
    const base = c.isCompound ? running : net;
    const amt = round(base.times(dec(c.rate)), decimals);
    out.push({ name: c.name, amount: amt });
    running = running.plus(amt);
  }
  return out;
}
