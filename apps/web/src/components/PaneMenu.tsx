'use client';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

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
}

export type MenuItem = { label: string; onClick?: () => void; hint?: string; danger?: boolean } | 'divider';

/** The menu items for a pane's size, position and visibility. */
export function layoutItems(c: PaneLayoutControls): MenuItem[] {
  const items: MenuItem[] = [];
  if (c.onGrow || c.onShrink) {
    items.push(
      { label: 'Bigger', onClick: c.size !== undefined && c.size < 3 ? c.onGrow : undefined, hint: c.size ? `${c.size}/3` : undefined },
      { label: 'Smaller', onClick: c.size !== undefined && c.size > 1 ? c.onShrink : undefined },
      'divider',
    );
  }
  if (c.onMoveLeft || c.onMoveRight) items.push({ label: 'Move left', onClick: c.onMoveLeft }, { label: 'Move right', onClick: c.onMoveRight }, 'divider');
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
        title="More: history, diff, editor, settings, layout"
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
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={!it.onClick}
                onClick={() => {
                  it.onClick?.();
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-4 rounded px-2 py-1 text-left text-xs hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-30 disabled:hover:bg-transparent ${it.danger ? 'text-red-300' : ''}`}
              >
                {it.label}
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
