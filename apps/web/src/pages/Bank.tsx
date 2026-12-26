// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { ErrorBox, Modal } from '../components/ui';
import { money, date, dateTime } from '../lib/format';

export default function Bank() {
  const base = useEntityApi();
  const { can } = useSession();
  const { data, error } = useQuery({ queryKey: ['banks', base], queryFn: () => get<any[]>(`${base}/bank-accounts`) });
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState<any>(null);
  return (
    <div>
      <div className="page-head">
        <h1>Bank accounts</h1>
        {can('accounts.manage') && <button className="primary" onClick={() => setAdding(true)}>+ Add bank account</button>}
      </div>
      <ErrorBox error={error} />
      <div className="grid">
        {(data ?? []).map((b) => (
          <div key={b.id} className="panel stack">
            <div className="row between"><strong>{b.name}</strong><span className="small muted">{b.account_code} · {b.currency}</span></div>
            <div className="row between"><span className="muted">Balance in Four Pillars</span><span className="num">{money(b.ledger_balance, b.currency)}</span></div>
            <div className="row between"><span className="muted">Statement balance</span><span className="num">{money(b.statement_balance, b.currency)}</span></div>
            <div className="small muted">{b.last_synced_at ? `Last import ${dateTime(b.last_synced_at)}` : 'No statements imported yet'}</div>
            <div className="row">
              <Link className={`btn ${Number(b.unreconciled_count) ? 'primary' : ''}`} to={`/bank/${b.id}`}>
                {Number(b.unreconciled_count) ? `Reconcile ${b.unreconciled_count} item${b.unreconciled_count === 1 ? '' : 's'}` : 'View transactions'}
              </Link>
              {can('bank.code') && <button onClick={() => setImporting(b)}>Import statement</button>}
            </div>
          </div>
        ))}
      </div>
      <p className="small muted" style={{ marginTop: 16 }}>Live bank feeds (Plaid, Teller) are planned; for now, import CSV statements exported from your bank. Re-importing the same file never creates duplicates.</p>
      {adding && <AddBank onClose={() => setAdding(false)} />}
      {importing && <ImportModal bank={importing} onClose={() => setImporting(null)} />}
    </div>
  );
}

function AddBank({ onClose }: { onClose: () => void }) {
  const base = useEntityApi();
  const { entity } = useSession();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', code: '', currency: entity.functional_currency, institution: '', type: 'BANK' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try { await post(`${base}/bank-accounts`, { ...f, institution: f.institution || null }); qc.invalidateQueries(); onClose(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title="Add bank account" onClose={onClose}>
      <div className="stack">
        <div className="form-grid">
          <label className="field"><span>Name</span><input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Operating account" /></label>
          <label className="field"><span>Account code</span><input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="1010" /></label>
          <label className="field"><span>Currency</span><input maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></label>
          <label className="field"><span>Type</span><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="BANK">Bank account</option><option value="CREDIT_CARD">Credit card</option></select></label>
          <label className="field"><span>Institution</span><input value={f.institution} onChange={(e) => setF({ ...f, institution: e.target.value })} /></label>
        </div>
        <ErrorBox error={err} />
        <div className="row"><button className="primary" onClick={save}>Add account</button><button onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}

type Field = 'date' | 'amount' | 'debit' | 'credit' | 'description' | 'payee' | 'reference' | 'id';
type Mapping = Record<Field, number | null>;
interface Columns { mapping: Mapping; dateFormat: string; invertSign: boolean; split: boolean }
interface PreviewRow { row: number; date: string | null; amount: string | null; description: string | null; payee: string | null; reference: string | null; error: string | null }
interface Preview { header: string[]; mapping: Mapping; dateFormat: string; ready: boolean; warnings: string[]; rowCount: number; errorCount: number; rows: PreviewRow[] }

const rowsText = (n: number) => `${n} row${n === 1 ? '' : 's'}`;

