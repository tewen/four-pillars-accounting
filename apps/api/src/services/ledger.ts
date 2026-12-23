// SPDX-License-Identifier: AGPL-3.0-only
import { prepareEntry, PostingError, reverseLines, dec, type DraftLine, type PostedLine } from '@fourpillars/ledger';
import { type Db, one, many } from '../lib/db.js';
import { AppError, badRequest, notFound, conflict } from '../lib/errors.js';
import { chainHash } from '../lib/hash.js';
import { audit } from '../lib/audit.js';
import type { Ctx } from '../lib/context.js';
import { actor } from '../lib/context.js';

export interface EntryLineInput extends DraftLine {
  taxRateId?: string | null;
  /** dimensionId -> valueId */
  dimensions?: Record<string, string>;
}

export interface EntryInput {
  entityId: string;
  date: string;
  memo?: string | null;
  sourceType?: string;
  sourceId?: string | null;
  autoReverseDate?: string | null;
  reversesId?: string | null;
  lines: EntryLineInput[];
  /** realized FX etc.: residual base amount posts to this system subtype */
  residualSubtype?: string;
}

export async function systemAccountId(db: Db, orgId: string, subtype: string): Promise<string> {
  const r = await one<{ id: string }>(db, `SELECT id FROM accounts WHERE org_id = $1 AND subtype = $2 AND is_system`, [orgId, subtype]);
  if (!r) throw new AppError(500, `System account ${subtype} missing`);
  return r.id;
}

export async function nextNumber(db: Db, orgId: string, entityId: string, kind: string): Promise<number> {
  const r = await one<{ v: number }>(db,
    `INSERT INTO number_sequences (org_id, entity_id, kind, next_value) VALUES ($1,$2,$3,2)
     ON CONFLICT (entity_id, kind) DO UPDATE SET next_value = number_sequences.next_value + 1
     RETURNING next_value - 1 AS v`, [orgId, entityId, kind]);
  return Number(r!.v);
}

async function validateLines(db: Db, ctx: Ctx, entityId: string, lines: EntryLineInput[]) {
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const accts = await many(db, `SELECT id, code, name, type, status FROM accounts WHERE id = ANY($1::uuid[])`, [ids]);
  const byId = new Map(accts.map((a) => [a.id, a]));
  const dims = await many(db, `SELECT id, name, required_for_account_types FROM dimensions WHERE status = 'ACTIVE'`);
  lines.forEach((l, i) => {
    const a = byId.get(l.accountId);
    if (!a) throw badRequest(`Line ${i + 1}: account not found`, `lines.${i}.accountId`);
    if (a.status !== 'ACTIVE') throw badRequest(`Line ${i + 1}: account ${a.code} is archived`, `lines.${i}.accountId`);
    for (const d of dims) {
      if (d.required_for_account_types.includes(a.type) && !l.dimensions?.[d.id]) {
        throw badRequest(`Line ${i + 1}: ${d.name} is required for ${a.type.toLowerCase()} accounts`, `lines.${i}.dimensions.${d.id}`);
      }
    }
  });
  const valueIds = lines.flatMap((l) => Object.values(l.dimensions ?? {}));
  if (valueIds.length) {
    const vals = await many(db, `SELECT id, dimension_id FROM dimension_values WHERE id = ANY($1::uuid[])`, [valueIds]);
    const vmap = new Map(vals.map((v) => [v.id, v.dimension_id]));
    lines.forEach((l, i) => {
      for (const [dimId, valId] of Object.entries(l.dimensions ?? {})) {
        if (vmap.get(valId) !== dimId) throw badRequest(`Line ${i + 1}: invalid dimension value`, `lines.${i}.dimensions.${dimId}`);
      }
    });
  }
  void ctx; void entityId;
}

export function hashPayload(e: { entityId: string; number: number; date: string; memo: string | null; sourceType: string; sourceId: string | null; reversesId: string | null }, lines: { accountId: string; debit: string; credit: string; currency: string; fxRate: string; baseDebit: string; baseCredit: string; contactId: string | null }[]) {
  return {
    ...e,
    lines: lines.map((l) => ({
      accountId: l.accountId, contactId: l.contactId ?? null, currency: l.currency.trim(),
      debit: dec(l.debit).toFixed(4), credit: dec(l.credit).toFixed(4), fxRate: dec(l.fxRate).toFixed(10),
      baseDebit: dec(l.baseDebit).toFixed(4), baseCredit: dec(l.baseCredit).toFixed(4),
    })),
  };
}

/**
 * GL-01: the only code path that writes posted ledger rows.
 * Validates, numbers, hash-chains and writes atomically. Balance, period lock
 * and immutability are re-checked by database triggers.
 */
