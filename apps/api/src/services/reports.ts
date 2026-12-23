// SPDX-License-Identifier: AGPL-3.0-only
import { dec, sum, agingBucket, AGING_BUCKETS, naturalBalance, allocate, addDays, type Dec } from '@fourpillars/ledger';
import { type Db, one, many } from '../lib/db.js';
import { notFound } from '../lib/errors.js';

const POSTED = `e.status IN ('POSTED','REVERSED')`;
const DOC_SOURCES = `('INVOICE','BILL','CREDIT_NOTE','SUPPLIER_CREDIT')`;

export function fiscalYearStart(asOf: string, startMonth: number): string {
  const [y, m] = asOf.split('-').map(Number);
  const year = m >= startMonth ? y : y - 1;
  return `${year}-${String(startMonth).padStart(2, '0')}-01`;
}

async function entity(db: Db, id: string) {
  const e = await one(db, `SELECT * FROM entities WHERE id = $1`, [id]);
  if (!e) throw notFound('Entity');
  return e;
}

/** SQL fragment + params filtering lines to dimension values: {dimensionId: valueId} */
function dimFilter(filters: Record<string, string>, startIdx: number) {
  const parts: string[] = [];
  const params: string[] = [];
  let i = startIdx;
  for (const [dim, val] of Object.entries(filters)) {
    parts.push(`AND EXISTS (SELECT 1 FROM journal_line_dimensions f WHERE f.journal_line_id = l.id AND f.dimension_id = $${i++} AND f.value_id = $${i++})`);
    params.push(dim, val);
  }
  return { sql: parts.join(' '), params };
}

