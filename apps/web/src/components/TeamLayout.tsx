'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentView } from '@crew/shared/types';
import type { LayoutApi } from '@/lib/layout';
import type { PaneLayoutControls } from './PaneMenu';
import { Button } from './ui';

const STORAGE_KEY = 'crew.pmHeightPct';
const MIN_PCT = 18;
const MAX_PCT = 82;
const MIN_PANE_WIDTH = 340;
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
}: {
  lead: AgentView | null;
  workers: AgentView[];
  renderPane: (a: AgentView, controls: PaneLayoutControls) => ReactNode;
  onAddWorker: () => void;
  lay: LayoutApi;
}) {
  const box = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [pct, setPct] = useState(40);
  const [dragging, setDragging] = useState(false);
  const [cols, setCols] = useState(2);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  useEffect(() => setPct(loadPct()), []);

  // Column count from the available width, so "bigger" panes never overflow.
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCols(Math.max(1, Math.floor(el.clientWidth / MIN_PANE_WIDTH))));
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
      onHide: () => lay.hide(a.id),
      draggable: true,
      onDragStart: (e) => {
        e.dataTransfer.setData(DRAG_TYPE, a.id);
        e.dataTransfer.effectAllowed = 'move';
      },
    };
  };

  const hiddenBar = hiddenAgents.length > 0 && (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1 text-[11px]">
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
      className="grid min-h-0 flex-1 auto-rows-fr gap-2"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoFlow: 'dense' }}
    >
      {shown.map((a) => {
        const size = layout.size[a.id] ?? 1;
        return (
          <div
            key={a.id}
            className={`min-h-0 min-w-0 rounded-lg ${dropTarget === a.id ? 'ring-2 ring-violet-500' : ''}`}
            style={{ gridColumn: `span ${Math.min(size >= 2 ? 2 : 1, cols)}`, gridRow: size === 3 ? 'span 2' : undefined }}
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
          </div>
        );
      })}
    </div>
  );

  const addTeam = (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line p-4 text-center">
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
      <div className="flex min-h-0 flex-1 flex-col p-2">
        {hiddenBar}
        {top}
      </div>
    );
  }

  return (
    <div ref={box} className={`flex min-h-0 flex-1 flex-col p-2 ${dragging ? 'cursor-row-resize select-none' : ''}`}>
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
