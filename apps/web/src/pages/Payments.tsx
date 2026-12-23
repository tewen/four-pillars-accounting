// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, qs } from '../lib/api';
import { useEntityApi } from '../lib/session';
import { ErrorBox, Money, Status, Empty } from '../components/ui';
import { date } from '../lib/format';

export default function Payments() {
  const base = useEntityApi();
  const [type, setType] = useState('');
  const { data, error } = useQuery({ queryKey: ['payments', base, type], queryFn: () => get<any[]>(`${base}/payments${qs({ type })}`) });
  return (
    <div>
      <div className="page-head"><h1>Payments</h1></div>
      <div className="tabs">
        {[['', 'All'], ['RECEIVE', 'Received'], ['SPEND', 'Paid out']].map(([k, l]) => <button key={k} className={type === k ? 'active' : ''} onClick={() => setType(k)}>{l}</button>)}
      </div>
      <ErrorBox error={error} />
      <div className="panel flush table-wrap">
        {data?.length === 0 ? <Empty>No payments yet. Record one from an invoice or bill, or by matching a bank line.</Empty> : (
          <table className="cards">
            <thead><tr><th>Date</th><th>Contact</th><th className="hide-sm">Applied to</th><th className="hide-sm">Account</th><th>Status</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {(data ?? []).map((p) => (
                <tr key={p.id}>
                  <td>{date(p.date)}</td><td>{p.contact_name}</td>
                  <td className="hide-sm">{p.allocations.map((a: any) => <Link key={a.documentId} to={`/documents/${a.documentId}`} style={{ marginRight: 6 }}>{a.number}</Link>)}{Number(p.overpayment) > 0 && <span className="small muted">+ overpayment</span>}</td>
                  <td className="hide-sm">{p.bank_account_name}</td>
                  <td><Status s={p.status === 'VOIDED' ? 'VOIDED' : p.reconciled ? 'RECONCILED' : 'POSTED'} /></td>
                  <td className="num"><Link to={`/journals/${p.journal_entry_id}`}><Money v={p.type === 'SPEND' ? `-${p.amount}` : p.amount} ccy={p.currency} /></Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