/** Choose a file, confirm the guessed columns against a preview, then import. Nothing is saved before the last step. */
export function ImportModal({ bank, onClose }: { bank: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<{ n: number; name: string; csv: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [chosen, setChosen] = useState<Columns | null>(null); // null until the user changes the guess
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const url = `/api/bank-accounts/${bank.id}/import`;
  const options = chosen && { mapping: chosen.mapping, dateFormat: chosen.dateFormat, invertSign: chosen.invertSign };
  const preview = useQuery({
    queryKey: ['import-preview', bank.id, file?.n, options], enabled: !!file && !result, retry: false, gcTime: 0,
    queryFn: () => post<Preview>(`${url}/preview`, { csv: file!.csv, ...options }),
    // Keep showing the current file while a changed column reloads, but never a previous file.
    placeholderData: (prev: Preview | undefined, q) => (q?.queryKey[2] === file?.n ? prev : undefined),
  });
  const p = preview.data;

  const start = (name: string, csv: string) => { setErr(null); setChosen(null); setFile({ n: (file?.n ?? 0) + 1, name, csv }); };
  const onFile = async (f: File | undefined) => { if (f) start(f.name, await f.text()); };
  const back = () => { setErr(null); setFile(null); setChosen(null); };
  const run = async (c: Columns) => {
    setErr(null); setBusy(true);
    try {
      setResult(await post(url, { csv: file!.csv, mapping: c.mapping, dateFormat: c.dateFormat, invertSign: c.invertSign }));
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'import-preview' });
    } catch (e) { setErr(e); }
    setBusy(false);
  };

  if (result) {
    return (
      <Modal title={`Import statement · ${bank.name}`} onClose={onClose}>
        <div className="stack">
          <div className={`alert ${result.errors.length ? 'warn' : 'ok'}`} role="status">
            Imported {result.inserted} new line{result.inserted === 1 ? '' : 's'}; skipped {result.duplicates} already imported.
            {result.errors.length > 0 && <>
              {' '}{rowsText(result.errors.length)} could not be read:
              <ul style={{ margin: '6px 0 0' }}>{result.errors.slice(0, 5).map((e: any) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul>
            </>}
          </div>
          <div className="row"><button className="primary" onClick={onClose}>Done</button></div>
        </div>
      </Modal>
    );
  }

  if (!file || !p) {
    return (
      <Modal title={`Import statement · ${bank.name}`} onClose={onClose}>
        <div className="stack">
          <p className="muted" style={{ margin: 0 }}>Choose a CSV file from your bank, with column names in its first row. You can check the columns before anything is imported.</p>
          <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} aria-label="Statement file" />
          <details><summary className="small muted">…or paste CSV</summary>
            <div className="stack" style={{ marginTop: 8 }}>
              <textarea rows={6} value={pasted} onChange={(e) => setPasted(e.target.value)} aria-label="Pasted CSV" placeholder={'Date,Description,Amount\n2026-03-10,ACME CORP INV-0001,1500.00'} />
              <div><button onClick={() => start('Pasted text', pasted)} disabled={!pasted.trim()}>Continue</button></div>
            </div>
          </details>
          {preview.isFetching && <div className="muted">Reading the file…</div>}
          <ErrorBox error={preview.error} />
          <div className="row"><button onClick={onClose}>Cancel</button></div>
        </div>
      </Modal>
    );
  }

  const c: Columns = chosen ?? { mapping: p.mapping, dateFormat: p.dateFormat, invertSign: false, split: p.mapping.amount === null && (p.mapping.debit !== null || p.mapping.credit !== null) };
  const change = (over: Partial<Columns>) => setChosen({ ...c, ...over });
  const column = (field: Field, label: string, required = false) => (
    <label className="field"><span>{label}</span>
      <select value={c.mapping[field] ?? ''} onChange={(e) => change({ mapping: { ...c.mapping, [field]: e.target.value === '' ? null : Number(e.target.value) } })}>
        <option value="">{required ? 'Choose a column…' : 'Not in this file'}</option>
        {p.header.map((h, i) => <option key={i} value={i}>{h.trim() || `Column ${i + 1}`}</option>)}
      </select>
    </label>
  );
  const settled = !preview.isFetching && !preview.error;
  const good = p.rowCount - p.errorCount;
  return (
    <Modal title={`Import statement · ${bank.name}`} onClose={onClose} wide>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>{file.name}: {rowsText(p.rowCount)}. We matched the columns as best we could. Check them against the preview before importing.</p>
        <div className="form-grid import-columns">
          {column('date', 'Date', true)}
          <label className="field"><span>Date format</span><select value={c.dateFormat} onChange={(e) => change({ dateFormat: e.target.value })}><option value="auto">Detect</option><option value="YMD">YYYY-MM-DD</option><option value="MDY">MM/DD/YYYY</option><option value="DMY">DD/MM/YYYY</option></select></label>
          <label className="field"><span>Amounts are in</span>
            <select value={c.split ? 'split' : 'one'} onChange={(e) => change({ split: e.target.value === 'split', mapping: { ...c.mapping, amount: null, debit: null, credit: null } })}>
              <option value="one">One column</option><option value="split">Separate in and out columns</option>
            </select>
          </label>
          {c.split ? <>{column('debit', 'Money out')}{column('credit', 'Money in')}</> : column('amount', 'Amount', true)}
          {column('description', 'Description')}
          {column('payee', 'Payee')}
          {column('reference', 'Reference')}
          {column('id', 'Transaction ID')}
        </div>
        <label className="check"><input type="checkbox" checked={c.invertSign} onChange={(e) => change({ invertSign: e.target.checked })} /> Flip signs (card statements that show spending as positive)</label>
        <div>
          <h3>{p.rowCount > 5 ? 'First five rows' : 'Rows'}, as they will be imported</h3>
          <div className="table-wrap" style={{ opacity: settled ? 1 : 0.5 }}>
            <table className="import-preview">
              <thead><tr><th>Date</th><th>Description</th>{c.mapping.payee !== null && <th>Payee</th>}{c.mapping.reference !== null && <th>Reference</th>}<th className="num">Money in</th><th className="num">Money out</th></tr></thead>
              <tbody>{p.rows.map((r) => {
                const out = !!r.amount?.startsWith('-');
                return (
                  <tr key={r.row}>
                    <td style={{ whiteSpace: 'nowrap' }}>{date(r.date)}</td>
                    <td>{r.description}{r.error && <div className="small" style={{ color: 'var(--danger)' }}>Will be skipped: {r.error}</div>}</td>
                    {c.mapping.payee !== null && <td>{r.payee}</td>}{c.mapping.reference !== null && <td>{r.reference}</td>}
                    <td className="num">{!out && money(r.amount)}</td><td className="num">{out && money(r.amount!.slice(1))}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </div>
        {!p.ready && <div className="alert warn">Choose the date and amount columns to continue.</div>}
        {p.warnings.map((w) => <div key={w} className="alert warn">{w}</div>)}
        {p.errorCount > 0 && <div className="alert warn">{rowsText(p.errorCount)} will be skipped because the date or amount cannot be read.</div>}
        <ErrorBox error={preview.error ?? err} />
        <div className="row">
          <button className="primary" onClick={() => run(c)} disabled={!p.ready || !settled || busy || good === 0}>{busy ? 'Importing…' : `Import ${rowsText(good)}`}</button>
          <button onClick={back} disabled={busy}>Choose another file</button>
          <button onClick={onClose} disabled={busy}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}
