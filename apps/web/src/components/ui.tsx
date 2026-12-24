// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { parseDateShortcut, evalArithmetic } from '@fourpillars/ledger';
import { money, todayISO, STATUS_LABEL } from '../lib/format';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="row between" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button className="link" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Money({ v, ccy, className }: { v: string | number | null | undefined; ccy?: string; className?: string }) {
  return <span className={`num ${className ?? ''}`}>{money(v, ccy)}</span>;
}

export function Status({ s, overdue }: { s: string; overdue?: boolean }) {
  if (overdue) return <span className="badge overdue">Overdue</span>;
  return <span className={`badge ${s}`}>{STATUS_LABEL[s] ?? s}</span>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="alert" role="alert">{(error as Error).message}</div>;
}

/** UX 4: date shortcuts (t, tom, yes, +3d, +1m, next fri, *12). Resolves on blur/Enter. */
export function DateInput({ value, onChange, ...rest }: { value: string; onChange: (v: string) => void; placeholder?: string; required?: boolean; 'aria-label'?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const resolve = () => {
    const v = parseDateShortcut(text, todayISO());
    if (v) { onChange(v); setText(v); } else if (!text) onChange(''); else setText(value);
  };
  return (
    <input {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={resolve}
      onKeyDown={(e) => { if (e.key === 'Enter') { resolve(); } }} title="Shortcuts: t, tom, yes, +7d, +1m, next fri, *15" />
  );
}

/** UX 4: arithmetic in numeric fields (e.g. 12*3.5+10). Evaluates on blur. */
export function AmountInput({ value, onChange, ...rest }: { value: string; onChange: (v: string) => void; placeholder?: string; 'aria-label'?: string; disabled?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const resolve = () => {
    if (!text.trim()) { onChange(''); return; }
    const v = evalArithmetic(text);
    if (v !== null) { onChange(v); setText(v); } else setText(value);
  };
  return <input {...rest} className="num" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={resolve} onKeyDown={(e) => e.key === 'Enter' && resolve()} />;
}

export function useAccounts() {
  return useQuery({ queryKey: ['accounts'], queryFn: () => get<any[]>('/api/accounts') });
}
export function useContacts(type?: 'customers' | 'suppliers') {
  return useQuery({ queryKey: ['contacts', type ?? 'all'], queryFn: () => get<any[]>(`/api/contacts${type ? `?type=${type}` : ''}`) });
}
export function useTaxRates() {
  return useQuery({ queryKey: ['tax-rates'], queryFn: () => get<any[]>('/api/tax-rates') });
}
export function useDimensions() {
  return useQuery({ queryKey: ['dimensions'], queryFn: () => get<any[]>('/api/dimensions') });
}

export function AccountSelect({ value, onChange, types, allowEmpty = true, ...rest }: { value: string | null | undefined; onChange: (v: string) => void; types?: string[]; allowEmpty?: boolean; 'aria-label'?: string }) {
  const { data } = useAccounts();
  const list = (data ?? []).filter((a) => !types || types.includes(a.type));
  const groups = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].filter((t) => list.some((a) => a.type === t));
  return (
    <select {...rest} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">Choose account…</option>}
      {groups.map((g) => (
        <optgroup key={g} label={g[0] + g.slice(1).toLowerCase()}>
          {list.filter((a) => a.type === g).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function TaxSelect({ value, onChange, ...rest }: { value: string | null | undefined; onChange: (v: string) => void; 'aria-label'?: string }) {
  const { data } = useTaxRates();
  return (
    <select {...rest} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">No tax</option>
      {(data ?? []).filter((t) => t.status === 'ACTIVE' && t.components.length).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
    </select>
  );
}

export function ContactSelect({ value, onChange, type, ...rest }: { value: string; onChange: (v: string) => void; type?: 'customers' | 'suppliers'; 'aria-label'?: string }) {
  const { data } = useContacts(type);
  return (
    <select {...rest} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose contact…</option>
      {(data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}

export function Toast({ message, onDone }: { message: string | null; onDone: () => void }) {
  const t = useRef<number>(undefined);
  useEffect(() => {
    if (!message) return;
    t.current = window.setTimeout(onDone, 3500);
    return () => window.clearTimeout(t.current);
  }, [message, onDone]);
  return message ? <div className="toast" role="status">{message}</div> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
