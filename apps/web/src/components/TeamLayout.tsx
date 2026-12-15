'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentView } from '@crew/shared/types';
import type { LayoutApi } from '@/lib/layout';
import type { PaneLayoutControls } from './PaneMenu';
import { Button } from './ui';
import { MIN_COL_PX, MIN_ROW_PX, SCROLL_MIN_COL_PX, SCROLL_MIN_ROW_PX, borderOffset, dragBorder, lastPaneSpan, minTrackLength, paneGrid, weightsFor } from '@/lib/gridFit';

const STORAGE_KEY = 'crew.pmHeightPct';
const MIN_PCT = 18;
const MAX_PCT = 82;
/** Panes touch: a 1px line (the grid's background) is all that separates them. */
const GRID_GAP = 1;
const DRAG_TYPE = 'application/x-crew-agent';

function loadPct() {
  try {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    if (v >= MIN_PCT && v <= MAX_PCT) return v;
  } catch {}
  return 40;
}

/**
 * Developers on top, in an automatic grid, side by side or stacked (picked in a
 * pane's ⋯ menu); the Project Manager (the Lead, the project's main CLI) docked
 * full-width at the bottom, with a draggable divider.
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
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** The border being dragged: between columns `i` and `i + 1`, or between rows. */
  const [border, setBorder] = useState<{ axis: 'col' | 'row'; i: number } | null>(null);

  useEffect(() => setPct(loadPct()), []);

  // The grid's size decides the automatic column count (see fitColumns) and where the borders sit.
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
  const arrange = layout.arrange;
  const ids = workers.map((w) => w.id);
  const byId = new Map(workers.map((w) => [w.id, w]));
  const orderedIds = lay.ordered(ids);
  const shown = orderedIds.filter((id) => !layout.hidden.includes(id)).map((id) => byId.get(id)!);
  // Auto: the most readable grid for this many panes (4 panes are 2x2, one fills the screen).
  // Side by side: one row of columns. Stacked: one column of rows.
  const g = paneGrid(arrange, shown.length, gridSize.w, gridSize.h);
  const colCount = g.cols;
  const rowCount = g.rows;
  // In the automatic grid, with every pane normal size, the last one widens to fill the last row.
  const allNormal = shown.every((a) => (layout.size[a.id] ?? 1) === 1);
  const fillSpan = arrange === 'auto' && allNormal ? lastPaneSpan(shown.length, colCount) : 1;
  const colWeights = weightsFor(arrange === 'columns' ? layout.sideWeights : arrange === 'auto' ? layout.colWeights : [], colCount);
  const rowWeights = rowCount ? weightsFor(arrange === 'rows' ? layout.stackWeights : [], rowCount) : [];
  // Side by side and stacked panes never get smaller than a readable minimum; the area scrolls instead.
  const minWidth = arrange === 'columns' ? minTrackLength(colWeights, SCROLL_MIN_COL_PX, GRID_GAP) : 0;
  const minHeight = arrange === 'rows' ? minTrackLength(rowWeights, SCROLL_MIN_ROW_PX, GRID_GAP) : 0;
  const setColWeights = arrange === 'columns' ? lay.setSideWeights : lay.setColWeights;

  // Dragging a border moves size between the two tracks on either side of it.
  useEffect(() => {
    if (border === null) return;
    const { axis, i } = border;
    const move = (e: MouseEvent) => {
      const el = grid.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const next =
        axis === 'col'
          ? dragBorder(colWeights, i, e.clientX - r.left, r.width, GRID_GAP, MIN_COL_PX)
          : dragBorder(rowWeights, i, e.clientY - r.top, r.height, GRID_GAP, MIN_ROW_PX);
      if (next) (axis === 'col' ? setColWeights : lay.setStackWeights)(next);
    };
    const up = () => setBorder(null);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    document.body.style.cursor = axis === 'col' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [border?.axis, border?.i, colWeights.join(','), rowWeights.join(','), setColWeights, lay.setStackWeights]);

  const hiddenAgents = [...workers, ...(lead ? [lead] : [])].filter((a) => layout.hidden.includes(a.id));
  const leadHidden = Boolean(lead && layout.hidden.includes(lead.id));

  const controlsFor = (a: AgentView): PaneLayoutControls => {
    const i = shown.findIndex((x) => x.id === a.id);
    return {
      size: layout.size[a.id] ?? 1,
      arrange,
      onArrange: lay.setArrange,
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
    // Side by side and stacked panes keep a minimum size; past that, this area scrolls.
    <div className={`relative min-h-0 flex-1 ${arrange === 'auto' ? 'overflow-hidden' : 'overflow-auto'}`}>
      <div
        ref={grid}
        data-arrange={arrange}
        className="absolute inset-0 grid gap-px bg-line"
        style={{
          gridTemplateColumns: colWeights.map((w) => `minmax(0, ${w}fr)`).join(' '),
          gridTemplateRows: rowCount ? rowWeights.map((w) => `minmax(0, ${w}fr)`).join(' ') : undefined,
          gridAutoRows: rowCount ? undefined : 'minmax(0, 1fr)',
          gridAutoFlow: 'dense',
          minWidth: minWidth || undefined,
          minHeight: minHeight || undefined,
        }}
      >
        {colCount > 1 &&
          colWeights.slice(0, -1).map((_, i) => (
            <Border
              key={`col-${i}`}
              axis="col"
              at={borderOffset(colWeights, i, gridSize.w, GRID_GAP)}
              active={border?.axis === 'col' && border.i === i}
              onStart={() => setBorder({ axis: 'col', i })}
              onReset={() => setColWeights([])}
            />
          ))}
        {rowCount !== null &&
          rowCount > 1 &&
          rowWeights.slice(0, -1).map((_, i) => (
            <Border
              key={`row-${i}`}
              axis="row"
              at={borderOffset(rowWeights, i, gridSize.h, GRID_GAP)}
              active={border?.axis === 'row' && border.i === i}
              onStart={() => setBorder({ axis: 'row', i })}
              onReset={() => lay.setStackWeights([])}
            />
          ))}
        {shown.map((a, idx) => {
          const size = arrange === 'auto' ? (layout.size[a.id] ?? 1) : 1;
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

/** The draggable border between two columns (`col`) or two rows (`row`), `at` px from the grid's start. */
function Border({ axis, at, active, onStart, onReset }: { axis: 'col' | 'row'; at: number; active: boolean; onStart: () => void; onReset: () => void }) {
  const col = axis === 'col';
  return (
    <div
      role="separator"
      aria-orientation={col ? 'vertical' : 'horizontal'}
      title={`Drag to resize the ${col ? 'columns' : 'rows'} (double-click to reset)`}
      onMouseDown={(e) => {
        e.preventDefault();
        onStart();
      }}
      onDoubleClick={onReset}
      className={`group absolute z-20 flex justify-center ${
        col ? 'bottom-0 top-0 w-2 -translate-x-1/2 cursor-col-resize' : 'left-0 right-0 h-2 -translate-y-1/2 cursor-row-resize flex-col'
      }`}
      style={col ? { left: at } : { top: at }}
    >
      <div className={`${col ? 'h-full w-0.5' : 'h-0.5 w-full'} transition-colors ${active ? 'bg-violet-500' : 'bg-transparent group-hover:bg-violet-500/70'}`} />
    </div>
  );
}
