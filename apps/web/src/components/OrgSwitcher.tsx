// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { post } from '../lib/api';
import { MONTHS } from '../lib/format';
import { useSession } from '../lib/session';
import { ErrorBox, Modal } from './ui';

const NEW = 'new';

/** Full page load, so no cached data or half-filled form from the previous organization survives. */
const reload = () => window.location.assign('/');

export default function OrgSwitcher() {
  const { me } = useSession();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const change = async (id: string) => {
    if (id === NEW) { setCreating(true); return; }
    setBusy(true);
    try { await post('/api/auth/switch-org', { orgId: id }); reload(); } catch (e) { setErr(e); setBusy(false); }
  };
  return (
    <>
      <select aria-label="Organization" value={me.org?.id} disabled={busy} onChange={(e) => change(e.target.value)} style={{ maxWidth: 220 }}>
        {me.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        <option value={NEW}>+ New organization…</option>
      </select>
      {/* Portaled out of the header, whose colors and stacking context would otherwise apply. */}
      {creating && createPortal(<NewOrg onClose={() => setCreating(false)} />, document.body)}
      {err != null && createPortal(<Modal title="Could not switch organization" onClose={() => setErr(null)}><ErrorBox error={err} /></Modal>, document.body)}
    </>
  );
}

function NewOrg({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ name: '', functionalCurrency: 'USD', fiscalYearStartMonth: 1 });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await post('/api/orgs', f); reload(); } catch (e) { setErr(e); setBusy(false); }
  };
  return (
    <Modal title="New organization" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted" style={{ margin: 0 }}>
          A separate set of books with its own chart of accounts, contacts and users. For a company that shares
          these with your current one, add an entity in Settings instead.
        </p>
        <label className="field"><span>Organization name</span><input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <div className="grid-2">
          <label className="field"><span>Currency</span><input required minLength={3} maxLength={3} value={f.functionalCurrency} onChange={(e) => setF({ ...f, functionalCurrency: e.target.value.toUpperCase() })} /></label>
          <label className="field"><span>Fiscal year starts</span>
            <select value={f.fiscalYearStartMonth} onChange={(e) => setF({ ...f, fiscalYearStartMonth: Number(e.target.value) })}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
          </label>
        </div>
        <ErrorBox error={err} />
        <div className="row"><button className="primary" disabled={busy}>Create organization</button><button type="button" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}
