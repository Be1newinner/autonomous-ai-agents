'use client';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import type { Arrange } from '@/lib/gridFit';

export interface PaneLayoutControls {
  size?: 1 | 2 | 3;
  onGrow?: () => void;
  onShrink?: () => void;
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  onHide: () => void;
  /** Drag the pane by its header to reorder (developer panes). */
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
  /** How all the developer panes are arranged, and how to change it. */
  arrange?: Arrange;
  onArrange?: (a: Arrange) => void;
}

/** `checked` makes the item one of a set of choices, ticked when it is the current one. */
export type MenuItem = { label: string; onClick?: () => void; hint?: string; danger?: boolean; checked?: boolean } | { heading: string } | 'divider';

export const ARRANGE_LABELS: Record<Arrange, { label: string; hint: string }> = {
  auto: { label: 'Auto grid', hint: 'fits the window' },
  columns: { label: 'Side by side', hint: 'tall columns' },
  rows: { label: 'Stacked', hint: 'full-width rows' },
};

/** The menu items for a pane's size, position and visibility. */
export function layoutItems(c: PaneLayoutControls): MenuItem[] {
  const items: MenuItem[] = [];
  if (c.onArrange) {
    items.push({ heading: 'Arrange all panes' });
    for (const a of ['auto', 'columns', 'rows'] as const) {
      const { label, hint } = ARRANGE_LABELS[a];
      items.push({ label, hint, checked: c.arrange === a, onClick: () => c.onArrange!(a) });
    }
    items.push('divider');
  }
  // Pane sizes only apply to the automatic grid; side by side and stacked panes are resized by their borders.
  if ((c.onGrow || c.onShrink) && (c.arrange ?? 'auto') === 'auto') {
    items.push(
      { label: 'Bigger', onClick: c.size !== undefined && c.size < 3 ? c.onGrow : undefined, hint: c.size ? `${c.size}/3` : undefined },
      { label: 'Smaller', onClick: c.size !== undefined && c.size > 1 ? c.onShrink : undefined },
      'divider',
    );
  }
  if (c.onMoveLeft || c.onMoveRight) {
    const stacked = c.arrange === 'rows';
    items.push({ label: stacked ? 'Move up' : 'Move left', onClick: c.onMoveLeft }, { label: stacked ? 'Move down' : 'Move right', onClick: c.onMoveRight }, 'divider');
  }
  items.push({ label: 'Close pane', onClick: c.onHide, hint: 'agent keeps running' });
  return items;
}

/** "⋯" menu on a pane: the less frequent actions, plus size, move and close. */
export function PaneMenu({ items, tip }: { items: MenuItem[]; tip?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  // Drop dividers that would lead, trail or double up.
  const clean = items.filter((it, i, all) => it !== 'divider' || (i > 0 && i < all.length - 1 && all[i - 1] !== 'divider'));

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="More: history, diff, editor, settings, pane layout"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        className="no-drag inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
      >
        <Icon name="more" size={15} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-52 rounded-lg border border-line bg-panel-2 p-1 shadow-xl">
          {clean.map((it, i) =>
            it === 'divider' ? (
              <div key={i} className="my-1 border-t border-line" />
            ) : 'heading' in it ? (
              <p key={i} className="px-2 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                {it.heading}
              </p>
            ) : (
              <button
                key={i}
                type="button"
                role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
                aria-checked={it.checked}
                disabled={!it.onClick}
                onClick={() => {
                  it.onClick?.();
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-4 rounded px-2 py-1 text-left text-xs hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-30 disabled:hover:bg-transparent ${it.danger ? 'text-red-300' : ''}`}
              >
                <span className="flex items-center gap-1.5">
                  {it.checked !== undefined && (
                    <span aria-hidden className={`w-3 text-center ${it.checked ? 'text-violet-400' : 'text-transparent'}`}>
                      ✓
                    </span>
                  )}
                  {it.label}
                </span>
                {it.hint && <span className="text-[10px] text-muted">{it.hint}</span>}
              </button>
            ),
          )}
          {tip && <p className="px-2 pt-1 text-[10px] text-muted">{tip}</p>}
        </div>
      )}
    </div>
  );
}
