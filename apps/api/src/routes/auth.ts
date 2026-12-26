// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hash, verify } from '@node-rs/argon2';
import { pool, withTx, one, many, type Db } from '../lib/db.js';
import { AppError, badRequest, forbidden } from '../lib/errors.js';
import { createSession, destroySession, resolveSession } from '../lib/session.js';
import { createOrganization } from '../services/setup.js';
import { permissionsFor, type Role } from '../lib/rbac.js';
import { randomUUID } from 'node:crypto';
import { zodError } from '../lib/route.js';
import { countAttempt } from '../lib/throttle.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { ZodError } from 'zod';

export const newPasswordSchema = z.string().min(8, 'at least 8 characters');

export const signupSchema = z.object({
  email: z.string().email().transform((s) => s.toLowerCase()),
  password: newPasswordSchema,
  name: z.string().min(1),
  orgName: z.string().min(1),
  entityName: z.string().optional(),
  functionalCurrency: z.string().length(3).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
});

const orgSchema = z.object({
  name: z.string().trim().min(1),
  entityName: z.string().optional(),
  functionalCurrency: z.string().length(3).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
});

/** Points this session at an organization and remembers it for the next sign-in. */
async function selectOrg(db: Db, s: { userId: string; tokenHash: string }, orgId: string) {
  await db.query(`UPDATE sessions SET org_id = $2 WHERE token_hash = $1`, [s.tokenHash, orgId]);
  await db.query(`UPDATE users SET last_org_id = $2 WHERE id = $1`, [s.userId, orgId]);
}

// S2: Argon2id
export const hashPassword = (p: string) => hash(p, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });

/** Whether this user may create accounts for other people. Everyone may when no super admins are configured. */
export async function canCreateUsers(userId: string, db: Pick<Db, 'query'> = pool()): Promise<boolean> {
  if (!config.superAdminEmails) return true;
  const u = (await db.query(`SELECT email FROM users WHERE id = $1`, [userId])).rows[0];
  return !!u && config.superAdminEmails.includes(u.email);
}

/** Sets a password and ends the user's sessions, except the one given. */
export async function setPassword(userId: string, password: string, opts: { keepSession?: string; orgId?: string | null; ip?: string } = {}) {
  const passwordHash = await hashPassword(password);
  await withTx({ userId, orgId: opts.orgId }, async (db) => {
    await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userId, passwordHash]);
    await db.query(`DELETE FROM sessions WHERE user_id = $1 AND token_hash IS DISTINCT FROM $2`, [userId, opts.keepSession ?? null]);
    if (opts.orgId) await audit(db, { userId, orgId: opts.orgId, ip: opts.ip }, 'user.password_changed', 'user', userId);
  });
}

/** Creates a user who owns a new organization. Callers decide whether that is allowed. */
export async function createAccount(b: z.infer<typeof signupSchema>, ip?: string) {
  const existing = await pool().query(`SELECT id FROM users WHERE email = $1`, [b.email]);
  if (existing.rows[0]) throw new AppError(409, 'An account with that email already exists', 'DUPLICATE', 'email');
  const passwordHash = await hashPassword(b.password);
  const orgId = randomUUID();
  const userId = await withTx({ orgId, role: 'OWNER' }, async (db) => {
    const u = await one(db, `INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id`, [b.email, b.name, passwordHash]);
    await db.query(`SELECT set_config('app.user_id', $1, true)`, [u.id]);
    await createOrganization(db, orgId, u.id, { ...b, name: b.orgName, ip });
    return u.id as string;
  });
  return { userId, orgId };
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  try { return schema.parse(body ?? {}); } catch (e) { if (e instanceof ZodError) throw zodError(e); throw e; }
}

