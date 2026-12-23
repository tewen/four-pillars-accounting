// SPDX-License-Identifier: AGPL-3.0-only
import type { Role } from './rbac.js';

/** Per-request identity, resolved from the session cookie. */
export interface Ctx {
  userId: string;
  orgId: string;
  role: Role;
  entityScope: string[] | null; // null = all entities
  ip?: string | null;
}
export const actor = (c: Ctx) => ({ userId: c.userId, orgId: c.orgId, ip: c.ip ?? null });
