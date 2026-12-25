// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { config, parseSuperAdmins } from '../src/config.js';
import { signup, login, getApp } from './helpers.js';

const newEmail = () => `sa-${randomUUID().slice(0, 8)}@example.test`;
const trySignup = async (email: string) => (await getApp()).inject({
  method: 'POST', url: '/api/auth/signup', payload: { email, password: 'password123', name: 'X', orgName: 'X' },
});
const signupOpen = async () => (await (await getApp()).inject({ method: 'GET', url: '/api/auth/config' })).json().signupOpen;

describe('SUPER_ADMIN_EMAILS', () => {
  afterEach(() => { config.superAdminEmails = null; });

  it('parses the variable, failing closed when blank', () => {
    expect(parseSuperAdmins(undefined)).toBeNull();
    expect(parseSuperAdmins('')).toEqual([]);
    expect(parseSuperAdmins(' A@x.com, b@x.com ,')).toEqual(['a@x.com', 'b@x.com']);
  });

  it('closes public sign-up, including for a super admin address', async () => {
    expect(await signupOpen()).toBe(true);
    const admin = newEmail();
    config.superAdminEmails = [admin];
    expect(await signupOpen()).toBe(false);
    expect((await trySignup(newEmail())).statusCode).toBe(403);
    expect((await trySignup(admin)).statusCode).toBe(403);
  });

  it('only a super admin creates accounts; owners can still add existing users', async () => {
    const admin = await signup();
    const owner = await signup();
    config.superAdminEmails = [admin.email];
    expect((await admin.get('/api/auth/me')).canCreateUsers).toBe(true);
    expect((await owner.get('/api/auth/me')).canCreateUsers).toBe(false);

    const email = newEmail();
    const member = { email, name: 'New', role: 'OWNER', password: 'password123' };
    expect((await owner.raw('POST', '/api/members', member)).status).toBe(403);
    await expect(login(email, 'password123')).rejects.toThrow(/401/);

    expect((await admin.raw('POST', '/api/members', member)).status).toBe(200);
    expect((await login(email, 'password123')).orgId).toBe(admin.orgId);
    expect((await owner.raw('POST', '/api/members', { email, name: 'New', role: 'AUDITOR' })).status).toBe(200);
  });
});
