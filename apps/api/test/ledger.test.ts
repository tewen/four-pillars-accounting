// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterAll } from 'vitest';
import { signup, login, contact, ownerClient, getApp, today } from './helpers.js';
import { closePool } from '../src/lib/db.js';
import { config } from '../src/config.js';
import pg from 'pg';

const Y = today().slice(0, 4);
const d = (md: string) => `${Y}-${md}`;

afterAll(async () => {
  await (await getApp()).close();
  await closePool();
});

describe('E0.2 tenancy, RBAC, RLS', () => {
  it('new organization has seeded COA, an entity with monthly periods, and a bank account', async () => {
    const s = await signup();
    expect(s.accounts['1100']).toBeTruthy();
    const periods = await s.get(`/api/entities/${s.entityId}/periods`);
    const currentFy = periods.filter((p: any) => p.start_date.startsWith(Y));
    expect(currentFy).toHaveLength(12);
    expect(s.bankAccountId).toBeTruthy();
  });

  it('cross-tenant reads return nothing (RLS)', async () => {
    const a = await signup();
    const b = await signup();
    const c = await contact(a, 'Secret Customer');
    expect((await b.get('/api/contacts')).find((x: any) => x.id === c.id)).toBeUndefined();
    expect((await b.raw('GET', `/api/contacts/${c.id}`)).status).toBe(404);
    expect((await b.raw('GET', `/api/entities/${a.entityId}/journals`)).body.items).toEqual([]);
  });

  it('a user scoped to entity A gets 404 for entity B', async () => {
    const owner = await signup();
    const second = await owner.post('/api/entities', { name: 'Second Co' });
    const email = `scoped-${Date.now()}@example.test`;
    await owner.post('/api/members', { email, name: 'Scoped', role: 'ACCOUNTANT', password: 'password123', entityScope: [owner.entityId] });
    const scoped = await login(email, 'password123');
    expect((await scoped.raw('GET', `/api/entities/${second.id}/journals`)).status).toBe(404);
    expect((await scoped.raw('GET', `/api/entities/${owner.entityId}/journals`)).status).toBe(200);
  });

  it('read-only roles cannot write', async () => {
    const owner = await signup();
    const email = `exec-${Date.now()}@example.test`;
    await owner.post('/api/members', { email, name: 'Exec', role: 'EXECUTIVE', password: 'password123' });
    const exec = await login(email, 'password123');
    expect((await exec.raw('POST', '/api/contacts', { name: 'Nope', isCustomer: true })).status).toBe(403);
  });
});

