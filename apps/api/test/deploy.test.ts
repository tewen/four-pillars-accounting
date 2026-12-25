// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { assertTenantIsolation, closePool } from '../src/lib/db.js';
import handler from '../src/vercel.js';
import { getApp, login, ownerClient, signup } from './helpers.js';

const tryLogin = async (email: string, password: string) => (await getApp()).inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });

describe('S11 login throttling', () => {
  it('blocks after 5 failures, even for parallel guesses, and is not kept in memory', async () => {
    const s = await signup();
    const codes = (await Promise.all(Array.from({ length: 9 }, () => tryLogin(s.email, 'wrong')))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(4);
    expect((await tryLogin(s.email, 'password123')).statusCode).toBe(429);
    const db = ownerClient();
    await db.connect();
    try { await db.query(`UPDATE login_attempts SET until = now() - interval '1 second'`); } finally { await db.end(); }
    expect((await tryLogin(s.email, 'password123')).statusCode).toBe(200);
  });

  it('a successful sign-in clears the count', async () => {
    const s = await signup();
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) expect((await tryLogin(s.email, 'wrong')).statusCode).toBe(401);
      expect((await tryLogin(s.email, 'password123')).statusCode).toBe(200);
    }
  });
});

describe('change password', () => {
  it('needs the current password, ends other sessions and is audited', async () => {
    const s = await signup();
    const other = await login(s.email, 'password123');
    const change = (currentPassword: string, newPassword: string) => s.raw('POST', '/api/auth/change-password', { currentPassword, newPassword });
    expect((await change('wrong', 'new-password-1')).status).toBe(400);
    expect((await change('password123', 'short')).status).toBe(400);
    expect((await change('password123', 'new-password-1')).status).toBe(200);
    expect((await s.raw('GET', '/api/auth/me')).status).toBe(200);
    expect((await other.raw('GET', '/api/auth/me')).status).toBe(401);
    expect((await tryLogin(s.email, 'password123')).statusCode).toBe(401);
    expect((await tryLogin(s.email, 'new-password-1')).statusCode).toBe(200);
    expect((await s.get('/api/audit/verify')).ok).toBe(true);
  });

  it('requires a session', async () => {
    const res = await (await getApp()).inject({ method: 'POST', url: '/api/auth/change-password', payload: {} });
    expect(res.statusCode).toBe(401);
  });
});

describe('Vercel entry point', () => {
  const appUrl = config.appDatabaseUrl;
  let server: Server;
  let base = '';
  beforeAll(async () => {
    await getApp(); // migrates
    server = createServer(handler);
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { config.appDatabaseUrl = appUrl; await closePool(); });
  afterAll(() => { server.close(); });

  it('refuses to serve through a role that bypasses row-level security, then recovers', async () => {
    config.appDatabaseUrl = config.ownerDatabaseUrl;
    await closePool();
    await expect(assertTenantIsolation()).rejects.toThrow(/row-level security/);
    expect((await fetch(`${base}/api/health`)).status).toBe(503);
    config.appDatabaseUrl = appUrl;
    await closePool();
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it('serves requests and records the forwarded client IP', async () => {
    const s = await signup();
    const res = await fetch(`${base}/api/contacts`, {
      method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
      body: JSON.stringify({ name: 'Via function', isCustomer: true }),
    });
    expect(res.status).toBe(200);
    const db = ownerClient();
    await db.connect();
    try {
      const r = await db.query(`SELECT host(ip::inet) AS ip FROM audit_log WHERE org_id = $1 AND action = 'contact.created'`, [s.orgId]);
      expect(r.rows[0].ip).toBe('203.0.113.7');
    } finally { await db.end(); }
  });
});
