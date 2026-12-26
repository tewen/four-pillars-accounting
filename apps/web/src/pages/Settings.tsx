// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, patch } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { AccountSelect, AmountInput, ErrorBox, Modal, Status, TaxSelect, useDimensions, useTaxRates } from '../components/ui';
import { date, dateTime, money } from '../lib/format';

const TABS = [['periods', 'Periods & locks'], ['entities', 'Entities'], ['members', 'Users'], ['dimensions', 'Dimensions'], ['tax', 'Tax rates'], ['items', 'Products & services'], ['audit', 'Audit log'], ['password', 'Password']];

export default function Settings() {
  const { tab = 'periods' } = useParams();
  const nav = useNavigate();
  const { me } = useSession();
  const tabs = TABS.filter(([k]) => k !== 'audit' || !me.entityLimited);
  return (
    <div>
      <div className="page-head"><h1>Settings</h1></div>
      <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => nav(`/settings/${k}`)}>{l}</button>)}</div>
      {tab === 'periods' && <Periods />}
      {tab === 'entities' && <Entities />}
      {tab === 'members' && <Members />}
      {tab === 'dimensions' && <Dimensions />}
      {tab === 'tax' && <TaxRates />}
      {tab === 'items' && <Items />}
      {tab === 'audit' && (me.entityLimited
        ? <p className="muted">The audit log covers the whole organization, so only members with access to every entity can see it.</p>
        : <Audit />)}
      {tab === 'password' && <Password />}
    </div>
  );
}

function useAct() {
  const qc = useQueryClient();
  const [err, setErr] = useState<unknown>(null);
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); qc.invalidateQueries(); return true; } catch (e) { setErr(e); return false; } };
  return { err, act };
}

function Password() {
  const { me } = useSession();
  const { err, act } = useAct();
  const empty = { current: '', next: '', repeat: '' };
  const [f, setF] = useState(empty);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => { setDone(false); setF({ ...f, [k]: e.target.value }); };
  const mismatch = f.repeat !== '' && f.next !== f.repeat;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDone(false); setBusy(true);
    if (await act(() => post('/api/auth/change-password', { currentPassword: f.current, newPassword: f.next }))) { setF(empty); setDone(true); }
    setBusy(false);
  };
  return (
    <form className="panel stack" style={{ maxWidth: 420 }} onSubmit={submit}>
      <h2>Change your password</h2>
      <p className="small muted" style={{ margin: 0 }}>This signs you out on every other device.</p>
      <input type="text" hidden readOnly value={me.user.email} autoComplete="username" />
      <label className="field"><span>Current password</span><input required type="password" value={f.current} onChange={set('current')} autoComplete="current-password" /></label>
      <label className="field"><span>New password (at least 8 characters)</span><input required type="password" minLength={8} value={f.next} onChange={set('next')} autoComplete="new-password" /></label>
      <label className="field"><span>Repeat new password</span><input required type="password" value={f.repeat} onChange={set('repeat')} autoComplete="new-password" /></label>
      {mismatch && <div className="small muted">The new passwords do not match.</div>}
      <ErrorBox error={err} />
      {done && <div role="status">Password changed.</div>}
      <div><button className="primary" disabled={busy || !f.next || f.next !== f.repeat}>Change password</button></div>
    </form>
  );
}