describe('ORG-01 multiple organizations per login', () => {
  it('creates a second organization with its own books and switches between them', async () => {
    const s = await signup();
    const first = s.orgId;
    const c = await contact(s, 'First Org Customer');
    const created = await s.post('/api/orgs', { name: 'Second Books', functionalCurrency: 'eur', fiscalYearStartMonth: 4 });

    const me = await s.get('/api/auth/me');
    expect(me.org).toMatchObject({ id: created.id, name: 'Second Books', reporting_currency: 'EUR' });
    expect(me.role).toBe('OWNER');
    expect(me.orgs.map((o: any) => o.id)).toEqual([first, created.id]);
    expect(me.entities).toHaveLength(1);
    expect(me.entities[0]).toMatchObject({ name: 'Second Books', functional_currency: 'EUR', fiscal_year_start_month: 4 });
    expect((await s.get('/api/accounts')).length).toBe(Object.keys(s.accounts).length);
    expect((await s.get('/api/audit/verify')).ok).toBe(true);

    // Same user, but the first organization's data is out of reach until they switch back.
    expect(await s.get('/api/contacts')).toEqual([]);
    expect((await s.raw('GET', `/api/contacts/${c.id}`)).status).toBe(404);
    await s.post('/api/auth/switch-org', { orgId: first });
    expect((await s.get('/api/contacts')).map((x: any) => x.id)).toEqual([c.id]);
  });

  it('sign-in returns to the last organization used', async () => {
    const s = await signup();
    const second = await s.post('/api/orgs', { name: 'Second Books' });
    expect((await login(s.email, 'password123')).orgId).toBe(second.id);
    await s.post('/api/auth/switch-org', { orgId: s.orgId });
    expect((await login(s.email, 'password123')).orgId).toBe(s.orgId);
  });

  it('role applies per organization, and non-members cannot switch in', async () => {
    const owner = await signup();
    const guest = await signup();
    expect((await guest.raw('POST', '/api/auth/switch-org', { orgId: owner.orgId })).status).toBe(400);
    await owner.post('/api/members', { email: guest.email, name: 'Guest', role: 'AUDITOR' });
    await guest.post('/api/auth/switch-org', { orgId: owner.orgId });
    expect((await guest.raw('POST', '/api/contacts', { name: 'Nope', isCustomer: true })).status).toBe(403);
    await guest.post('/api/auth/switch-org', { orgId: guest.orgId });
    expect((await guest.raw('POST', '/api/contacts', { name: 'Yes', isCustomer: true })).status).toBe(200);
  });

  it('a stale tab cannot write into the organization another tab switched to', async () => {
    const s = await signup();
    const app = await getApp();
    const create = (orgId: string) => app.inject({
      method: 'POST', url: '/api/contacts', payload: { name: 'From a tab', isCustomer: true }, headers: { cookie: s.cookie, 'x-org-id': orgId },
    });
    expect((await create(s.orgId)).statusCode).toBe(200);
    const second = await s.post('/api/orgs', { name: 'Second Books' });
    const stale = await create(s.orgId);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('ORG_CHANGED');
    expect(await s.get('/api/contacts')).toEqual([]);
    expect((await create(second.id)).statusCode).toBe(200);
  });

  it('requires a session and a name', async () => {
    const res = await (await getApp()).inject({ method: 'POST', url: '/api/orgs', payload: { name: 'X' } });
    expect(res.statusCode).toBe(401);
    expect((await (await signup()).raw('POST', '/api/orgs', { name: '  ' })).status).toBe(400);
  });
});

