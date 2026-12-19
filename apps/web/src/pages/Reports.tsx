// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, qs } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { AccountSelect, DateInput, ErrorBox, Money, useDimensions } from '../components/ui';
import { date, todayISO, SOURCE_LABEL } from '../lib/format';

const REPORTS = [
  { key: 'profit-and-loss', name: 'Profit and loss', desc: 'Revenue and expenses for a period, accrual or cash basis, by dimension' },
  { key: 'balance-sheet', name: 'Balance sheet', desc: 'Assets, liabilities and equity at a date' },
  { key: 'trial-balance', name: 'Trial balance', desc: 'Debit and credit balance of every account' },
  { key: 'general-ledger', name: 'General ledger', desc: 'Every posting by account with running balance' },
  { key: 'aged-receivables', name: 'Aged receivables', desc: 'Who owes you, by how overdue' },
  { key: 'aged-payables', name: 'Aged payables', desc: 'Who you owe, by how overdue' },
];

export default function Reports() {
  const { report } = useParams();
  if (!report) return (
    <div>
      <div className="page-head"><h1>Reports</h1></div>
      <div className="grid">{REPORTS.map((r) => <Link key={r.key} to={`/reports/${r.key}`} className="panel tile" style={{ color: 'inherit', textDecoration: 'none' }}><strong>{r.name}</strong><span className="small muted">{r.desc}</span></Link>)}</div>
    </div>
  );
  const meta = REPORTS.find((r) => r.key === report);
  return (
    <div className="stack">
      <div className="page-head"><div><div className="small muted"><Link to="/reports">Reports</Link> ›</div><h1>{meta?.name}</h1></div><button onClick={() => window.print()}>Print</button></div>
      {report === 'profit-and-loss' && <ProfitAndLoss />}
      {report === 'balance-sheet' && <AsOfReport kind="balance-sheet" />}
      {report === 'trial-balance' && <AsOfReport kind="trial-balance" />}
      {report === 'general-ledger' && <GeneralLedger />}
      {(report === 'aged-receivables' || report === 'aged-payables') && <AsOfReport kind={report} />}
    </div>
  );
}

const yearStart = (fysm: number) => {
  const t = todayISO();
  const [y, m] = t.split('-').map(Number);
  return `${m >= fysm ? y : y - 1}-${String(fysm).padStart(2, '0')}-01`;
};

