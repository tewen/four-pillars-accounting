// SPDX-License-Identifier: AGPL-3.0-only
import { dec, round, sum, suggestMatches, computeTax, type OpenItem } from '@fourpillars/ledger';
import { type Db, one, many } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { sha256 } from '../lib/hash.js';
import { audit } from '../lib/audit.js';
import { actor, type Ctx } from '../lib/context.js';
import { parseCsv, parseAmount, parseDate, guessMapping, type CsvMapping } from '../lib/csv.js';
import { postEntry, type EntryLineInput } from './ledger.js';
import { recordPayment } from './payments.js';

export async function loadBank(db: Db, ctx: Ctx, id: string) {
  const b = await one(db, `SELECT * FROM bank_accounts WHERE id = $1`, [id]);
  if (!b || (ctx.entityScope && !ctx.entityScope.includes(b.entity_id))) throw notFound('Bank account');
  return b;
}

export interface ImportResult { inserted: number; duplicates: number; errors: { row: number; message: string }[]; mapping: Partial<CsvMapping>; header: string[] }

/** BNK-01 import: dedupe on (bank_account_id, external_id); replays create zero duplicates. */
export async function importCsv(db: Db, ctx: Ctx, bankAccountId: string, csv: string, opts: { mapping?: Partial<CsvMapping>; dateFormat?: 'auto' | 'YMD' | 'MDY' | 'DMY'; invertSign?: boolean } = {}): Promise<ImportResult> {
  const bank = await loadBank(db, ctx, bankAccountId);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw badRequest('The file needs a header row and at least one transaction');
  const header = rows[0];
  const mapping = { ...guessMapping(header), ...(opts.mapping ?? {}) };
  const found = `Columns in this file: ${header.map((h) => h.trim() || '(blank)').join(', ')}`.slice(0, 500);
  if (mapping.date === undefined) throw badRequest(`Could not find a date column. ${found}`, 'mapping.date');
  if (mapping.amount === undefined && mapping.debit === undefined && mapping.credit === undefined) throw badRequest(`Could not find an amount column (or debit/credit columns). ${found}`, 'mapping.amount');
  const batchId = crypto.randomUUID();
  const seen = new Map<string, number>();
  const result: ImportResult = { inserted: 0, duplicates: 0, errors: [], mapping, header };
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const date = parseDate(r[mapping.date] ?? '', opts.dateFormat ?? 'auto');
    let amount: string | null = null;
    if (mapping.amount !== undefined) amount = parseAmount(r[mapping.amount]);
    else {
      const debit = mapping.debit !== undefined ? parseAmount(r[mapping.debit]) : null;
      const credit = mapping.credit !== undefined ? parseAmount(r[mapping.credit]) : null;
      if (debit && !dec(debit).isZero()) amount = dec(debit).abs().negated().toFixed(2);
      else if (credit && !dec(credit).isZero()) amount = dec(credit).abs().toFixed(2);
    }
    if (!date) { result.errors.push({ row: i + 1, message: `Unrecognized date "${r[mapping.date] ?? ''}"` }); continue; }
    if (amount === null || dec(amount).isZero()) { result.errors.push({ row: i + 1, message: 'Missing or zero amount' }); continue; }
    if (opts.invertSign) amount = dec(amount).negated().toFixed(4);
    const description = mapping.description !== undefined ? r[mapping.description]?.trim() || null : null;
    const payee = mapping.payee !== undefined ? r[mapping.payee]?.trim() || null : null;
    const reference = mapping.reference !== undefined ? r[mapping.reference]?.trim() || null : null;
    let externalId = mapping.id !== undefined ? r[mapping.id]?.trim() : '';
    if (!externalId) {
      // stable synthetic id: same tuple in the same file gets an occurrence suffix
      const key = `${date}|${dec(amount).toFixed(2)}|${description ?? ''}|${payee ?? ''}|${reference ?? ''}`;
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      externalId = `csv:${sha256(`${key}|${n}`).slice(0, 32)}`;
    }
    const ins = await db.query(`INSERT INTO bank_statement_lines (org_id, entity_id, bank_account_id, external_id, date, amount, description, payee, reference, import_batch_id, raw, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (bank_account_id, external_id) DO NOTHING`,
      [ctx.orgId, bank.entity_id, bank.id, externalId, date, amount, description, payee, reference, batchId, JSON.stringify(Object.fromEntries(header.map((h, j) => [h, r[j]]))), ctx.userId]);
    if (ins.rowCount) result.inserted++; else result.duplicates++;
  }
  await db.query(`UPDATE bank_accounts SET last_synced_at = now() WHERE id = $1`, [bank.id]);
  await audit(db, actor(ctx), 'bank.imported', 'bank_account', bank.id, null, { inserted: result.inserted, duplicates: result.duplicates, errors: result.errors.length });
  return result;
}