describe('E0.3 audit log', () => {
  it('hash chain verifies, and a modified row is detected', async () => {
    const s = await signup();
    await contact(s, 'Audit Me');
    expect((await s.get('/api/audit/verify')).ok).toBe(true);
    const db = ownerClient();
    await db.connect();
    try {
      await db.query(`SET session_replication_role = replica`);
      await db.query(`UPDATE audit_log SET after = '{"tampered":true}' WHERE org_id = $1 AND action = 'contact.created'`, [s.orgId]);
    } finally { await db.end(); }
    const v = await s.get('/api/audit/verify');
    expect(v.ok).toBe(false);
  });

  it('audit rows cannot be changed: no grant for the app role, trigger for everyone else', async () => {
    const s = await signup();
    const app = new pg.Client({ connectionString: config.appDatabaseUrl });
    await app.connect();
    try {
      await app.query(`SELECT set_config('app.org_id', $1, false)`, [s.orgId]);
      await expect(app.query(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(/permission denied/);
      await expect(app.query(`DELETE FROM audit_log`)).rejects.toThrow(/permission denied/);
    } finally { await app.end(); }
    const db = ownerClient();
    await db.connect();
    try {
      await expect(db.query(`UPDATE audit_log SET action = 'x' WHERE org_id = $1`, [s.orgId])).rejects.toThrow(/append-only/);
    } finally { await db.end(); }
  });
});

describe('E0.4 / E0.5 chart of accounts, posting engine, locks', () => {
  it('posts a balanced manual journal and verifies the ledger hash chain', async () => {
    const s = await signup();
    const je = await s.post(`/api/entities/${s.entityId}/journals`, { date: d('01-15'), memo: 'Owner contribution', lines: [
      { accountId: s.accounts['1000'], debit: '5000' }, { accountId: s.accounts['3000'], credit: '5000' }] });
    expect(je.status).toBe('POSTED');
    expect(je.number).toBe(1);
    const v = await s.get(`/api/entities/${s.entityId}/journals/verify`);
    expect(v).toMatchObject({ ok: true, checked: 1 });
  });

  it('rejects unbalanced journals via the API', async () => {
    const s = await signup();
    const r = await s.raw('POST', `/api/entities/${s.entityId}/journals`, { date: d('01-15'), lines: [
      { accountId: s.accounts['1000'], debit: '10' }, { accountId: s.accounts['3000'], credit: '9' }] });
    expect(r.status).toBe(400);
  });

  it('deferred trigger rejects unbalanced commits even via raw SQL', async () => {
    const s = await signup();
    const db = ownerClient();
    await db.connect();
    try {
      await db.query('BEGIN');
      const je = (await db.query(`INSERT INTO journal_entries (org_id, entity_id, date, status) VALUES ($1,$2,$3,'DRAFT') RETURNING id`, [s.orgId, s.entityId, d('01-10')])).rows[0];
      await db.query(`INSERT INTO journal_lines (org_id, entity_id, journal_entry_id, line_no, date, account_id, debit, currency, base_debit) VALUES ($1,$2,$3,1,$4,$5,100,'USD',100)`, [s.orgId, s.entityId, je.id, d('01-10'), s.accounts['1000']]);
      await db.query(`INSERT INTO journal_lines (org_id, entity_id, journal_entry_id, line_no, date, account_id, credit, currency, base_credit) VALUES ($1,$2,$3,2,$4,$5,99,'USD',99)`, [s.orgId, s.entityId, je.id, d('01-10'), s.accounts['3000']]);
      await db.query(`UPDATE journal_entries SET status = 'POSTED' WHERE id = $1`, [je.id]);
      await expect(db.query('COMMIT')).rejects.toThrow(/unbalanced/);
    } finally { await db.end(); }
  });

  it('posted lines are immutable and tampering breaks the hash chain', async () => {
    const s = await signup();
    const je = await s.post(`/api/entities/${s.entityId}/journals`, { date: d('01-15'), lines: [
      { accountId: s.accounts['6300'], debit: '50' }, { accountId: s.accounts['1000'], credit: '50' }] });
    const db = ownerClient();
    await db.connect();
    try {
      await expect(db.query(`UPDATE journal_lines SET description = 'x' WHERE journal_entry_id = $1`, [je.id])).rejects.toThrow(/immutable/);
      await expect(db.query(`DELETE FROM journal_entries WHERE id = $1`, [je.id])).rejects.toThrow(/cannot be deleted/);
      // superuser tampering with triggers bypassed (session_replication_role = replica)
      await db.query(`SET session_replication_role = replica`);
      await db.query(`UPDATE journal_lines SET debit = CASE WHEN line_no = 1 THEN 51 ELSE 0 END, base_debit = CASE WHEN line_no = 1 THEN 51 ELSE 0 END,
        credit = CASE WHEN line_no = 2 THEN 51 ELSE 0 END, base_credit = CASE WHEN line_no = 2 THEN 51 ELSE 0 END WHERE journal_entry_id = $1`, [je.id]);
    } finally { await db.end(); }
    expect((await s.get(`/api/entities/${s.entityId}/journals/verify`)).ok).toBe(false);
  });

  it('reversal mirrors the entry and marks the original REVERSED', async () => {
    const s = await signup();
    const je = await s.post(`/api/entities/${s.entityId}/journals`, { date: d('02-01'), lines: [
      { accountId: s.accounts['6500'], debit: '1200' }, { accountId: s.accounts['1000'], credit: '1200' }] });
    const rev = await s.post(`/api/journals/${je.id}/reverse`, {});
    expect(rev.reverses_id).toBe(je.id);
    expect(rev.lines[0].credit).toBe('1200.0000');
    expect((await s.get(`/api/journals/${je.id}`)).status).toBe('REVERSED');
    expect((await s.raw('POST', `/api/journals/${je.id}/reverse`, {})).status).toBe(409);
    const tb = await s.get(`/api/entities/${s.entityId}/reports/trial-balance?asOf=${d('12-31')}`);
    expect(tb.lines).toEqual([]);
  });

  it('posting into a hard-locked period returns 423; soft lock blocks non-controllers', async () => {
    const s = await signup();
    const periods = await s.get(`/api/entities/${s.entityId}/periods`);
    const jan = periods.find((p: any) => p.start_date === d('01-01'));
    expect((await s.raw('PATCH', `/api/periods/${jan.id}`, { status: 'LOCKED' })).status).toBe(400); // reason required
    await s.patch(`/api/periods/${jan.id}`, { status: 'LOCKED', reason: 'January closed' });
    const r = await s.raw('POST', `/api/entities/${s.entityId}/journals`, { date: d('01-20'), lines: [
      { accountId: s.accounts['6300'], debit: '1' }, { accountId: s.accounts['1000'], credit: '1' }] });
    expect(r.status).toBe(423);

    await s.patch(`/api/periods/${jan.id}`, { status: 'SOFT_LOCKED', reason: 'review' });
    const email = `acct-${Date.now()}@example.test`;
    await s.post('/api/members', { email, name: 'Accountant', role: 'ACCOUNTANT', password: 'password123' });
    const acct = await login(email, 'password123');
    const body = { date: d('01-20'), lines: [{ accountId: s.accounts['6300'], debit: '1' }, { accountId: s.accounts['1000'], credit: '1' }] };
    expect((await acct.raw('POST', `/api/entities/${s.entityId}/journals`, body)).status).toBe(423);
    expect((await s.raw('POST', `/api/entities/${s.entityId}/journals`, body)).status).toBe(200); // owner may post
  });

  it('functional currency is immutable after first posting; accounts with postings archive only', async () => {
    const s = await signup();
    expect((await s.raw('PATCH', `/api/entities/${s.entityId}`, { functionalCurrency: 'EUR' })).status).toBe(200);
    await s.patch(`/api/entities/${s.entityId}`, { functionalCurrency: 'USD' });
    await s.post(`/api/entities/${s.entityId}/journals`, { date: d('01-15'), lines: [
      { accountId: s.accounts['6300'], debit: '10' }, { accountId: s.accounts['1000'], credit: '10' }] });
    expect((await s.raw('PATCH', `/api/entities/${s.entityId}`, { functionalCurrency: 'EUR' })).status).toBe(409);
    expect((await s.raw('DELETE', `/api/accounts/${s.accounts['6300']}`)).status).toBe(409);
    expect((await s.raw('PATCH', `/api/accounts/${s.accounts['6300']}`, { type: 'ASSET' })).status).toBe(409);
    expect((await s.raw('PATCH', `/api/accounts/${s.accounts['6300']}`, { status: 'ARCHIVED' })).status).toBe(200);
    expect((await s.get('/api/accounts')).find((a: any) => a.code === '6300')).toBeUndefined();
    expect((await s.raw('DELETE', `/api/accounts/${s.accounts['1100']}`)).status).toBe(409); // system
  });

  it('required dimensions are validated at posting; P&L renders a dimension matrix', async () => {
    const s = await signup();
    const dim = await s.post('/api/dimensions', { name: 'Department', requiredForAccountTypes: ['EXPENSE'], values: [{ code: 'ENG', name: 'Engineering' }, { code: 'SALES', name: 'Sales' }] });
    const dims = await s.get('/api/dimensions');
    const vals = dims.find((x: any) => x.id === dim.id).values;
    const eng = vals.find((v: any) => v.code === 'ENG').id;
    const sales = vals.find((v: any) => v.code === 'SALES').id;
    const missing = await s.raw('POST', `/api/entities/${s.entityId}/journals`, { date: d('03-01'), lines: [
      { accountId: s.accounts['6600'], debit: '100' }, { accountId: s.accounts['1000'], credit: '100' }] });
    expect(missing.status).toBe(400);
    expect(missing.body.error.message).toMatch(/Department is required/);
    await s.post(`/api/entities/${s.entityId}/journals`, { date: d('03-01'), lines: [
      { accountId: s.accounts['6600'], debit: '100', dimensions: { [dim.id]: eng } },
      { accountId: s.accounts['6600'], debit: '40', dimensions: { [dim.id]: sales } },
      { accountId: s.accounts['1000'], credit: '140' }] });
    const pl = await s.get(`/api/entities/${s.entityId}/reports/profit-and-loss?from=${d('01-01')}&to=${d('12-31')}&groupBy=${dim.id}`);
    const row = pl.expenses.rows.find((r: any) => r.code === '6600');
    expect(row.values.slice(0, 2)).toEqual(['100.00', '40.00']);
    const filtered = await s.get(`/api/entities/${s.entityId}/reports/profit-and-loss?from=${d('01-01')}&to=${d('12-31')}&dim.${dim.id}=${sales}`);
    expect(filtered.expenses.total).toBe('40.00');
  });
});
