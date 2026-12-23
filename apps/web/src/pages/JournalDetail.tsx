// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dec } from '@fourpillars/ledger';
import { get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { ErrorBox, Money, Status } from '../components/ui';
import { date, dateTime, SOURCE_LABEL } from '../lib/format';
import { confirmThen } from './DocumentEditor';

export default function JournalDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useSession();
  const { data: je, error } = useQuery({ queryKey: ['journal', id], queryFn: () => get(`/api/journals/${id}`) });
  const [err, setErr] = useState<unknown>(null);
  if (error) return <ErrorBox error={error} />;
  if (!je) return <div className="empty">Loading…</div>;
  const docSource = ['INVOICE', 'BILL', 'CREDIT_NOTE', 'SUPPLIER_CREDIT'].includes(je.source_type);
  const reverse = () => confirmThen('Post a reversing entry? The original stays in the ledger, marked reversed.', async () => {
    try { const r = await post(`/api/journals/${je.id}/reverse`, {}); qc.invalidateQueries(); nav(`/journals/${r.id}`); } catch (e) { setErr(e); }
  });
  const totalDr = je.lines.reduce((s: any, l: any) => s.plus(l.base_debit), dec(0));
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="small muted"><Link to="/journals">Journals</Link> ›</div>
          <h1>Journal #{je.number} <Status s={je.status} /></h1>
        </div>
        {je.status === 'POSTED' && je.source_type === 'MANUAL' && !je.reverses_id && can('journals.post') && <button onClick={reverse}>Reverse</button>}
      </div>
      <ErrorBox error={err} />
      <div className="panel">
        <div className="form-grid">
          <div><div className="small muted">Date</div>{date(je.date)}</div>
          <div><div className="small muted">Source</div>{docSource ? <Link to={`/documents/${je.source_id}`}>{SOURCE_LABEL[je.source_type]}</Link> : SOURCE_LABEL[je.source_type] ?? je.source_type}</div>
          <div><div className="small muted">Posted</div>{dateTime(je.posted_at)} {je.posted_by_name && `by ${je.posted_by_name}`}</div>
          <div><div className="small muted">Memo</div>{je.memo}</div>
          {je.reverses_id && <div><div className="small muted">Reverses</div><Link to={`/journals/${je.reverses_id}`}>original entry</Link></div>}
          {je.reversed_by_id && <div><div className="small muted">Reversed by</div><Link to={`/journals/${je.reversed_by_id}`}>reversal entry</Link></div>}
        </div>
      </div>
      <div className="panel flush table-wrap">
        <table>
          <thead><tr><th>Account</th><th>Description</th><th className="hide-sm">Contact</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
          <tbody>
            {je.lines.map((l: any) => (
              <tr key={l.id}>
                <td><Link to={`/reports/general-ledger?accountId=${l.account_id}`}>{l.account_code} · {l.account_name}</Link></td>
                <td>{l.description}{l.currency.trim() !== 'USD' && Number(l.fx_rate) !== 1 && <span className="small muted"> · {Number(l.debit || l.credit) ? `${l.currency} ${Number(l.debit) ? l.debit : l.credit} @ ${Number(l.fx_rate)}` : ''}</span>}</td>
                <td className="hide-sm">{l.contact_name}</td>
                <td className="num">{Number(l.base_debit) ? <Money v={l.base_debit} /> : ''}</td>
                <td className="num">{Number(l.base_credit) ? <Money v={l.base_credit} /> : ''}</td>
              </tr>
            ))}
            <tr className="total"><td colSpan={3}>Total</td><td className="num"><Money v={totalDr.toFixed(2)} /></td><td className="num"><Money v={totalDr.toFixed(2)} /></td></tr>
          </tbody>
        </table>
      </div>
      <div className="small muted" style={{ wordBreak: 'break-all' }}>Hash {je.hash}<br />Previous {je.prev_hash ?? '(genesis)'}</div>
    </div>
  );
}
