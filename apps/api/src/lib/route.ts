// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z, ZodError, type ZodTypeAny } from 'zod';
import { withTx, type Db } from './db.js';
import { requireCtx, assertEntity } from './session.js';
import type { Ctx } from './context.js';
import { require as requirePerm, type Permission } from './rbac.js';
import { badRequest } from './errors.js';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface Handler<B> {
  (args: { ctx: Ctx; db: Db; req: FastifyRequest; body: B; params: Record<string, string>; query: Record<string, string> }): Promise<unknown>;
}

/**
 * Authenticated route: resolves session, checks permission (deny by default),
 * enforces entity scope on :entityId, validates body, runs in an RLS transaction.
 */
export function route<S extends ZodTypeAny | undefined>(
  app: FastifyInstance, method: Method, path: string, perm: Permission, schema: S,
  handler: Handler<S extends ZodTypeAny ? z.infer<S> : undefined>,
) {
  app[method](path, async (req, reply) => {
    const ctx = await requireCtx(req);
    requirePerm(ctx.role, perm);
    const params = (req.params ?? {}) as Record<string, string>;
    if (params.entityId) assertEntity(ctx, params.entityId);
    let body: any = undefined;
    if (schema) {
      try { body = (schema as ZodTypeAny).parse(req.body ?? {}); }
      catch (e) { if (e instanceof ZodError) throw zodError(e); throw e; }
    }
    const out = await withTx({ orgId: ctx.orgId, userId: ctx.userId, role: ctx.role }, (db) =>
      handler({ ctx, db, req, body, params, query: (req.query ?? {}) as Record<string, string> }));
    if (out === undefined) return reply.code(204).send();
    return out;
  });
}

export function zodError(e: ZodError) {
  const i = e.issues[0];
  return badRequest(`${i.path.join('.') || 'body'}: ${i.message}`, i.path.join('.'));
}

// Common schemas
export const zMoney = z.union([z.string(), z.number()]).transform((v) => String(v)).refine((v) => /^-?\d+(\.\d+)?$/.test(v.trim()), 'must be a decimal number');
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
export const zId = z.string().uuid();
export const zDims = z.record(z.string().uuid(), z.string().uuid()).default({});