function Periods() {
  const base = useEntityApi();
  const { can, entity } = useSession();
  const { data } = useQuery({ queryKey: ['periods', base], queryFn: () => get<any[]>(`${base}/periods`) });
  const { err, act } = useAct();
  const [lockFor, setLockFor] = useState<{ p: any; status: string } | null>(null);
  const [reason, setReason] = useState('');
  const nextFy = data?.length ? Number(data[0].start_date.slice(0, 4)) + (entity.fiscal_year_start_month === 1 ? 1 : 0) : new Date().getFullYear();
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>Soft lock: only Owners and Controllers can post. Lock: nobody can post; corrections go to the next open period.</p>
      <ErrorBox error={err} />
      <div className="panel flush table-wrap">
        <table className="cards">
          <thead><tr><th>Period</th><th className="hide-sm">Dates</th><th>Status</th><th className="hide-sm">Locked by</th><th></th></tr></thead>
          <tbody>
            {(data ?? []).map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td><td className="hide-sm">{date(p.start_date)} – {date(p.end_date)}</td><td><Status s={p.status} /></td>
                <td className="hide-sm small muted">{p.locked_by_name ? `${p.locked_by_name}: ${p.lock_reason ?? ''}` : ''}</td>
                <td className="num">{can('periods.lock') && ['OPEN', 'SOFT_LOCKED', 'LOCKED'].filter((s) => s !== p.status).map((s) => (
                  <button key={s} className="link" onClick={() => (s === 'OPEN' ? act(() => patch(`/api/periods/${p.id}`, { status: s })) : (setReason(''), setLockFor({ p, status: s })))}>{s === 'OPEN' ? 'Reopen' : s === 'LOCKED' ? 'Lock' : 'Soft lock'}</button>
                ))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {can('periods.lock') && <div><button onClick={() => act(() => post(`${base}/periods/generate`, { fiscalYearStartYear: nextFy }))}>Add fiscal year starting {nextFy}</button></div>}
      {lockFor && (
        <Modal title={`${lockFor.status === 'LOCKED' ? 'Lock' : 'Soft lock'} ${lockFor.p.name}`} onClose={() => setLockFor(null)}>
          <div className="stack">
            <label className="field"><span>Reason (recorded in the audit log)</span><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Month-end close complete" /></label>
            <div className="row"><button className="primary" disabled={!reason.trim()} onClick={async () => { if (await act(() => patch(`/api/periods/${lockFor.p.id}`, { status: lockFor.status, reason }))) setLockFor(null); }}>Confirm</button><button onClick={() => setLockFor(null)}>Cancel</button></div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Entities() {
  const { me, can, refresh } = useSession();
  const { err, act } = useAct();
  const [f, setF] = useState({ name: '', functionalCurrency: 'USD', fiscalYearStartMonth: 1 });
  return (
    <div className="stack">
      <div className="panel flush"><table className="cards">
        <thead><tr><th>Entity</th><th>Legal name</th><th>Currency</th><th>Fiscal year starts</th></tr></thead>
        <tbody>{me.entities.map((e) => <tr key={e.id}><td>{e.name}</td><td>{e.legal_name}</td><td>{e.functional_currency}</td><td>Month {e.fiscal_year_start_month}</td></tr>)}</tbody>
      </table></div>
      {can('entities.manage') && (
        <div className="panel stack">
          <h2>Add an entity</h2>
          <div className="form-grid">
            <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label className="field"><span>Functional currency</span><input maxLength={3} value={f.functionalCurrency} onChange={(e) => setF({ ...f, functionalCurrency: e.target.value.toUpperCase() })} /></label>
            <label className="field"><span>Fiscal year start month</span><input type="number" min={1} max={12} value={f.fiscalYearStartMonth} onChange={(e) => setF({ ...f, fiscalYearStartMonth: Number(e.target.value) })} /></label>
          </div>
          <ErrorBox error={err} />
          <div><button className="primary" disabled={!f.name} onClick={async () => { if (await act(() => post('/api/entities', f))) { setF({ ...f, name: '' }); refresh(); } }}>Add entity</button></div>
          <div className="small muted">The chart of accounts is shared across entities. Add a bank account for the new entity on the Bank page after switching to it.</div>
        </div>
      )}
    </div>
  );
}

const ROLES = ['OWNER', 'CONTROLLER', 'ACCOUNTANT', 'AP_CLERK', 'APPROVER', 'EXECUTIVE', 'AUDITOR'];
function Members() {
  const { me, can } = useSession();
  const { data } = useQuery({ queryKey: ['members'], queryFn: () => get<any[]>('/api/members') });
  const { err, act } = useAct();
  const [f, setF] = useState({ email: '', name: '', role: 'ACCOUNTANT', password: '', scope: [] as string[] });
  return (
    <div className="stack">
      <ErrorBox error={err} />
      <div className="panel flush"><table className="cards">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Entities</th></tr></thead>
        <tbody>{(data ?? []).map((m) => (
          <tr key={m.id}><td>{m.name}</td><td>{m.email}</td>
            <td>{can('members.manage') && m.user_id !== me.user.id
              ? <select value={m.role} onChange={(e) => act(() => patch(`/api/members/${m.id}`, { role: e.target.value }))} style={{ maxWidth: 160 }}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
              : m.role}</td>
            <td>{m.entity_scope ? me.entities.filter((e) => m.entity_scope.includes(e.id)).map((e) => e.name).join(', ') : 'All'}</td></tr>
        ))}</tbody>
      </table></div>
      {can('members.manage') && (
        <div className="panel stack">
          <h2>Add a user</h2>
          {!me.canCreateUsers && <p className="small muted" style={{ margin: 0 }}>You can add people who already have an account. Only a super admin can create new accounts.</p>}
          <div className="form-grid">
            <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label className="field"><span>Email</span><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <label className="field"><span>Role</span><select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select></label>
            {me.canCreateUsers && <label className="field"><span>Temporary password (new users)</span><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>}
          </div>
          {me.entities.length > 1 && <div className="row"><span className="small muted">Limit to entities:</span>{me.entities.map((e) => <label key={e.id} className="check"><input type="checkbox" checked={f.scope.includes(e.id)} onChange={(ev) => setF({ ...f, scope: ev.target.checked ? [...f.scope, e.id] : f.scope.filter((x) => x !== e.id) })} />{e.name}</label>)}</div>}
          <div><button className="primary" disabled={!f.email || !f.name} onClick={async () => { if (await act(() => post('/api/members', { email: f.email, name: f.name, role: f.role, password: f.password || undefined, entityScope: f.scope.length ? f.scope : null }))) setF({ email: '', name: '', role: 'ACCOUNTANT', password: '', scope: [] }); }}>Add user</button></div>
        </div>
      )}
    </div>
  );
}

function Dimensions() {
  const { can } = useSession();
  const { data } = useDimensions();
  const { err, act } = useAct();
  const [name, setName] = useState('');
  const [vals, setVals] = useState<Record<string, { code: string; name: string }>>({});
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>Dimensions (department, location, product…) tag any line. Unlimited dimensions and values; mark one required for an account type to enforce it at posting.</p>
      <ErrorBox error={err} />
      {(data ?? []).map((d) => (
        <div key={d.id} className="panel stack">
          <div className="row between"><h3 style={{ margin: 0 }}>{d.name} {d.status === 'ARCHIVED' && <span className="badge gray">archived</span>}</h3>
            {can('accounts.manage') && <div className="row small">Required for:{['REVENUE', 'EXPENSE', 'ASSET', 'LIABILITY'].map((t) => (
              <label key={t} className="check"><input type="checkbox" checked={d.required_for_account_types.includes(t)} onChange={(e) => act(() => patch(`/api/dimensions/${d.id}`, { requiredForAccountTypes: e.target.checked ? [...d.required_for_account_types, t] : d.required_for_account_types.filter((x: string) => x !== t) }))} />{t.toLowerCase()}</label>
            ))}</div>}
          </div>
          <div className="row">{d.values.map((v: any) => <span key={v.id} className="badge gray">{v.code} · {v.name}</span>)}</div>
          {can('accounts.manage') && <div className="row">
            <input placeholder="Code" style={{ maxWidth: 120 }} value={vals[d.id]?.code ?? ''} onChange={(e) => setVals({ ...vals, [d.id]: { ...(vals[d.id] ?? { name: '' }), code: e.target.value } })} />
            <input placeholder="Name" style={{ maxWidth: 220 }} value={vals[d.id]?.name ?? ''} onChange={(e) => setVals({ ...vals, [d.id]: { ...(vals[d.id] ?? { code: '' }), name: e.target.value } })} />
            <button onClick={async () => { if (await act(() => post(`/api/dimensions/${d.id}/values`, vals[d.id]))) setVals({ ...vals, [d.id]: { code: '', name: '' } }); }}>Add value</button>
          </div>}
        </div>
      ))}
      {can('accounts.manage') && <div className="row"><input placeholder="New dimension, e.g. Department" style={{ maxWidth: 300 }} value={name} onChange={(e) => setName(e.target.value)} /><button className="primary" disabled={!name} onClick={async () => { if (await act(() => post('/api/dimensions', { name }))) setName(''); }}>Add dimension</button></div>}
    </div>
  );
}

function TaxRates() {
  const { can } = useSession();
  const { data } = useTaxRates();
  const { err, act } = useAct();
  const [f, setF] = useState({ name: '', rate: '', liabilityAccountId: '' });
  return (
    <div className="stack">
      <ErrorBox error={err} />
      <div className="panel flush"><table className="cards">
        <thead><tr><th>Name</th><th>Components</th><th>Status</th></tr></thead>
        <tbody>{(data ?? []).map((t) => <tr key={t.id}><td>{t.name}</td><td>{t.components.map((c: any) => `${c.name} ${shiftDecimal(c.rate, 2).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')}%${c.isCompound ? ' (compound)' : ''}`).join(' + ') || '—'}</td><td><Status s={t.status === 'ACTIVE' ? 'OPEN' : 'VOIDED'} /></td></tr>)}</tbody>
      </table></div>
      {can('settings.manage') && (
        <div className="panel stack">
          <h2>Add a tax rate</h2>
          <div className="form-grid">
            <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="CA Sales Tax 7.25%" /></label>
            <label className="field"><span>Rate (%)</span><AmountInput value={f.rate} onChange={(v) => setF({ ...f, rate: v })} /></label>
            <label className="field"><span>Liability account</span><AccountSelect types={['LIABILITY']} value={f.liabilityAccountId} onChange={(v) => setF({ ...f, liabilityAccountId: v })} /></label>
          </div>
          <div><button className="primary" disabled={!f.name || !f.rate || !f.liabilityAccountId} onClick={async () => {
            // percent -> fraction using string math (no floating point)
            const fraction = shiftDecimal(f.rate, -2);
            if (await act(() => post('/api/tax-rates', { name: f.name, type: 'OUTPUT', liabilityAccountId: f.liabilityAccountId, components: [{ name: f.name, rate: fraction, isCompound: false }] }))) setF({ name: '', rate: '', liabilityAccountId: '' });
          }}>Add tax rate</button></div>
        </div>
      )}
    </div>
  );
}
/** "8.875", -2 -> "0.08875" without floating point */
function shiftDecimal(v: string, places: number) {
  const [i, f = ''] = v.trim().split('.');
  const digits = i + f;
  const point = i.length + places;
  const padded = point <= 0 ? '0'.repeat(1 - point) + digits : digits;
  const p = Math.max(point, 1);
  const out = `${padded.slice(0, p)}.${padded.slice(p)}`.replace(/^0+(?=\d)/, '');
  return out.endsWith('.') ? out.slice(0, -1) : out;
}

function Items() {
  const { can } = useSession();
  const { data } = useQuery({ queryKey: ['items'], queryFn: () => get<any[]>('/api/items') });
  const [editing, setEditing] = useState(false);
  const { err, act } = useAct();
  const [f, setF] = useState({ code: '', name: '', description: '', salesPrice: '', salesAccountId: '', purchasePrice: '', purchaseAccountId: '', taxRateId: '' });
  return (
    <div className="stack">
      <div className="panel flush"><table className="cards">
        <thead><tr><th>Code</th><th>Name</th><th className="num">Sale price</th><th className="num">Purchase price</th></tr></thead>
        <tbody>{(data ?? []).map((i) => <tr key={i.id}><td>{i.code}</td><td>{i.name}</td><td className="num">{money(i.sales_price)}</td><td className="num">{money(i.purchase_price)}</td></tr>)}</tbody>
      </table></div>
      {can('contacts.edit') && <div><button className="primary" onClick={() => setEditing(true)}>+ Add item</button></div>}
      {editing && (
        <Modal title="Add product or service" onClose={() => setEditing(false)}>
          <div className="stack">
            <div className="form-grid">
              <label className="field"><span>Code</span><input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
              <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
              <label className="field"><span>Sale price</span><AmountInput value={f.salesPrice} onChange={(v) => setF({ ...f, salesPrice: v })} /></label>
              <label className="field"><span>Sales account</span><AccountSelect types={['REVENUE']} value={f.salesAccountId} onChange={(v) => setF({ ...f, salesAccountId: v })} /></label>
              <label className="field"><span>Purchase price</span><AmountInput value={f.purchasePrice} onChange={(v) => setF({ ...f, purchasePrice: v })} /></label>
              <label className="field"><span>Purchase account</span><AccountSelect types={['EXPENSE', 'ASSET']} value={f.purchaseAccountId} onChange={(v) => setF({ ...f, purchaseAccountId: v })} /></label>
              <label className="field"><span>Tax</span><TaxSelect value={f.taxRateId} onChange={(v) => setF({ ...f, taxRateId: v })} /></label>
            </div>
            <label className="field"><span>Description (fills invoice lines)</span><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
            <ErrorBox error={err} />
            <div className="row"><button className="primary" onClick={async () => {
              const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v || null]));
              if (await act(() => post('/api/items', body))) { setEditing(false); setF({ code: '', name: '', description: '', salesPrice: '', salesAccountId: '', purchasePrice: '', purchaseAccountId: '', taxRateId: '' }); }
            }}>Save</button><button onClick={() => setEditing(false)}>Cancel</button></div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Audit() {
  const { data } = useQuery({ queryKey: ['audit'], queryFn: () => get<any[]>('/api/audit') });
  const verify = useQuery({ queryKey: ['audit-verify'], queryFn: () => get('/api/audit/verify') });
  return (
    <div className="stack">
      {verify.data && <div className={`alert ${verify.data.ok ? 'ok' : ''}`}>{verify.data.ok ? `Audit log hash chain verified: ${verify.data.checked} entries, no tampering detected.` : `Audit log chain is broken at entry ${verify.data.brokenAt?.seq}.`}</div>}
      <div className="panel flush table-wrap"><table className="cards">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th className="hide-sm">Object</th></tr></thead>
        <tbody>{(data ?? []).map((a) => <tr key={a.id}><td className="small">{dateTime(a.at)}</td><td>{a.actor_name ?? a.actor_type}</td><td>{a.action}</td><td className="hide-sm small muted">{a.object_type} {a.object_id?.slice(0, 8)}</td></tr>)}</tbody>
      </table></div>
    </div>
  );
}
