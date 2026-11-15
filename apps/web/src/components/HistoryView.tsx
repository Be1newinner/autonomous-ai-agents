'use client';
import { useEffect, useMemo, useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { SessionViewer, canOpen, when, type HistoryItem } from './HistoryDialog';
import { Button, ErrorText } from './ui';

/** Central history: every session of every agent in the project, task by task, with a replay of its terminal. */
export function HistoryView({ projectId, agents }: { projectId: string; agents: AgentView[] }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [state, setState] = useState<'all' | 'pending' | 'done'>('all');

  const load = () =>
    api<HistoryItem[]>('GET', `/projects/${projectId}/history`).then(
      (l) => {
        setItems(l);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );

  useEffect(() => {
    setItems(null);
    setSelected(null);
    void load();
  }, [projectId]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (i) =>
          (who === 'all' || i.agentId === who) &&
          (state === 'all' || (state === 'done') === i.done) &&
          (!q || `${i.taskKey ?? ''} ${i.taskSummary ?? ''} ${i.branch} ${i.handle}`.toLowerCase().includes(q)),
      ),
    [items, who, q, state],
  );

  // Group by developer + task, newest first.
  const groups = useMemo(() => {
    const m = new Map<string, HistoryItem[]>();
    for (const i of shown) {
      const k = `${i.agentId}\0${i.taskKey ?? 'no task'}`;
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    return [...m.values()];
  }, [shown]);

  // Counted per task (developer + task), like the list on the left.
  const taskCount = (pred: (i: HistoryItem) => boolean) => new Set((items ?? []).filter(pred).map((i) => `${i.agentId}\0${i.taskKey ?? ''}`)).size;
  const countFor = (id: string) => (items ?? []).filter((i) => id === 'all' || i.agentId === id).length;
  const chip = (active: boolean, label: string, n: number, onClick: () => void, color?: string) => (
    <button
      key={label}
      onClick={onClick}
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${active ? 'border-violet-500 bg-violet-500/20 text-fg' : 'border-line text-muted hover:text-fg'}`}
      style={active || !color ? undefined : { color }}
    >
      {label} <span className="opacity-70">{n}</span>
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col p-3">
      <div className="mb-2 flex items-center gap-1 border-b border-line" role="tablist">
        {(
          [
            ['all', 'All', () => true],
            ['pending', 'Pending', (i: HistoryItem) => !i.done],
            ['done', 'Done', (i: HistoryItem) => i.done],
          ] as const
        ).map(([key, label, pred]) => (
          <button
            key={key}
            role="tab"
            aria-selected={state === key}
            onClick={() => setState(key)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-xs ${state === key ? 'border-violet-500 text-fg' : 'border-transparent text-muted hover:text-fg'}`}
          >
            {label} <span className="opacity-70">{taskCount(pred)}</span>
          </button>
        ))}
        <span className="ml-auto pb-1 text-[11px] text-muted">Done = closed in Jira or merged by the Project Manager</span>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        {chip(who === 'all', 'Everyone', countFor('all'), () => setWho('all'))}
        {agents.map((a) => chip(who === a.id, a.isLead ? 'Project Manager' : `@${a.handle}`, countFor(a.id), () => setWho(a.id), a.color))}
        <input
          className="ml-auto w-56 rounded-md border border-line bg-bg px-2 py-1 text-xs outline-none focus:border-violet-500"
          placeholder="Search task, summary or branch…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button variant="ghost" onClick={() => void load()} title="Refresh">
          ↻
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {!items && !error && <p className="text-sm text-muted">Loading…</p>}
      {items && items.length === 0 && <p className="text-sm text-muted">No history yet. Every task an agent works on is recorded here, with its conversation and terminal output.</p>}
      {items && items.length > 0 && (
        <div className="flex min-h-0 flex-1 gap-3">
          <div className="w-80 shrink-0 space-y-3 overflow-y-auto pr-1">
            {groups.length === 0 && <p className="text-xs text-muted">Nothing matches.</p>}
            {groups.map((list) => {
              const h = list[0]!;
              return (
                <div key={`${h.agentId}-${h.taskKey}`} className="rounded-md border border-line bg-panel p-2">
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="font-semibold" style={{ color: h.color }}>
                      {h.isLead ? 'PM' : `@${h.handle}`}
                    </span>
                    <span className="font-mono">{h.taskKey ?? 'no task'}</span>
                    <span className={`ml-auto rounded px-1 text-[10px] ${h.done ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/15 text-amber-200'}`}>
                      {h.taskStatus ?? (h.done ? 'Done' : 'Pending')}
                    </span>
                  </div>
                  {h.taskSummary && <p className="truncate text-[11px] text-muted" title={h.taskSummary}>{h.taskSummary}</p>}
                  <div className="mt-1 space-y-1">
                    {list.map((i) => (
                      <button
                        key={i.id}
                        disabled={!canOpen(i)}
                        onClick={() => setSelected(i.id)}
                        className={`block w-full rounded border px-2 py-1 text-left text-[11px] disabled:opacity-40 ${
                          selected === i.id ? 'border-violet-500 bg-violet-500/10' : 'border-line hover:border-violet-500/60'
                        }`}
                      >
                        <div>
                          {when(i.startedAt)}
                          {i.live ? ' · running now' : i.endedAt ? ` → ${when(i.endedAt)}` : ''}
                        </div>
                        <div className="truncate font-mono text-emerald-300/80">⎇ {i.branch}</div>
                        {!canOpen(i) && <div className="text-muted">no saved output</div>}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <SessionViewer item={items.find((i) => i.id === selected) ?? null} />
        </div>
      )}
    </div>
  );
}
