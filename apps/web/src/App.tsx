// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { NavLink, Route, Routes, useNavigate, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { SessionProvider, useMe, useSession } from './lib/session';
import { get, post, qs, ApiError, getShownOrg, setShownOrg } from './lib/api';
import OrgSwitcher from './components/OrgSwitcher';
import Auth from './pages/Auth';
import Dashboard from './pages/Dashboard';
import Documents from './pages/Documents';
import DocumentEditor from './pages/DocumentEditor';
import Contacts from './pages/Contacts';
import Bank from './pages/Bank';
import Reconcile from './pages/Reconcile';
import Journals from './pages/Journals';
import JournalDetail from './pages/JournalDetail';
import Accounts from './pages/Accounts';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import Payments from './pages/Payments';

export default function App() {
  const me = useMe();
  if (me.isLoading) return <div className="empty">Loading…</div>;
  if (me.error && (me.error as ApiError).status === 401) return <Auth />;
  if (me.error) return <div className="main"><div className="alert">{(me.error as Error).message}</div></div>;
  if (!me.data?.org) return <Auth />;
  // Another tab switched organizations: everything cached here belongs to the previous one.
  if (getShownOrg() && getShownOrg() !== me.data.org.id) {
    return (
      <div className="main stack">
        <div className="alert warn">You switched to {me.data.org.name} in another tab.</div>
        <div><button className="primary" onClick={() => window.location.assign('/')}>Continue in {me.data.org.name}</button></div>
      </div>
    );
  }
  setShownOrg(me.data.org.id); // before children render, so their first requests carry it
  return (
    <SessionProvider me={me.data}>
      <Shell />
    </SessionProvider>
  );
}

function Shell() {
  const { me, entityId, setEntityId } = useSession();
  // Full page load, so nothing cached outlives the session.
  const logout = async () => { await post('/api/auth/logout'); window.location.assign('/'); };
  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/" className="brand">Four Pillars</NavLink>
        <OrgSwitcher />
        {me.entities.length > 0 && (
          <select aria-label="Entity" value={entityId} onChange={(e) => setEntityId(e.target.value)} style={{ maxWidth: 220 }}>
            {me.entities.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.functional_currency})</option>)}
          </select>
        )}
        <div className="grow" />
        <GlobalSearch />
        <span className="small" title={me.user.email}>{me.user.name} · {me.role?.toLowerCase()}</span>
        <button className="link" style={{ color: 'inherit' }} onClick={logout}>Sign out</button>
      </header>
      <nav className="nav">
        <NavLink to="/" end>Dashboard</NavLink>
        <NavLink to="/sales">Sales</NavLink>
        <NavLink to="/purchases">Purchases</NavLink>
        <NavLink to="/bank">Bank</NavLink>
        <NavLink to="/payments">Payments</NavLink>
        <NavLink to="/contacts">Contacts</NavLink>
        <NavLink to="/journals">Journals</NavLink>
        <NavLink to="/accounts">Chart of accounts</NavLink>
        <NavLink to="/reports">Reports</NavLink>
        <NavLink to="/settings">Settings</NavLink>
      </nav>
      <main className="main">
        {!entityId ? <div className="alert warn">You do not have access to any entity in this organization.</div> : (
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/sales" element={<Documents kind="sales" />} />
            <Route path="/purchases" element={<Documents kind="purchases" />} />
            <Route path="/documents/new/:type" element={<DocumentEditor />} />
            <Route path="/documents/:id" element={<DocumentEditor />} />
            <Route path="/contacts" element={<Contacts />} />
            <Route path="/contacts/:id" element={<Contacts />} />
            <Route path="/bank" element={<Bank />} />
            <Route path="/bank/:id" element={<Reconcile />} />
            <Route path="/payments" element={<Payments />} />
            <Route path="/journals" element={<Journals />} />
            <Route path="/journals/:id" element={<JournalDetail />} />
            <Route path="/accounts" element={<Accounts />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/reports/:report" element={<Reports />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/settings/:tab" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        )}
      </main>
    </div>
  );
}

/** UX 3: "/" focuses global search from anywhere. */
function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const { data } = useQuery({ queryKey: ['search', q], queryFn: () => get<any[]>(`/api/search${qs({ q })}`), enabled: q.trim().length > 1 });
  const go = (r: any) => {
    setOpen(false); setQ('');
    if (r.kind === 'contact') nav(`/contacts/${r.id}`);
    else if (r.kind === 'document') nav(`/documents/${r.id}`);
    else nav(`/reports/general-ledger?accountId=${r.id}`);
  };
  return (
    <div style={{ position: 'relative' }}>
      <input ref={ref} className="search" placeholder="Search  ( / )" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)} onFocus={() => setOpen(true)} aria-label="Search" />
      {open && q.trim().length > 1 && data && (
        <div className="panel flush" style={{ position: 'absolute', right: 0, top: 40, width: 360, maxHeight: 400, overflowY: 'auto', zIndex: 30, color: 'var(--ink)' }}>
          {data.length === 0 && <div className="empty">No matches</div>}
          {data.map((r) => (
            <button key={r.kind + r.id} className="link" style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', color: 'var(--ink)' }} onMouseDown={() => go(r)}>
              <div>{r.title}</div><div className="small muted">{r.kind} · {r.subtitle}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