function ProfitAndLoss() {
  const base = useEntityApi();
  const { entity } = useSession();
  const { data: dims } = useDimensions();
  const [p, setP] = useState({ from: yearStart(entity.fiscal_year_start_month), to: todayISO(), basis: 'ACCRUAL', groupBy: '' });
  const { data, error } = useQuery({ queryKey: ['pl', base, p], queryFn: () => get(`${base}/reports/profit-and-loss${qs(p)}`) });
  const cols = data?.columns ?? [];
  const multi = cols.length > 1;
  return (
    <>
      <div className="panel row">
        <label className="field"><span>From</span><DateInput value={p.from} onChange={(v) => setP({ ...p, from: v })} /></label>
        <label className="field"><span>To</span><DateInput value={p.to} onChange={(v) => setP({ ...p, to: v })} /></label>
        <label className="field"><span>Basis</span><select value={p.basis} onChange={(e) => setP({ ...p, basis: e.target.value })}><option value="ACCRUAL">Accrual</option><option value="CASH">Cash</option></select></label>
        <label className="field"><span>Columns by</span><select value={p.groupBy} onChange={(e) => setP({ ...p, groupBy: e.target.value })}><option value="">Total only</option>{(dims ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      </div>
      <ErrorBox error={error} />
      {data && (
        <div className="panel flush table-wrap">
          <table>
            <thead><tr><th>Account</th>{multi && cols.map((c: any) => <th key={c.id ?? 'none'} className="num">{c.name}</th>)}<th className="num">Total</th></tr></thead>
            <tbody>
              <Section title="Revenue" sec={data.revenue} multi={multi} from={p.from} to={p.to} />
              <Section title="Expenses" sec={data.expenses} multi={multi} from={p.from} to={p.to} />
              <tr className="total"><td>Net income</td>{multi && data.netIncome.map((v: string, i: number) => <td key={i} className="num"><Money v={v} /></td>)}<td className="num"><Money v={data.netIncomeTotal} /></td></tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
function Section({ title, sec, multi, from, to }: { title: string; sec: any; multi: boolean; from: string; to: string }) {
  return (
    <>
      <tr className="section"><td colSpan={99}>{title}</td></tr>
      {sec.rows.map((r: any) => (
        <tr key={r.accountId}><td className="indent"><Link to={`/reports/general-ledger?accountId=${r.accountId}&from=${from}&to=${to}`}>{r.code} · {r.name}</Link></td>
          {multi && r.values.map((v: string, i: number) => <td key={i} className="num"><Money v={v} /></td>)}<td className="num"><Money v={r.total} /></td></tr>
      ))}
      <tr className="total"><td>Total {title.toLowerCase()}</td>{multi && sec.totals.map((v: string, i: number) => <td key={i} className="num"><Money v={v} /></td>)}<td className="num"><Money v={sec.total} /></td></tr>
    </>
  );
}

function AsOfReport({ kind }: { kind: string }) {
  const base = useEntityApi();
  const [asOf, setAsOf] = useState(todayISO());
  const { data, error } = useQuery({ queryKey: [kind, base, asOf], queryFn: () => get(`${base}/reports/${kind}?asOf=${asOf}`) });
  return (
    <>
      <div className="panel row"><label className="field"><span>As of</span><DateInput value={asOf} onChange={setAsOf} /></label>
        {data && 'balanced' in data && <span className={`badge ${data.balanced ? 'ok' : 'danger'}`}>{data.balanced ? 'Balanced' : 'Out of balance'}</span>}</div>
      <ErrorBox error={error} />
      {data && kind === 'trial-balance' && (
        <div className="panel flush table-wrap"><table>
          <thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
          <tbody>
            {data.lines.map((l: any) => <tr key={l.accountId}><td><Link to={`/reports/general-ledger?accountId=${l.accountId}&to=${asOf}`}>{l.code} · {l.name}</Link></td><td className="num">{l.debit !== '0.00' && <Money v={l.debit} />}</td><td className="num">{l.credit !== '0.00' && <Money v={l.credit} />}</td></tr>)}
            <tr className="total"><td>Total</td><td className="num"><Money v={data.totalDebit} /></td><td className="num"><Money v={data.totalCredit} /></td></tr>
          </tbody>
        </table></div>
      )}
      {data && kind === 'balance-sheet' && (
        <div className="panel flush table-wrap"><table>
          <tbody>
            {[['Assets', data.assets], ['Liabilities', data.liabilities], ['Equity', data.equity]].map(([t, sec]: any) => (
              <SectionRows key={t} title={t} sec={sec} asOf={asOf} />
            ))}
            <tr className="total"><td>Total liabilities and equity</td><td className="num"><Money v={data.totalLiabilitiesAndEquity} /></td></tr>
          </tbody>
        </table></div>
      )}
      {data && kind.startsWith('aged') && <Aging data={data} />}
    </>
  );
}
function SectionRows({ title, sec, asOf }: { title: string; sec: any; asOf: string }) {
  return (
    <>
      <tr className="section"><td colSpan={2}>{title}</td></tr>
      {sec.rows.map((r: any) => (
        <tr key={r.accountId}><td className="indent">{r.code ? <Link to={`/reports/general-ledger?accountId=${r.accountId}&to=${asOf}`}>{r.code} · {r.name}</Link> : r.name}</td><td className="num"><Money v={r.balance} /></td></tr>
      ))}
      <tr className="total"><td>Total {title.toLowerCase()}</td><td className="num"><Money v={sec.total} /></td></tr>
    </>
  );
}
const BUCKET_LABEL: Record<string, string> = { current: 'Current', d1_30: '1–30 days', d31_60: '31–60', d61_90: '61–90', d90_plus: '90+' };
function Aging({ data }: { data: any }) {
  const nav = useNavigate();
  return (
    <div className="panel flush table-wrap"><table className="cards">
      <thead><tr><th>Contact</th>{data.buckets.map((b: string) => <th key={b} className="num hide-sm">{BUCKET_LABEL[b]}</th>)}<th className="num">Total</th></tr></thead>
      <tbody>
        {data.rows.map((r: any) => (
          <tr key={r.contactId} className="clickable" onClick={() => nav(`/contacts/${r.contactId}`)}><td>{r.name}</td>{data.buckets.map((b: string) => <td key={b} className="num hide-sm">{r.buckets[b] !== '0.00' && <Money v={r.buckets[b]} />}</td>)}<td className="num"><Money v={r.total} /></td></tr>
        ))}
        <tr className="total"><td>Total</td>{data.buckets.map((b: string) => <td key={b} className="num hide-sm"><Money v={data.totals[b]} /></td>)}<td className="num"><Money v={data.total} /></td></tr>
      </tbody>
    </table></div>
  );
}

function GeneralLedger() {
  const base = useEntityApi();
  const { entity } = useSession();
  const [sp, setSp] = useSearchParams();
  const p = { from: sp.get('from') ?? yearStart(entity.fiscal_year_start_month), to: sp.get('to') ?? todayISO(), accountId: sp.get('accountId') ?? '' };
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n); };
  const { data, error } = useQuery({ queryKey: ['gl', base, p], queryFn: () => get(`${base}/reports/general-ledger${qs(p)}`) });
  const docTypes = ['INVOICE', 'BILL', 'CREDIT_NOTE', 'SUPPLIER_CREDIT'];
  return (
    <>
      <div className="panel row">
        <label className="field"><span>From</span><DateInput value={p.from} onChange={(v) => set('from', v)} /></label>
        <label className="field"><span>To</span><DateInput value={p.to} onChange={(v) => set('to', v)} /></label>
        <label className="field" style={{ minWidth: 260 }}><span>Account</span><AccountSelect value={p.accountId} onChange={(v) => set('accountId', v)} /></label>
      </div>
      <ErrorBox error={error} />
      {data?.accounts.map((a: any) => (
        <div key={a.accountId} className="panel flush table-wrap">
          <table>
            <thead><tr><th colSpan={4}>{a.code} · {a.name}</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
            <tbody>
              <tr><td colSpan={6} className="muted">Opening balance</td><td className="num"><Money v={a.openingBalance} /></td></tr>
              {a.rows.map((r: any, i: number) => (
                <tr key={i}>
                  <td>{date(r.date)}</td>
                  <td><Link to={`/journals/${r.journalEntryId}`}>#{r.number}</Link></td>
                  <td>{docTypes.includes(r.sourceType) ? <Link to={`/documents/${r.sourceId}`}>{SOURCE_LABEL[r.sourceType]}</Link> : SOURCE_LABEL[r.sourceType] ?? r.sourceType}</td>
                  <td>{r.contact ? `${r.contact} · ` : ''}{r.description ?? r.memo}</td>
                  <td className="num">{r.debit !== '0.00' && <Money v={r.debit} />}</td><td className="num">{r.credit !== '0.00' && <Money v={r.credit} />}</td><td className="num"><Money v={r.balance} /></td>
                </tr>
              ))}
              <tr className="total"><td colSpan={6}>Closing balance</td><td className="num"><Money v={a.closingBalance} /></td></tr>
            </tbody>
          </table>
        </div>
      ))}
      {data?.accounts.length === 0 && <div className="panel muted">No postings in this range.</div>}
    </>
  );
}