export default async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/config', async () => ({ signupOpen: !config.superAdminEmails }));

  app.post('/api/auth/signup', async (req, reply) => {
    // Closed to super admin addresses too: email is unverified, so anyone could claim one.
    // Their accounts come from `pnpm create-admin`.
    if (config.superAdminEmails) throw forbidden('Sign-up is closed. Ask an administrator for an account.');
    const { userId, orgId } = await createAccount(parse(signupSchema, req.body), req.ip);
    await createSession(userId, orgId, reply);
    return { ok: true };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const b = parse(z.object({ email: z.string().transform((s) => s.toLowerCase().trim()), password: z.string() }), req.body);
    const clearAttempts = await countAttempt('login', b.email, req.ip);
    const u = (await pool().query(`SELECT id, password_hash, last_org_id FROM users WHERE email = $1`, [b.email])).rows[0];
    const ok = u ? await verify(u.password_hash, b.password) : false;
    if (!ok) throw new AppError(401, 'Email or password is incorrect', 'BAD_CREDENTIALS');
    await clearAttempts();
    const orgs = (await pool().query(`SELECT * FROM user_orgs($1)`, [u.id])).rows;
    const start = orgs.find((o) => o.org_id === u.last_org_id) ?? orgs[0];
    await createSession(u.id, start?.org_id ?? null, reply);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  app.post('/api/auth/change-password', async (req) => {
    const s = await resolveSession(req);
    if (!s) throw new AppError(401, 'Not signed in', 'UNAUTHENTICATED');
    const b = parse(z.object({ currentPassword: z.string(), newPassword: newPasswordSchema }), req.body);
    const clearAttempts = await countAttempt('change-password', s.userId);
    const u = (await pool().query(`SELECT password_hash FROM users WHERE id = $1`, [s.userId])).rows[0];
    if (!(await verify(u.password_hash, b.currentPassword))) throw badRequest('Current password is incorrect', 'currentPassword');
    await clearAttempts();
    await setPassword(s.userId, b.newPassword, { keepSession: s.tokenHash, orgId: s.orgId, ip: req.ip });
    return { ok: true };
  });

  app.post('/api/auth/switch-org', async (req) => {
    const s = await resolveSession(req);
    if (!s) throw new AppError(401, 'Not signed in', 'UNAUTHENTICATED');
    const { orgId } = parse(z.object({ orgId: z.string().uuid() }), req.body);
    const m = (await pool().query(`SELECT 1 FROM user_orgs($1) WHERE org_id = $2`, [s.userId, orgId])).rows[0];
    if (!m) throw badRequest('Not a member of that organization');
    await withTx({ userId: s.userId }, (db) => selectOrg(db, s, orgId));
    return { ok: true };
  });

  // ORG-01: any signed-in user can start another organization. They own it, and the session moves to it.
  app.post('/api/orgs', async (req) => {
    const s = await resolveSession(req);
    if (!s) throw new AppError(401, 'Not signed in', 'UNAUTHENTICATED');
    const b = parse(orgSchema, req.body);
    const orgId = randomUUID();
    await withTx({ orgId, userId: s.userId, role: 'OWNER' }, async (db) => {
      await createOrganization(db, orgId, s.userId, { ...b, ip: req.ip });
      await selectOrg(db, s, orgId);
    });
    return { id: orgId, name: b.name };
  });

  app.get('/api/auth/me', async (req) => {
    const s = await resolveSession(req);
    if (!s) throw new AppError(401, 'Not signed in', 'UNAUTHENTICATED');
    const user = (await pool().query(`SELECT id, email, name FROM users WHERE id = $1`, [s.userId])).rows[0];
    const orgs = (await pool().query(`SELECT * FROM user_orgs($1)`, [s.userId])).rows;
    const current = orgs.find((o) => o.org_id === s.orgId) ?? null;
    let entities: any[] = [];
    let org: any = null;
    let entityLimited = false;
    if (current) {
      ({ entities, org } = await withTx({ orgId: current.org_id, userId: s.userId, role: current.role }, async (db) => {
        const scope = (await one(db, `SELECT entity_scope FROM memberships WHERE user_id = $1`, [s.userId]))?.entity_scope ?? null;
        entityLimited = scope !== null;
        const ents = await many(db, `SELECT id, name, legal_name, functional_currency, fiscal_year_start_month FROM entities ORDER BY created_at`);
        return { entities: scope ? ents.filter((e) => scope.includes(e.id)) : ents, org: await one(db, `SELECT id, name, reporting_currency FROM organizations WHERE id = $1`, [current.org_id]) };
      }));
    }
    return {
      user,
      canCreateUsers: await canCreateUsers(s.userId),
      orgs: orgs.map((o) => ({ id: o.org_id, name: o.org_name, role: o.role })),
      org,
      role: current?.role ?? null,
      permissions: current ? permissionsFor(current.role as Role) : [],
      entities,
      entityLimited,
    };
  });
}
