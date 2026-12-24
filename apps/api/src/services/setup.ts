// SPDX-License-Identifier: AGPL-3.0-only
import { fiscalYearPeriods } from '@fourpillars/ledger';
import { type Db, one } from '../lib/db.js';
import { audit } from '../lib/audit.js';

type Seed = [code: string, name: string, type: string, subtype: string | null, isSystem: boolean];

/** Default US small-business chart. System accounts are undeletable. */
export const DEFAULT_COA: Seed[] = [
  ['1000', 'Business Checking', 'ASSET', 'BANK', false],
  ['1100', 'Accounts Receivable', 'ASSET', 'AR', true],
  ['1150', 'Supplier Prepayments', 'ASSET', 'SUPPLIER_PREPAYMENTS', true],
  ['1200', 'Prepaid Expenses', 'ASSET', 'PREPAID', false],
  ['1300', 'Undeposited Funds', 'ASSET', 'CLEARING', false],
  ['1500', 'Equipment', 'ASSET', 'FIXED_ASSET', false],
  ['1510', 'Accumulated Depreciation', 'ASSET', 'ACCUMULATED_DEPRECIATION', false],
  ['2000', 'Accounts Payable', 'LIABILITY', 'AP', true],
  ['2100', 'Sales Tax Payable', 'LIABILITY', 'TAX_PAYABLE', true],
  ['2150', 'Customer Credits', 'LIABILITY', 'CUSTOMER_CREDITS', true],
  ['2200', 'Accrued Liabilities', 'LIABILITY', 'ACCRUED', false],
  ['2300', 'Deferred Revenue', 'LIABILITY', 'DEFERRED_REVENUE', true],
  ['2400', 'Credit Card', 'LIABILITY', 'CREDIT_CARD', false],
  ['2900', 'Suspense', 'LIABILITY', 'SUSPENSE', true],
  ['3000', "Owner's Capital", 'EQUITY', null, false],
  ['3100', 'Retained Earnings', 'EQUITY', 'RETAINED_EARNINGS', true],
  ['3200', 'Cumulative Translation Adjustment', 'EQUITY', 'CTA', true],
  ['4000', 'Sales', 'REVENUE', null, false],
  ['4100', 'Subscription Revenue', 'REVENUE', null, false],
  ['4200', 'Services Revenue', 'REVENUE', null, false],
  ['4900', 'Other Income', 'REVENUE', null, false],
  ['5000', 'Cost of Goods Sold', 'EXPENSE', null, false],
  ['6000', 'Advertising & Marketing', 'EXPENSE', null, false],
  ['6100', 'Bank Fees', 'EXPENSE', null, false],
  ['6200', 'Insurance', 'EXPENSE', null, false],
  ['6300', 'Office Expenses', 'EXPENSE', null, false],
  ['6400', 'Professional Fees', 'EXPENSE', null, false],
  ['6500', 'Rent', 'EXPENSE', null, false],
  ['6600', 'Software & Subscriptions', 'EXPENSE', null, false],
  ['6700', 'Travel', 'EXPENSE', null, false],
  ['6800', 'Meals', 'EXPENSE', null, false],
  ['6900', 'Wages & Salaries', 'EXPENSE', null, false],
  ['7000', 'Depreciation', 'EXPENSE', 'DEPRECIATION', false],
  ['8000', 'Foreign Exchange Gain/Loss', 'EXPENSE', 'FX_GAIN_LOSS', true],
  ['8100', 'Rounding', 'EXPENSE', 'ROUNDING', true],
];

