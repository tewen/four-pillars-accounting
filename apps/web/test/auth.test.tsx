// SPDX-License-Identifier: AGPL-3.0-only
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Auth from '../src/pages/Auth';
import { mockApi, renderApp } from './helpers';

const signupLink = () => screen.queryByRole('button', { name: /create an organization/i });

describe('sign-in page', () => {
  it('offers sign-up only when the server allows it', async () => {
    mockApi({ 'GET /api/auth/config': { body: { signupOpen: true } } });
    renderApp(<Auth />);
    await waitFor(() => expect(signupLink()).not.toBeNull());
  });

  it('hides sign-up when it is closed', async () => {
    const calls = mockApi({ 'GET /api/auth/config': { body: { signupOpen: false } } });
    renderApp(<Auth />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => { setTimeout(r, 20); }); // let the answer render
    expect(signupLink()).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('shows why a sign-in failed', async () => {
    mockApi({
      'GET /api/auth/config': { body: { signupOpen: false } },
      'POST /api/auth/login': { status: 401, body: { error: { message: 'Email or password is incorrect' } } },
    });
    renderApp(<Auth />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Email or password is incorrect');
  });
});
