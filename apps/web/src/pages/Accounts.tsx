// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { naturalBalance } from '@fourpillars/ledger';
import { get, post, patch, del } from '../lib/api';
import { useSession } from '../lib/session';
import { ErrorBox, Modal, Money, TaxSelect } from '../components/ui';

const TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];
const label = (t: string) => t[0] + t.slice(1).toLowerCase();

export default function Accounts() {
  const { entityId, can } = useSession();
  const qc = useQueryClient();
  const [tab, setTab] = useState('');
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const { data, error } = useQuery({ queryKey: ['accounts-list', entityId, archived], queryFn: () => get<any[]>(`/api/accounts?entityId=${entityId}&includeArchived=${archived}`) });
  const rows = (data ?? []).filter((a) => !tab || a.type === tab);
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); qc.invalidateQueries(); } catch (e) { setErr(e); } };
  return (
    <div>
      <div className="page-head">
        <h1>Chart of accounts</h1>
        <div className="row">
          <label className="check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived</label>
          {can('accounts.manage') && <button className="primary" onClick={() => setEditing({ type: tab || 'EXPENSE' })}>+ Add account</button>}
        </div>
      </div>
      <div className="tabs">
        <button className={!tab ? 'active' : ''} onClick={() => setTab('')}>All</button>
        {TYPES.map((t) => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{label(t)}{t === 'REVENUE' ? '' : t === 'EXPENSE' ? 's' : t === 'EQUITY' ? '' : 's'}</button>)}
      </div>
      <ErrorBox error={error || err} />
      <div className="panel flush table-wrap">
        <table className="cards">
          <thead><tr><th>Code</th><th>Name</th><th className="hide-sm">Type</th><th className="num">Balance</th><th></th></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} style={{ opacity: a.status === 'ARCHIVED' ? 0.55 : 1 }}>
                <td>{a.code}</td>
                <td><Link to={`/reports/general-ledger?accountId=${a.id}`}>{a.name}</Link> {a.is_system && <span className="badge gray" title="System account: cannot be deleted or archived">system</span>} {a.status === 'ARCHIVED' && <span className="badge gray">archived</span>}</td>
                <td className="hide-sm">{label(a.type)}{a.subtype ? ` · ${a.subtype.toLowerCase().replace(/_/g, ' ')}` : ''}</td>
                <td className="num"><Money v={a.balance === null ? '' : naturalBalance(a.type, a.balance).toFixed(2)} /></td>
                <td className="num">
                  {can('accounts.manage') && !a.is_system && <>
                    <button className="link" onClick={() => setEditing(a)}>Edit</button>
                    {a.status === 'ACTIVE'
                      ? (a.has_postings ? <button className="link" onClick={() => act(() => patch(`/api/accounts/${a.id}`, { status: 'ARCHIVED' }))}>Archive</button>
                        : <button className="link" onClick={() => act(() => del(`/api/accounts/${a.id}`))}>Delete</button>)
                      : <button className="link" onClick={() => act(() => patch(`/api/accounts/${a.id}`, { status: 'ACTIVE' }))}>Restore</button>}
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <AccountForm account={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AccountForm({ account, onClose }: { account: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ code: account.code ?? '', name: account.name ?? '', type: account.type ?? 'EXPENSE', description: account.description ?? '', defaultTaxRateId: account.default_tax_rate_id ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    setErr(null);
    const body = { ...f, description: f.description || null, defaultTaxRateId: f.defaultTaxRateId || null };
    try { account.id ? await patch(`/api/accounts/${account.id}`, body) : await post('/api/accounts', body); qc.invalidateQueries(); onClose(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={account.id ? 'Edit account' : 'Add account'} onClose={onClose}>
      <div className="stack">
        <div className="form-grid">
          <label className="field"><span>Code</span><input autoFocus value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
          <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>Type</span><select value={f.type} disabled={account.has_postings} onChange={(e) => setF({ ...f, type: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></label>
          <label className="field"><span>Default tax</span><TaxSelect value={f.defaultTaxRateId} onChange={(v) => setF({ ...f, defaultTaxRateId: v })} /></label>
        </div>
        {account.has_postings && <div className="small muted">Type is locked because this account has postings.</div>}
        <label className="field"><span>Description</span><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <ErrorBox error={err} />
        <div className="row"><button className="primary" onClick={save}>Save</button><button onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}
