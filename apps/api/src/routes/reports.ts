// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { route } from '../lib/route.js';
import { badRequest } from '../lib/errors.js';
import { trialBalance, profitAndLoss, balanceSheet, generalLedger, aging, dashboard } from '../services/reports.js';

const today = () => new Date().toISOString().slice(0, 10);
const date = (v: string | undefined, fallback: string, name: string) => {
  const d = v || fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw badRequest(`${name} must be YYYY-MM-DD`, name);
  return d;
};
const yearStart = () => `${today().slice(0, 4)}-01-01`;

export default async function reportRoutes(app: FastifyInstance) {
  route(app, 'get', '/api/entities/:entityId/reports/trial-balance', 'read', undefined, async ({ db, params, query }) =>
    trialBalance(db, params.entityId, date(query.asOf, today(), 'asOf')));

  route(app, 'get', '/api/entities/:entityId/reports/profit-and-loss', 'read', undefined, async ({ db, params, query }) => {
    // filters as dim.<dimensionId>=<valueId>
    const filters = Object.fromEntries(Object.entries(query).filter(([k, v]) => k.startsWith('dim.') && v).map(([k, v]) => [k.slice(4), v]));
    return profitAndLoss(db, params.entityId, {
      from: date(query.from, yearStart(), 'from'), to: date(query.to, today(), 'to'),
      basis: query.basis === 'CASH' ? 'CASH' : 'ACCRUAL', groupByDimensionId: query.groupBy || null, filters,
    });
  });

  route(app, 'get', '/api/entities/:entityId/reports/balance-sheet', 'read', undefined, async ({ db, params, query }) =>
    balanceSheet(db, params.entityId, date(query.asOf, today(), 'asOf')));

  route(app, 'get', '/api/entities/:entityId/reports/general-ledger', 'read', undefined, async ({ db, params, query }) =>
    generalLedger(db, params.entityId, { from: date(query.from, yearStart(), 'from'), to: date(query.to, today(), 'to'), accountId: query.accountId || null }));

  route(app, 'get', '/api/entities/:entityId/reports/aged-receivables', 'read', undefined, async ({ db, params, query }) =>
    aging(db, params.entityId, 'AR', date(query.asOf, today(), 'asOf')));

  route(app, 'get', '/api/entities/:entityId/reports/aged-payables', 'read', undefined, async ({ db, params, query }) =>
    aging(db, params.entityId, 'AP', date(query.asOf, today(), 'asOf')));

  route(app, 'get', '/api/entities/:entityId/dashboard', 'read', undefined, async ({ db, params, query }) =>
    dashboard(db, params.entityId, date(query.today, today(), 'today')));
}
