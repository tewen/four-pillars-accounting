// SPDX-License-Identifier: AGPL-3.0-only
/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

/** "$1,234.56", "(12.00)", "-12" -> decimal string; null if not a number */
export function parseAmount(v: string | undefined): string | null {
  if (v === undefined) return null;
  let s = v.trim().replace(/[$€£,\s]/g, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return (neg ? '-' : '') + s;
}

export function parseDate(v: string, format: 'auto' | 'YMD' | 'MDY' | 'DMY' = 'auto'): string | null {
  const s = v.trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m && (format === 'auto' || format === 'YMD')) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const a = +m[1], b = +m[2];
    if (format === 'DMY' || (format === 'auto' && a > 12)) return iso(y, b, a);
    return iso(y, a, b);
  }
  m = s.match(/^(\d{4})(\d{2})(\d{2})/); // OFX style 20260310
  if (m) return iso(+m[1], +m[2], +m[3]);
  return null;
}
function iso(y: number, mo: number, d: number) {
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export type DateFormat = 'auto' | 'YMD' | 'MDY' | 'DMY';

/**
 * Settles day-first or month-first once for the whole file. Judging each row alone would read 13/03 as
 * March 13 and 05/03, in the same file, as May 3. `ambiguous` means no date in the file settles it.
 */
export function guessDateFormat(values: string[]): { format: DateFormat; ambiguous: boolean } {
  let first = false, second = false, any = false;
  for (const v of values) {
    const m = v.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}$/);
    if (!m) continue;
    any = true;
    if (+m[1] > 12) first = true;
    if (+m[2] > 12) second = true;
  }
  return { format: first === second ? 'auto' : first ? 'DMY' : 'MDY', ambiguous: any && !first && !second };
}

export interface CsvMapping { date: number; amount?: number; debit?: number; credit?: number; description?: number; payee?: number; reference?: number; id?: number }

const ALIASES: Record<keyof CsvMapping, string[]> = {
  date: ['date', 'posted date', 'posting date', 'transaction date', 'trans date', 'value date', 'booking date'],
  amount: ['amount', 'transaction amount', 'amount (usd)', 'value'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'money out', 'paid out', 'debit amount'],
  credit: ['credit', 'deposit', 'deposits', 'money in', 'paid in', 'credit amount'],
  description: ['description', 'memo', 'details', 'narrative', 'transaction description', 'name'],
  payee: ['payee', 'merchant', 'counterparty', 'payee name'],
  reference: ['reference', 'ref', 'check number', 'check #', 'cheque number', 'check or slip #'],
  id: ['id', 'transaction id', 'fitid', 'reference id', 'unique id'],
};

/** One column holding signed amounts. Next to a separate amount, the same heading may only hold the words "debit" and "credit". */
const SIGNED_AMOUNT = ['debit/credit', 'credit/debit'];

export function guessMapping(header: string[]): Partial<CsvMapping> {
  const h = header.map((x) => x.trim().toLowerCase());
  const out: Partial<CsvMapping> = {};
  for (const [k, names] of Object.entries(ALIASES) as [keyof CsvMapping, string[]][]) {
    const idx = h.findIndex((x) => names.includes(x));
    if (idx >= 0) out[k] = idx;
  }
  if (out.amount === undefined && out.debit === undefined && out.credit === undefined) {
    const idx = h.findIndex((x) => SIGNED_AMOUNT.includes(x.replace(/\s*\/\s*/, '/')));
    if (idx >= 0) out.amount = idx;
  }
  return out;
}
