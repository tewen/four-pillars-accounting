#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Spec §4: floating point is banned for money. Flags float-producing calls in
// server and ledger code. Append `// float-ok` to a line to allow it explicitly.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['packages/ledger/src', 'apps/api/src'];
const BANNED = [/\bparseFloat\s*\(/, /\bNumber\s*\(\s*[a-zA-Z_.]*(amount|total|debit|credit|price|balance|due|paid)/i, /\bMath\.round\s*\(/, /\.toFixed\s*\(/];
// .toFixed is fine on Decimal; only flag when called on a numeric literal or Number(...)
const TOFIXED_BAD = /(\d|\))\s*\.toFixed\s*\(/;

let bad = 0;
function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx|js|mjs)$/.test(f)) check(p);
  }
}
function check(file) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.includes('float-ok')) return;
    const hits = BANNED.slice(0, 3).some((r) => r.test(line)) || (BANNED[3].test(line) && TOFIXED_BAD.test(line) && /Number\(/.test(line));
    if (hits) { console.log(`${file}:${i + 1}: ${line.trim()}`); bad++; }
  });
}
ROOTS.forEach(walk);
if (bad) { console.error(`\n${bad} possible floating-point money operation(s). Use Decimal (packages/ledger money.ts).`); process.exit(1); }
console.log('No floating-point money operations found.');