/** RPT-01 trial balance as of a date (accrual). TB balances by construction. */
export async function trialBalance(db: Db, entityId: string, asOf: string) {
  await entity(db, entityId);
  const rows = await many(db, `
    SELECT a.id, a.code, a.name, a.type, sum(l.base_debit) AS debit, sum(l.base_credit) AS credit
      FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
     WHERE l.entity_id = $1 AND l.date <= $2 AND ${POSTED}
     GROUP BY a.id ORDER BY a.code`, [entityId, asOf]);
  const lines = rows.map((r) => {
    const net = dec(r.debit).minus(dec(r.credit));
    return { accountId: r.id, code: r.code, name: r.name, type: r.type, debit: net.gt(0) ? net.toFixed(2) : '0.00', credit: net.lt(0) ? net.abs().toFixed(2) : '0.00' };
  }).filter((l) => l.debit !== '0.00' || l.credit !== '0.00');
  const totalDebit = sum(lines.map((l) => l.debit)).toFixed(2);
  const totalCredit = sum(lines.map((l) => l.credit)).toFixed(2);
  return { asOf, lines, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

interface PnlOptions { from: string; to: string; basis?: 'ACCRUAL' | 'CASH'; groupByDimensionId?: string | null; filters?: Record<string, string> }

/** Raw P&L movements by account (and optional dimension value), accrual basis. */
async function pnlAccrual(db: Db, entityId: string, o: PnlOptions) {
  const f = dimFilter(o.filters ?? {}, o.groupByDimensionId ? 5 : 4);
  const groupCol = o.groupByDimensionId
    ? `(SELECT g.value_id FROM journal_line_dimensions g WHERE g.journal_line_id = l.id AND g.dimension_id = $4)`
    : `NULL::uuid`;
  const params: unknown[] = [entityId, o.from, o.to];
  if (o.groupByDimensionId) params.push(o.groupByDimensionId);
  return many(db, `
    SELECT a.id AS account_id, ${groupCol} AS group_id, sum(l.base_debit - l.base_credit) AS net
      FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
     WHERE l.entity_id = $1 AND l.date BETWEEN $2 AND $3 AND ${POSTED} AND a.type IN ('REVENUE','EXPENSE') ${f.sql}
     GROUP BY 1, 2`, [...params, ...f.params]);
}

/**
 * Spec 6.3 cash basis, derived from payments (never a second ledger):
 *  non-document entries count as-is; document lines count in proportion to
 *  settlement (payments + credit allocations) dated within the range.
 */
async function pnlCash(db: Db, entityId: string, o: PnlOptions) {
  const f = dimFilter(o.filters ?? {}, o.groupByDimensionId ? 5 : 4);
  const groupCol = o.groupByDimensionId ? `(SELECT g.value_id FROM journal_line_dimensions g WHERE g.journal_line_id = l.id AND g.dimension_id = $4)` : `NULL::uuid`;
  const params: unknown[] = [entityId, o.from, o.to];
  if (o.groupByDimensionId) params.push(o.groupByDimensionId);
  const direct = await many(db, `
    SELECT a.id AS account_id, ${groupCol} AS group_id, sum(l.base_debit - l.base_credit) AS net
      FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
     WHERE l.entity_id = $1 AND l.date BETWEEN $2 AND $3 AND ${POSTED} AND a.type IN ('REVENUE','EXPENSE')
       AND e.source_type NOT IN ${DOC_SOURCES} ${f.sql}
     GROUP BY 1, 2`, [...params, ...f.params]);

  // settlement of each document within range
  const settled = await many(db, `
    SELECT document_id, sum(amount) AS amount FROM (
      SELECT pa.document_id, pa.amount FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
       WHERE p.entity_id = $1 AND p.status = 'POSTED' AND p.date BETWEEN $2 AND $3
      UNION ALL
      SELECT ca.document_id, ca.amount FROM credit_allocations ca JOIN documents d ON d.id = ca.document_id
       WHERE d.entity_id = $1 AND ca.date BETWEEN $2 AND $3
      UNION ALL
      SELECT ca.credit_id, ca.amount FROM credit_allocations ca JOIN documents d ON d.id = ca.credit_id
       WHERE d.entity_id = $1 AND ca.date BETWEEN $2 AND $3
    ) s GROUP BY document_id`, [entityId, o.from, o.to]);
  const out = [...direct];
  if (!settled.length) return out;
  // P&L lines of those documents' posting entries
  const docLines = await many(db, `
    SELECT d.id AS document_id, d.total, d.fx_rate, l.account_id, ${o.groupByDimensionId ? `(SELECT g.value_id FROM journal_line_dimensions g WHERE g.journal_line_id = l.id AND g.dimension_id = $2)` : 'NULL::uuid'} AS group_id,
           (l.base_debit - l.base_credit) AS net, l.id AS line_id
      FROM documents d JOIN journal_lines l ON l.journal_entry_id = d.journal_entry_id JOIN accounts a ON a.id = l.account_id
     WHERE d.id = ANY($1::uuid[]) AND a.type IN ('REVENUE','EXPENSE') ORDER BY d.id, l.line_no`,
    o.groupByDimensionId ? [settled.map((s) => s.document_id), o.groupByDimensionId] : [settled.map((s) => s.document_id)]);
  const filterVals = Object.entries(o.filters ?? {});
  let lineDims = new Map<string, Record<string, string>>();
  if (filterVals.length && docLines.length) {
    const dl = await many(db, `SELECT journal_line_id, dimension_id, value_id FROM journal_line_dimensions WHERE journal_line_id = ANY($1::uuid[])`, [docLines.map((l) => l.line_id)]);
    lineDims = dl.reduce((m, r) => { (m.get(r.journal_line_id) ?? m.set(r.journal_line_id, {}).get(r.journal_line_id)!)[r.dimension_id] = r.value_id; return m; }, new Map<string, Record<string, string>>());
  }
  const settledBy = new Map(settled.map((s) => [s.document_id, dec(s.amount)]));
  const byDoc = new Map<string, any[]>();
  for (const l of docLines) (byDoc.get(l.document_id) ?? byDoc.set(l.document_id, []).get(l.document_id)!).push(l);
  for (const [docId, all] of byDoc) {
    const lines = all.filter((l) => !dec(l.net).isZero());
    if (!lines.length) continue;
    const ratio = settledBy.get(docId)!.dividedBy(dec(lines[0].total));
    const shares = allocate(sum(lines.map((l) => l.net)).times(ratio), lines.map((l) => l.net));
    lines.forEach((l, i) => {
      if (filterVals.some(([d, v]) => lineDims.get(l.line_id)?.[d] !== v)) return;
      out.push({ account_id: l.account_id, group_id: l.group_id, net: shares[i].toFixed(4) });
    });
  }
  return out;
}

/** RPT-01 P&L for a range; optional dimension matrix (DIM-01) and cash basis. */
export async function profitAndLoss(db: Db, entityId: string, o: PnlOptions) {
  await entity(db, entityId);
  const raw = o.basis === 'CASH' ? await pnlCash(db, entityId, o) : await pnlAccrual(db, entityId, o);
  const accounts = await many(db, `SELECT id, code, name, type FROM accounts WHERE type IN ('REVENUE','EXPENSE') ORDER BY code`);
  const groups = o.groupByDimensionId ? await many(db, `SELECT id, code, name FROM dimension_values WHERE dimension_id = $1 ORDER BY code`, [o.groupByDimensionId]) : [];
  const columns = o.groupByDimensionId ? [...groups.map((g) => ({ id: g.id as string | null, name: g.name })), { id: null, name: 'Unassigned' }] : [{ id: null, name: 'Total' }];
  const cell = new Map<string, Dec>();
  for (const r of raw) {
    const key = `${r.account_id}|${o.groupByDimensionId ? r.group_id ?? 'null' : 'null'}`;
    cell.set(key, (cell.get(key) ?? dec(0)).plus(dec(r.net)));
  }
  const section = (type: 'REVENUE' | 'EXPENSE') => {
    const rows = accounts.filter((a) => a.type === type).map((a) => {
      const values = columns.map((c) => naturalBalance(type, cell.get(`${a.id}|${c.id ?? 'null'}`) ?? 0));
      return { accountId: a.id, code: a.code, name: a.name, values: values.map((v) => v.toFixed(2)), total: sum(values).toFixed(2) };
    }).filter((r) => r.values.some((v) => v !== '0.00'));
    const totals = columns.map((_, i) => sum(rows.map((r) => r.values[i])).toFixed(2));
    return { rows, totals, total: sum(totals).toFixed(2) };
  };
  const revenue = section('REVENUE');
  const expenses = section('EXPENSE');
  const netIncome = columns.map((_, i) => dec(revenue.totals[i]).minus(dec(expenses.totals[i])).toFixed(2));
  // drop the "Unassigned" column if empty
  return { from: o.from, to: o.to, basis: o.basis ?? 'ACCRUAL', columns, revenue, expenses, netIncome, netIncomeTotal: sum(netIncome).toFixed(2) };
}

/** RPT-01 balance sheet; spec 6.9 current-year earnings and retained earnings derived. */
export async function balanceSheet(db: Db, entityId: string, asOf: string) {
  const e = await entity(db, entityId);
  const fyStart = fiscalYearStart(asOf, e.fiscal_year_start_month);
  const rows = await many(db, `
    SELECT a.id, a.code, a.name, a.type, a.subtype, sum(l.base_debit - l.base_credit) AS net
      FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
     WHERE l.entity_id = $1 AND l.date <= $2 AND ${POSTED} AND a.type IN ('ASSET','LIABILITY','EQUITY')
     GROUP BY a.id ORDER BY a.code`, [entityId, asOf]);
  const pl = await one(db, `
    SELECT coalesce(sum(CASE WHEN l.date < $2 THEN l.base_debit - l.base_credit END),0) AS prior,
           coalesce(sum(CASE WHEN l.date >= $2 THEN l.base_debit - l.base_credit END),0) AS current
      FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
     WHERE l.entity_id = $1 AND l.date <= $3 AND ${POSTED} AND a.type IN ('REVENUE','EXPENSE')`, [entityId, fyStart, asOf]);
  const mk = (type: string) => rows.filter((r) => r.type === type).map((r) => ({ accountId: r.id, code: r.code, name: r.name, balance: naturalBalance(type, r.net).toFixed(2) })).filter((r) => r.balance !== '0.00');
  const assets = mk('ASSET');
  const liabilities = mk('LIABILITY');
  const equity = mk('EQUITY');
  const priorEarnings = dec(pl.prior).negated();
  const currentEarnings = dec(pl.current).negated();
  const re = rows.find((r) => r.subtype === 'RETAINED_EARNINGS');
  // retained earnings line = RE account postings + prior-year P&L
  const reIdx = equity.findIndex((x) => x.accountId === re?.id);
  const reBalance = (reIdx >= 0 ? dec(equity[reIdx].balance) : dec(0)).plus(priorEarnings);
  const equityRows = equity.filter((x) => x.accountId !== re?.id);
  if (!reBalance.isZero()) equityRows.push({ accountId: re?.id ?? 'retained-earnings', code: re?.code ?? '', name: 'Retained Earnings', balance: reBalance.toFixed(2) });
  equityRows.push({ accountId: 'current-year-earnings', code: '', name: 'Current Year Earnings', balance: currentEarnings.toFixed(2) });
  const totalAssets = sum(assets.map((a) => a.balance));
  const totalLiabilities = sum(liabilities.map((a) => a.balance));
  const totalEquity = sum(equityRows.map((a) => a.balance));
  return {
    asOf, fiscalYearStart: fyStart,
    assets: { rows: assets, total: totalAssets.toFixed(2) },
    liabilities: { rows: liabilities, total: totalLiabilities.toFixed(2) },
    equity: { rows: equityRows, total: totalEquity.toFixed(2) },
    totalLiabilitiesAndEquity: totalLiabilities.plus(totalEquity).toFixed(2),
    balanced: totalAssets.eq(totalLiabilities.plus(totalEquity)),
  };
}

/** RPT-01 GL detail / account transactions with opening and running balance. */
export async function generalLedger(db: Db, entityId: string, o: { from: string; to: string; accountId?: string | null }) {
  await entity(db, entityId);
  const accounts = await many(db, `SELECT id, code, name, type FROM accounts WHERE ($1::uuid IS NULL OR id = $1) ORDER BY code`, [o.accountId ?? null]);
  const opening = await many(db, `SELECT l.account_id, sum(l.base_debit - l.base_credit) AS net FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
     WHERE l.entity_id = $1 AND l.date < $2 AND ${POSTED} AND ($3::uuid IS NULL OR l.account_id = $3) GROUP BY l.account_id`, [entityId, o.from, o.accountId ?? null]);
  const lines = await many(db, `SELECT l.account_id, l.date, l.description, l.base_debit, l.base_credit, l.debit, l.credit, l.currency, e.id AS journal_entry_id, e.number, e.memo, e.source_type, e.source_id, c.name AS contact_name
      FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id LEFT JOIN contacts c ON c.id = l.contact_id
     WHERE l.entity_id = $1 AND l.date BETWEEN $2 AND $3 AND ${POSTED} AND ($4::uuid IS NULL OR l.account_id = $4)
     ORDER BY l.date, e.number, l.line_no`, [entityId, o.from, o.to, o.accountId ?? null]);
  const openMap = new Map(opening.map((r) => [r.account_id, dec(r.net)]));
  const byAcct = new Map<string, any[]>();
  for (const l of lines) (byAcct.get(l.account_id) ?? byAcct.set(l.account_id, []).get(l.account_id)!).push(l);
  return {
    from: o.from, to: o.to,
    accounts: accounts.filter((a) => byAcct.has(a.id) || openMap.has(a.id)).map((a) => {
      let bal = openMap.get(a.id) ?? dec(0);
      const openingBalance = bal.toFixed(2);
      const rows = (byAcct.get(a.id) ?? []).map((l) => {
        bal = bal.plus(dec(l.base_debit)).minus(dec(l.base_credit));
        return { date: l.date, number: l.number, journalEntryId: l.journal_entry_id, memo: l.memo, description: l.description, contact: l.contact_name, sourceType: l.source_type, sourceId: l.source_id,
          debit: dec(l.base_debit).toFixed(2), credit: dec(l.base_credit).toFixed(2), balance: bal.toFixed(2) };
      });
      return { accountId: a.id, code: a.code, name: a.name, type: a.type, openingBalance, closingBalance: bal.toFixed(2), rows };
    }),
  };
}

/** Spec 6.9: aged AR/AP uses open amount at the as-of date. */
export async function aging(db: Db, entityId: string, kind: 'AR' | 'AP', asOf: string) {
  await entity(db, entityId);
  const types = kind === 'AR' ? ['INVOICE', 'CREDIT_NOTE'] : ['BILL', 'SUPPLIER_CREDIT'];
  const docs = await many(db, `
    SELECT d.id, d.type, d.number, d.reference, d.date, d.due_date, d.total, d.currency, d.fx_rate, d.contact_id, c.name AS contact_name,
      d.total - coalesce((SELECT sum(pa.amount) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id WHERE pa.document_id = d.id AND p.status = 'POSTED' AND p.date <= $3), 0)
              - coalesce((SELECT sum(ca.amount) FROM credit_allocations ca WHERE (ca.document_id = d.id OR ca.credit_id = d.id) AND ca.date <= $3), 0) AS open
      FROM documents d JOIN contacts c ON c.id = d.contact_id
     WHERE d.entity_id = $1 AND d.type = ANY($2::text[]) AND d.date <= $3 AND d.journal_entry_id IS NOT NULL
       AND NOT (d.status = 'VOIDED' AND (SELECT date FROM journal_entries WHERE id = d.void_journal_entry_id) <= $3)`, [entityId, types, asOf]);
  const contacts = new Map<string, { contactId: string; name: string; buckets: Record<string, Dec>; total: Dec; documents: any[] }>();
  for (const d of docs) {
    let open = dec(d.open);
    if (open.isZero()) continue;
    if (d.type === 'CREDIT_NOTE' || d.type === 'SUPPLIER_CREDIT') open = open.negated();
    const baseOpen = open.times(dec(d.fx_rate)).toDecimalPlaces(2);
    const bucket = d.due_date ? agingBucket(d.due_date, asOf) : 'current';
    const c = contacts.get(d.contact_id) ?? { contactId: d.contact_id, name: d.contact_name, buckets: Object.fromEntries(AGING_BUCKETS.map((b) => [b, dec(0)])), total: dec(0), documents: [] as any[] };
    c.buckets[bucket] = c.buckets[bucket].plus(baseOpen);
    c.total = c.total.plus(baseOpen);
    c.documents.push({ id: d.id, type: d.type, number: d.number ?? d.reference, date: d.date, dueDate: d.due_date, open: baseOpen.toFixed(2), bucket });
    contacts.set(d.contact_id, c);
  }
  const rows = [...contacts.values()].sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({
    contactId: c.contactId, name: c.name, total: c.total.toFixed(2), documents: c.documents,
    buckets: Object.fromEntries(AGING_BUCKETS.map((b) => [b, c.buckets[b].toFixed(2)])),
  }));
  const totals = Object.fromEntries(AGING_BUCKETS.map((b) => [b, sum(rows.map((r) => r.buckets[b])).toFixed(2)]));
  return { asOf, kind, buckets: AGING_BUCKETS, rows, totals, total: sum(rows.map((r) => r.total)).toFixed(2) };
}

/** RPT-02 dashboard tiles. */
export async function dashboard(db: Db, entityId: string, today: string) {
  const e = await entity(db, entityId);
  const banks = await many(db, `SELECT b.id, b.name, b.currency,
      (SELECT coalesce(sum(l.debit - l.credit),0) FROM journal_lines l JOIN journal_entries je ON je.id = l.journal_entry_id WHERE l.account_id = b.account_id AND je.status IN ('POSTED','REVERSED')) AS ledger_balance,
      (SELECT coalesce(sum(s.amount),0) FROM bank_statement_lines s WHERE s.bank_account_id = b.id AND s.status = 'POSTED') AS statement_balance,
      (SELECT count(*) FROM bank_statement_lines s WHERE s.bank_account_id = b.id AND s.status = 'POSTED' AND s.recon_state = 'UNRECONCILED') AS to_reconcile
    FROM bank_accounts b WHERE b.entity_id = $1 ORDER BY b.created_at`, [entityId]);
  const docTile = async (type: string) => one(db, `SELECT count(*) FILTER (WHERE status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')) AS open_count,
      coalesce(sum(amount_due * fx_rate) FILTER (WHERE status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')),0) AS open_total,
      count(*) FILTER (WHERE status IN ('AWAITING_PAYMENT','PARTIALLY_PAID') AND due_date < $3) AS overdue_count,
      coalesce(sum(amount_due * fx_rate) FILTER (WHERE status IN ('AWAITING_PAYMENT','PARTIALLY_PAID') AND due_date < $3),0) AS overdue_total,
      count(*) FILTER (WHERE status = 'DRAFT') AS draft_count,
      count(*) FILTER (WHERE status = 'AWAITING_APPROVAL') AS awaiting_approval_count
    FROM documents WHERE entity_id = $1 AND type = $2`, [entityId, type, today]);
  const fyStart = fiscalYearStart(today, e.fiscal_year_start_month);
  const from = addDays(`${today.slice(0, 8)}01`, -150).slice(0, 8) + '01';
  const cashflow = await many(db, `SELECT to_char(l.date, 'YYYY-MM') AS month,
      coalesce(sum(l.base_debit),0) AS cash_in, coalesce(sum(l.base_credit),0) AS cash_out
    FROM journal_lines l JOIN journal_entries je ON je.id = l.journal_entry_id
    WHERE l.entity_id = $1 AND je.status IN ('POSTED','REVERSED') AND je.source_type <> 'TRANSFER' AND l.date >= $2 AND l.date <= $3
      AND l.account_id IN (SELECT account_id FROM bank_accounts WHERE entity_id = $1)
    GROUP BY 1 ORDER BY 1`, [entityId, from, today]);
  const pl = await profitAndLoss(db, entityId, { from: fyStart, to: today });
  const periods = await many(db, `SELECT status, count(*) AS n FROM periods WHERE entity_id = $1 AND end_date < $2 GROUP BY status`, [entityId, today]);
  return {
    banks: banks.map((b) => ({ ...b, ledger_balance: dec(b.ledger_balance).toFixed(2), statement_balance: dec(b.statement_balance).toFixed(2) })),
    invoices: await docTile('INVOICE'), bills: await docTile('BILL'),
    cashflow: cashflow.map((c) => ({ month: c.month, cashIn: dec(c.cash_in).toFixed(2), cashOut: dec(c.cash_out).toFixed(2) })),
    yearToDate: { from: fyStart, revenue: pl.revenue.total, expenses: pl.expenses.total, netIncome: pl.netIncomeTotal },
    periods,
  };
}
