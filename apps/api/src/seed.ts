// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Demo data for local testing. Goes through the public HTTP API (same code
 * paths as the web app). Safe to re-run: exits early if the demo user exists.
 *
 *   pnpm seed            -> demo@fourpillarsaccounting.com / password123
 */
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays } from '@fourpillars/ledger';
import { buildApp } from './app.js';
import { migrate } from './migrate.js';
import { config } from './config.js';
import { pool, closePool } from './lib/db.js';

const EMAIL = process.env.SEED_EMAIL ?? 'demo@fourpillarsaccounting.com';
const PASSWORD = process.env.SEED_PASSWORD ?? 'password123';
const today = new Date().toISOString().slice(0, 10);
const ago = (n: number) => addDays(today, -n);

await migrate(config.ownerDatabaseUrl, (m) => console.log(`[migrate] ${m}`));
const exists = await pool().query(`SELECT 1 FROM users WHERE email = $1`, [EMAIL]);
if (exists.rows[0]) {
  console.log(`Demo user ${EMAIL} already exists. Sign in with password "${PASSWORD}" (or run pnpm db:reset && pnpm seed).`);
  await closePool();
  process.exit(0);
}

const app = await buildApp();
let cookie = '';
async function call(method: string, url: string, body?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: body as any, headers: cookie ? { cookie } : {} });
  if (res.headers['set-cookie']) cookie = String(res.headers['set-cookie']).split(';')[0];
  if (res.statusCode >= 400) throw new Error(`${method} ${url} -> ${res.statusCode} ${res.body}`);
  return res.body ? JSON.parse(res.body) : null;
}

await call('POST', '/api/auth/signup', { email: EMAIL, password: PASSWORD, name: 'Demo Owner', orgName: 'Northwind Analytics', entityName: 'Northwind Analytics Inc.' });
const me = await call('GET', '/api/auth/me');
const E = `/api/entities/${me.entities[0].id}`;
const accounts: any[] = await call('GET', '/api/accounts');
const A = (code: string) => accounts.find((a) => a.code === code).id;
const tax = (await call('GET', '/api/tax-rates')).find((t: any) => t.name.startsWith('Sales Tax')).id;
const bank = (await call('GET', `${E}/bank-accounts`))[0];

// dimension: Department (required on expenses would be strict for a demo; keep optional)
const dept = await call('POST', '/api/dimensions', { name: 'Department', values: [{ code: 'ENG', name: 'Engineering' }, { code: 'SALES', name: 'Sales' }, { code: 'G&A', name: 'G&A' }] });
const deptValues = (await call('GET', '/api/dimensions')).find((d: any) => d.id === dept.id).values;
const D = (code: string) => ({ [dept.id]: deptValues.find((v: any) => v.code === code).id });

const contact = (name: string, kind: 'c' | 's', extra: Record<string, unknown> = {}) =>
  call('POST', '/api/contacts', { name, isCustomer: kind === 'c', isSupplier: kind === 's', ...extra });
const acme = await contact('Acme Corp', 'c', { email: 'ap@acme.example', paymentTermsDays: 30, defaultSalesAccountId: A('4100') });
const beta = await contact('Beta LLC', 'c', { paymentTermsDays: 15 });
const globex = await contact('Globex Industries', 'c', { paymentTermsDays: 45, aliases: ['GLOBEX IND'] });
const initech = await contact('Initech', 'c');
const aws = await contact('Cloud Hosting Co', 's', { defaultPurchaseAccountId: A('6600'), aliases: ['CLOUDHOST'] });
const landlord = await contact('Harbor Properties', 's', { defaultPurchaseAccountId: A('6500') });
const lawyer = await contact('Pratt & Lane LLP', 's', { defaultPurchaseAccountId: A('6400') });

await call('POST', '/api/items', { code: 'SUB-PRO', name: 'Pro subscription (annual)', description: 'Analytics Pro, 12 months', salesPrice: '12000', salesAccountId: A('4100') });
await call('POST', '/api/items', { code: 'ONBOARD', name: 'Onboarding', description: 'Implementation and onboarding services', salesPrice: '2500', salesAccountId: A('4200') });
await call('POST', '/api/items', { code: 'CONSULT', name: 'Consulting (hourly)', salesPrice: '200', salesAccountId: A('4200'), taxRateId: tax });

// opening capital
await call('POST', `${E}/journals`, { date: ago(75), memo: 'Founder capital contribution', lines: [{ accountId: bank.account_id, debit: '50000' }, { accountId: A('3000'), credit: '50000' }] });

const inv = async (c: any, date: string, lines: any[], action = 'approve', extra: Record<string, unknown> = {}) =>
  call('POST', `${E}/documents`, { type: 'INVOICE', contactId: c.id, date, action, lines, ...extra });
const bill = async (c: any, date: string, number: string, lines: any[], action = 'approve') =>
  call('POST', `${E}/documents`, { type: 'BILL', contactId: c.id, date, number, action, lines });

