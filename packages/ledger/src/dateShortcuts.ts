// SPDX-License-Identifier: AGPL-3.0-only
import { addDays, addMonths, toISO, parseISO } from './dates.js';

const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * UX principle 4: date shortcuts. t, tom, yes, +Nd/+Nw/+Nm/+Ny (and -),
 * "next fri", "*N" (day N of current month), or an ISO / m/d/yyyy date.
 */
export function parseDateShortcut(input: string, today: string): string | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s === 't' || s === 'today') return today;
  if (s === 'tom' || s === 'tomorrow') return addDays(today, 1);
  if (s === 'yes' || s === 'yesterday') return addDays(today, -1);
  let m = s.match(/^([+-])(\d+)\s*([dwmy]?)$/);
  if (m) {
    const n = Number(m[2]) * (m[1] === '-' ? -1 : 1);
    const unit = m[3] || 'd';
    if (unit === 'd') return addDays(today, n);
    if (unit === 'w') return addDays(today, n * 7);
    if (unit === 'm') return addMonths(today, n);
    return addMonths(today, n * 12);
  }
  m = s.match(/^\*(\d{1,2})$/);
  if (m) {
    const day = Number(m[1]);
    if (day < 1 || day > 31) return null;
    return `${today.slice(0, 8)}${String(day).padStart(2, '0')}`;
  }
  m = s.match(/^next\s+([a-z]{3})/);
  if (m) {
    const target = DOW.indexOf(m[1]);
    if (target < 0) return null;
    const cur = parseISO(today).getUTCDay();
    let delta = (target - cur + 7) % 7;
    if (delta === 0) delta = 7;
    return addDays(today, delta);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return toISO(new Date(Date.UTC(y, Number(m[1]) - 1, Number(m[2]))));
  }
  return null;
}

/** UX principle 4: arithmetic in numeric fields. Supports + - * / and parentheses. */
export function evalArithmetic(input: string): string | null {
  const s = input.replace(/[,\s$]/g, '');
  if (!/^[0-9+\-*/().]+$/.test(s)) return null;
  // tiny recursive-descent parser using Decimal for exactness
  let i = 0;
  const peek = () => s[i];
  // eslint-disable-next-line @typescript-eslint/no-use-before-define
  const parseExpr = (): any => {
    let v = parseTerm();
    while (peek() === '+' || peek() === '-') { const op = s[i++]; const r = parseTerm(); v = op === '+' ? v.plus(r) : v.minus(r); }
    return v;
  };
  const parseTerm = (): any => {
    let v = parseFactor();
    while (peek() === '*' || peek() === '/') { const op = s[i++]; const r = parseFactor(); v = op === '*' ? v.times(r) : v.dividedBy(r); }
    return v;
  };
  const parseFactor = (): any => {
    if (peek() === '-') { i++; return parseFactor().negated(); }
    if (peek() === '(') { i++; const v = parseExpr(); if (s[i++] !== ')') throw new Error('paren'); return v; }
    const m = s.slice(i).match(/^\d+(\.\d+)?|^\.\d+/);
    if (!m) throw new Error('num');
    i += m[0].length;
    return new DecimalCtor(m[0]);
  };
  try {
    const v = parseExpr();
    if (i !== s.length || !v.isFinite()) return null;
    return v.toDecimalPlaces(4).toString();
  } catch { return null; }
}
import { D as DecimalCtor } from './money.js';
