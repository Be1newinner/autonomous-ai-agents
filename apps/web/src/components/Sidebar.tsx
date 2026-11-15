'use client';
import { useState } from 'react';
import type { AgentView, Project } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { Button, ErrorText, Modal, StatusDot, inputCls } from './ui';

export type ProjectWithAgents = Project & { agents: AgentView[] };

export function Sidebar({
  projects,
  selected,
  onSelect,
  onChanged,
  connected,
}: {
  projects: ProjectWithAgents[];
  selected: string | null;
  onSelect: (id: string) => void;
  onChanged: (selectId?: string) => void;
  connected: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function add(repoPath: string) {
    setError(null);
    try {
      const p = await api<ProjectWithAgents & { warning: string | null }>('POST', '/projects', { repoPath });
      setAdding(false);
      setPath('');
      onChanged(p.id);
      if (p.warning) alertLater(p.warning);
    } catch (e) {
      setError((e as Error).message);
      setAdding(true);
    }
  }

  async function pick() {
    const b = bridge();
    if (!b) return setAdding(true);
    const folder = await b.pickFolder();
    if (folder) await add(folder);
  }

  return (
    <nav className="flex h-full flex-col border-r border-line bg-panel">
      <div className="drag flex h-11 items-center gap-2 px-3">
        <span className="text-sm font-bold tracking-tight">Crew</span>
        <span className={`ml-auto h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-500 animate-pulse'}`} title={connected ? 'Connected to Hub' : 'Hub disconnected'} />
      </div>
      <div className="flex items-center justify-between px-3 pb-1 pt-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Projects</span>
        <Button variant="ghost" className="px-1.5 py-0.5" onClick={pick} title="Add a project folder (a git repository)">
          + Add
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {projects.length === 0 && <p className="px-1 py-2 text-xs text-muted">Add a git repository to get started.</p>}
        {projects.map((p) => (
          <div key={p.id}>
            <button
              onClick={() => onSelect(p.id)}
              className={`w-full rounded-md px-2 py-1.5 text-left text-sm ${p.id === selected ? 'bg-white/10 text-fg' : 'text-fg/80 hover:bg-white/5'}`}
              title={p.repoPath}
            >
              <div className="truncate font-medium">{p.name}</div>
              <div className="truncate text-[11px] text-muted">{p.repoPath}</div>
            </button>
            {p.id === selected && p.agents.length > 0 && (
              <ul className="mb-1 ml-3 mt-0.5 space-y-0.5 border-l border-line pl-2">
                {p.agents.map((a) => (
                  <li key={a.id} className="flex items-center gap-1.5 text-xs text-fg/80">
                    <StatusDot status={a.status} />
                    <span style={{ color: a.color }}>@{a.handle}</span>
                    {a.unread > 0 && <span className="ml-auto text-[10px] text-violet-300">{a.unread}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>

      {adding && (
        <Modal title="Add project" onClose={() => setAdding(false)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              add(path.trim());
            }}
          >
            <p className="text-xs text-muted">Path to a git repository on this machine. Each agent gets its own worktree of it.</p>
            <input autoFocus className={inputCls} placeholder="/home/you/code/my-app" value={path} onChange={(e) => setPath(e.target.value)} />
            <ErrorText>{error}</ErrorText>
            <div className="flex justify-end gap-2">
              {bridge() && (
                <Button type="button" variant="ghost" onClick={pick}>
                  Browse…
                </Button>
              )}
              <Button type="submit" variant="primary" disabled={!path.trim()}>
                Add project
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </nav>
  );
}

function alertLater(msg: string) {
  setTimeout(() => window.dispatchEvent(new CustomEvent('crew:toast', { detail: msg })), 0);
}
