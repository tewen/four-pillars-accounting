// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hash, verify } from '@node-rs/argon2';
import { pool, withTx, one, many, type Db } from '../lib/db.js';
import { AppError, badRequest } from '../lib/errors.js';
import { createSession, destroySession, resolveSession } from '../lib/session.js';
import { createOrganization } from '../services/setup.js';
import { permissionsFor, type Role } from '../lib/rbac.js';
import { randomUUID } from 'node:crypto';
import { zodError } from '../lib/route.js';
import { ZodError } from 'zod';

const signupSchema = z.object({
  email: z.string().email().transform((s) => s.toLowerCase()),
  password: z.string().min(8, 'at least 8 characters'),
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

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  try { return schema.parse(body ?? {}); } catch (e) { if (e instanceof ZodError) throw zodError(e); throw e; }
}

export default async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/signup', async (req, reply) => {
    const b = parse(signupSchema, req.body);
    const existing = await pool().query(`SELECT id FROM users WHERE email = $1`, [b.email]);
    if (existing.rows[0]) throw new AppError(409, 'An account with that email already exists', 'DUPLICATE', 'email');
    const passwordHash = await hashPassword(b.password);
    const orgId = randomUUID();
    const userId = await withTx({ orgId, role: 'OWNER' }, async (db) => {
      const u = await one(db, `INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id`, [b.email, b.name, passwordHash]);
      await db.query(`SELECT set_config('app.user_id', $1, true)`, [u.id]);
      await createOrganization(db, orgId, u.id, { ...b, name: b.orgName, ip: req.ip });
      return u.id as string;
    });
    await createSession(userId, orgId, reply);
    return { ok: true };
  });

  const loginAttempts = new Map<string, { n: number; until: number }>();
  app.post('/api/auth/login', async (req, reply) => {
    const b = parse(z.object({ email: z.string().transform((s) => s.toLowerCase().trim()), password: z.string() }), req.body);
    // S11: simple login throttling per email+ip
    const key = `${b.email}|${req.ip}`;
    const t = loginAttempts.get(key);
    if (t && t.n >= 5 && t.until > Date.now()) throw new AppError(429, 'Too many attempts; try again in a minute', 'RATE_LIMITED');
    const u = (await pool().query(`SELECT id, password_hash, last_org_id FROM users WHERE email = $1`, [b.email])).rows[0];
    const ok = u ? await verify(u.password_hash, b.password) : false;
    if (!ok) {
      loginAttempts.set(key, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: Date.now() + 60_000 });
      throw new AppError(401, 'Email or password is incorrect', 'BAD_CREDENTIALS');
    }
    loginAttempts.delete(key);
    const orgs = (await pool().query(`SELECT * FROM user_orgs($1)`, [u.id])).rows;
    const start = orgs.find((o) => o.org_id === u.last_org_id) ?? orgs[0];
    await createSession(u.id, start?.org_id ?? null, reply);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await destroySession(req, reply);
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
    if (current) {
      ({ entities, org } = await withTx({ orgId: current.org_id, userId: s.userId, role: current.role }, async (db) => {
        const scope = (await one(db, `SELECT entity_scope FROM memberships WHERE user_id = $1`, [s.userId]))?.entity_scope ?? null;
        const ents = await many(db, `SELECT id, name, legal_name, functional_currency, fiscal_year_start_month FROM entities ORDER BY created_at`);
        return { entities: scope ? ents.filter((e) => scope.includes(e.id)) : ents, org: await one(db, `SELECT id, name, reporting_currency FROM organizations WHERE id = $1`, [current.org_id]) };
      }));
    }
    return {
      user,
      orgs: orgs.map((o) => ({ id: o.org_id, name: o.org_name, role: o.role })),
      org,
      role: current?.role ?? null,
      permissions: current ? permissionsFor(current.role as Role) : [],
      entities,
    };
  });
}
