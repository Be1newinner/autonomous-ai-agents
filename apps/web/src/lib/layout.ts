'use client';
import { useCallback, useEffect, useState } from 'react';
import { parseArrange, type Arrange } from './gridFit';

/**
 * Per-project window layout, remembered in this browser profile:
 * pane order, hidden panes, pane sizes, how the panes are arranged, and the sizes of the side panels.
 */
export interface Layout {
  /** Developer pane order (agent ids). Agents not listed go at the end. */
  order: string[];
  /** Hidden panes (agent ids, the Project Manager's included). */
  hidden: string[];
  /** Pane size: 1 = normal, 2 = double width, 3 = double width and height. */
  size: Record<string, 1 | 2 | 3>;
  /** Automatic grid, side by side (one row of columns) or stacked (one column of rows). */
  arrange: Arrange;
  /** Relative widths of the automatic grid's columns (dragged by their borders). Missing = 1. */
  colWeights: number[];
  /** Relative widths of the side by side columns, left to right. Missing = 1. */
  sideWeights: number[];
  /** Relative heights of the stacked rows, top to bottom. Missing = 1. */
  stackWeights: number[];
  commsWidth: number;
  commsHidden: boolean;
  sidebarWidth: number;
  sidebarHidden: boolean;
}

export const LIMITS = {
  comms: { min: 260, max: 640, def: 340 },
  sidebar: { min: 180, max: 420, def: 240 },
};

const DEFAULT: Layout = {
  order: [],
  hidden: [],
  size: {},
  arrange: 'auto',
  colWeights: [],
  sideWeights: [],
  stackWeights: [],
  commsWidth: LIMITS.comms.def,
  commsHidden: false,
  sidebarWidth: LIMITS.sidebar.def,
  sidebarHidden: false,
};

const keyFor = (projectId: string | null) => `crew.layout.${projectId ?? 'none'}`;

function load(projectId: string | null): Layout {
  try {
    const raw = localStorage.getItem(keyFor(projectId));
    if (raw) {
      const saved = { ...DEFAULT, ...JSON.parse(raw) } as Layout;
      return { ...saved, arrange: parseArrange(saved.arrange) };
    }
  } catch {}
  return DEFAULT;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function useLayout(projectId: string | null) {
  const [layout, setLayout] = useState<Layout>(DEFAULT);

  useEffect(() => setLayout(load(projectId)), [projectId]);

  const update = useCallback(
    (fn: (l: Layout) => Layout) =>
      setLayout((prev) => {
        const next = fn(prev);
        try {
          localStorage.setItem(keyFor(projectId), JSON.stringify(next));
        } catch {}
        return next;
      }),
    [projectId],
  );

  /** Applies the saved order to `ids` (new agents go last). */
  const ordered = useCallback(
    (ids: string[]) => {
      const pos = new Map(layout.order.map((id, i) => [id, i]));
      return [...ids].sort((a, b) => (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9));
    },
    [layout.order],
  );

  const actions = {
    /** Move a pane one step left (-1) or right (+1) among `ids`. */
    move(id: string, dir: -1 | 1, ids: string[]) {
      update((l) => {
        const list = orderedWith(l.order, ids);
        const i = list.indexOf(id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= list.length) return l;
        [list[i], list[j]] = [list[j]!, list[i]!];
        return { ...l, order: list };
      });
    },
    /** Drag and drop: put `id` where `targetId` is. */
    moveTo(id: string, targetId: string, ids: string[]) {
      if (id === targetId) return;
      update((l) => {
        const list = orderedWith(l.order, ids).filter((x) => x !== id);
        const at = list.indexOf(targetId);
        list.splice(at < 0 ? list.length : at, 0, id);
        return { ...l, order: list };
      });
    },
    hide: (id: string) => update((l) => ({ ...l, hidden: [...new Set([...l.hidden, id])] })),
    show: (id: string) => update((l) => ({ ...l, hidden: l.hidden.filter((x) => x !== id) })),
    showAll: () => update((l) => ({ ...l, hidden: [] })),
    grow: (id: string) => update((l) => ({ ...l, size: { ...l.size, [id]: Math.min(3, (l.size[id] ?? 1) + 1) as 1 | 2 | 3 } })),
    shrink: (id: string) => update((l) => ({ ...l, size: { ...l.size, [id]: Math.max(1, (l.size[id] ?? 1) - 1) as 1 | 2 | 3 } })),
    setColWeights: (w: number[]) => update((l) => ({ ...l, colWeights: w })),
    setSideWeights: (w: number[]) => update((l) => ({ ...l, sideWeights: w })),
    setStackWeights: (w: number[]) => update((l) => ({ ...l, stackWeights: w })),
    setArrange: (arrange: Arrange) => update((l) => ({ ...l, arrange })),
    setCommsWidth: (w: number) => update((l) => ({ ...l, commsWidth: clamp(Math.round(w), LIMITS.comms.min, LIMITS.comms.max) })),
    toggleComms: () => update((l) => ({ ...l, commsHidden: !l.commsHidden })),
    setSidebarWidth: (w: number) => update((l) => ({ ...l, sidebarWidth: clamp(Math.round(w), LIMITS.sidebar.min, LIMITS.sidebar.max) })),
    toggleSidebar: () => update((l) => ({ ...l, sidebarHidden: !l.sidebarHidden })),
    reset: () => update(() => DEFAULT),
  };

  return { layout, ordered, ...actions };
}

function orderedWith(order: string[], ids: string[]) {
  const pos = new Map(order.map((id, i) => [id, i]));
  return [...ids].sort((a, b) => (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9));
}

export type LayoutApi = ReturnType<typeof useLayout>;

/** A vertical drag handle that reports the pointer's x position while dragging. */
export function useHorizontalDrag(onMove: (clientX: number) => void) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => onMove(e.clientX);
    const up = () => setDragging(false);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [dragging, onMove]);
  return { dragging, start: (e: React.MouseEvent) => (e.preventDefault(), setDragging(true)) };
}