export async function postEntry(db: Db, ctx: Ctx, input: EntryInput): Promise<{ id: string; number: number }> {
  const entity = await one(db, `SELECT id, functional_currency FROM entities WHERE id = $1`, [input.entityId]);
  if (!entity) throw notFound('Entity');
  await validateLines(db, ctx, input.entityId, input.lines);
  const roundingAccountId = await systemAccountId(db, ctx.orgId, 'ROUNDING');
  const residualAccountId = input.residualSubtype ? await systemAccountId(db, ctx.orgId, input.residualSubtype) : undefined;
  let prepared: PostedLine[];
  try {
    prepared = prepareEntry(input.lines, { functionalCurrency: entity.functional_currency.trim(), roundingAccountId, residualAccountId });
  } catch (e) {
    if (e instanceof PostingError) throw badRequest(e.message, e.field);
    throw e;
  }
  // carry dimensions/tax through (prepareEntry preserves order; rounding line appended)
  const dimsFor = (i: number) => input.lines[i]?.dimensions ?? {};
  const taxFor = (i: number) => input.lines[i]?.taxRateId ?? null;

  // serialize numbering + hash chain per entity
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('je:' || $1::text))`, [input.entityId]);
  const number = await nextNumber(db, ctx.orgId, input.entityId, 'JOURNAL');
  const prev = await one<{ hash: string }>(db,
    `SELECT hash FROM journal_entries WHERE entity_id = $1 AND hash IS NOT NULL ORDER BY number DESC LIMIT 1`, [input.entityId]);
  const prevHash = prev?.hash ?? null;
  const header = { entityId: input.entityId, number, date: input.date, memo: input.memo ?? null, sourceType: input.sourceType ?? 'MANUAL', sourceId: input.sourceId ?? null, reversesId: input.reversesId ?? null };
  const hash = chainHash(prevHash, hashPayload(header, prepared));

  const je = await one<{ id: string }>(db,
    `INSERT INTO journal_entries (org_id, entity_id, number, date, memo, source_type, source_id, status, reverses_id, auto_reverse_date, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'DRAFT',$8,$9,$10) RETURNING id`,
    [ctx.orgId, input.entityId, number, input.date, header.memo, header.sourceType, header.sourceId, header.reversesId, input.autoReverseDate ?? null, ctx.userId]);
  let lineNo = 0;
  for (let i = 0; i < prepared.length; i++) {
    const l = prepared[i];
    const row = await one<{ id: string }>(db,
      `INSERT INTO journal_lines (org_id, entity_id, journal_entry_id, line_no, date, account_id, debit, credit, currency, fx_rate,
         base_debit, base_credit, contact_id, description, tax_rate_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [ctx.orgId, input.entityId, je!.id, ++lineNo, input.date, l.accountId, l.debit, l.credit, l.currency, l.fxRate,
        l.baseDebit, l.baseCredit, l.contactId, l.description, l.isRounding ? null : taxFor(i), ctx.userId]);
    if (!l.isRounding) {
      for (const [dimensionId, valueId] of Object.entries(dimsFor(i))) {
        await db.query(`INSERT INTO journal_line_dimensions (org_id, journal_line_id, dimension_id, value_id) VALUES ($1,$2,$3,$4)`,
          [ctx.orgId, row!.id, dimensionId, valueId]);
      }
    }
  }
  await db.query(
    `UPDATE journal_entries SET status = 'POSTED', posted_by = $2, posted_at = now(), hash = $3, prev_hash = $4 WHERE id = $1`,
    [je!.id, ctx.userId, hash, prevHash]);
  await audit(db, actor(ctx), 'journal.posted', 'journal_entry', je!.id, null, { number, date: input.date, sourceType: header.sourceType, sourceId: header.sourceId });
  return { id: je!.id, number };
}

