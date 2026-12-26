// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { signup, login, contact, getApp, ownerClient, type Session } from './helpers.js';
import { closePool } from '../src/lib/db.js';

let s: Session;
let b: Session; // another organization
const member = async (role: string, entityScope?: string[]) => {
  const email = `${role.toLowerCase()}-${Date.now()}-${Math.round(performance.now() * 1000)}@example.test`;
  await s.post('/api/members', { email, name: role, role, password: 'password123', entityScope });
  return login(email, 'password123');
};

beforeAll(async () => { s = await signup(); b = await signup(); });
afterAll(async () => {
  await (await getApp()).close();
  await closePool();
});

describe('chart of accounts', () => {
  it('creates, renames, archives and deletes an unused account', async () => {
    const a = await s.post('/api/accounts', { code: '6950', name: 'Snacks', type: 'EXPENSE', description: 'Office' });
    expect((await s.raw('POST', '/api/accounts', { code: '6950', name: 'Again', type: 'EXPENSE' })).status).toBe(409);
    expect(await s.patch(`/api/accounts/${a.id}`, { name: 'Food' })).toMatchObject({ code: '6950', name: 'Food', description: 'Office' });
    expect((await s.patch(`/api/accounts/${a.id}`, { description: null })).description).toBeNull();
    await s.patch(`/api/accounts/${a.id}`, { status: 'ARCHIVED' });
    const codes = async (q = '') => (await s.get(`/api/accounts${q}`)).map((x: any) => x.code);
    expect(await codes()).not.toContain('6950');
    expect(await codes('?includeArchived=true')).toContain('6950');
    expect((await s.raw('DELETE', `/api/accounts/${a.id}`)).status).toBe(204);
    expect(await codes('?includeArchived=true')).not.toContain('6950');
  });
});

describe('dimensions', () => {
  it('adds, renames and archives values', async () => {
    const dim = await s.post('/api/dimensions', { name: 'Region', values: [{ code: 'N', name: 'North' }] });
    const v = await s.post(`/api/dimensions/${dim.id}/values`, { code: 'S', name: 'South' });
    await s.patch(`/api/dimension-values/${v.id}`, { status: 'ARCHIVED' });
    await s.patch(`/api/dimensions/${dim.id}`, { name: 'Area' });
    const got = (await s.get('/api/dimensions')).find((x: any) => x.id === dim.id);
    expect(got.name).toBe('Area');
    expect(got.values.map((x: any) => [x.name, x.status])).toEqual([['North', 'ACTIVE'], ['South', 'ARCHIVED']]);
  });
});

describe('tax rates', () => {
  it('needs a liability account when the rate charges tax', async () => {
    const components = [{ name: 'State', rate: '5' }];
    expect((await s.raw('POST', '/api/tax-rates', { name: 'Bad', components })).body.error.field).toBe('liabilityAccountId');
    expect((await s.raw('POST', '/api/tax-rates', { name: 'Worse', components: [{ name: 'State', rate: '-5' }], liabilityAccountId: s.accounts['2100'] })).status).toBe(400);
    const t = await s.post('/api/tax-rates', { name: 'Five', components, liabilityAccountId: s.accounts['2100'] });
    expect(await s.patch(`/api/tax-rates/${t.id}`, { status: 'ARCHIVED' })).toMatchObject({ name: 'Five', status: 'ARCHIVED' });
  });
});