/** Open items for matching: open documents plus unreconciled ledger entries touching this bank account. */
async function openItems(db: Db, bank: any): Promise<OpenItem[]> {
  const docs = await many(db, `SELECT d.id, d.type, d.number, d.reference, d.contact_id, c.name AS contact_name, c.aliases, d.due_date, d.date, d.amount_due
      FROM documents d JOIN contacts c ON c.id = d.contact_id
     WHERE d.entity_id = $1 AND d.currency = $2 AND d.type IN ('INVOICE','BILL') AND d.status IN ('AWAITING_PAYMENT','PARTIALLY_PAID')`, [bank.entity_id, bank.currency]);
  const entries = await many(db, `SELECT e.id, e.number, e.memo, e.date, e.source_type, sum(l.debit - l.credit) AS amount, min(c.name) AS contact_name, min(l.contact_id::text) AS contact_id
      FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id = e.id LEFT JOIN contacts c ON c.id = l.contact_id
     WHERE l.account_id = $1 AND e.status = 'POSTED' AND e.reverses_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM match_links m WHERE m.journal_entry_id = e.id AND m.bank_account_id = $2)
     GROUP BY e.id HAVING sum(l.debit - l.credit) <> 0`, [bank.account_id, bank.id]);
  return [
    ...docs.map((d) => ({ id: d.id, type: 'DOCUMENT', number: d.type === 'BILL' ? (d.number ?? d.reference) : d.number, contactId: d.contact_id, contactName: d.contact_name, contactAliases: d.aliases,
      date: d.due_date ?? d.date, amount: d.type === 'INVOICE' ? d.amount_due : dec(d.amount_due).negated().toFixed(2) })),
    ...entries.map((e) => ({ id: e.id, type: 'JOURNAL_ENTRY', number: String(e.number), contactId: e.contact_id, contactName: e.contact_name, date: e.date, amount: dec(e.amount).toFixed(2) })),
  ];
}

export async function listLines(db: Db, ctx: Ctx, bankAccountId: string, state: 'UNRECONCILED' | 'RECONCILED' | 'ALL', limit = 200) {
  const bank = await loadBank(db, ctx, bankAccountId);
  const lines = await many(db, `SELECT s.*,
      coalesce((SELECT jsonb_agg(jsonb_build_object('journalEntryId', m.journal_entry_id, 'amount', m.amount, 'number', e.number, 'memo', e.memo, 'sourceType', e.source_type, 'sourceId', e.source_id))
                FROM match_links m JOIN journal_entries e ON e.id = m.journal_entry_id WHERE m.statement_line_id = s.id), '[]') AS matches
    FROM bank_statement_lines s
    WHERE s.bank_account_id = $1 AND s.status <> 'REMOVED' AND ($2 = 'ALL' OR s.recon_state = $2)
    ORDER BY s.date ${state === 'UNRECONCILED' ? 'ASC' : 'DESC'}, s.created_at LIMIT $3`, [bank.id, state, limit]);
  if (state === 'RECONCILED') return { bank, lines };
  const items = await openItems(db, bank);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const withSuggestions = lines.map((l) => {
    if (l.recon_state !== 'UNRECONCILED' || l.status !== 'POSTED') return l;
    const s = suggestMatches({ date: l.date, amount: l.amount, description: l.description, payee: l.payee, reference: l.reference }, items).slice(0, 3);
    return { ...l, suggestions: s.map((x) => ({ ...x, items: x.items.map((it) => ({ ...it, ...describe(itemById.get(it.id)!) })) })) };
  });
  return { bank, lines: withSuggestions, openItems: items.map((i) => ({ ...i, amount: dec(i.amount).toFixed(2) })) };
}
function describe(i: OpenItem) {
  return { number: i.number, contactName: i.contactName, date: i.date };
}

export type ReconcileInput =
  | { action: 'match'; targets: { type: 'DOCUMENT' | 'JOURNAL_ENTRY'; id: string; amount?: string }[] }
  | { action: 'create'; accountId: string; contactId?: string | null; description?: string | null; taxRateId?: string | null; dimensions?: Record<string, string> }
  | { action: 'transfer'; toBankAccountId: string; description?: string | null };

