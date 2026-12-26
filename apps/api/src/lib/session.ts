// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { pool } from './db.js';
import { sha256 } from './hash.js';
import { config } from '../config.js';
import { AppError, forbidden, notFound } from './errors.js';
import type { Ctx } from './context.js';
import type { Role } from './rbac.js';

export const COOKIE = 'fp_session';

export async function createSession(userId: string, orgId: string | null, reply: FastifyReply) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.sessionAbsoluteHours * 3600_000);
  await pool().query(`INSERT INTO sessions (token_hash, user_id, org_id, expires_at) VALUES ($1,$2,$3,$4)`, [sha256(token), userId, orgId, expires]);
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[COOKIE];
  if (token) await pool().query(`DELETE FROM sessions WHERE token_hash = $1`, [sha256(token)]);
  reply.clearCookie(COOKIE, { path: '/' });
}

/** S10: 30 min idle, 12 h absolute. Resolves user + current org membership. */
export async function resolveSession(req: FastifyRequest): Promise<{ userId: string; orgId: string | null; tokenHash: string } | null> {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  const th = sha256(token);
  const r = await pool().query(
    `UPDATE sessions SET last_seen_at = now()
      WHERE token_hash = $1 AND expires_at > now() AND last_seen_at > now() - make_interval(mins => $2)
      RETURNING user_id, org_id`, [th, config.sessionIdleMinutes]);
  if (!r.rows[0]) return null;
  return { userId: r.rows[0].user_id, orgId: r.rows[0].org_id, tokenHash: th };
}

export async function requireCtx(req: FastifyRequest): Promise<Ctx> {
  const s = await resolveSession(req);
  if (!s) throw new AppError(401, 'Not signed in', 'UNAUTHENTICATED');
  if (!s.orgId) throw new AppError(403, 'No organization selected', 'NO_ORG');
  // The active organization is per session, so every tab shares it. Clients send the organization they
  // are displaying; refuse the request if another tab has switched since, or it would hit the wrong books.
  const shown = req.headers['x-org-id'];
  if (shown !== undefined && shown !== s.orgId) {
    throw new AppError(409, 'You switched organizations in another tab. Reload this page to continue.', 'ORG_CHANGED');
  }
  const m = (await pool().query(`SELECT org_id, role FROM user_orgs($1) WHERE org_id = $2`, [s.userId, s.orgId])).rows[0];
  if (!m) throw new AppError(403, 'No longer a member of this organization', 'NO_ORG');
  // entity scope requires tenant context to read memberships under RLS; fetch via a scoped tx
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.org_id', $1, true)`, [s.orgId]);
    const scope = (await client.query(`SELECT entity_scope FROM memberships WHERE user_id = $1`, [s.userId])).rows[0]?.entity_scope ?? null;
    await client.query('COMMIT');
    return { userId: s.userId, orgId: s.orgId, role: m.role as Role, entityScope: scope, ip: req.ip };
  } finally {
    client.release();
  }
}

/** USR-01: a user scoped to Entity A gets 404 for Entity B. */
export function assertEntity(ctx: Ctx, entityId: string) {
  if (ctx.entityScope && !ctx.entityScope.includes(entityId)) throw notFound('Entity');
}

/** For organization-wide data that cannot be split by entity, such as the audit log. */
export function assertAllEntities(ctx: Ctx) {
  if (ctx.entityScope) throw forbidden('Only members with access to every entity can see this');
}
