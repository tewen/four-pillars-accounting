// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { dec } from '@fourpillars/ledger';
import { get, post, qs } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { AccountSelect, AmountInput, ContactSelect, DateInput, ErrorBox, Modal, Money, Status, useDimensions, Empty } from '../components/ui';
import { date, money, todayISO, SOURCE_LABEL } from '../lib/format';

export default function Journals() {
  const base = useEntityApi();
  const { can } = useSession();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [source, setSource] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useInfiniteQuery({
    queryKey: ['journals', base, q, source], initialPageParam: '' as string,
    queryFn: ({ pageParam }) => get(`${base}/journals${qs({ q, sourceType: source, cursor: pageParam })}`),
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
  });
  const verify = useQuery({ queryKey: ['verify', base], queryFn: () => get(`${base}/journals/verify`) });
  const rows = list.data?.pages.flatMap((p: any) => p.items) ?? [];
  return (
    <div>
      <div className="page-head">
        <h1>Journals</h1>
        <div className="row">
          {verify.data && <span className={`badge ${verify.data.ok ? 'ok' : 'danger'}`} title="Every posted entry is hash-chained to the previous one">{verify.data.ok ? `Ledger chain verified (${verify.data.checked})` : `Chain broken at #${verify.data.brokenAt?.number}`}</span>}
          {can('journals.post') && <button className="primary" onClick={() => setCreating(true)}>+ New journal</button>}
        </div>
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <input placeholder="Search memo or number" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
        <select value={source} onChange={(e) => setSource(e.target.value)} style={{ maxWidth: 200 }}>
          <option value="">All sources</option>
          {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <ErrorBox error={list.error} />
      <div className="panel flush table-wrap">
        {rows.length === 0 && !list.isLoading ? <Empty>No journal entries yet.</Empty> : (
          <table className="cards">
            <thead><tr><th>#</th><th>Date</th><th>Memo</th><th className="hide-sm">Source</th><th>Status</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {rows.map((j: any) => (
                <tr key={j.id} className="clickable" onClick={() => nav(`/journals/${j.id}`)}>
                  <td>{j.number}</td><td>{date(j.date)}</td><td>{j.memo}</td><td className="hide-sm">{SOURCE_LABEL[j.source_type] ?? j.source_type}{j.reverses_id ? ' (reversal)' : ''}</td>
                  <td><Status s={j.status} /></td><td className="num"><Money v={j.total} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {list.hasNextPage && <button style={{ marginTop: 12 }} onClick={() => list.fetchNextPage()}>Load more</button>}
      {creating && <JournalForm onClose={() => setCreating(false)} onPosted={(id) => nav(`/journals/${id}`)} />}
    </div>
  );
}

interface JLine { accountId: string; debit: string; credit: string; description: string; contactId: string; dimensions: Record<string, string> }
const blank = (): JLine => ({ accountId: '', debit: '', credit: '', description: '', contactId: '', dimensions: {} });

function JournalForm({ onClose, onPosted }: { onClose: () => void; onPosted: (id: string) => void }) {
  const base = useEntityApi();
  const qc = useQueryClient();
  const { data: dims } = useDimensions();
  const activeDims = (dims ?? []).filter((d) => d.status === 'ACTIVE');
  const [f, setF] = useState({ date: todayISO(), memo: '', autoReverseDate: '' });
  const [lines, setLines] = useState<JLine[]>([blank(), blank()]);
  const [err, setErr] = useState<unknown>(null);
  const totalDr = lines.reduce((s, l) => s.plus(l.debit || 0), dec(0));
  const totalCr = lines.reduce((s, l) => s.plus(l.credit || 0), dec(0));
  const diff = totalDr.minus(totalCr);
  const set = (i: number, p: Partial<JLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const postIt = async () => {
    setErr(null);
    try {
      const je = await post(`${base}/journals`, { date: f.date, memo: f.memo || null, autoReverseDate: f.autoReverseDate || null,
        lines: lines.filter((l) => l.accountId && (l.debit || l.credit)).map((l) => ({ accountId: l.accountId, debit: l.debit || undefined, credit: l.credit || undefined, description: l.description || null, contactId: l.contactId || null, dimensions: l.dimensions })) });
      qc.invalidateQueries();
      onPosted(je.id);
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title="New manual journal" onClose={onClose} wide>
      <div className="stack">
        <div className="form-grid">
          <label className="field"><span>Date</span><DateInput value={f.date} onChange={(v) => setF({ ...f, date: v })} /></label>
          <label className="field"><span>Memo</span><input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} /></label>
          <label className="field"><span>Auto-reverse on (optional)</span><DateInput value={f.autoReverseDate} onChange={(v) => setF({ ...f, autoReverseDate: v })} placeholder="e.g. +1m" /></label>
        </div>
        <div className="table-wrap">
          <table className="line-grid">
            <thead><tr><th style={{ width: 220 }}>Account</th><th>Description</th><th style={{ width: 160 }}>Contact</th>{activeDims.map((d) => <th key={d.id}>{d.name}</th>)}<th className="num" style={{ width: 110 }}>Debit</th><th className="num" style={{ width: 110 }}>Credit</th><th></th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i} onKeyDown={(e) => { if (e.key === 'Enter' && i === lines.length - 1 && (e.target as HTMLElement).tagName === 'INPUT') setLines([...lines, blank()]); }}>
                  <td><AccountSelect aria-label="Account" value={l.accountId} onChange={(v) => set(i, { accountId: v })} /></td>
                  <td><input aria-label="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} /></td>
                  <td><ContactSelect aria-label="Contact" value={l.contactId} onChange={(v) => set(i, { contactId: v })} /></td>
                  {activeDims.map((d) => (
                    <td key={d.id}><select aria-label={d.name} value={l.dimensions[d.id] ?? ''} onChange={(e) => { const dm = { ...l.dimensions }; if (e.target.value) dm[d.id] = e.target.value; else delete dm[d.id]; set(i, { dimensions: dm }); }}>
                      <option value=""></option>{d.values.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></td>
                  ))}
                  <td><AmountInput aria-label="Debit" value={l.debit} onChange={(v) => set(i, { debit: v, credit: v ? '' : l.credit })} /></td>
                  <td><AmountInput aria-label="Credit" value={l.credit} onChange={(v) => set(i, { credit: v, debit: v ? '' : l.debit })} /></td>
                  <td><button className="link" aria-label="Remove line" onClick={() => setLines(lines.length > 2 ? lines.filter((_, j) => j !== i) : lines)}>✕</button></td>
                </tr>
              ))}
              <tr className="total"><td colSpan={3 + activeDims.length}><button onClick={() => setLines([...lines, blank()])}>+ Add line</button></td><td className="num">{money(totalDr.toFixed(2))}</td><td className="num">{money(totalCr.toFixed(2))}</td><td></td></tr>
            </tbody>
          </table>
        </div>
        {!diff.isZero() && <div className="alert warn">Out of balance by {money(diff.abs().toFixed(2))}</div>}
        <ErrorBox error={err} />
        <div className="row"><button className="primary" disabled={!diff.isZero() || totalDr.isZero()} onClick={postIt}>Post journal</button><button onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}