/** Corrections are reversal plus new entry. Ledger rows are never updated. */
export async function reverseEntry(db: Db, ctx: Ctx, entryId: string, date?: string | null, memo?: string | null) {
  const je = await one(db, `SELECT * FROM journal_entries WHERE id = $1 FOR UPDATE`, [entryId]);
  if (!je) throw notFound('Journal entry');
  if (je.status !== 'POSTED') throw conflict(`Only posted entries can be reversed (status ${je.status})`);
  const lines = await many(db, `SELECT * FROM journal_lines WHERE journal_entry_id = $1 ORDER BY line_no`, [entryId]);
  const dims = await many(db, `SELECT d.* FROM journal_line_dimensions d JOIN journal_lines l ON l.id = d.journal_line_id WHERE l.journal_entry_id = $1`, [entryId]);
  let reversalDate = date ?? je.date;
  if (!date) {
    // spec 6.11: original period if open, else the first open period
    const p = await one(db, `SELECT status FROM periods WHERE entity_id = $1 AND $2::date BETWEEN start_date AND end_date`, [je.entity_id, je.date]);
    if (p && p.status !== 'OPEN') {
      const firstOpen = await one(db, `SELECT start_date FROM periods WHERE entity_id = $1 AND status = 'OPEN' AND start_date > $2::date ORDER BY start_date LIMIT 1`, [je.entity_id, je.date]);
      if (!firstOpen) throw new AppError(423, 'No open period available for the reversal');
      reversalDate = firstOpen.start_date;
    }
  }
  const swapped = reverseLines(lines.map((l) => ({ ...l, debit: l.debit, credit: l.credit, baseDebit: l.base_debit, baseCredit: l.base_credit })));
  // Reversal lines are exact mirrors (including base amounts), written directly.
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('je:' || $1::text))`, [je.entity_id]);
  const number = await nextNumber(db, ctx.orgId, je.entity_id, 'JOURNAL');
  const prev = await one<{ hash: string }>(db, `SELECT hash FROM journal_entries WHERE entity_id = $1 AND hash IS NOT NULL ORDER BY number DESC LIMIT 1`, [je.entity_id]);
  const header = { entityId: je.entity_id, number, date: reversalDate, memo: memo ?? `Reversal of #${je.number}${je.memo ? `: ${je.memo}` : ''}`, sourceType: je.source_type, sourceId: je.source_id, reversesId: je.id };
  const hashLines = swapped.map((l) => ({ accountId: l.account_id, debit: l.debit, credit: l.credit, currency: l.currency, fxRate: l.fx_rate, baseDebit: l.baseDebit, baseCredit: l.baseCredit, contactId: l.contact_id }));
  const hash = chainHash(prev?.hash ?? null, hashPayload(header, hashLines));
  const rev = await one<{ id: string }>(db,
    `INSERT INTO journal_entries (org_id, entity_id, number, date, memo, source_type, source_id, status, reverses_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'DRAFT',$8,$9) RETURNING id`,
    [ctx.orgId, je.entity_id, number, reversalDate, header.memo, je.source_type, je.source_id, je.id, ctx.userId]);
  for (const l of swapped) {
    const row = await one<{ id: string }>(db,
      `INSERT INTO journal_lines (org_id, entity_id, journal_entry_id, line_no, date, account_id, debit, credit, currency, fx_rate, base_debit, base_credit, contact_id, description, tax_rate_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [ctx.orgId, je.entity_id, rev!.id, l.line_no, reversalDate, l.account_id, l.debit, l.credit, l.currency, l.fx_rate, l.baseDebit, l.baseCredit, l.contact_id, l.description, l.tax_rate_id, ctx.userId]);
    for (const d of dims.filter((d) => d.journal_line_id === l.id)) {
      await db.query(`INSERT INTO journal_line_dimensions (org_id, journal_line_id, dimension_id, value_id) VALUES ($1,$2,$3,$4)`, [ctx.orgId, row!.id, d.dimension_id, d.value_id]);
    }
  }
  await db.query(`UPDATE journal_entries SET status = 'POSTED', posted_by = $2, posted_at = now(), hash = $3, prev_hash = $4 WHERE id = $1`, [rev!.id, ctx.userId, hash, prev?.hash ?? null]);
  await db.query(`UPDATE journal_entries SET status = 'REVERSED', reversed_by_id = $2 WHERE id = $1`, [je.id, rev!.id]);
  await audit(db, actor(ctx), 'journal.reversed', 'journal_entry', je.id, { status: 'POSTED' }, { status: 'REVERSED', reversedBy: rev!.id, reversalDate });
  return { id: rev!.id, number };
}

/** GL-01 acceptance: hash chain verifies end to end. */
export async function verifyLedgerChain(db: Db, entityId: string) {
  const entries = await many(db, `SELECT * FROM journal_entries WHERE entity_id = $1 AND hash IS NOT NULL ORDER BY number`, [entityId]);
  const lines = await many(db, `SELECT l.* FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.entity_id = $1 AND e.hash IS NOT NULL ORDER BY l.journal_entry_id, l.line_no`, [entityId]);
  const byEntry = new Map<string, any[]>();
  for (const l of lines) (byEntry.get(l.journal_entry_id) ?? byEntry.set(l.journal_entry_id, []).get(l.journal_entry_id)!).push(l);
  let prev: string | null = null;
  for (const e of entries) {
    const ls = (byEntry.get(e.id) ?? []).map((l) => ({ accountId: l.account_id, debit: l.debit, credit: l.credit, currency: l.currency, fxRate: l.fx_rate, baseDebit: l.base_debit, baseCredit: l.base_credit, contactId: l.contact_id }));
    const expected = chainHash(prev, hashPayload({ entityId: e.entity_id, number: Number(e.number), date: e.date, memo: e.memo, sourceType: e.source_type, sourceId: e.source_id, reversesId: e.reverses_id }, ls));
    if (e.prev_hash !== prev || e.hash !== expected) return { ok: false, checked: entries.length, brokenAt: { id: e.id, number: Number(e.number) } };
    prev = e.hash;
  }
  return { ok: true, checked: entries.length };
}

export async function entryWithLines(db: Db, id: string) {
  const je = await one(db, `SELECT e.*, u.name AS posted_by_name FROM journal_entries e LEFT JOIN users u ON u.id = e.posted_by WHERE e.id = $1`, [id]);
  if (!je) return null;
  const lines = await many(db,
    `SELECT l.*, a.code AS account_code, a.name AS account_name, a.type AS account_type, c.name AS contact_name,
            coalesce((SELECT jsonb_object_agg(d.dimension_id, d.value_id) FROM journal_line_dimensions d WHERE d.journal_line_id = l.id), '{}') AS dimensions
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id LEFT JOIN contacts c ON c.id = l.contact_id
      WHERE l.journal_entry_id = $1 ORDER BY l.line_no`, [id]);
  return { ...je, lines };
}
