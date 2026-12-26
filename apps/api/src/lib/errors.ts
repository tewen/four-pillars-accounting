// SPDX-License-Identifier: AGPL-3.0-only
export class AppError extends Error {
  constructor(public status: number, message: string, public code = 'ERROR', public field?: string) {
    super(message);
  }
}
export const notFound = (what = 'Resource') => new AppError(404, `${what} not found`, 'NOT_FOUND');
export const badRequest = (msg: string, field?: string) => new AppError(400, msg, 'VALIDATION', field);
export const conflict = (msg: string) => new AppError(409, msg, 'CONFLICT');
export const forbidden = (msg = 'You do not have permission to do that') => new AppError(403, msg, 'FORBIDDEN');

/** Map Postgres errors (incl. our custom OLxxx SQLSTATEs) to HTTP errors. */
export function fromPg(e: any): AppError | null {
  if (!e || typeof e.code !== 'string') return null;
  switch (e.code) {
    case 'OL400': return new AppError(400, e.message, 'VALIDATION');
    case 'OL404': return new AppError(404, e.message, 'NOT_FOUND');
    case 'OL409': return new AppError(409, e.message, 'CONFLICT');
    case 'OL423': return new AppError(423, e.message, 'LOCKED');
    case '23505': return new AppError(409, `Duplicate value (${e.constraint ?? 'unique'})`, 'DUPLICATE');
    case '23503': return new AppError(409, 'Referenced record is missing or still in use', 'FOREIGN_KEY');
    case '23514': return new AppError(400, `Constraint violated (${e.constraint ?? 'check'})`, 'VALIDATION');
    case '22007':
    case '22008': return new AppError(400, 'Invalid date', 'VALIDATION');
    case '22P02': return new AppError(400, 'Invalid identifier or value', 'VALIDATION');
    case '42501': return new AppError(403, 'Permission denied', 'FORBIDDEN');
    default: return null;
  }
}