/** BNK-02: a line is RECONCILED only when links sum exactly to its amount. */
export async function reconcileLine(db: Db, ctx: Ctx, lineId: string, input: ReconcileInput) {
  const line = await one(db, `SELECT * FROM bank_statement_lines WHERE id = $1 FOR UPDATE`, [lineId]);
  if (!line) throw notFound('Statement line');
  const bank = await loadBank(db, ctx, line.bank_account_id);
  if (line.status !== 'POSTED') throw conflict('Only posted (not pending or removed) lines can be reconciled');
  if (line.recon_state === 'RECONCILED') throw conflict('This line is already reconciled');
  const amount = dec(line.amount);
  const inflow = amount.isPositive();
  const links: { journalEntryId: string; amount: string }[] = [];

  if (input.action === 'match') {
    if (!input.targets.length) throw badRequest('Pick at least one item to match');
    const docTargets = input.targets.filter((t) => t.type === 'DOCUMENT');
    const jeTargets = input.targets.filter((t) => t.type === 'JOURNAL_ENTRY');
    // documents -> a payment per contact dated on the bank line
    if (docTargets.length) {
      const docs = await many(db, `SELECT * FROM documents WHERE id = ANY($1::uuid[])`, [docTargets.map((t) => t.id)]);
      const byContact = new Map<string, { documentId: string; amount: string }[]>();
      for (const t of docTargets) {
        const d = docs.find((x) => x.id === t.id);
        if (!d) throw badRequest('Document not found');
        const amt = t.amount ?? d.amount_due;
        (byContact.get(d.contact_id) ?? byContact.set(d.contact_id, []).get(d.contact_id)!).push({ documentId: d.id, amount: dec(amt).toFixed(2) });
      }
      for (const [contactId, allocations] of byContact) {
        const p = await recordPayment(db, ctx, bank.entity_id, {
          type: inflow ? 'RECEIVE' : 'SPEND', contactId, date: line.date, bankAccountId: bank.id,
          amount: sum(allocations.map((a) => a.amount)).toFixed(2), reference: line.reference ?? line.description ?? null, allocations,
        });
        const sign = inflow ? 1 : -1;
        links.push({ journalEntryId: p.journal_entry_id, amount: sum(allocations.map((a) => a.amount)).times(sign).toFixed(2) });
      }
    }
    if (jeTargets.length) {
      const amounts = await many(db, `SELECT e.id, sum(l.debit - l.credit) AS amount FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id = e.id
        WHERE e.id = ANY($1::uuid[]) AND l.account_id = $2 AND e.status = 'POSTED' GROUP BY e.id`, [jeTargets.map((t) => t.id), bank.account_id]);
      if (amounts.length !== jeTargets.length) throw badRequest('Each matched entry must be posted and touch this bank account');
      for (const a of amounts) links.push({ journalEntryId: a.id, amount: dec(a.amount).toFixed(2) });
    }
  } else if (input.action === 'create') {
    // cash coding: Dr/Cr bank against the chosen account (tax-inclusive when a rate is chosen)
    const abs = amount.abs();
    const lines: EntryLineInput[] = [{ accountId: bank.account_id, [inflow ? 'debit' : 'credit']: abs.toFixed(2), currency: bank.currency.trim(), fxRate: '1', contactId: input.contactId ?? null, description: line.description }];
    let net = abs;
    if (input.taxRateId) {
      const tr = await one(db, `SELECT * FROM tax_rates WHERE id = $1`, [input.taxRateId]);
      if (!tr) throw badRequest('Unknown tax rate', 'taxRateId');
      const t = computeTax(abs, tr.components, 'INCLUSIVE');
      net = t.net;
      if (!t.tax.isZero()) lines.push({ accountId: tr.liability_account_id, [inflow ? 'credit' : 'debit']: t.tax.toFixed(2), currency: bank.currency.trim(), fxRate: '1', contactId: input.contactId ?? null, description: 'Tax' });
    }
    lines.push({ accountId: input.accountId, [inflow ? 'credit' : 'debit']: net.toFixed(2), currency: bank.currency.trim(), fxRate: '1', contactId: input.contactId ?? null,
      description: input.description ?? line.description, taxRateId: input.taxRateId ?? null, dimensions: input.dimensions ?? {} });
    const entity = await one(db, `SELECT functional_currency FROM entities WHERE id = $1`, [bank.entity_id]);
    if (bank.currency.trim() !== entity.functional_currency.trim()) throw badRequest('Cash coding foreign-currency bank lines is not supported yet; record a payment instead');
    const je = await postEntry(db, ctx, { entityId: bank.entity_id, date: line.date, memo: input.description ?? line.description ?? (inflow ? 'Money in' : 'Money out'), sourceType: 'BANK_TRANSACTION', sourceId: line.id, lines });
    links.push({ journalEntryId: je.id, amount: amount.toFixed(2) });
  } else if (input.action === 'transfer') {
    const other = await loadBank(db, ctx, input.toBankAccountId);
    if (other.id === bank.id) throw badRequest('Pick a different account to transfer to');
    if (other.entity_id !== bank.entity_id) throw badRequest('Transfers between entities are intercompany transactions (Phase 3)');
    if (other.currency !== bank.currency) throw badRequest('Cross-currency transfers are not supported yet');
    const abs = amount.abs().toFixed(2);
    const ccy = bank.currency.trim();
    const je = await postEntry(db, ctx, { entityId: bank.entity_id, date: line.date, memo: input.description ?? `Transfer ${inflow ? 'from' : 'to'} ${other.name}`, sourceType: 'TRANSFER', sourceId: line.id, lines: [
      { accountId: bank.account_id, [inflow ? 'debit' : 'credit']: abs, currency: ccy, fxRate: '1' },
      { accountId: other.account_id, [inflow ? 'credit' : 'debit']: abs, currency: ccy, fxRate: '1' },
    ] });
    links.push({ journalEntryId: je.id, amount: amount.toFixed(2) });
  }

  const total = sum(links.map((l) => l.amount));
  if (!total.eq(amount)) throw badRequest(`Matched items total ${total.toFixed(2)} but the bank line is ${amount.toFixed(2)}`);
  for (const l of links) {
    await db.query(`INSERT INTO match_links (org_id, statement_line_id, bank_account_id, journal_entry_id, amount, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [ctx.orgId, line.id, bank.id, l.journalEntryId, l.amount, ctx.userId]);
  }
  await db.query(`UPDATE bank_statement_lines SET recon_state = 'RECONCILED' WHERE id = $1`, [line.id]);
  await audit(db, actor(ctx), 'bank.reconciled', 'bank_statement_line', line.id, null, { action: input.action, links });
  return { ok: true, links };
}

/** Unreconcile removes links, not postings. */
export async function unreconcileLine(db: Db, ctx: Ctx, lineId: string) {
  const line = await one(db, `SELECT * FROM bank_statement_lines WHERE id = $1 FOR UPDATE`, [lineId]);
  if (!line) throw notFound('Statement line');
  await loadBank(db, ctx, line.bank_account_id);
  const links = await many(db, `DELETE FROM match_links WHERE statement_line_id = $1 RETURNING journal_entry_id, amount`, [lineId]);
  await db.query(`UPDATE bank_statement_lines SET recon_state = 'UNRECONCILED' WHERE id = $1`, [lineId]);
  await audit(db, actor(ctx), 'bank.unreconciled', 'bank_statement_line', lineId, { links }, null);
}

export async function bankSummaries(db: Db, entityId: string) {
  return many(db, `SELECT b.*, a.code AS account_code, a.name AS account_name,
      (SELECT coalesce(sum(l.debit - l.credit),0) FROM journal_lines l WHERE l.account_id = b.account_id) AS ledger_balance,
      (SELECT coalesce(sum(s.amount),0) FROM bank_statement_lines s WHERE s.bank_account_id = b.id AND s.status = 'POSTED') AS statement_balance,
      (SELECT count(*) FROM bank_statement_lines s WHERE s.bank_account_id = b.id AND s.status = 'POSTED' AND s.recon_state = 'UNRECONCILED') AS unreconciled_count,
      (SELECT max(date) FROM bank_statement_lines s WHERE s.bank_account_id = b.id) AS last_line_date
    FROM bank_accounts b JOIN accounts a ON a.id = b.account_id WHERE b.entity_id = $1 ORDER BY b.created_at`, [entityId]);
}

export async function createBankAccount(db: Db, ctx: Ctx, entityId: string, input: { name: string; code: string; currency?: string; institution?: string | null; mask?: string | null; type?: 'BANK' | 'CREDIT_CARD' }) {
  const entity = await one(db, `SELECT * FROM entities WHERE id = $1`, [entityId]);
  if (!entity) throw notFound('Entity');
  const isCard = input.type === 'CREDIT_CARD';
  const acct = await one(db, `INSERT INTO accounts (org_id, code, name, type, subtype, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [ctx.orgId, input.code, input.name, isCard ? 'LIABILITY' : 'ASSET', isCard ? 'CREDIT_CARD' : 'BANK', ctx.userId]);
  const b = await one(db, `INSERT INTO bank_accounts (org_id, entity_id, account_id, name, institution, mask, currency, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [ctx.orgId, entityId, acct.id, input.name, input.institution ?? null, input.mask ?? null, (input.currency ?? entity.functional_currency).toUpperCase(), ctx.userId]);
  await audit(db, actor(ctx), 'bank_account.created', 'bank_account', b.id, null, b);
  return b;
}
void round;
