// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { SessionProvider, type Me } from '../src/lib/session';
import Settings from '../src/pages/Settings';
import { me, mockApi, renderApp } from './helpers';

const open = (tab: string, user: Me = me()) => renderApp(
  <SessionProvider me={user}><Routes><Route path="/settings/:tab" element={<Settings />} /></Routes></SessionProvider>, `/settings/${tab}`);
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Settings → Users', () => {
  const members = { 'GET /api/members': { body: [] } };

  it('lets a super admin set a password for a new user', () => {
    mockApi(members);
    open('members');
    expect(screen.queryByLabelText(/temporary password/i)).not.toBeNull();
    expect(screen.queryByText(/only a super admin/i)).toBeNull();
  });

  it('tells other owners they can only add existing users', () => {
    mockApi(members);
    open('members', me({ canCreateUsers: false }));
    expect(screen.queryByLabelText(/temporary password/i)).toBeNull();
    expect(screen.queryByText(/only a super admin can create new accounts/i)).not.toBeNull();
  });

  it('hides the form without permission to manage members', () => {
    mockApi(members);
    open('members', me({ permissions: ['read'] }));
    expect(screen.queryByText('Add a user')).toBeNull();
  });
});

describe('Settings → Password', () => {
  const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Change password' });
  const fill = (repeat: string) => { type(/^current password/i, 'old-password'); type(/^new password/i, 'new-password'); type(/^repeat/i, repeat); };

  it('cannot be submitted until both new passwords match', () => {
    mockApi({});
    open('password');
    fill('different');
    expect(submit().disabled).toBe(true);
    expect(screen.queryByText(/do not match/i)).not.toBeNull();
    type(/^repeat/i, 'new-password');
    expect(submit().disabled).toBe(false);
  });

  it('sends the change, confirms it and clears the form', async () => {
    const calls = mockApi({ 'POST /api/auth/change-password': { body: { ok: true } } });
    open('password');
    fill('new-password');
    fireEvent.click(submit());
    expect((await screen.findByRole('status')).textContent).toBe('Password changed.');
    expect(calls).toEqual([{ route: 'POST /api/auth/change-password', body: { currentPassword: 'old-password', newPassword: 'new-password' } }]);
    expect(screen.getByLabelText<HTMLInputElement>(/^current password/i).value).toBe('');
  });

  it('shows the error when the current password is wrong', async () => {
    mockApi({ 'POST /api/auth/change-password': { status: 400, body: { error: { message: 'Current password is incorrect' } } } });
    open('password');
    fill('new-password');
    fireEvent.click(submit());
    expect((await screen.findByRole('alert')).textContent).toBe('Current password is incorrect');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
