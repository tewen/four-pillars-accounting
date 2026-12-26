// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

export interface ComboOption { id: string; label: string; group?: string }

/** Compares names the way the API does when it checks that a contact is unique. */
export const sameName = (a: string, b: string) => clean(a) === clean(b);
const clean = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * A text box that filters a list as you type. Every typed word must appear somewhere in the label.
 * Text that was not picked from the list is discarded on leaving, so what is shown is what is saved.
 * With onCreate, a name that is not in the list can be added.
 */
export function Combobox({ label, value, options, onChange, onCreate, createLabel = (n) => `+ Add “${n}”`, placeholder, disabled }: {
  label: string; value: string; options: ComboOption[] | undefined; onChange: (id: string) => void;
  onCreate?: (name: string) => void; createLabel?: (name: string) => string; placeholder?: string; disabled?: boolean;
}) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null); // null: not typing, so show the selection
  const [active, setActive] = useState(0);

  const words = clean(text ?? '').split(' ');
  const matches = (options ?? []).filter((o) => words.every((w) => o.label.toLowerCase().includes(w)));
  const name = (text ?? '').trim().replace(/\s+/g, ' ');
  const canCreate = !!onCreate && !!options && !!name && !options.some((o) => sameName(o.label, name));
  const count = matches.length + (canCreate ? 1 : 0);

  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    if (open) return;
    setActive(Math.max(0, (options ?? []).findIndex((o) => o.id === value)));
    setOpen(true);
  };
  const close = () => { setOpen(false); setText(null); };
  const pick = (i: number) => {
    if (i < matches.length) onChange(matches[i].id); else if (canCreate) onCreate!(name);
    close();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) show(); else if (count) setActive((active + (e.key === 'ArrowDown' ? 1 : count - 1)) % count);
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (count) pick(active);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    }
  };
  const option = (i: number, content: string, className = '') => (
    <div key={i} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={`combo-option ${className}`}
      onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>{content}</div>
  );

  return (
    <div className="combo">
      <label className="field"><span>{label}</span>
        <input role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={open && count ? `${listId}-${active}` : undefined}
          autoComplete="off" placeholder={placeholder} disabled={disabled}
          value={text ?? options?.find((o) => o.id === value)?.label ?? ''}
          onFocus={(e) => { e.target.select(); show(); }} onClick={show} onBlur={close} onKeyDown={onKeyDown}
          onChange={(e) => { setText(e.target.value); setActive(0); setOpen(true); if (!e.target.value && value) onChange(''); }} />
      </label>
      {open && (
        <div className="combo-list" id={listId} ref={listRef} role="listbox" aria-label={label} onMouseDown={(e) => e.preventDefault()}>
          {matches.flatMap((o, i) => [
            o.group && o.group !== matches[i - 1]?.group ? <div key={o.group} role="presentation" className="combo-group">{o.group}</div> : null,
            option(i, o.label),
          ])}
          {canCreate && option(matches.length, createLabel(name), 'combo-create')}
          {count === 0 && <div className="combo-group">{options ? 'No matches' : 'Loading…'}</div>}
        </div>
      )}
    </div>
  );
}
