// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, vi } from 'vitest';
import App from '../src/App';
import type { Me } from '../src/lib/session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

type Reply = { status?: number; body: unknown } | ((body: any) => { status?: number; body: unknown });

/** Answers API calls by "METHOD /path" and records them. An unexpected call gets a 500, so it shows up as an error. */
export function mockApi(routes: Record<string, Reply>) {
  const calls: { route: string; body: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${url}`;
    calls.push({ route, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const reply = routes[route] ?? { status: 500, body: { error: { message: `Unexpected call: ${route}` } } };
    const r = typeof reply === 'function' ? reply(calls.at(-1)!.body) : reply;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  return calls;
}

export function renderApp(ui: ReactElement, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></QueryClientProvider>);
}

export const me = (over: Partial<Me> = {}): Me => ({
  user: { id: 'u1', email: 'owner@example.test', name: 'Owner' },
  canCreateUsers: true,
  orgs: [{ id: 'o1', name: 'Test Co', role: 'OWNER' }],
  org: { id: 'o1', name: 'Test Co', reporting_currency: 'USD' },
  role: 'OWNER',
  permissions: ['read', 'members.manage'],
  entities: [{ id: 'e1', name: 'Test Co', legal_name: 'Test Co', functional_currency: 'USD', fiscal_year_start_month: 1 }],
  entityLimited: false,
  ...over,
});

export const account = (id: string, code: string, name: string, type: string, over = {}) => ({ id, code, name, type, status: 'ACTIVE', is_system: false, has_postings: false, balance: null, ...over });

/** Opens the whole app at a path, signed in, so routing and permissions are tested too. `routes` adds to or replaces the shared data. */
export function openApp(path: string, routes: Parameters<typeof mockApi>[0] = {}, user: Me = me({ permissions: ALL })) {
  const calls = mockApi({
    'GET /api/auth/me': { body: user },
    'GET /api/accounts': { body: [account('a1', '1000', 'Checking', 'ASSET'), account('a4', '4000', 'Sales', 'REVENUE'), account('a6', '6600', 'Hosting', 'EXPENSE')] },
    'GET /api/contacts': { body: [{ id: 'c1', name: 'Acme' }] },
    'GET /api/contacts?type=customers': { body: [{ id: 'c1', name: 'Acme', payment_terms_days: 10, default_sales_account_id: 'a4' }] },
    'GET /api/items': { body: [] }, 'GET /api/dimensions': { body: [] }, 'GET /api/tax-rates': { body: [] },
    ...routes,
  });
  renderApp(<App />, path);
  return calls;
}
const ALL = ['read', 'members.manage', 'entities.manage', 'periods.lock', 'accounts.manage', 'settings.manage', 'contacts.edit', 'journals.post', 'sales.edit', 'sales.approve', 'purchases.edit', 'purchases.approve', 'payments.record', 'bank.code', 'bank.reconcile'];