export async function seedOrganization(db: Db, orgId: string, userId: string) {
  for (const [code, name, type, subtype, isSystem] of DEFAULT_COA) {
    await db.query(
      `INSERT INTO accounts (org_id, code, name, type, subtype, is_system, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [orgId, code, name, type, subtype, isSystem, userId]);
  }
  const taxPayable = await one(db, `SELECT id FROM accounts WHERE org_id = $1 AND subtype = 'TAX_PAYABLE'`, [orgId]);
  await db.query(`INSERT INTO tax_rates (org_id, name, type, components, liability_account_id, created_by) VALUES
    ($1, 'No Tax', 'EXEMPT', '[]', NULL, $3),
    ($1, 'Sales Tax 8.875%', 'OUTPUT', '[{"name":"Sales tax","rate":"0.08875","isCompound":false}]', $2, $3)`,
    [orgId, taxPayable.id, userId]);
}

/**
 * Creates a separate set of books: organization, OWNER membership, default chart, first entity.
 * Must run in a transaction whose tenant context is already `orgId` (RLS rejects the inserts otherwise).
 */
export async function createOrganization(db: Db, orgId: string, userId: string, input: {
  name: string; entityName?: string; functionalCurrency?: string; fiscalYearStartMonth?: number; ip?: string | null;
}) {
  await db.query(`INSERT INTO organizations (id, name, reporting_currency, created_by) VALUES ($1,$2,$3,$4)`,
    [orgId, input.name, (input.functionalCurrency ?? 'USD').toUpperCase(), userId]);
  await db.query(`INSERT INTO memberships (org_id, user_id, role, created_by) VALUES ($1,$2,'OWNER',$2)`, [orgId, userId]);
  await seedOrganization(db, orgId, userId);
  await createEntity(db, orgId, userId, { name: input.entityName || input.name, functionalCurrency: input.functionalCurrency, fiscalYearStartMonth: input.fiscalYearStartMonth });
  await audit(db, { orgId, userId, ip: input.ip }, 'org.created', 'organization', orgId, null, { name: input.name });
}

/** ORG-01: new entity gets 12 monthly periods for the current fiscal year (plus the prior one for backdating). */
export async function createEntity(db: Db, orgId: string, userId: string, input: {
  name: string; legalName?: string; functionalCurrency?: string; fiscalYearStartMonth?: number; timezone?: string;
  parentEntityId?: string | null; ownershipPct?: string; today?: string; createBankAccount?: boolean;
}) {
  const fysm = input.fiscalYearStartMonth ?? 1;
  const e = await one(db,
    `INSERT INTO entities (org_id, name, legal_name, functional_currency, fiscal_year_start_month, timezone, parent_entity_id, ownership_pct, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [orgId, input.name, input.legalName ?? input.name, (input.functionalCurrency ?? 'USD').toUpperCase(), fysm, input.timezone ?? 'UTC',
      input.parentEntityId ?? null, input.ownershipPct ?? '100', userId]);
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const [y, m] = today.split('-').map(Number);
  const fyStartYear = m >= fysm ? y : y - 1;
  await generateFiscalYear(db, orgId, e.id, userId, fyStartYear - 1, fysm);
  await generateFiscalYear(db, orgId, e.id, userId, fyStartYear, fysm);
  if (input.createBankAccount !== false) {
    const bankGl = await one(db, `SELECT id FROM accounts WHERE org_id = $1 AND code = '1000'`, [orgId]);
    const taken = bankGl && (await one(db, `SELECT 1 FROM bank_accounts WHERE account_id = $1`, [bankGl.id]));
    if (bankGl && !taken) {
      await db.query(`INSERT INTO bank_accounts (org_id, entity_id, account_id, name, currency, created_by) VALUES ($1,$2,$3,'Business Checking',$4,$5)`,
        [orgId, e.id, bankGl.id, e.functional_currency, userId]);
    }
  }
  await audit(db, { orgId, userId }, 'entity.created', 'entity', e.id, null, { name: e.name, functionalCurrency: e.functional_currency });
  return e;
}

export async function generateFiscalYear(db: Db, orgId: string, entityId: string, userId: string, fyStartYear: number, startMonth: number) {
  let created = 0;
  for (const p of fiscalYearPeriods(fyStartYear, startMonth)) {
    const r = await db.query(
      `INSERT INTO periods (org_id, entity_id, name, start_date, end_date, created_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (entity_id, start_date) DO NOTHING`, [orgId, entityId, p.name, p.start, p.end, userId]);
    created += r.rowCount ?? 0;
  }
  return created;
}
