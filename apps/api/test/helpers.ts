// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/migrate.js';
import { config } from '../src/config.js';

let app: FastifyInstance | null = null;

export async function getApp() {
  if (!app) {
    await migrate(config.ownerDatabaseUrl, () => {});
    app = await buildApp();
  }
  return app;
}

/** Owner (superuser) connection for tests that tamper with the DB directly. */
export function ownerClient() {
  return new pg.Client({ connectionString: config.ownerDatabaseUrl });
}

export interface Session {
  cookie: string;
  email: string;
  entityId: string;
  orgId: string;
  get: (url: string) => Promise<any>;
  post: (url: string, body?: unknown) => Promise<any>;
  put: (url: string, body?: unknown) => Promise<any>;
  patch: (url: string, body?: unknown) => Promise<any>;
  del: (url: string) => Promise<any>;
  raw: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  accounts: Record<string, string>; // code -> id
  bankAccountId: string;
}

async function call(cookie: string, method: string, url: string, body?: unknown) {
  const a = await getApp();
  const res = await a.inject({ method: method as any, url, payload: body as any, headers: { cookie } });
  return { status: res.statusCode, body: res.body ? safeJson(res.body) : null };
}
function safeJson(s: string) { try { return JSON.parse(s); } catch { return s; } }

function wrap(cookie: string, email: string, extra: Partial<Session> = {}): Session {
  const ok = async (method: string, url: string, body?: unknown) => {
    const r = await call(cookie, method, url, body);
    if (r.status >= 400) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  return {
    cookie, email, entityId: '', orgId: '', accounts: {}, bankAccountId: '',
    get: (u) => ok('GET', u), post: (u, b) => ok('POST', u, b ?? {}), put: (u, b) => ok('PUT', u, b ?? {}),
    patch: (u, b) => ok('PATCH', u, b ?? {}), del: (u) => ok('DELETE', u),
    raw: (m, u, b) => call(cookie, m, u, b),
    ...extra,
  };
}

export async function login(email: string, password: string): Promise<Session> {
  const a = await getApp();
  const res = await a.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  if (res.statusCode !== 200) throw new Error(`login failed ${res.statusCode} ${res.body}`);
  return hydrate(wrap(cookieFrom(res.headers['set-cookie']), email));
}

function cookieFrom(h: string | string[] | undefined) {
  const v = Array.isArray(h) ? h[0] : h;
  return (v ?? '').split(';')[0];
}

async function hydrate(s: Session): Promise<Session> {
  const me = await s.get('/api/auth/me');
  s.orgId = me.org?.id;
  s.entityId = me.entities[0]?.id;
  if (s.orgId) {
    const accts = await s.get('/api/accounts');
    s.accounts = Object.fromEntries(accts.map((a: any) => [a.code, a.id]));
    if (s.entityId) {
      const banks = await s.get(`/api/entities/${s.entityId}/bank-accounts`);
      s.bankAccountId = banks[0]?.id ?? '';
    }
  }
  return s;
}

export async function signup(opts: { currency?: string } = {}): Promise<Session> {
  const a = await getApp();
  const email = `t-${randomUUID().slice(0, 8)}@example.test`;
  const res = await a.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password: 'password123', name: 'Test Owner', orgName: `Org ${email}`, functionalCurrency: opts.currency } });
  if (res.statusCode !== 200) throw new Error(`signup failed ${res.statusCode} ${res.body}`);
  return hydrate(wrap(cookieFrom(res.headers['set-cookie']), email));
}

export async function contact(s: Session, name: string, kind: 'customer' | 'supplier' = 'customer') {
  return s.post('/api/contacts', { name, isCustomer: kind === 'customer', isSupplier: kind === 'supplier' });
}

export const today = () => new Date().toISOString().slice(0, 10);
