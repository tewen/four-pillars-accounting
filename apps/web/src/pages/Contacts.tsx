// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, patch, qs } from '../lib/api';
import { useSession } from '../lib/session';
import { AccountSelect, ErrorBox, Modal, Money, Status, Empty } from '../components/ui';
import { date, DOC_LABEL } from '../lib/format';

export default function Contacts() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useSession();
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<any>(null);
  const { data, error } = useQuery({ queryKey: ['contacts-list', type, q], queryFn: () => get<any[]>(`/api/contacts${qs({ type, q })}`) });
  return (
    <div>
      <div className="page-head">
        <h1>Contacts</h1>
        {can('contacts.edit') && <button className="primary" onClick={() => setEditing({})}>+ New contact</button>}
      </div>
      <div className="tabs">
        {[['', 'All'], ['customers', 'Customers'], ['suppliers', 'Suppliers']].map(([k, l]) => <button key={k} className={type === k ? 'active' : ''} onClick={() => setType(k)}>{l}</button>)}
      </div>
      <input placeholder="Search contacts" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320, marginBottom: 12 }} />
      <ErrorBox error={error} />
      <div className="panel flush table-wrap">
        {data?.length === 0 ? <Empty>No contacts yet.</Empty> : (
          <table className="cards">
            <thead><tr><th>Name</th><th className="hide-sm">Email</th><th className="hide-sm">Type</th><th className="num">They owe you</th><th className="num">You owe them</th></tr></thead>
            <tbody>
              {(data ?? []).map((c) => (
                <tr key={c.id} className="clickable" onClick={() => nav(`/contacts/${c.id}`)}>
                  <td><strong>{c.name}</strong></td><td className="hide-sm">{c.email}</td>
                  <td className="hide-sm">{[c.is_customer && 'Customer', c.is_supplier && 'Supplier'].filter(Boolean).join(', ')}</td>
                  <td className="num"><Money v={c.receivable} /></td><td className="num hide-sm"><Money v={c.payable} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing && <ContactForm contact={editing} onClose={() => setEditing(null)} />}
      {id && <ContactDetail id={id} onClose={() => nav('/contacts')} onEdit={(c) => setEditing(c)} />}
    </div>
  );
}

function ContactDetail({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (c: any) => void }) {
  const { data } = useQuery({ queryKey: ['contact', id], queryFn: () => get(`/api/contacts/${id}`) });
  const { can } = useSession();
  if (!data) return null;
  return (
    <Modal title={data.name} onClose={onClose} wide>
      <div className="stack">
        <div className="row">
          <span className="muted">{data.email}</span><span className="muted">{data.phone}</span><span className="muted">Terms: {data.payment_terms_days} days</span>
          <div className="grow" />
          {can('contacts.edit') && <button onClick={() => onEdit(data)}>Edit</button>}
          {data.is_customer && <Link className="btn" to={`/documents/new/INVOICE`}>New invoice</Link>}
          {data.is_supplier && <Link className="btn" to={`/documents/new/BILL`}>New bill</Link>}
        </div>
        <table className="cards">
          <thead><tr><th>Document</th><th>Date</th><th>Status</th><th className="num">Total</th><th className="num">Due</th></tr></thead>
          <tbody>
            {data.documents.map((d: any) => (
              <tr key={d.id}><td><Link to={`/documents/${d.id}`}>{DOC_LABEL[d.type]} {d.number ?? d.reference}</Link></td><td>{date(d.date)}</td><td><Status s={d.status} /></td>
                <td className="num"><Money v={d.total} ccy={d.currency} /></td><td className="num"><Money v={d.amount_due} ccy={d.currency} /></td></tr>
            ))}
          </tbody>
        </table>
        {data.documents.length === 0 && <div className="muted">No documents yet.</div>}
      </div>
    </Modal>
  );
}

export function ContactForm({ contact, onClose, onSaved }: { contact: any; onClose: () => void; onSaved?: (c: any) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: contact.name ?? '', email: contact.email ?? '', phone: contact.phone ?? '', isCustomer: contact.is_customer ?? true, isSupplier: contact.is_supplier ?? false,
    paymentTermsDays: contact.payment_terms_days ?? 30, currency: contact.currency?.trim() ?? '', defaultSalesAccountId: contact.default_sales_account_id ?? '',
    defaultPurchaseAccountId: contact.default_purchase_account_id ?? '', aliases: (contact.aliases ?? []).join(', '),
  });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    setErr(null);
    const body = { ...f, email: f.email || null, phone: f.phone || null, currency: f.currency || null, defaultSalesAccountId: f.defaultSalesAccountId || null, defaultPurchaseAccountId: f.defaultPurchaseAccountId || null,
      aliases: f.aliases.split(',').map((s: string) => s.trim()).filter(Boolean), paymentTermsDays: Number(f.paymentTermsDays) };
    try {
      const c = contact.id ? await patch(`/api/contacts/${contact.id}`, body) : await post('/api/contacts', body);
      qc.invalidateQueries();
      onSaved?.(c);
      onClose();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={contact.id ? 'Edit contact' : 'New contact'} onClose={onClose}>
      <div className="stack">
        <label className="field"><span>Name</span><input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <div className="row">
          <label className="check"><input type="checkbox" checked={f.isCustomer} onChange={(e) => setF({ ...f, isCustomer: e.target.checked })} /> Customer</label>
          <label className="check"><input type="checkbox" checked={f.isSupplier} onChange={(e) => setF({ ...f, isSupplier: e.target.checked })} /> Supplier</label>
        </div>
        <div className="form-grid">
          <label className="field"><span>Email</span><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label className="field"><span>Phone</span><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
          <label className="field"><span>Payment terms (days)</span><input type="number" value={f.paymentTermsDays} onChange={(e) => setF({ ...f, paymentTermsDays: e.target.value as any })} /></label>
          <label className="field"><span>Currency</span><input maxLength={3} placeholder="Default" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></label>
          <label className="field"><span>Default sales account</span><AccountSelect types={['REVENUE']} value={f.defaultSalesAccountId} onChange={(v) => setF({ ...f, defaultSalesAccountId: v })} /></label>
          <label className="field"><span>Default purchase account</span><AccountSelect types={['EXPENSE', 'ASSET']} value={f.defaultPurchaseAccountId} onChange={(v) => setF({ ...f, defaultPurchaseAccountId: v })} /></label>
        </div>
        <label className="field"><span>Bank statement aliases (comma separated, used for matching)</span><input value={f.aliases} onChange={(e) => setF({ ...f, aliases: e.target.value })} /></label>
        <ErrorBox error={err} />
        <div className="row"><button className="primary" onClick={save}>Save</button><button onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}
