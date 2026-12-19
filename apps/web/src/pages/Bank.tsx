// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { ErrorBox, Modal } from '../components/ui';
import { money, dateTime } from '../lib/format';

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

export function ImportModal({ bank, onClose }: { bank: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [dateFormat, setDateFormat] = useState('auto');
  const [invertSign, setInvertSign] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const onFile = async (file: File | undefined) => { if (!file) return; setFileName(file.name); setCsv(await file.text()); };
  const run = async () => {
    setErr(null);
    try { setResult(await post(`/api/bank-accounts/${bank.id}/import`, { csv, dateFormat, invertSign })); qc.invalidateQueries(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`Import statement · ${bank.name}`} onClose={onClose}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>CSV with a header row. Columns are detected automatically: date, amount (or debit/credit), description, payee, reference, transaction id.</p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} aria-label="Statement file" />
        {fileName && <div className="small muted">{fileName}: {csv.split(/\r?\n/).filter(Boolean).length - 1} rows</div>}
        <details><summary className="small muted">…or paste CSV</summary><textarea rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'Date,Description,Amount\n2026-03-10,ACME CORP INV-0001,1500.00'} /></details>
        <div className="form-grid">
          <label className="field"><span>Date format</span><select value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}><option value="auto">Detect</option><option value="YMD">YYYY-MM-DD</option><option value="MDY">MM/DD/YYYY</option><option value="DMY">DD/MM/YYYY</option></select></label>
          <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={invertSign} onChange={(e) => setInvertSign(e.target.checked)} /> Flip signs (card statements that show spending as positive)</label>
        </div>
        <ErrorBox error={err} />
        {result && (
          <div className={`alert ${result.errors.length ? 'warn' : 'ok'}`}>
            Imported {result.inserted} new line{result.inserted === 1 ? '' : 's'}; skipped {result.duplicates} already imported.
            {result.errors.length > 0 && <ul style={{ margin: '6px 0 0' }}>{result.errors.slice(0, 5).map((e: any) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul>}
          </div>
        )}
        <div className="row"><button className="primary" onClick={run} disabled={!csv.trim()}>Import</button><button onClick={onClose}>{result ? 'Done' : 'Cancel'}</button></div>
      </div>
    </Modal>
  );
}
