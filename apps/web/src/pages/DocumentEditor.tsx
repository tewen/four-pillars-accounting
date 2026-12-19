// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { addDays, dec } from '@fourpillars/ledger';

const trimDec = (v: string) => dec(v).toString();
import { get, post, put, del } from '../lib/api';
import { useEntityApi, useSession } from '../lib/session';
import { AccountSelect, AmountInput, ContactSelect, DateInput, ErrorBox, Modal, Money, Status, TaxSelect, useContacts, useDimensions, Toast, useAccounts } from '../components/ui';
import { date, dateTime, money, todayISO, DOC_LABEL } from '../lib/format';

interface Line { itemId?: string | null; description: string; quantity: string; unitPrice: string; discountPct: string; accountId: string; taxRateId: string; dimensions: Record<string, string> }
const blankLine = (accountId = ''): Line => ({ description: '', quantity: '1', unitPrice: '', discountPct: '', accountId, taxRateId: '', dimensions: {} });

const isSales = (t: string) => t === 'INVOICE' || t === 'CREDIT_NOTE';

export default function DocumentEditor() {
  const { id, type: newType } = useParams();
  const base = useEntityApi();
  const { entity, can } = useSession();
  const nav = useNavigate();
  const qc = useQueryClient();
  const existing = useQuery({ queryKey: ['document', id], queryFn: () => get(`/api/documents/${id}`), enabled: !!id });
  const doc = existing.data;
  const type: string = doc?.type ?? newType ?? 'INVOICE';
  const editable = !doc || ['DRAFT', 'AWAITING_APPROVAL'].includes(doc.status);
  const { data: contacts } = useContacts(isSales(type) ? 'customers' : 'suppliers');
  const { data: items } = useQuery({ queryKey: ['items'], queryFn: () => get<any[]>('/api/items') });
  const { data: dims } = useDimensions();
  const { data: accounts } = useAccounts();
  const activeDims = (dims ?? []).filter((d) => d.status === 'ACTIVE');

  const [form, setForm] = useState({ contactId: '', date: todayISO(), dueDate: '', number: '', reference: '', currency: entity.functional_currency, fxRate: '', lineAmountType: 'EXCLUSIVE', notes: '' });
  const [lines, setLines] = useState<Line[]>([blankLine(), blankLine()]);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);

  useEffect(() => {
    if (!doc) return;
    setForm({ contactId: doc.contact_id, date: doc.date, dueDate: doc.due_date ?? '', number: doc.number ?? '', reference: doc.reference ?? '', currency: doc.currency.trim(), fxRate: doc.fx_rate, lineAmountType: doc.line_amount_type, notes: doc.notes ?? '' });
    setLines(doc.lines.map((l: any) => ({ itemId: l.item_id, description: l.description ?? '', quantity: trimDec(l.quantity), unitPrice: trimDec(l.unit_price), discountPct: dec(l.discount_pct).isZero() ? '' : trimDec(l.discount_pct), accountId: l.account_id ?? '', taxRateId: l.tax_rate_id ?? '', dimensions: l.dimensions ?? {} })));
  }, [doc]);

  // contact defaults: due date from terms, default account and currency
  const pickContact = (cid: string) => {
    const c = contacts?.find((x) => x.id === cid);
    const terms = c?.payment_terms_days ?? 30;
    setForm((f) => ({ ...f, contactId: cid, dueDate: f.dueDate || (type === 'INVOICE' || type === 'BILL' ? addDays(f.date, terms) : ''), currency: c?.currency?.trim() || f.currency }));
    const acct = isSales(type) ? c?.default_sales_account_id : c?.default_purchase_account_id;
    if (acct) setLines((ls) => ls.map((l) => (l.accountId ? l : { ...l, accountId: acct })));
  };

  const payload = (action: string) => ({
    type, contactId: form.contactId, date: form.date, dueDate: form.dueDate || null, number: form.number || null, reference: form.reference || null,
    currency: form.currency, fxRate: form.currency !== entity.functional_currency ? form.fxRate : undefined, lineAmountType: form.lineAmountType, notes: form.notes || null,
    lines: lines.filter((l) => l.unitPrice || l.description).map((l) => ({ itemId: l.itemId || null, description: l.description || null, quantity: l.quantity || '1', unitPrice: l.unitPrice || '0', discountPct: l.discountPct || '0', accountId: l.accountId || null, taxRateId: l.taxRateId || null, dimensions: l.dimensions })),
    action,
  });

  // UX 6: live journal preview + totals from the server (exact decimals)
  const previewKey = JSON.stringify(payload('save'));
  const preview = useQuery({
    queryKey: ['preview', base, previewKey], enabled: editable && !!form.contactId,
    queryFn: () => post(`${base}/documents/preview`, JSON.parse(previewKey)), placeholderData: (p) => p,
  });
  const totals = editable ? preview.data : doc;

  const save = async (action: 'save' | 'submit' | 'approve') => {
    setBusy(true); setErr(null);
    try {
      const out = doc ? await put(`/api/documents/${doc.id}`, payload(action)) : await post(`${base}/documents`, payload(action));
      qc.invalidateQueries();
      setToast(action === 'approve' ? 'Approved and posted' : action === 'submit' ? 'Submitted for approval' : 'Saved');
      if (!doc) nav(`/documents/${out.id}`, { replace: true });
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true); setErr(null);
    try { await fn(); qc.invalidateQueries(); setToast(msg); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pickItem = (i: number, itemId: string) => {
    const it = items?.find((x) => x.id === itemId);
    if (!it) return setLine(i, { itemId: null });
    setLine(i, { itemId, description: it.description ?? it.name, unitPrice: (isSales(type) ? it.sales_price : it.purchase_price) ?? '', accountId: (isSales(type) ? it.sales_account_id : it.purchase_account_id) ?? lines[i].accountId, taxRateId: it.tax_rate_id ?? '' });
  };

  if (id && existing.isLoading) return <div className="empty">Loading…</div>;
  if (existing.error) return <ErrorBox error={existing.error} />;
  const perm = isSales(type) ? 'sales' : 'purchases';
  const label = DOC_LABEL[type];
  const ccy = form.currency;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="small muted"><Link to={isSales(type) ? '/sales' : '/purchases'}>{isSales(type) ? 'Sales' : 'Purchases'}</Link> ›</div>
          <h1>{doc ? `${label} ${doc.number ?? doc.reference ?? ''}` : `New ${label.toLowerCase()}`} {doc && <Status s={doc.status} overdue={doc.due_date && doc.due_date < todayISO() && ['AWAITING_PAYMENT', 'PARTIALLY_PAID'].includes(doc.status)} />}</h1>
        </div>
        <div className="row">
          {editable && can(`${perm}.edit`) && <button disabled={busy} onClick={() => save('save')}>Save draft</button>}
          {editable && can(`${perm}.edit`) && doc?.status !== 'AWAITING_APPROVAL' && <button disabled={busy} onClick={() => save('submit')}>Submit for approval</button>}
          {editable && can(`${perm}.approve`) && <button className="primary" disabled={busy} onClick={() => save('approve')}>Approve</button>}
          {doc && ['AWAITING_PAYMENT', 'PARTIALLY_PAID'].includes(doc.status) && (type === 'INVOICE' || type === 'BILL') && can('payments.record') &&
            <button className="primary" onClick={() => setPayOpen(true)}>Record payment</button>}
          {doc && ['AWAITING_PAYMENT', 'PARTIALLY_PAID'].includes(doc.status) && (type === 'CREDIT_NOTE' || type === 'SUPPLIER_CREDIT') &&
            <button className="primary" onClick={() => setCreditOpen(true)}>Apply credit</button>}
          {doc?.status === 'AWAITING_PAYMENT' && can(`${perm}.approve`) && Number(doc.amount_paid) === 0 && Number(doc.amount_credited) === 0 &&
            <button className="danger" disabled={busy} onClick={() => confirmThen(`Void ${label.toLowerCase()}? This posts a reversing journal.`, () => act(() => post(`/api/documents/${doc.id}/void`), 'Voided'))}>Void</button>}
          {doc && editable && can(`${perm}.edit`) &&
            <button className="danger" disabled={busy} onClick={() => confirmThen('Delete this draft?', () => act(async () => { await del(`/api/documents/${doc.id}`); nav(isSales(type) ? '/sales' : '/purchases'); }, 'Deleted'))}>Delete</button>}
        </div>
      </div>
      <ErrorBox error={err} />
      {doc?.duplicates?.length > 0 && <div className="alert warn">Possible duplicate of {doc.duplicates.map((d: any) => <Link key={d.id} to={`/documents/${d.id}`}> {d.number ?? 'bill'} ({date(d.date)}, {money(d.total)})</Link>)}</div>}

      <div className="panel">
        <div className="form-grid">
          <label className="field"><span>{isSales(type) ? 'Customer' : 'Supplier'}</span>
            {editable ? <ContactSelect aria-label="Contact" type={isSales(type) ? 'customers' : 'suppliers'} value={form.contactId} onChange={pickContact} /> : <Link to={`/contacts/${doc.contact_id}`}>{doc.contact_name}</Link>}
          </label>
          <label className="field"><span>Date</span>{editable ? <DateInput aria-label="Date" value={form.date} onChange={(v) => setForm({ ...form, date: v })} /> : date(doc.date)}</label>
          {(type === 'INVOICE' || type === 'BILL') && <label className="field"><span>Due date</span>{editable ? <DateInput aria-label="Due date" value={form.dueDate} onChange={(v) => setForm({ ...form, dueDate: v })} /> : date(doc.due_date)}</label>}
          <label className="field"><span>{isSales(type) ? 'Number' : 'Supplier invoice #'}</span>{editable ? <input value={form.number} placeholder={isSales(type) ? 'Auto' : ''} onChange={(e) => setForm({ ...form, number: e.target.value })} /> : (doc.number ?? '—')}</label>
          <label className="field"><span>Reference</span>{editable ? <input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /> : (doc.reference ?? '—')}</label>
          <label className="field"><span>Currency</span>{editable && !doc ? <input value={form.currency} maxLength={3} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} /> : ccy}</label>
          {ccy !== entity.functional_currency && <label className="field"><span>Rate ({entity.functional_currency} per {ccy})</span>{editable ? <AmountInput value={form.fxRate} onChange={(v) => setForm({ ...form, fxRate: v })} /> : doc.fx_rate}</label>}
          <label className="field"><span>Amounts are</span>
            {editable ? <select value={form.lineAmountType} onChange={(e) => setForm({ ...form, lineAmountType: e.target.value })}><option value="EXCLUSIVE">Tax exclusive</option><option value="INCLUSIVE">Tax inclusive</option><option value="NO_TAX">No tax</option></select>
              : ({ EXCLUSIVE: 'Tax exclusive', INCLUSIVE: 'Tax inclusive', NO_TAX: 'No tax' } as any)[doc.line_amount_type]}
          </label>
        </div>
      </div>

      <div className="panel flush table-wrap">
        <table className="line-grid">
          <thead><tr><th style={{ width: 140 }}>Item</th><th>Description</th><th className="num" style={{ width: 80 }}>Qty</th><th className="num" style={{ width: 110 }}>Price</th><th className="num" style={{ width: 70 }}>Disc %</th><th style={{ width: 200 }}>Account</th><th style={{ width: 150 }}>Tax</th>
            {activeDims.map((d) => <th key={d.id} style={{ width: 130 }}>{d.name}</th>)}<th className="num" style={{ width: 110 }}>Amount</th>{editable && <th style={{ width: 30 }}></th>}</tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} onKeyDown={(e) => { if (editable && e.key === 'Enter' && i === lines.length - 1 && (e.target as HTMLElement).tagName === 'INPUT') setLines([...lines, blankLine(l.accountId)]); }}>
                <td>{editable ? <select aria-label="Item" value={l.itemId ?? ''} onChange={(e) => pickItem(i, e.target.value)}><option value=""></option>{(items ?? []).map((it) => <option key={it.id} value={it.id}>{it.code}</option>)}</select> : (items?.find((x) => x.id === l.itemId)?.code ?? '')}</td>
                <td>{editable ? <input aria-label="Description" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /> : l.description}</td>
                <td className="num">{editable ? <AmountInput aria-label="Quantity" value={l.quantity} onChange={(v) => setLine(i, { quantity: v })} /> : Number(l.quantity)}</td>
                <td className="num">{editable ? <AmountInput aria-label="Unit price" value={l.unitPrice} onChange={(v) => setLine(i, { unitPrice: v })} /> : money(l.unitPrice)}</td>
                <td className="num">{editable ? <AmountInput aria-label="Discount" value={l.discountPct} onChange={(v) => setLine(i, { discountPct: v })} /> : (l.discountPct || '')}</td>
                <td>{editable ? <AccountSelect aria-label="Account" value={l.accountId} onChange={(v) => setLine(i, { accountId: v })} /> : (() => { const a = accounts?.find((x) => x.id === l.accountId); return a ? `${a.code} · ${a.name}` : ''; })()}</td>
                <td>{editable ? <TaxSelect aria-label="Tax rate" value={l.taxRateId} onChange={(v) => setLine(i, { taxRateId: v })} /> : ''}</td>
                {activeDims.map((d) => (
                  <td key={d.id}>{editable ? (
                    <select aria-label={d.name} value={l.dimensions[d.id] ?? ''} onChange={(e) => { const dm = { ...l.dimensions }; if (e.target.value) dm[d.id] = e.target.value; else delete dm[d.id]; setLine(i, { dimensions: dm }); }}>
                      <option value=""></option>{d.values.filter((v: any) => v.status === 'ACTIVE').map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>) : (d.values.find((v: any) => v.id === l.dimensions[d.id])?.name ?? '')}</td>
                ))}
                <td className="num"><Money v={totals?.lines?.[lines.filter((x, j) => j <= i && (x.unitPrice || x.description)).length - 1]?.lineAmount ?? doc?.lines?.[i]?.line_amount ?? ''} /></td>
                {editable && <td><button className="link" aria-label="Remove line" onClick={() => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : [blankLine()])}>✕</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
        {editable && <div style={{ padding: 8 }}><button onClick={() => setLines([...lines, blankLine(lines[lines.length - 1]?.accountId)])}>+ Add line</button> <span className="small muted">Enter on the last line adds another · arithmetic works in number fields (e.g. 12*3.5)</span></div>}
      </div>

      <div className="grid-2">
        <div className="stack">
          {editable && <label className="field"><span>Notes</span><textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>}
          <details className="preview" open={!editable}>
            <summary>Journal preview</summary>
            <JournalTable lines={editable ? (preview.data?.journal ?? []) : (doc.journal?.lines ?? [])} posted={!editable} />
            {doc?.journal && <Link to={`/journals/${doc.journal.id}`} className="small">Open journal #{doc.journal.number}</Link>}
          </details>
        </div>
        <div className="panel">
          <table>
            <tbody>
              <tr><td>Subtotal</td><td className="num"><Money v={totals?.subtotal} ccy={ccy} /></td></tr>
              <tr><td>Tax</td><td className="num"><Money v={totals?.taxTotal ?? totals?.tax_total} ccy={ccy} /></td></tr>
              <tr className="total"><td>Total</td><td className="num"><Money v={totals?.total} ccy={ccy} /></td></tr>
              {doc && Number(doc.amount_paid) > 0 && <tr><td>Paid</td><td className="num"><Money v={doc.amount_paid} ccy={ccy} /></td></tr>}
              {doc && Number(doc.amount_credited) > 0 && <tr><td>Credited</td><td className="num"><Money v={doc.amount_credited} ccy={ccy} /></td></tr>}
              {doc && !editable && <tr className="total"><td>{isSales(type) && type === 'INVOICE' ? 'Amount due' : 'Remaining'}</td><td className="num"><Money v={doc.amount_due} ccy={ccy} /></td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {doc && (doc.payments.length > 0 || doc.credits.length > 0) && (
        <div className="panel">
          <h2>Payments and credits</h2>
          <table>
            <tbody>
              {doc.payments.map((p: any) => (
                <tr key={p.id}><td>{date(p.date)}</td><td>Payment {p.reference ? `· ${p.reference}` : ''} <Status s={p.status === 'VOIDED' ? 'VOIDED' : 'POSTED'} /></td><td className="num"><Money v={p.amount} /></td>
                  <td className="num">{p.status === 'POSTED' && can('payments.record') && <button className="link" onClick={() => confirmThen('Void this payment? The invoice will reopen.', () => act(() => post(`/api/payments/${p.id}/void`), 'Payment voided'))}>Void</button>}</td></tr>
              ))}
              {doc.credits.map((c: any) => (
                <tr key={c.id}><td>{date(c.date)}</td><td>Credit {c.credit_number} → {c.document_number}</td><td className="num"><Money v={c.amount} /></td><td></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {doc && <History history={doc.history} objectId={doc.id} />}
      {payOpen && doc && <PaymentModal doc={doc} onClose={() => setPayOpen(false)} onDone={() => { setPayOpen(false); qc.invalidateQueries(); setToast('Payment recorded'); }} />}
      {creditOpen && doc && <CreditModal doc={doc} onClose={() => setCreditOpen(false)} onDone={() => { setCreditOpen(false); qc.invalidateQueries(); setToast('Credit applied'); }} />}
      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}

export function confirmThen(message: string, fn: () => void) {
  // eslint-disable-next-line no-alert
  if (window.confirm(message)) fn();
}

export function JournalTable({ lines, posted }: { lines: any[]; posted?: boolean }) {
  if (!lines.length) return <div className="small muted">Add a contact, amounts and accounts to see the journal.</div>;
  const dr = (l: any) => posted ? l.base_debit : l.baseDebit;
  const cr = (l: any) => posted ? l.base_credit : l.baseCredit;
  return (
    <table>
      <thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}><td>{posted ? `${l.account_code} · ${l.account_name}` : `${l.accountCode} · ${l.accountName}`}</td>
            <td className="num">{Number(dr(l)) ? money(dr(l)) : ''}</td><td className="num">{Number(cr(l)) ? money(cr(l)) : ''}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

export function History({ history, objectId }: { history: any[]; objectId: string }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const notes = useQuery({ queryKey: ['notes', objectId], queryFn: () => get<any[]>(`/api/notes?objectType=document&objectId=${objectId}`) });
  const events = useMemo(() => [
    ...history.map((h) => ({ at: h.at, who: h.actor_name, text: h.action.replace(/^document\./, '').replace(/_/g, ' ') })),
    ...(notes.data ?? []).map((n) => ({ at: n.created_at, who: n.author_name, text: `note: ${n.body}` })),
  ].sort((a, b) => a.at.localeCompare(b.at)), [history, notes.data]);
  const add = async () => { if (!note.trim()) return; await post('/api/notes', { objectType: 'document', objectId, body: note }); setNote(''); qc.invalidateQueries({ queryKey: ['notes', objectId] }); };
  return (
    <div className="panel">
      <h2>History and notes</h2>
      <table><tbody>{events.map((e, i) => <tr key={i}><td className="small muted" style={{ width: 180 }}>{dateTime(e.at)}</td><td className="small">{e.who ?? 'System'}</td><td>{e.text}</td></tr>)}</tbody></table>
      <div className="row" style={{ marginTop: 8 }}><input placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} className="grow" style={{ flex: 1, width: 'auto' }} /><button onClick={add}>Add note</button></div>
    </div>
  );
}

function PaymentModal({ doc, onClose, onDone }: { doc: any; onClose: () => void; onDone: () => void }) {
  const base = useEntityApi();
  const { entity } = useSession();
  const banks = useQuery({ queryKey: ['banks', base], queryFn: () => get<any[]>(`${base}/bank-accounts`) });
  const eligible = (banks.data ?? []).filter((b) => b.currency.trim() === doc.currency.trim());
  const [f, setF] = useState({ date: todayISO(), amount: doc.amount_due, bankAccountId: '', reference: '', fxRate: '' });
  useEffect(() => { if (!f.bankAccountId && eligible[0]) setF((x) => ({ ...x, bankAccountId: eligible[0].id })); }, [eligible, f.bankAccountId]);
  const [err, setErr] = useState<unknown>(null);
  const foreign = doc.currency.trim() !== entity.functional_currency;
  const submit = async () => {
    setErr(null);
    try {
      const allocate = Number(f.amount) > Number(doc.amount_due) ? doc.amount_due : f.amount;
      await post(`${base}/payments`, { type: doc.type === 'INVOICE' ? 'RECEIVE' : 'SPEND', contactId: doc.contact_id, date: f.date, bankAccountId: f.bankAccountId, amount: f.amount, reference: f.reference || null, fxRate: foreign ? f.fxRate : undefined, allocations: [{ documentId: doc.id, amount: allocate }] });
      onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={doc.type === 'INVOICE' ? 'Record payment received' : 'Record payment made'} onClose={onClose}>
      <div className="stack">
        <div className="form-grid">
          <label className="field"><span>Amount ({doc.currency})</span><AmountInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></label>
          <label className="field"><span>Date</span><DateInput value={f.date} onChange={(v) => setF({ ...f, date: v })} /></label>
          <label className="field"><span>Paid {doc.type === 'INVOICE' ? 'into' : 'from'}</span>
            <select value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: e.target.value })}>{eligible.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          {foreign && <label className="field"><span>Rate ({entity.functional_currency} per {doc.currency})</span><AmountInput value={f.fxRate} onChange={(v) => setF({ ...f, fxRate: v })} /></label>}
          <label className="field"><span>Reference</span><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
        </div>
        {eligible.length === 0 && <div className="alert warn">No bank account in {doc.currency}. Add one on the Bank page.</div>}
        {Number(f.amount) > Number(doc.amount_due) && <div className="alert warn">{money(Number(f.amount) - Number(doc.amount_due))} more than the amount due will be held as a {doc.type === 'INVOICE' ? 'customer credit' : 'supplier prepayment'}.</div>}
        <ErrorBox error={err} />
        <div className="row"><button className="primary" onClick={submit} disabled={!f.bankAccountId}>Record payment</button><button onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}

function CreditModal({ doc, onClose, onDone }: { doc: any; onClose: () => void; onDone: () => void }) {
  const base = useEntityApi();
  const target = doc.type === 'CREDIT_NOTE' ? 'INVOICE' : 'BILL';
  const open = useQuery({ queryKey: ['open-docs', base, doc.contact_id, target], queryFn: () => get(`${base}/documents?type=${target}&status=OPEN&contactId=${doc.contact_id}`) });
  const [sel, setSel] = useState('');
  const [amount, setAmount] = useState(doc.amount_due);
  const [err, setErr] = useState<unknown>(null);
  const submit = async () => {
    setErr(null);
    try { await post(`/api/documents/${doc.id}/allocate`, { documentId: sel, amount }); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title="Apply credit" onClose={onClose}>
      <div className="stack">
        <label className="field"><span>Apply to</span>
          <select value={sel} onChange={(e) => { setSel(e.target.value); const d = open.data?.items.find((x: any) => x.id === e.target.value); if (d) setAmount(Number(d.amount_due) < Number(doc.amount_due) ? d.amount_due : doc.amount_due); }}>
            <option value="">Choose…</option>
            {(open.data?.items ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.number ?? d.reference} · due {money(d.amount_due)}</option>)}
          </select></label>
        <label className="field"><span>Amount</span><AmountInput value={amount} onChange={setAmount} /></label>
        {open.data?.items.length === 0 && <div className="alert warn">This contact has no open {target.toLowerCase()}s.</div>}
        <ErrorBox error={err} />
        <div className="row"><button className="primary" onClick={submit} disabled={!sel}>Apply</button><button onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}