describe('contacts and items', () => {
  it('filters contacts and shows what each one owes', async () => {
    const c = await s.post('/api/contacts', { name: 'Zed Ltd', isCustomer: true, email: '', currency: 'usd' });
    expect(c).toMatchObject({ email: null, currency: 'USD', payment_terms_days: 30 });
    await s.post(`/api/entities/${s.entityId}/documents`, { type: 'INVOICE', contactId: c.id, date: new Date().toISOString().slice(0, 10), action: 'approve', lines: [{ description: 'x', unitPrice: '40', accountId: s.accounts['4000'] }] });
    const found = await s.get('/api/contacts?type=customers&q=zed');
    expect(found.map((x: any) => [x.name, x.receivable, x.payable])).toEqual([['Zed Ltd', '40.0000', '0']]);
    expect(await s.get('/api/contacts?type=suppliers&q=zed')).toEqual([]);
    expect((await s.raw('POST', '/api/contacts', { name: 'Bad', email: 'nope' })).status).toBe(400);
  });

  it('refuses a name that is taken, ignoring case and spaces', async () => {
    const c = await s.post('/api/contacts', { name: '  Unique Co ' });
    expect(c.name).toBe('Unique Co');
    for (const name of ['Unique Co', ' unique   CO']) {
      expect(await s.raw('POST', '/api/contacts', { name })).toMatchObject({ status: 409, body: { error: { message: 'A contact named "Unique Co" already exists' } } });
    }
    expect((await s.raw('POST', '/api/contacts', { name: '   ' })).status).toBe(400);
    const other = await s.post('/api/contacts', { name: 'Unique Company' }); // a longer name is a different one
    expect((await s.raw('PATCH', `/api/contacts/${other.id}`, { name: 'UNIQUE CO' })).status).toBe(409);
    expect((await s.patch(`/api/contacts/${c.id}`, { name: 'UNIQUE Co' })).name).toBe('UNIQUE Co');
    await s.patch(`/api/contacts/${c.id}`, { status: 'ARCHIVED' });
    expect((await s.raw('POST', '/api/contacts', { name: 'Unique Co' })).body.error.message).toBe('A contact named "UNIQUE Co" already exists (archived)');
    expect((await b.raw('POST', '/api/contacts', { name: 'Unique Co' })).status).toBe(200); // another organization
  });

  it('adds a name only once when two requests overlap', async () => {
    // Stands in for a first request that has added the contact but not finished yet.
    const first = ownerClient();
    await first.connect();
    try {
      await first.query('BEGIN');
      await first.query(`SELECT pg_advisory_xact_lock(hashtext('contact-name:' || $1::text))`, [s.orgId]);
      await first.query(`INSERT INTO contacts (org_id, name) VALUES ($1, 'Racing Co')`, [s.orgId]);
      let finished = false;
      const second = s.raw('POST', '/api/contacts', { name: 'Racing Co' }).then((r) => { finished = true; return r; });
      await new Promise((r) => setTimeout(r, 300));
      expect(finished).toBe(false); // waits for the first
      await first.query('COMMIT');
      expect((await second).status).toBe(409);
    } finally { await first.end(); }
  });

  it('still allows editing contacts that already share a name, and lists more than 500', async () => {
    const org = await signup();
    const db = ownerClient();
    await db.connect();
    try {
      await db.query(`INSERT INTO contacts (org_id, name) SELECT $1::uuid, 'Bulk ' || n FROM generate_series(1, 510) n UNION ALL SELECT $1::uuid, 'Twin' FROM generate_series(1, 2)`, [org.orgId]);
    } finally { await db.end(); }
    const list = await org.get('/api/contacts');
    expect(list).toHaveLength(512);
    const twin = list.find((c: any) => c.name === 'Twin');
    expect(await org.patch(`/api/contacts/${twin.id}`, { name: 'Twin', phone: '555' })).toMatchObject({ phone: '555' });
  });

  it('keeps the other fields when an item is edited', async () => {
    const i = await s.post('/api/items', { code: 'HR', name: 'Hour', salesPrice: '150', salesAccountId: s.accounts['4000'] });
    expect(await s.patch(`/api/items/${i.id}`, { salesPrice: '175.50' })).toMatchObject({ code: 'HR', name: 'Hour', sales_price: '175.5000', sales_account_id: s.accounts['4000'] });
    await s.patch(`/api/items/${i.id}`, { status: 'ARCHIVED' });
    expect((await s.get('/api/items')).map((x: any) => x.code)).not.toContain('HR');
  });
});

