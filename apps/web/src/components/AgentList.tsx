'use client';
import { useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { STATUS, Button } from './ui';

/**
 * The second sidebar, WhatsApp style: every agent as a chat row. Click one to
 * open it; with "Select multiple" on (or Ctrl/Shift-click) pick several to see side by side.
 */
export function AgentList({
  agents,
  selectedIds,
  onSelect,
  onAdd,
  onHide,
}: {
  agents: AgentView[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onAdd: () => void;
  /** Collapse the list to give the terminals the full width. */
  onHide: () => void;
}) {
  const [multi, setMulti] = useState(false);
  const [onlyRunning, setOnlyRunning] = useState(false);
  const ordered = [...agents].sort((a, b) => Number(b.isLead) - Number(a.isLead));
  const shown = ordered.filter((a) => !onlyRunning || a.status !== 'stopped' || selectedIds.includes(a.id));
  const running = agents.filter((a) => a.status !== 'stopped');

  const toggle = (id: string) => onSelect(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  const click = (e: React.MouseEvent, id: string) => {
    if (multi || e.ctrlKey || e.metaKey || e.shiftKey) toggle(id);
    else onSelect([id]);
  };

  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <h2 className="text-base font-semibold">Agents</h2>
        <span className="text-[11px] text-muted">
          {running.length}/{agents.length} running
        </span>
        <Button variant="ghost" className="ml-auto px-2" onClick={onAdd} title="Add an agent">
          + New
        </Button>
        <Button variant="ghost" className="px-2" onClick={onHide} title="Hide the agent list" aria-label="Hide the agent list">
          «
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 pb-2">
        <Chip active={!onlyRunning} onClick={() => setOnlyRunning(false)}>
          All
        </Chip>
        <Chip active={onlyRunning} onClick={() => setOnlyRunning(true)}>
          Running
        </Chip>
        <span className="mx-0.5 h-4 w-px bg-line" />
        <Chip active={multi} onClick={() => setMulti((v) => !v)} title="Tick several agents to see them at once (or Ctrl/Shift-click)">
          ☑ Select multiple
        </Chip>
        {multi && (
          <>
            <button className="text-[11px] text-emerald-300 hover:underline" onClick={() => onSelect(running.map((a) => a.id))}>
              Running
            </button>
            <button className="text-[11px] text-emerald-300 hover:underline" onClick={() => onSelect(agents.map((a) => a.id))}>
              All
            </button>
            <button className="text-[11px] text-muted hover:underline" onClick={() => onSelect([])}>
              Clear
            </button>
          </>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 && <p className="p-4 text-xs text-muted">{agents.length ? 'No running agents.' : 'No agents yet. Add one to get started.'}</p>}
        {shown.map((a) => {
          const sel = selectedIds.includes(a.id);
          const s = STATUS[a.status];
          return (
            <button
              key={a.id}
              onClick={(e) => click(e, a.id)}
              className={`flex w-full items-center gap-3 border-b border-line/50 px-3 py-2.5 text-left ${sel ? 'bg-emerald-600/15' : 'hover:bg-white/5'}`}
            >
              {multi && (
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${sel ? 'border-emerald-500 bg-emerald-500 text-black' : 'border-line'}`}>
                  {sel ? '✓' : ''}
                </span>
              )}
              <span className="relative shrink-0">
                <span className="flex h-11 w-11 items-center justify-center rounded-full text-base font-bold text-white" style={{ background: a.color }}>
                  {a.handle[0]!.toUpperCase()}
                </span>
                <span className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-panel ${s.dot}`} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-semibold">{a.isLead ? 'Project Manager' : `@${a.handle}`}</span>
                  {a.isLead && <span className="rounded bg-emerald-500/20 px-1 text-[9px] font-medium text-emerald-300">MAIN</span>}
                  {a.unread > 0 && <span className="ml-auto rounded-full bg-emerald-500 px-1.5 text-[10px] font-semibold text-black">{a.unread}</span>}
                </span>
                <span className={`block truncate text-xs ${s.text}`}>{a.statusDetail ? `${s.label}: ${a.statusDetail}` : s.label}</span>
                <span className="block truncate text-[11px] text-muted">
                  {a.taskKey && !a.taskKey.startsWith('local-') ? `${a.taskKey} · ` : ''}
                  {a.branch ? `⎇ ${a.branch}` : a.role}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {selectedIds.length > 1 && <div className="border-t border-line px-3 py-1.5 text-[11px] text-muted">{selectedIds.length} agents on screen</div>}
    </aside>
  );
}

function Chip({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`rounded-full border px-2 py-0.5 text-[11px] ${active ? 'border-emerald-500 bg-emerald-500/20 text-fg' : 'border-line text-muted hover:text-fg'}`}
    >
      {children}
    </button>
  );
}
