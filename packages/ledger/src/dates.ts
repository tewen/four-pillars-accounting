// SPDX-License-Identifier: AGPL-3.0-only
/** Date helpers on ISO yyyy-mm-dd strings in UTC (no timezone drift). */
export function parseISO(s: string): Date {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function toISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function addDays(s: string, n: number): string {
  const d = parseISO(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}
export function addMonths(s: string, n: number): string {
  const d = parseISO(s);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = daysInMonth(d.getUTCFullYear(), d.getUTCMonth() + 1);
  d.setUTCDate(Math.min(day, last));
  return toISO(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / 86_400_000); // float-ok: day count, not money
}
/** inclusive day count */
export function daysInclusive(start: string, end: string): number {
  return daysBetween(start, end) + 1;
}
export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}
export function startOfMonth(s: string): string {
  return s.slice(0, 8) + '01';
}
export function endOfMonth(s: string): string {
  const [y, m] = s.split('-').map(Number);
  return `${s.slice(0, 8)}${String(daysInMonth(y, m)).padStart(2, '0')}`;
}
export function minDate(a: string, b: string) { return a < b ? a : b; }
export function maxDate(a: string, b: string) { return a > b ? a : b; }

/** Monthly periods covering a fiscal year that starts in `startMonth` of `fiscalYearStartYear`. */
export function fiscalYearPeriods(fiscalYearStartYear: number, startMonth: number): { start: string; end: string; name: string }[] {
  const out = [];
  for (let i = 0; i < 12; i++) {
    const start = addMonths(`${fiscalYearStartYear}-${String(startMonth).padStart(2, '0')}-01`, i);
    const end = endOfMonth(start);
    out.push({ start, end, name: start.slice(0, 7) });
  }
  return out;
}
