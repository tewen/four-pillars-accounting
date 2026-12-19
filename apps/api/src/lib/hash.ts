// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

/** Deterministic JSON: object keys sorted recursively. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}
export function chainHash(prev: string | null, payload: unknown): string {
  return createHash('sha256').update(prev ?? 'GENESIS').update('|').update(canonical(payload)).digest('hex');
}
export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}
