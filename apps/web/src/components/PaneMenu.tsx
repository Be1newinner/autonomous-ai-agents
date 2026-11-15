'use client';
import { useEffect, useRef, useState } from 'react';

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

/** "⋯" menu on a pane: size, move, hide. */
export function PaneMenu({ c }: { c: PaneLayoutControls }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const item = (label: string, fn: (() => void) | undefined, hint?: string) => (
    <button
      type="button"
      disabled={!fn}
      onClick={() => {
        fn?.();
        setOpen(false);
      }}
      className="flex w-full items-center justify-between gap-4 rounded px-2 py-1 text-left text-xs hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {label}
      {hint && <span className="text-[10px] text-muted">{hint}</span>}
    </button>
  );

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Layout: size, move, hide"
        className="no-drag rounded-md px-2 py-1 text-xs text-muted hover:bg-white/5 hover:text-fg"
      >
        ⋯
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-line bg-panel-2 p-1 shadow-xl">
          {c.onGrow || c.onShrink ? (
            <>
              {item('Bigger', c.size !== undefined && c.size < 3 ? c.onGrow : undefined, c.size ? `${c.size}/3` : undefined)}
              {item('Smaller', c.size !== undefined && c.size > 1 ? c.onShrink : undefined)}
              <div className="my-1 border-t border-line" />
            </>
          ) : null}
          {(c.onMoveLeft || c.onMoveRight) && (
            <>
              {item('Move left', c.onMoveLeft)}
              {item('Move right', c.onMoveRight)}
              <div className="my-1 border-t border-line" />
            </>
          )}
          {item('Hide', c.onHide)}
          {c.draggable && <p className="px-2 pt-1 text-[10px] text-muted">Tip: drag a pane by its header to move it.</p>}
        </div>
      )}
    </div>
  );
}
