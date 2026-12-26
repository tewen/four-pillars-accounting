// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dec } from '@fourpillars/ledger';
import { get, post } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { AccountSelect, ContactSelect, ErrorBox, TaxSelect, Toast, Empty } from '../components/ui';
import { money, date, SOURCE_LABEL } from '../lib/format';
import { ImportModal } from './Bank';

export default function Reconcile() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [state, setState] = useState<'UNRECONCILED' | 'RECONCILED'>('UNRECONCILED');
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const { can } = useSession();
  const { data, error, isLoading } = useQuery({ queryKey: ['bank-lines', id, state], queryFn: () => get(`/api/bank-accounts/${id}/lines?state=${state}`) });
  const done = (msg: string) => { qc.invalidateQueries(); setToast(msg); };
  const bulk = async () => {
    const ready = (data?.lines ?? []).filter((l: any) => l.suggestions?.[0]?.score >= 100);
    let ok = 0;
    for (const l of ready) {
      await post(`/api/bank-lines/${l.id}/reconcile`, { action: 'match', targets: l.suggestions[0].items.map((i: any) => ({ type: i.type, id: i.id })) }).then(() => { ok++; }, () => {});
    }
    done(ok === ready.length ? `Reconciled ${ok} line${ok === 1 ? '' : 's'}` : `Reconciled ${ok} of ${ready.length} lines. Match the rest one at a time.`);
  };
  const strong = (data?.lines ?? []).filter((l: any) => l.suggestions?.[0]?.score >= 100).length;
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="small muted"><Link to="/bank">Bank accounts</Link> ›</div>
          <h1>{data?.bank?.name ?? 'Bank account'}</h1>
        </div>
        <div className="row">
          {state === 'UNRECONCILED' && strong > 0 && can('bank.reconcile') && <button onClick={bulk}>Accept {strong} strong match{strong === 1 ? '' : 'es'}</button>}
          {can('bank.code') && <button className="primary" onClick={() => setImporting(true)}>Import statement</button>}
        </div>
      </div>
      <div className="tabs">
        <button className={state === 'UNRECONCILED' ? 'active' : ''} onClick={() => setState('UNRECONCILED')}>To reconcile</button>
        <button className={state === 'RECONCILED' ? 'active' : ''} onClick={() => setState('RECONCILED')}>Reconciled</button>
      </div>
      <ErrorBox error={error} />
      {isLoading && <div className="empty">Loading…</div>}
      {data && data.lines.length === 0 && <div className="panel"><Empty>{state === 'UNRECONCILED' ? 'Nothing to reconcile. Import a statement to get started.' : 'No reconciled lines yet.'}</Empty></div>}
      {state === 'UNRECONCILED' && data?.lines.map((l: any) => <RecRow key={l.id} line={l} bank={data.bank} openItems={data.openItems} onDone={done} />)}
      {state === 'RECONCILED' && data && data.lines.length > 0 && (
        <div className="panel flush table-wrap">
          <table className="cards">
            <thead><tr><th>Date</th><th>Description</th><th>Matched to</th><th className="num">Amount</th><th></th></tr></thead>
            <tbody>
              {data.lines.map((l: any) => (
                <tr key={l.id}>
                  <td>{date(l.date)}</td><td>{l.description ?? l.payee}</td>
                  <td>{l.matches.map((m: any) => <div key={m.journalEntryId}><Link to={`/journals/${m.journalEntryId}`}>{SOURCE_LABEL[m.sourceType] ?? m.sourceType} #{m.number}</Link> <span className="small muted">{m.memo}</span></div>)}</td>
                  <td className="num">{money(l.amount)}</td>
                  <td className="num">{can('bank.reconcile') && <button className="link" onClick={async () => { await post(`/api/bank-lines/${l.id}/unreconcile`); done('Unreconciled (postings kept)'); }}>Unreconcile</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {importing && data && <ImportModal bank={data.bank} onClose={() => setImporting(false)} />}
      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}

function RecRow({ line, bank, openItems, onDone }: { line: any; bank: any; openItems: any[]; onDone: (m: string) => void }) {
  const base = useEntityApi();
  const { can } = useSession();
  const inflow = dec(line.amount).isPositive();
  const best = line.suggestions?.[0];
  const [tab, setTab] = useState<'match' | 'create' | 'transfer' | 'find'>(best ? 'match' : 'create');
  const [f, setF] = useState({ accountId: '', contactId: '', description: line.description ?? '', taxRateId: '' });
  const [toBank, setToBank] = useState('');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [q, setQ] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const banks = useQuery({ queryKey: ['banks', base], queryFn: () => get<any[]>(`${base}/bank-accounts`), enabled: tab === 'transfer' });
  const go = async (body: any, msg: string) => {
    setErr(null);
    try { await post(`/api/bank-lines/${line.id}/reconcile`, body); onDone(msg); } catch (e) { setErr(e); }
  };
  const candidates = useMemo(() => openItems.filter((i) => dec(i.amount).isPositive() === inflow &&
    (!q || `${i.number ?? ''} ${i.contactName ?? ''} ${i.amount}`.toLowerCase().includes(q.toLowerCase()))), [openItems, inflow, q]);
  const pickedItems = openItems.filter((i) => picked[i.id]);
  const pickedTotal = pickedItems.reduce((s, i) => s.plus(i.amount), dec(0));
  const diff = dec(line.amount).minus(pickedTotal);
  if (!can('bank.code') && !can('bank.reconcile')) return null;
  return (
    <div className="rec-row">
      <div className="stmt">
        <div className="row between"><strong>{date(line.date)}</strong><strong className={`num ${inflow ? 'amount-in' : 'amount-out'}`}>{inflow ? 'Money in ' : 'Money out '}{money(dec(line.amount).abs().toFixed(2), bank.currency)}</strong></div>
        <div>{line.payee ?? ''} {line.description}</div>
        {line.reference && <div className="small muted">Ref {line.reference}</div>}
      </div>
      <div className="stack">
        <div className="tabs" style={{ marginBottom: 0 }}>
          {best && <button className={tab === 'match' ? 'active' : ''} onClick={() => setTab('match')}>Match</button>}
          <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>Create</button>
          <button className={tab === 'find' ? 'active' : ''} onClick={() => setTab('find')}>Find & match</button>
          <button className={tab === 'transfer' ? 'active' : ''} onClick={() => setTab('transfer')}>Transfer</button>
        </div>
        {tab === 'match' && best && (
          <div className="suggest">
            <div className="row between">
              <div>
                {best.items.map((i: any) => <div key={i.id}><strong>{i.number ?? 'Entry'}</strong> · {i.contactName ?? ''} · {date(i.date)} · {money(dec(i.amount).abs().toFixed(2))}</div>)}
                <div className="small muted">{best.reason} · score {best.score}</div>
              </div>
              <button className="primary" onClick={() => go({ action: 'match', targets: best.items.map((i: any) => ({ type: i.type, id: i.id })) }, 'Matched')}>OK</button>
            </div>
            {line.suggestions.length > 1 && <div className="small muted" style={{ marginTop: 6 }}>{line.suggestions.length - 1} other suggestion(s) — use Find & match to pick another.</div>}
          </div>
        )}
        {tab === 'create' && (
          <div className="form-grid">
            <label className="field"><span>Contact</span><ContactSelect value={f.contactId} onChange={(v) => setF({ ...f, contactId: v })} /></label>
            <label className="field"><span>Account</span><AccountSelect value={f.accountId} onChange={(v) => setF({ ...f, accountId: v })} /></label>
            <label className="field"><span>Description</span><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
            <label className="field"><span>Tax (inclusive)</span><TaxSelect value={f.taxRateId} onChange={(v) => setF({ ...f, taxRateId: v })} /></label>
            <div className="row" style={{ alignSelf: 'end' }}><button className="primary" disabled={!f.accountId} onClick={() => go({ action: 'create', accountId: f.accountId, contactId: f.contactId || null, description: f.description || null, taxRateId: f.taxRateId || null }, 'Created and reconciled')}>OK</button></div>
          </div>
        )}
        {tab === 'transfer' && (
          <div className="row">
            <select value={toBank} onChange={(e) => setToBank(e.target.value)} style={{ maxWidth: 280 }}>
              <option value="">{inflow ? 'Transfer from…' : 'Transfer to…'}</option>
              {(banks.data ?? []).filter((b) => b.id !== bank.id).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <button className="primary" disabled={!toBank} onClick={() => go({ action: 'transfer', toBankAccountId: toBank }, 'Transfer recorded')}>OK</button>
          </div>
        )}
        {tab === 'find' && (
          <div className="stack">
            <input placeholder="Search number, contact or amount" value={q} onChange={(e) => setQ(e.target.value)} />
            <div style={{ maxHeight: 220, overflowY: 'auto' }}>
              <table>
                <tbody>
                  {candidates.map((i) => (
                    <tr key={i.id}>
                      <td style={{ width: 30 }}><input type="checkbox" aria-label={`Select ${i.number}`} checked={!!picked[i.id]} onChange={(e) => setPicked({ ...picked, [i.id]: e.target.checked })} style={{ width: 'auto' }} /></td>
                      <td>{i.type === 'DOCUMENT' ? '' : 'Journal '}{i.number}</td><td>{i.contactName}</td><td className="small muted">{date(i.date)}</td><td className="num">{money(dec(i.amount).abs().toFixed(2))}</td>
                    </tr>
                  ))}
                  {candidates.length === 0 && <tr><td className="muted">No open items in this direction.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="row between">
              <span className={`small ${diff.isZero() ? '' : 'muted'}`}>Selected {money(pickedTotal.abs().toFixed(2))} · difference {money(diff.abs().toFixed(2))}</span>
              <button className="primary" disabled={!pickedItems.length || !diff.isZero()} onClick={() => go({ action: 'match', targets: pickedItems.map((i) => ({ type: i.type, id: i.id })) }, 'Matched')}>Reconcile</button>
            </div>
          </div>
        )}
        <ErrorBox error={err} />
      </div>
    </div>
  );
}
