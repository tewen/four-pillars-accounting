// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { Money, ErrorBox } from '../components/ui';
import { money, date } from '../lib/format';
import { dec } from '@fourpillars/ledger';

export default function Dashboard() {
  const base = useEntityApi();
  const { entity } = useSession();
  const { data, error } = useQuery({ queryKey: ['dashboard', base], queryFn: () => get(`${base}/dashboard`) });
  if (error) return <ErrorBox error={error} />;
  if (!data) return <div className="empty">Loading…</div>;
  const maxFlow = Math.max(1, ...data.cashflow.flatMap((c: any) => [Number(c.cashIn), Number(c.cashOut)]));
  return (
    <div className="stack">
      <div className="page-head"><h1>{entity.name}</h1><span className="muted">Fiscal year to date since {date(data.yearToDate.from)}</span></div>
      <div className="grid">
        {data.banks.map((b: any) => (
          <Link key={b.id} to={`/bank/${b.id}`} className="panel tile" style={{ color: 'inherit', textDecoration: 'none' }}>
            <span className="muted">{b.name}</span>
            <span className="big">{money(b.ledger_balance, b.currency)}</span>
            <span className="small muted">Statement balance {money(b.statement_balance, b.currency)}</span>
            {Number(b.to_reconcile) > 0
              ? <span className="badge warn" style={{ alignSelf: 'flex-start' }}>{b.to_reconcile} item{b.to_reconcile === 1 ? '' : 's'} to reconcile</span>
              : <span className="badge ok" style={{ alignSelf: 'flex-start' }}>All reconciled</span>}
          </Link>
        ))}
        <Link to="/sales" className="panel tile" style={{ color: 'inherit', textDecoration: 'none' }}>
          <span className="muted">Invoices owed to you</span>
          <span className="big">{money(data.invoices.open_total)}</span>
          <span className="small muted">{data.invoices.open_count} open · {data.invoices.draft_count} draft</span>
          {Number(data.invoices.overdue_count) > 0 && <span className="badge overdue" style={{ alignSelf: 'flex-start' }}>{money(data.invoices.overdue_total)} overdue</span>}
        </Link>
        <Link to="/purchases" className="panel tile" style={{ color: 'inherit', textDecoration: 'none' }}>
          <span className="muted">Bills to pay</span>
          <span className="big">{money(data.bills.open_total)}</span>
          <span className="small muted">{data.bills.open_count} open · {data.bills.awaiting_approval_count} awaiting approval</span>
          {Number(data.bills.overdue_count) > 0 && <span className="badge overdue" style={{ alignSelf: 'flex-start' }}>{money(data.bills.overdue_total)} overdue</span>}
        </Link>
        <Link to="/reports/profit-and-loss" className="panel tile" style={{ color: 'inherit', textDecoration: 'none' }}>
          <span className="muted">Net income (year to date)</span>
          <span className="big">{money(data.yearToDate.netIncome)}</span>
          <span className="small muted">Revenue {money(data.yearToDate.revenue)} · Expenses {money(data.yearToDate.expenses)}</span>
        </Link>
      </div>
      <div className="panel">
        <h2>Cash in and out</h2>
        {data.cashflow.length === 0 ? <div className="muted">No bank activity yet. Import a statement from the Bank tab.</div> : (
          <table aria-label="Cash in and out by month">
            <thead><tr><th>Month</th><th className="num">Money in</th><th className="num">Money out</th><th className="num">Net</th><th className="hide-sm" style={{ width: '40%' }}></th></tr></thead>
            <tbody>
              {data.cashflow.map((c: any) => (
                <tr key={c.month}>
                  <td>{c.month}</td><td className="num"><Money v={c.cashIn} /></td><td className="num"><Money v={c.cashOut} /></td>
                  <td className="num"><Money v={dec(c.cashIn).minus(c.cashOut).toFixed(2)} /></td>
                  <td className="hide-sm">
                    <div style={{ background: 'var(--ok)', height: 6, width: `${(Number(c.cashIn) / maxFlow) * 100}%`, borderRadius: 3, marginBottom: 2 }} />
                    <div style={{ background: '#9aa7a1', height: 6, width: `${(Number(c.cashOut) / maxFlow) * 100}%`, borderRadius: 3 }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
