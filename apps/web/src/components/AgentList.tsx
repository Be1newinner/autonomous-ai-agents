'use client';
import { useState } from 'react';
import type { AgentView, Project } from '@crew/shared/types';
import { STATUS, Button, IconButton } from './ui';
import { Icon } from './icons';

/** Project Manager first, then the developers in creation order. */
const leadFirst = (agents: AgentView[]) => [...agents].sort((a, b) => Number(b.isLead) - Number(a.isLead));

/**
 * The agent list next to the rail: the project, its kill switch, and every agent
 * as a row. Click one to open it; with "Select multiple" on (or Ctrl/Shift-click)
 * pick several to see side by side.
 */
export function AgentList({
  project,
  agents,
  selectedIds,
  onSelect,
  onAdd,
  onHide,
  onStopAll,
}: {
  project: Project;
  agents: AgentView[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onAdd: () => void;
  /** Fold the list into the rail to give the terminals the full width. */
  onHide: () => void;
  onStopAll: () => void;
}) {
  const [multi, setMulti] = useState(false);
  const [onlyRunning, setOnlyRunning] = useState(false);
  const shown = leadFirst(agents).filter((a) => !onlyRunning || a.status !== 'stopped' || selectedIds.includes(a.id));
  const running = agents.filter((a) => a.status !== 'stopped');

  const toggle = (id: string) => onSelect(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  const click = (e: React.MouseEvent, id: string) => {
    if (multi || e.ctrlKey || e.metaKey || e.shiftKey) toggle(id);
    else onSelect([id]);
  };

  return (
    <aside aria-label="Agents" className="flex h-full min-h-0 flex-col bg-panel">
      <div className="drag border-b border-line px-3 pb-2 pt-2.5">
        <div className="flex items-center gap-1">
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" title={project.repoPath}>
            {project.name}
          </h1>
          <IconButton label="Fold the agent list into the sidebar" onClick={onHide}>
            <Icon name="panelClose" size={15} />
          </IconButton>
        </div>
        <p className="truncate text-[11px] text-muted" title={`${project.repoPath} · base branch ${project.baseBranch}`}>
          {project.repoPath} · <span className="font-mono">{project.baseBranch}</span>
        </p>
        <div className="mt-2 flex items-center gap-1.5">
          <span className="mr-auto text-[11px] text-muted">
            {running.length} of {agents.length} running
          </span>
          <Button variant="ghost" className="px-2" onClick={onAdd} title="Add an agent">
            <Icon name="plus" size={13} /> New
          </Button>
          <Button variant="danger" className="px-2" disabled={running.length === 0} onClick={onStopAll} title="Kill switch: stop every agent in this project">
            Stop all
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
        <Chip active={!onlyRunning} onClick={() => setOnlyRunning(false)}>
          All
        </Chip>
        <Chip active={onlyRunning} onClick={() => setOnlyRunning(true)}>
          Running
        </Chip>
        <span className="mx-0.5 h-4 w-px bg-line" />
        <Chip active={multi} onClick={() => setMulti((v) => !v)} title="Tick several agents to see them at once (or Ctrl/Shift-click)">
          Select multiple
        </Chip>
        {multi && (
          <span className="flex basis-full items-center gap-2 pt-1 text-[11px]">
            <span className="text-muted">Show:</span>
            <button className="text-violet-300 hover:underline" onClick={() => onSelect(running.map((a) => a.id))}>
              running
            </button>
            <button className="text-violet-300 hover:underline" onClick={() => onSelect(agents.map((a) => a.id))}>
              all
            </button>
            <button className="text-muted hover:underline" onClick={() => onSelect([])}>
              none
            </button>
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {shown.length === 0 && <p className="p-4 text-xs text-muted">{agents.length ? 'No running agents.' : 'No agents yet. Add one to get started.'}</p>}
        {shown.map((a) => {
          const sel = selectedIds.includes(a.id);
          const s = STATUS[a.status];
          return (
            <button
              key={a.id}
              onClick={(e) => click(e, a.id)}
              aria-pressed={sel}
              className={`relative flex w-full items-center gap-2.5 px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-violet-500 ${
                sel ? 'bg-violet-500/15' : 'hover:bg-white/5'
              }`}
            >
              {sel && <span className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-violet-500" aria-hidden />}
              {multi && (
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${sel ? 'border-violet-500 bg-violet-500 text-white' : 'border-line'}`}>
                  {sel ? '✓' : ''}
                </span>
              )}
              <Avatar agent={a} size={30} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-semibold">{a.isLead ? 'Project Manager' : `@${a.handle}`}</span>
                  {a.isLead && <span className="rounded bg-violet-500/20 px-1 text-[9px] font-medium text-violet-300">MAIN</span>}
                  {a.unread > 0 && <span className="ml-auto rounded-full bg-violet-600 px-1.5 text-[10px] font-semibold text-white">{a.unread}</span>}
                </span>
                <span className={`block truncate text-[11px] ${s.text}`}>{a.statusDetail ? `${s.label}: ${a.statusDetail}` : s.label}</span>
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

/**
 * The agents as avatars inside the rail, when the list is folded away. Click to
 * open one, Ctrl/Shift-click to add it to the screen.
 */
export function RailAgents({
  agents,
  selectedIds,
  onSelect,
  onShowList,
  onAdd,
  onStopAll,
}: {
  agents: AgentView[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onShowList: () => void;
  onAdd: () => void;
  onStopAll: () => void;
}) {
  const running = agents.some((a) => a.status !== 'stopped');
  const click = (e: React.MouseEvent, id: string) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) onSelect(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
    else onSelect([id]);
  };
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 border-t border-line pt-2">
      <IconButton label="Show the agent list" className="h-8 w-8" onClick={onShowList}>
        <Icon name="panelOpen" size={16} />
      </IconButton>
      <div className="flex min-h-0 w-full flex-col items-center gap-1.5 overflow-y-auto py-1">
        {leadFirst(agents).map((a) => {
          const sel = selectedIds.includes(a.id);
          const s = STATUS[a.status];
          const name = a.isLead ? 'Project Manager' : `@${a.handle}`;
          const label = `${name}: ${a.statusDetail ? `${s.label}, ${a.statusDetail}` : s.label}${sel ? ' (on screen)' : ''}. Ctrl or Shift-click to show several.`;
          return (
            <button
              key={a.id}
              type="button"
              onClick={(e) => click(e, a.id)}
              title={label}
              aria-label={label}
              aria-pressed={sel}
              className={`no-drag relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${sel ? 'ring-2 ring-violet-500 ring-offset-2 ring-offset-panel-2' : 'opacity-80 hover:opacity-100'}`}
            >
              <Avatar agent={a} size={28} ring="border-panel-2" />
              {a.unread > 0 && (
                <span className="absolute -right-1 -top-1 min-w-[1rem] rounded-full bg-violet-600 px-1 text-center text-[9px] font-semibold leading-4 text-white">{a.unread}</span>
              )}
            </button>
          );
        })}
      </div>
      <IconButton label="Add an agent" className="h-8 w-8" onClick={onAdd}>
        <Icon name="plus" size={15} />
      </IconButton>
      <IconButton label="Stop all agents in this project" className="h-8 w-8 text-red-300 hover:!bg-red-600/20 hover:!text-red-300" disabled={!running} onClick={onStopAll}>
        <Icon name="stop" size={14} />
      </IconButton>
    </div>
  );
}

function Avatar({ agent, size, ring = 'border-panel' }: { agent: AgentView; size: number; ring?: string }) {
  return (
    <span className="relative block shrink-0" style={{ width: size, height: size }}>
      <span
        className="flex h-full w-full items-center justify-center rounded-full font-bold text-white"
        style={{ background: agent.color, fontSize: Math.round(size * 0.42) }}
      >
        {agent.handle[0]!.toUpperCase()}
      </span>
      <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 ${ring} ${STATUS[agent.status].dot}`} />
    </span>
  );
}

function Chip({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={`no-drag rounded-full border px-2 py-0.5 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
        active ? 'border-violet-500 bg-violet-500/20 text-fg' : 'border-line text-muted hover:text-fg'
      }`}
    >
      {children}
    </button>
  );
}