const i1 = await inv(acme, ago(62), [{ description: 'Analytics Pro, 12 months', quantity: '1', unitPrice: '12000', accountId: A('4100') }, { description: 'Onboarding', quantity: '1', unitPrice: '2500', accountId: A('4200') }]);
const i2 = await inv(beta, ago(40), [{ description: 'Consulting', quantity: '10', unitPrice: '200', accountId: A('4200'), taxRateId: tax }]);
const i3 = await inv(beta, ago(35), [{ description: 'Consulting', quantity: '6.25', unitPrice: '200', accountId: A('4200') }]);
const i4 = await inv(globex, ago(20), [{ description: 'Analytics Team, quarterly', quantity: '1', unitPrice: '4800', accountId: A('4100') }]);
await inv(initech, ago(3), [{ description: 'Custom dashboard build', quantity: '24', unitPrice: '175', accountId: A('4200') }], 'save');
await inv(acme, ago(1), [{ description: 'Additional seats', quantity: '5', unitPrice: '300', accountId: A('4100') }], 'submit');

const b1 = await bill(landlord, ago(58), 'HP-1101', [{ description: 'Office rent', quantity: '1', unitPrice: '4200', accountId: A('6500'), dimensions: D('G&A') }]);
const b2 = await bill(aws, ago(30), 'CH-88412', [{ description: 'Cloud hosting', quantity: '1', unitPrice: '1830.55', accountId: A('6600'), dimensions: D('ENG') }]);
await bill(lawyer, ago(12), 'PL-2207', [{ description: 'Contract review', quantity: '3.5', unitPrice: '450', accountId: A('6400'), dimensions: D('G&A') }]);
await bill(landlord, ago(27), 'HP-1102', [{ description: 'Office rent', quantity: '1', unitPrice: '4200', accountId: A('6500'), dimensions: D('G&A') }]);

// some history already paid
await call('POST', `${E}/payments`, { type: 'SPEND', contactId: landlord.id, date: ago(55), bankAccountId: bank.id, amount: '4200', reference: 'ACH HP-1101', allocations: [{ documentId: b1.id, amount: '4200' }] });

// bank statement: some lines reconciled already, the rest waiting with suggestions
const lines = [
  [ago(75), 'Deposit - founder capital', '50000.00', ''],
  [ago(55), 'ACH DEBIT HARBOR PROPERTIES', '-4200.00', 'HP-1101'],
  [ago(32), `ACME CORP PAYMENT ${i1.number}`, '14500.00', ''],
  [ago(28), 'CLOUDHOST*BILLING', '-1830.55', ''],
  [ago(22), 'STRIPE TRANSFER', '1250.00', ''],
  [ago(18), 'GUSTO PAYROLL', '-18400.00', ''],
  [ago(14), 'BETA LLC', '2177.50', ''],
  [ago(9), 'COFFEE ROASTERS', '-46.80', ''],
  [ago(6), 'SERVICE FEE', '-15.00', ''],
  [ago(4), 'GOOGLE *WORKSPACE', '-144.00', ''],
];
const csv = ['Date,Description,Amount,Reference', ...lines.map((l) => l.map((x) => (x.includes(',') ? `"${x}"` : x)).join(','))].join('\n');
await call('POST', `/api/bank-accounts/${bank.id}/import`, { csv });

// reconcile the opening capital and the rent payment so the screen shows a mix
const open = await call('GET', `/api/bank-accounts/${bank.id}/lines`);
for (const l of open.lines) {
  if (l.description.startsWith('Deposit') || l.description.includes('HARBOR')) {
    const s = l.suggestions[0];
    if (s) await call('POST', `/api/bank-lines/${l.id}/reconcile`, { action: 'match', targets: s.items.map((i: any) => ({ type: i.type, id: i.id })) });
  }
  if (l.description === 'GUSTO PAYROLL') {
    await call('POST', `/api/bank-lines/${l.id}/reconcile`, { action: 'create', accountId: A('6900'), description: 'Payroll' });
  }
}

// a second file to try importing yourself (overlaps one line to show dedupe)
const next = [
  [ago(4), 'GOOGLE *WORKSPACE', '-144.00', ''],
  [ago(2), 'GLOBEX IND WIRE', '4800.00', i4.number],
  [ago(1), 'TRANSFER TO SAVINGS', '-5000.00', ''],
];
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'samples');
await mkdir(dir, { recursive: true });
const file = path.join(dir, 'demo-statement-2.csv');
await writeFile(file, ['Date,Description,Amount,Reference', ...next.map((l) => l.join(','))].join('\n') + '\n');

void i2; void i3; void b2;
console.log(`
Seeded demo organization "Northwind Analytics".
  Sign in:  ${EMAIL} / ${PASSWORD}
  Try importing samples/demo-statement-2.csv on the Bank page (one line is a duplicate and will be skipped).
`);
await app.close();
await closePool();
