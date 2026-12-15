'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentView } from '@crew/shared/types';
import type { LayoutApi } from '@/lib/layout';
import type { PaneLayoutControls } from './PaneMenu';
import { Button } from './ui';
import { fitColumns, lastPaneSpan } from '@/lib/gridFit';

const STORAGE_KEY = 'crew.pmHeightPct';
const MIN_PCT = 18;
const MAX_PCT = 82;
/** Panes touch: a 1px line (the grid's background) is all that separates them. */
const GRID_GAP = 1;
/** Narrowest a column may be dragged to, in px. */
const MIN_COL_PX = 220;
const DRAG_TYPE = 'application/x-crew-agent';

function loadPct() {
  try {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    if (v >= MIN_PCT && v <= MAX_PCT) return v;
  } catch {}
  return 40;
}

/**
 * Developers in a grid on top; the Project Manager (the Lead, the project's
 * main CLI) docked full-width at the bottom, with a draggable divider.
 * Panes can be resized, reordered (drag the header, or the ⋯ menu) and hidden.
 */
export function TeamLayout({
  lead,
  workers,
  renderPane,
  onAddWorker,
  lay,
  onDeselect,
}: {
  lead: AgentView | null;
  workers: AgentView[];
  renderPane: (a: AgentView, controls: PaneLayoutControls) => ReactNode;
  onAddWorker: () => void;
  lay: LayoutApi;
  /** When panes are picked from the agent list, closing a pane deselects it instead of hiding it. */
  onDeselect?: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [pct, setPct] = useState(40);
  const [dragging, setDragging] = useState(false);
  const [gridSize, setGridSize] = useState({ w: 0, h: 0 });
  const gridWidth = gridSize.w;
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [colDrag, setColDrag] = useState<number | null>(null);

  useEffect(() => setPct(loadPct()), []);

  // The grid's size decides the column count (see fitColumns), so panes never get too narrow.
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setGridSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [workers.length]);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      setPct(Math.min(MAX_PCT, Math.max(MIN_PCT, ((r.bottom - e.clientY) / r.height) * 100)));
    };
    const up = () => setDragging(false);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [dragging]);

  useEffect(() => {
    if (dragging) return;
    try {
      localStorage.setItem(STORAGE_KEY, String(Math.round(pct)));
    } catch {}
  }, [dragging, pct]);

  const { layout } = lay;
  const ids = workers.map((w) => w.id);
  const byId = new Map(workers.map((w) => [w.id, w]));
  const orderedIds = lay.ordered(ids);
  const shown = orderedIds.filter((id) => !layout.hidden.includes(id)).map((id) => byId.get(id)!);
  // The most readable grid for this many panes: 4 panes are 2x2, one fills the screen.
  const colCount = fitColumns(shown.length, gridSize.w, gridSize.h);
  // With every pane normal size, the last one widens to fill the last row.
  const allNormal = shown.every((a) => (layout.size[a.id] ?? 1) === 1);
  const fillSpan = allNormal ? lastPaneSpan(shown.length, colCount) : 1;
  const weights = Array.from({ length: colCount }, (_, i) => layout.colWeights[i] ?? 1);
  const weightTotal = weights.reduce((a, b) => a + b, 0);

  // Dragging the border between column `colDrag` and the next one moves width between those two columns.
  useEffect(() => {
    if (colDrag === null) return;
    const i = colDrag;
    const move = (e: MouseEvent) => {
      const el = grid.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const usable = r.width - GRID_GAP * (colCount - 1);
      const px = weights.map((w) => (usable * w) / weightTotal);
      const pairStart = px.slice(0, i).reduce((a, b) => a + b, 0) + GRID_GAP * i;
      const pair = px[i]! + px[i + 1]!;
      if (pair < MIN_COL_PX * 2) return;
      const left = Math.min(pair - MIN_COL_PX, Math.max(MIN_COL_PX, e.clientX - r.left - pairStart));
      const pairWeight = weights[i]! + weights[i + 1]!;
      const next = [...weights];
      next[i] = (pairWeight * left) / pair;
      next[i + 1] = pairWeight - next[i]!;
      lay.setColWeights(next);
    };
    const up = () => setColDrag(null);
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
  }, [colDrag, colCount, weights.join(','), lay.setColWeights]);

  /** Left edge (px) of the border after column `i`, centered in the gap. */
  const borderLeft = (i: number, width: number) => {
    const usable = width - GRID_GAP * (colCount - 1);
    const before = weights.slice(0, i + 1).reduce((a, b) => a + b, 0);
    return (usable * before) / weightTotal + GRID_GAP * i + GRID_GAP / 2;
  };

  const hiddenAgents = [...workers, ...(lead ? [lead] : [])].filter((a) => layout.hidden.includes(a.id));
  const leadHidden = Boolean(lead && layout.hidden.includes(lead.id));

  const controlsFor = (a: AgentView): PaneLayoutControls => {
    const i = shown.findIndex((x) => x.id === a.id);
    return {
      size: layout.size[a.id] ?? 1,
      onGrow: () => lay.grow(a.id),
      onShrink: () => lay.shrink(a.id),
      onMoveLeft: i > 0 ? () => lay.moveTo(a.id, shown[i - 1]!.id, ids) : undefined,
      onMoveRight: i >= 0 && i < shown.length - 1 ? () => lay.moveTo(shown[i + 1]!.id, a.id, ids) : undefined,
      onHide: () => (onDeselect ? onDeselect(a.id) : lay.hide(a.id)),
      draggable: true,
      onDragStart: (e) => {
        e.dataTransfer.setData(DRAG_TYPE, a.id);
        e.dataTransfer.effectAllowed = 'move';
      },
    };
  };

  const hiddenBar = hiddenAgents.length > 0 && (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-panel px-2 py-1 text-[11px]">
      <span className="text-muted">Hidden:</span>
      {hiddenAgents.map((a) => (
        <button key={a.id} onClick={() => lay.show(a.id)} className="rounded bg-white/5 px-1.5 py-0.5 hover:bg-white/10" style={{ color: a.color }} title="Show">
          {a.isLead ? 'Project Manager' : `@${a.handle}`} ↩
        </button>
      ))}
      <button onClick={lay.showAll} className="ml-auto text-muted hover:text-fg">
        Show all
      </button>
    </div>
  );

  const developers = (
    <div
      ref={grid}
      className="relative grid min-h-0 flex-1 auto-rows-fr gap-px bg-line"
      style={{ gridTemplateColumns: weights.map((w) => `minmax(0, ${w}fr)`).join(' '), gridAutoFlow: 'dense' }}
    >
      {colCount > 1 &&
        weights.slice(0, -1).map((_, i) => (
          <div
            key={`border-${i}`}
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize the columns (double-click to reset)"
            onMouseDown={(e) => {
              e.preventDefault();
              setColDrag(i);
            }}
            onDoubleClick={() => lay.setColWeights([])}
            className="group absolute bottom-0 top-0 z-20 flex w-2 -translate-x-1/2 cursor-col-resize justify-center"
            style={{ left: borderLeft(i, gridWidth) }}
          >
            <div className={`h-full w-0.5 transition-colors ${colDrag === i ? 'bg-violet-500' : 'bg-transparent group-hover:bg-violet-500/70'}`} />
          </div>
        ))}
      {shown.map((a, idx) => {
        const size = layout.size[a.id] ?? 1;
        const span = idx === shown.length - 1 && fillSpan > 1 ? fillSpan : Math.min(size >= 2 ? 2 : 1, colCount);
        return (
          <div
            key={a.id}
            className="relative min-h-0 min-w-0"
            style={{ gridColumn: `span ${span}`, gridRow: size === 3 ? 'span 2' : undefined }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
              e.preventDefault();
              setDropTarget(a.id);
            }}
            onDragLeave={() => setDropTarget((t) => (t === a.id ? null : t))}
            onDrop={(e) => {
              const id = e.dataTransfer.getData(DRAG_TYPE);
              setDropTarget(null);
              if (id) lay.moveTo(id, a.id, ids);
            }}
          >
            {renderPane(a, controlsFor(a))}
            {dropTarget === a.id && <div className="pointer-events-none absolute inset-0 z-10 ring-2 ring-inset ring-violet-500" aria-hidden />}
          </div>
        );
      })}
    </div>
  );

  const addTeam = (
    <div className="m-2 flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line p-4 text-center">
      <p className="text-sm font-semibold">{workers.length ? 'All developer panes are hidden' : 'Add your developers'}</p>
      <p className="max-w-md text-xs text-muted">
        {workers.length
          ? 'Use "Show all" above to bring them back.'
          : `${lead ? `The Project Manager (@${lead.handle}) below manages the tasks and delegates them to developers. ` : ''}Add developers (frontend, backend, full-stack, QA…) for it to hand work to.`}
      </p>
      {!workers.length && (
        <Button variant="primary" onClick={onAddWorker}>
          + Add a developer
        </Button>
      )}
    </div>
  );

  const top = shown.length ? developers : addTeam;

  if (!lead || leadHidden) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {hiddenBar}
        {top}
      </div>
    );
  }

  return (
    <div ref={box} className={`flex min-h-0 flex-1 flex-col ${dragging ? 'cursor-row-resize select-none' : ''}`}>
      {hiddenBar}
      <div className="flex min-h-0 flex-col" style={{ flexBasis: `${100 - pct}%`, flexGrow: 0, flexShrink: 1 }}>
        {top}
      </div>

      <div
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize the Project Manager (double-click to reset)"
        onMouseDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDoubleClick={() => setPct(40)}
        className="group flex h-3 shrink-0 cursor-row-resize items-center justify-center"
      >
        <div className={`h-1 w-16 rounded-full transition-colors ${dragging ? 'bg-violet-500' : 'bg-line group-hover:bg-violet-500/70'}`} />
      </div>

      <div className="flex min-h-0 flex-col" style={{ flexBasis: `${pct}%`, flexGrow: 1, flexShrink: 1 }}>
        {renderPane(lead, { onHide: () => lay.hide(lead.id) })}
      </div>
    </div>
  );
}
