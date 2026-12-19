// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { dec } from '@fourpillars/ledger';
import { get, qs } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { Money, Status, ErrorBox, Empty } from '../components/ui';
import { date, money, DOC_LABEL } from '../lib/format';

const TABS = [
  { key: '', label: 'All' }, { key: 'DRAFT', label: 'Draft' }, { key: 'AWAITING_APPROVAL', label: 'Awaiting approval' },
  { key: 'OPEN', label: 'Awaiting payment' }, { key: 'OVERDUE', label: 'Overdue' }, { key: 'PAID', label: 'Paid' }, { key: 'VOIDED', label: 'Voided' },
];

export default function Documents({ kind }: { kind: 'sales' | 'purchases' }) {
  const base = useEntityApi();
  const { can } = useSession();
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const types = kind === 'sales' ? 'INVOICE,CREDIT_NOTE' : 'BILL,SUPPLIER_CREDIT';
  const { data, error } = useQuery({ queryKey: ['documents', base, types, status, q], queryFn: () => get(`${base}/documents${qs({ type: types, status, q })}`) });
  const tabStat = (key: string) => {
    if (!data) return null;
    if (key === 'OVERDUE') return data.overdue;
    if (key === 'OPEN') {
      const rows = data.tabs.filter((t: any) => t.status === 'AWAITING_PAYMENT' || t.status === 'PARTIALLY_PAID');
      return { count: rows.reduce((s: number, r: any) => s + Number(r.count), 0), total: rows.reduce((s: any, r: any) => s.plus(r.total), dec(0)).toFixed(2) };
    }
    if (!key) return { count: data.tabs.reduce((s: number, r: any) => s + Number(r.count), 0) };
    return data.tabs.find((t: any) => t.status === key) ?? { count: 0 };
  };
  const exportCsv = () => {
    const rows = [['Type', 'Number', 'Contact', 'Date', 'Due', 'Status', 'Total', 'Due amount'], ...data.items.map((d: any) => [d.type, d.number ?? d.reference ?? '', d.contact_name, d.date, d.due_date ?? '', d.status, d.total, d.amount_due])];
    const blob = new Blob([rows.map((r) => r.map((c: string) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${kind}.csv`; a.click();
  };
  const editPerm = kind === 'sales' ? 'sales.edit' : 'purchases.edit';
  return (
    <div>
      <div className="page-head">
        <h1>{kind === 'sales' ? 'Sales' : 'Purchases'}</h1>
        <div className="row">
          {can(editPerm) && <>
            <Link className="btn primary" to={`/documents/new/${kind === 'sales' ? 'INVOICE' : 'BILL'}`}>+ New {kind === 'sales' ? 'invoice' : 'bill'}</Link>
            <Link className="btn" to={`/documents/new/${kind === 'sales' ? 'CREDIT_NOTE' : 'SUPPLIER_CREDIT'}`}>+ Credit note</Link>
          </>}
        </div>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => {
          const st = tabStat(t.key);
          return (
            <button key={t.key} role="tab" aria-selected={status === t.key} className={status === t.key ? 'active' : ''} onClick={() => setStatus(t.key)}>
              <span>{t.label}{st ? ` (${st.count})` : ''}</span>
              {st && 'total' in st && st.total !== undefined && Number(st.total) !== 0 && <span className="count">{money(st.total)}</span>}
            </button>
          );
        })}
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <input placeholder="Search number, reference or contact" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
        <div className="grow" />
        {data?.items.length > 0 && <button onClick={exportCsv}>Export CSV</button>}
      </div>
      <ErrorBox error={error} />
      <div className="panel flush table-wrap">
        {data && data.items.length === 0 ? <Empty>Nothing here yet.</Empty> : (
          <table className="cards">
            <thead><tr><th>Number</th><th>Contact</th><th className="hide-sm">Date</th><th className="hide-sm">Due</th><th>Status</th><th className="num">Total</th><th className="num">Due</th></tr></thead>
            <tbody>
              {(data?.items ?? []).map((d: any) => (
                <tr key={d.id} className="clickable" onClick={() => nav(`/documents/${d.id}`)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && nav(`/documents/${d.id}`)}>
                  <td><strong>{d.number ?? d.reference ?? '—'}</strong>{d.type !== 'INVOICE' && d.type !== 'BILL' && <span className="small muted"> · {DOC_LABEL[d.type]}</span>}</td>
                  <td>{d.contact_name}</td>
                  <td className="hide-sm">{date(d.date)}</td>
                  <td className="hide-sm">{date(d.due_date)}</td>
                  <td><Status s={d.status} overdue={d.overdue} /></td>
                  <td className="num"><Money v={d.total} ccy={d.currency} /></td>
                  <td className="num hide-sm"><Money v={d.amount_due} ccy={d.currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
