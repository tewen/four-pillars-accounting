// SPDX-License-Identifier: AGPL-3.0-only
import { dec, type DecimalInput } from './money.js';
import { daysBetween } from './dates.js';

/** Jaro-Winkler similarity (0..1), case-insensitive. */
export function jaroWinkler(a: string, b: string): number {
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (s1 === s2) return s1.length ? 1 : 0;
  if (!s1.length || !s2.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(s1.length, s2.length) / 2) - 1);
  const m1 = new Array(s1.length).fill(false);
  const m2 = new Array(s2.length).fill(false);
  let matches = 0;
  for (let i = 0; i < s1.length; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, s2.length);
    for (let j = lo; j < hi; j++) {
      if (m2[j] || s1[i] !== s2[j]) continue;
      m1[i] = m2[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!m1[i]) continue;
    while (!m2[k]) k++;
    if (s1[i] !== s2[k]) t++;
    k++;
  }
  const jaro = (matches / s1.length + matches / s2.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && s1[prefix] === s2[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

export interface StatementLineInput {
  date: string;
  amount: DecimalInput; // signed: + money in, - money out
  description?: string | null;
  payee?: string | null;
  reference?: string | null;
}

export interface OpenItem {
  id: string;
  type: string; // e.g. INVOICE | BILL
  number?: string | null;
  contactId?: string | null;
  contactName?: string | null;
  contactAliases?: string[];
  date: string; // date used for proximity (due date for documents)
  /** signed open amount from the bank's perspective (+ receivable, - payable) */
  amount: DecimalInput;
}

export interface MatchSuggestion {
  kind: 'EXACT' | 'FUZZY' | 'MULTI';
  score: number;
  items: { id: string; type: string; amount: string }[];
  reason: string;
}

export const SUGGESTION_THRESHOLD = 70;
const FUZZY_SCORE = 80;
const MULTI_SCORE = 75;

function tokens(s: string | null | undefined): string[] {
  return (s ?? '').toUpperCase().split(/[^A-Z0-9-]+/).filter(Boolean);
}

function payeeSimilarity(line: StatementLineInput, item: OpenItem): number {
  const payee = (line.payee || line.description || '').trim();
  if (!payee) return 0;
  const names = [item.contactName, ...(item.contactAliases ?? [])].filter(Boolean) as string[];
  let best = 0;
  for (const n of names) {
    best = Math.max(best, jaroWinkler(payee, n));
    // also compare against the leading words of the description of equal length
    const words = payee.split(/\s+/).slice(0, n.split(/\s+/).length).join(' ');
    best = Math.max(best, jaroWinkler(words, n));
  }
  return best;
}

/**
 * Spec 6.2 bank matching.
 *  - Exact: equal amount, date within +/-7 days. Score = 100 - 2*|days| + 20 if reference equals doc number.
 *  - Fuzzy: equal amount and payee Jaro-Winkler >= 0.85.
 *  - One-to-many: bounded subset-sum over up to 8 open items of one contact summing exactly.
 *  Only suggestions scoring >= 70 are returned, best first.
 */
export function suggestMatches(line: StatementLineInput, items: OpenItem[]): MatchSuggestion[] {
  const amt = dec(line.amount);
  const lineTokens = new Set([...tokens(line.reference), ...tokens(line.description)]);
  const out: MatchSuggestion[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!dec(item.amount).eq(amt)) continue;
    const days = Math.abs(daysBetween(item.date, line.date));
    const refHit = !!item.number && (line.reference?.toUpperCase() === item.number.toUpperCase() || lineTokens.has(item.number.toUpperCase()));
    if (days <= 7) {
      const score = 100 - 2 * days + (refHit ? 20 : 0);
      out.push({ kind: 'EXACT', score, items: [{ id: item.id, type: item.type, amount: dec(item.amount).toFixed(2) }], reason: `Same amount, ${days} day(s) apart${refHit ? ', reference matches' : ''}` });
      seen.add(item.id);
    }
  }
  for (const item of items) {
    if (seen.has(item.id) || !dec(item.amount).eq(amt)) continue;
    const sim = payeeSimilarity(line, item);
    if (sim >= 0.85) {
      out.push({ kind: 'FUZZY', score: FUZZY_SCORE, items: [{ id: item.id, type: item.type, amount: dec(item.amount).toFixed(2) }], reason: `Same amount, payee resembles ${item.contactName}` });
      seen.add(item.id);
    }
  }
  // one-to-many: group by contact whose name resembles payee
  const byContact = new Map<string, OpenItem[]>();
  for (const item of items) {
    if (!item.contactId) continue;
    if (dec(item.amount).isZero() || dec(item.amount).isNegative() !== amt.isNegative()) continue;
    if (payeeSimilarity(line, item) < 0.85) continue;
    const list = byContact.get(item.contactId) ?? [];
    list.push(item);
    byContact.set(item.contactId, list);
  }
  for (const list of byContact.values()) {
    const subset = subsetSum(list.slice(0, 8), amt.toFixed(2));
    if (subset && subset.length > 1) {
      out.push({ kind: 'MULTI', score: MULTI_SCORE, items: subset.map((i) => ({ id: i.id, type: i.type, amount: dec(i.amount).toFixed(2) })), reason: `${subset.length} open items from ${list[0].contactName} sum to the amount` });
    }
  }
  return out.filter((s) => s.score >= SUGGESTION_THRESHOLD).sort((a, b) => b.score - a.score);
}

/** Bounded exhaustive subset-sum (n <= 8 -> 255 subsets). Prefers fewest items. */
export function subsetSum<T extends { amount: DecimalInput }>(items: T[], target: DecimalInput): T[] | null {
  const n = Math.min(items.length, 8);
  const t = dec(target);
  let best: T[] | null = null;
  for (let mask = 1; mask < 1 << n; mask++) {
    let s = dec(0);
    const pick: T[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) { s = s.plus(dec(items[i].amount)); pick.push(items[i]); }
    if (s.eq(t) && (!best || pick.length < best.length)) best = pick;
  }
  return best;
}