describe('search and notes', () => {
  it('finds contacts, documents and accounts, and nothing from other organizations', async () => {
    await contact(s, 'Findable Ltd');
    expect((await s.get('/api/search?q=findable')).map((r: any) => [r.kind, r.title])).toEqual([['contact', 'Findable Ltd']]);
    expect(await b.get('/api/search?q=findable')).toEqual([]);
    expect((await s.get('/api/search?q=1100'))[0].kind).toBe('account');
    expect(await s.get('/api/search?q=%20')).toEqual([]);
  });

  it('keeps notes with their record', async () => {
    const c = await contact(s, 'Noted');
    await s.post('/api/notes', { objectType: 'contact', objectId: c.id, body: 'Call Monday' });
    const url = `/api/notes?objectType=contact&objectId=${c.id}`;
    expect((await s.get(url)).map((n: any) => [n.body, n.author_name])).toEqual([['Call Monday', 'Test Owner']]);
    expect(await b.get(url)).toEqual([]);
  });
});

describe('who can change what', () => {
  const attempts = (): Record<string, [string, string, any]> => ({
    account: ['POST', '/api/accounts', { code: '6951', name: 'X', type: 'EXPENSE' }],
    taxRate: ['POST', '/api/tax-rates', { name: 'X' }],
    contact: ['POST', '/api/contacts', { name: 'X' }],
    journal: ['POST', `/api/entities/${s.entityId}/journals`, { date: '2026-01-01', lines: [] }],
    entity: ['POST', '/api/entities', { name: 'X' }],
    member: ['POST', '/api/members', { email: 'x@example.test', name: 'X', role: 'OWNER' }],
    payment: ['POST', `/api/entities/${s.entityId}/payments`, {}],
  });
  it.each([
    ['CONTROLLER', ['entity', 'member']],
    ['ACCOUNTANT', ['account', 'taxRate', 'entity', 'member']],
    ['AP_CLERK', ['account', 'taxRate', 'journal', 'entity', 'member', 'payment']],
    ['APPROVER', ['account', 'taxRate', 'contact', 'journal', 'entity', 'member', 'payment']],
    ['AUDITOR', ['account', 'taxRate', 'contact', 'journal', 'entity', 'member', 'payment']],
  ])('%s is refused %j and nothing else', async (role, refused) => {
    const m = await member(role);
    const got = [];
    for (const [name, [method, url, body]] of Object.entries(attempts())) if ((await m.raw(method, url, body)).status === 403) got.push(name);
    expect(got).toEqual(refused);
    await s.raw('DELETE', `/api/accounts/${(await s.get('/api/accounts')).find((a: any) => a.code === '6951')?.id}`);
  });
});

describe('other organizations', () => {
  it('cannot edit records, or attach their own to them', async () => {
    const dim = await s.post('/api/dimensions', { name: 'Private' });
    const c = await contact(s, 'Private');
    const t = await s.post('/api/tax-rates', { name: 'Private' });
    for (const url of [`/api/accounts/${s.accounts['4000']}`, `/api/dimensions/${dim.id}`, `/api/contacts/${c.id}`, `/api/tax-rates/${t.id}`]) {
      expect([url, (await b.raw('PATCH', url, { name: 'Taken' })).status]).toEqual([url, 404]);
    }
    expect((await b.raw('POST', `/api/dimensions/${dim.id}/values`, { code: 'X', name: 'X' })).status).toBe(404);
    expect((await b.raw('POST', `/api/entities/${b.entityId}/documents`, { type: 'INVOICE', contactId: c.id, date: new Date().toISOString().slice(0, 10), lines: [] })).status).toBeGreaterThanOrEqual(400);
    expect((await b.get(`/api/entities/${b.entityId}/documents?type=INVOICE`)).items).toEqual([]);
  });
});

