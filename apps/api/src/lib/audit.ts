// SPDX-License-Identifier: AGPL-3.0-only
import type { Db } from './db.js';
import { chainHash } from './hash.js';

export interface Actor { userId: string | null; orgId: string; ip?: string | null; actorType?: 'USER' | 'API' | 'AGENT' | 'SYSTEM' }

/**
 * Append to the per-org, hash-chained audit log. A transaction-scoped advisory
 * lock per org serializes writers so prev_hash is always the latest row.
 */
export async function audit(db: Db, actor: Actor, action: string, objectType: string, objectId: string | null, before: unknown = null, after: unknown = null) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('audit:' || $1::text))`, [actor.orgId]);
  const prev = await db.query(`SELECT hash FROM audit_log WHERE org_id = $1 ORDER BY seq DESC LIMIT 1`, [actor.orgId]);
  const prevHash: string | null = prev.rows[0]?.hash ?? null;
  const at = new Date().toISOString();
  const actorType = actor.actorType ?? 'USER';
  // normalize through JSON so the hash matches what jsonb returns later (Dates -> ISO strings etc.)
  before = normalize(before);
  after = normalize(after);
  const payload = { orgId: actor.orgId, actorId: actor.userId, actorType, action, objectType, objectId, before, after, at };
  const hash = chainHash(prevHash, payload);
  await db.query(
    `INSERT INTO audit_log (org_id, actor_id, actor_type, action, object_type, object_id, before, after, ip, at, hash, prev_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [actor.orgId, actor.userId, actorType, action, objectType, objectId, json(before), json(after), actor.ip ?? null, at, hash, prevHash],
  );
}
function normalize(v: unknown) { return v === null || v === undefined ? null : JSON.parse(JSON.stringify(v)); }
function json(v: unknown) { return v === null || v === undefined ? null : JSON.stringify(v); }

/** Recompute the chain; returns the first broken row, if any. */
export async function verifyAuditChain(db: Db, orgId: string) {
  const rows = (await db.query(`SELECT * FROM audit_log WHERE org_id = $1 ORDER BY seq`, [orgId])).rows;
  let prev: string | null = null;
  for (const r of rows) {
    const payload = { orgId: r.org_id, actorId: r.actor_id, actorType: r.actor_type, action: r.action, objectType: r.object_type, objectId: r.object_id, before: r.before, after: r.after, at: new Date(r.at).toISOString() };
    const expected = chainHash(prev, payload);
    if (r.prev_hash !== prev || r.hash !== expected) return { ok: false, checked: rows.length, brokenAt: { id: r.id, seq: r.seq } };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}
