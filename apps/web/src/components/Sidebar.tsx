'use client';
import { useEffect, useRef, useState } from 'react';
import type { AgentView, Project } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { Button, ErrorText, Modal, inputCls } from './ui';

export type ProjectWithAgents = Project & { agents: AgentView[] };
export type View = 'attention' | 'agents' | 'comms' | 'reviews' | 'jira' | 'history' | 'board' | 'skills' | 'settings';

export const RAIL_WIDTH = 76;

const VIEWS: { key: View; label: string; icon: string }[] = [
  { key: 'attention', label: 'Needs me', icon: '🔔' },
  { key: 'agents', label: 'Agents', icon: '🤖' },
  { key: 'comms', label: 'Team comms', icon: '💬' },
  { key: 'reviews', label: 'Reviews', icon: '✅' },
  { key: 'jira', label: 'Jira tasks', icon: '🗂' },
  { key: 'history', label: 'History', icon: '⟲' },
  { key: 'board', label: 'Board', icon: '☰' },
  { key: 'skills', label: 'Skills', icon: '✦' },
  { key: 'settings', label: 'Settings', icon: '⚙' },
];

export interface RailBadges {
  attention?: number;
  agents?: number;
  comms?: number;
  reviews?: number;
  jira?: number;
}

/**
 * The main sidebar, WhatsApp style: a narrow rail of pages (Agents, Team comms,
 * Reviews, Jira tasks…) with unread badges, and the project switcher on top.
 */
export function Sidebar({
  projects,
  selected,
  onSelect,
  onChanged,
  connected,
  view,
  onView,
  badges,
}: {
  projects: ProjectWithAgents[];
  selected: string | null;
  onSelect: (id: string) => void;
  onChanged: (selectId?: string) => void;
  connected: boolean;
  view: View;
  onView: (v: View) => void;
  badges: RailBadges;
}) {
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState(false);
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const current = projects.find((p) => p.id === selected);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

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
    setMenu(false);
    const b = bridge();
    if (!b) return setAdding(true);
    const folder = await b.pickFolder();
    if (folder) await add(folder);
  }

  return (
    <nav className="flex h-full flex-col items-center border-r border-line bg-panel-2" style={{ width: RAIL_WIDTH }}>
      <div className="drag h-3 w-full shrink-0" />
      <div ref={box} className="relative">
        <button
          onClick={() => setMenu((v) => !v)}
          title={current ? `${current.name}: switch or add a project` : 'Add a project'}
          className="no-drag flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-600 text-lg font-bold text-white hover:rounded-xl"
        >
          {current ? current.name[0]!.toUpperCase() : '+'}
        </button>
        <span
          className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-panel-2 ${connected ? 'bg-emerald-400' : 'bg-red-500 animate-pulse'}`}
          title={connected ? 'Connected to Hub' : 'Hub disconnected'}
        />
        {menu && (
          <div className="no-drag absolute left-full top-0 z-40 ml-2 w-64 rounded-lg border border-line bg-panel p-1 shadow-xl">
            <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Projects</div>
            {projects.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  onSelect(p.id);
                  setMenu(false);
                }}
                className={`block w-full rounded px-2 py-1.5 text-left ${p.id === selected ? 'bg-white/10' : 'hover:bg-white/5'}`}
                title={p.repoPath}
              >
                <div className="truncate text-sm font-medium">{p.name}</div>
                <div className="truncate text-[11px] text-muted">{p.repoPath}</div>
              </button>
            ))}
            <button onClick={pick} className="mt-1 block w-full rounded px-2 py-1.5 text-left text-sm text-emerald-300 hover:bg-white/5">
              + Add a project folder
            </button>
          </div>
        )}
      </div>

      <div className="mt-3 flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1.5 pb-3">
        {VIEWS.map((v) => {
          const badge = badges[v.key as keyof RailBadges] ?? 0;
          const active = view === v.key;
          return (
            <button
              key={v.key}
              onClick={() => onView(v.key)}
              title={v.label}
              className={`relative flex w-full flex-col items-center gap-0.5 rounded-xl px-1 py-2 text-[10px] leading-tight ${
                active ? 'bg-emerald-600/25 text-fg' : 'text-muted hover:bg-white/5 hover:text-fg'
              }`}
            >
              <span className="text-lg leading-none">{v.icon}</span>
              <span className="w-full truncate text-center">{v.label}</span>
              {badge > 0 && (
                <span
                  className={`absolute right-1 top-0.5 min-w-[1.1rem] rounded-full px-1 text-center text-[10px] font-semibold text-white ${
                    v.key === 'reviews' || v.key === 'attention' ? 'bg-amber-500 text-black' : 'bg-emerald-500'
                  }`}
                >
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </button>
          );
        })}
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