describe('members limited to one entity', () => {
  it('see nothing from the other entities', async () => {
    const second = await s.post('/api/entities', { name: 'Second Co' });
    const c = await contact(s, 'Shared customer');
    const inv = await s.post(`/api/entities/${second.id}/documents`, { type: 'INVOICE', contactId: c.id, date: new Date().toISOString().slice(0, 10), action: 'approve', lines: [{ description: 'Secret', unitPrice: '999', accountId: s.accounts['4000'] }] });
    const m = await member('ACCOUNTANT', [s.entityId]);
    expect((await m.raw('GET', `/api/documents/${inv.id}`)).status).toBe(404);
    expect((await m.get('/api/search?q=shared')).map((r: any) => r.kind)).toEqual(['contact']);
    expect((await m.get(`/api/contacts/${c.id}`)).documents).toEqual([]);
    expect((await m.get('/api/contacts?q=shared')).map((x: any) => Number(x.receivable))).toEqual([0]);
    expect((await m.raw('GET', `/api/accounts?entityId=${second.id}`)).status).toBe(404);
  });

  it('cannot read the audit log, which covers every entity', async () => {
    const m = await member('AUDITOR', [s.entityId]);
    expect((await m.get('/api/auth/me')).entityLimited).toBe(true);
    for (const url of ['/api/audit', `/api/audit?objectId=${s.entityId}`, '/api/audit/verify']) expect([url, (await m.raw('GET', url)).status]).toEqual([url, 403]);
    const all = await member('AUDITOR');
    expect((await all.get('/api/auth/me')).entityLimited).toBe(false);
    expect((await all.get('/api/audit')).length).toBeGreaterThan(0);
    expect((await all.get('/api/audit/verify')).ok).toBe(true);
  });

  it('read and add notes only on records they can see', async () => {
    const other = await s.post('/api/entities', { name: 'Third Co' });
    const c = await contact(s, 'Noted by both');
    const invoice = (entityId: string) => s.post(`/api/entities/${entityId}/documents`, { type: 'INVOICE', contactId: c.id, date: new Date().toISOString().slice(0, 10), action: 'approve', lines: [{ description: 'x', unitPrice: '10', accountId: s.accounts['4000'] }] });
    const [own, hidden] = [await invoice(s.entityId), await invoice(other.id)];
    const hiddenPeriod = (await s.get(`/api/entities/${other.id}/periods`))[0];
    const hiddenJournal = (await s.get(`/api/documents/${hidden.id}`)).journal_entry_id;
    const m = await member('ACCOUNTANT', [s.entityId]);
    const url = (type: string, id: string) => `/api/notes?objectType=${type}&objectId=${id}`;

    for (const [type, id] of [['document', own.id], ['contact', c.id], ['entity', s.entityId], ['account', s.accounts['4000']], ['bank_account', s.bankAccountId]]) {
      await m.post('/api/notes', { objectType: type, objectId: id, body: `On ${type}` });
      expect((await m.get(url(type, id))).map((n: any) => n.body)).toEqual([`On ${type}`]);
    }
    // The last three name a hidden record as another type, or as one that does not exist.
    for (const [type, id] of [['document', hidden.id], ['entity', other.id], ['period', hiddenPeriod.id], ['journal_entry', hiddenJournal], ['contact', hidden.id], ['invoice', hidden.id], ['toString', hidden.id]]) {
      await s.post('/api/notes', { objectType: type, objectId: id, body: 'Secret' });
      expect([type, (await m.raw('GET', url(type, id))).status]).toEqual([type, 404]);
      expect([type, (await m.raw('POST', '/api/notes', { objectType: type, objectId: id, body: 'Hi' })).status]).toEqual([type, 404]);
      expect((await s.get(url(type, id))).map((n: any) => n.body)).toEqual(['Secret']);
    }
  });
});
