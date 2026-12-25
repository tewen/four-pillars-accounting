// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { MONTHS } from '../lib/format';
import { ErrorBox } from '../components/ui';

export default function Auth() {
  const { data: cfg } = useQuery({ queryKey: ['auth-config'], queryFn: () => get<{ signupOpen: boolean }>('/api/auth/config') });
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [f, setF] = useState({ email: '', password: '', name: '', orgName: '', functionalCurrency: 'USD', fiscalYearStartMonth: 1 });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (mode === 'login') await post('/api/auth/login', { email: f.email, password: f.password });
      else await post('/api/auth/signup', f);
      // Full page load: after a session expires, a different user or organization may be signing in.
      window.location.reload();
    } catch (e) { setErr(e); setBusy(false); }
  };
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: k === 'fiscalYearStartMonth' ? Number(e.target.value) : e.target.value });
  return (
    <div className="auth">
      <h1 style={{ marginBottom: 4 }}>Four Pillars</h1>
      <p className="muted" style={{ marginTop: 0 }}>Open source double-entry accounting · <a href="https://fourpillarsaccounting.com" target="_blank" rel="noreferrer">fourpillarsaccounting.com</a></p>
      <form className="panel stack" onSubmit={submit}>
        <h2>{mode === 'login' ? 'Sign in' : 'Create your organization'}</h2>
        {mode === 'signup' && <label className="field"><span>Your name</span><input required value={f.name} onChange={set('name')} autoComplete="name" /></label>}
        <label className="field"><span>Email</span><input required type="email" value={f.email} onChange={set('email')} autoComplete="email" /></label>
        <label className="field"><span>Password</span><input required type="password" minLength={mode === 'signup' ? 8 : undefined} value={f.password} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
        {mode === 'signup' && <>
          <label className="field"><span>Organization name</span><input required value={f.orgName} onChange={set('orgName')} /></label>
          <div className="grid-2">
            <label className="field"><span>Currency</span><input value={f.functionalCurrency} maxLength={3} onChange={set('functionalCurrency')} /></label>
            <label className="field"><span>Fiscal year starts</span>
              <select value={f.fiscalYearStartMonth} onChange={set('fiscalYearStartMonth')}>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
            </label>
          </div>
        </>}
        <ErrorBox error={err} />
        <button className="primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Create organization'}</button>
        {cfg?.signupOpen && <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setErr(null); }}>
          {mode === 'login' ? 'New here? Create an organization' : 'Have an account? Sign in'}
        </button>}
      </form>
    </div>
  );
}
