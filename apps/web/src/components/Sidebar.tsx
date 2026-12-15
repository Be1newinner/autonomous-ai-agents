'use client';
import { useEffect, useRef, useState } from 'react';
import type { AgentView, Project } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { Button, ErrorText, Modal, inputCls } from './ui';
import { Icon, type IconName } from './icons';
import { WindowControls } from './WindowControls';
import { useTheme } from '@/lib/theme';

export type ProjectWithAgents = Project & { agents: AgentView[] };
export type View = 'attention' | 'agents' | 'comms' | 'reviews' | 'jira' | 'history' | 'board' | 'skills' | 'settings';

export const RAIL_WIDTH = 48;

type NavItem = { key: View; label: string; icon: IconName };
/** Pages in the order you work through them: the team, what's waiting on you, then planning, the record, and setup. */
const GROUPS: NavItem[][] = [
  [
    { key: 'agents', label: 'Agents', icon: 'terminal' },
    { key: 'attention', label: 'Needs me', icon: 'bell' },
    { key: 'comms', label: 'Team comms', icon: 'chat' },
    { key: 'reviews', label: 'Reviews', icon: 'review' },
  ],
  [
    { key: 'jira', label: 'Jira tasks', icon: 'tasks' },
    { key: 'board', label: 'Jira board', icon: 'board' },
  ],
  [
    { key: 'history', label: 'History', icon: 'history' },
    { key: 'skills', label: 'Claude skills', icon: 'sparkle' },
  ],
];
const SETTINGS: NavItem = { key: 'settings', label: 'Project settings', icon: 'settings' };

export interface RailBadges {
  attention?: number;
  agents?: number;
  comms?: number;
  reviews?: number;
  jira?: number;
}

/**
 * The main sidebar: a narrow icon rail (pages, with unread counts), the project
 * switcher on top, and the theme and window buttons at the bottom. `children`
 * goes in the middle, e.g. the agents when their list is collapsed.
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
  children,
}: {
  projects: ProjectWithAgents[];
  selected: string | null;
  onSelect: (id: string) => void;
  onChanged: (selectId?: string) => void;
  connected: boolean;
  view: View;
  onView: (v: View) => void;
  badges: RailBadges;
  children?: React.ReactNode;
}) {
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState(false);
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const current = projects.find((p) => p.id === selected);
  const { theme, toggle } = useTheme();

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

  const navButton = (v: NavItem) => {
    const badge = badges[v.key as keyof RailBadges] ?? 0;
    const active = view === v.key;
    const label = badge > 0 ? `${v.label} (${badge})` : v.label;
    return (
      <button
        key={v.key}
        type="button"
        onClick={() => onView(v.key)}
        title={label}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        className={`no-drag relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
          active ? 'bg-violet-500/20 text-fg' : 'text-muted hover:bg-white/5 hover:text-fg'
        }`}
      >
        {active && <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-full bg-violet-500" aria-hidden />}
        <Icon name={v.icon} size={18} />
        {badge > 0 && (
          <span
            className={`absolute -right-1 -top-1 min-w-[1rem] rounded-full px-1 text-center text-[9px] font-semibold leading-4 ${
              v.key === 'reviews' || v.key === 'attention' ? 'bg-amber-500 text-black' : 'bg-violet-600 text-white'
            }`}
            aria-hidden
          >
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <nav aria-label="Crew" className="drag flex h-full min-h-0 flex-col items-center border-r border-line bg-panel-2" style={{ width: RAIL_WIDTH }}>
      <div ref={box} className="relative mt-2 shrink-0">
        <button
          type="button"
          onClick={() => setMenu((v) => !v)}
          title={current ? `${current.name} (${current.repoPath}): switch or add a project` : 'Add a project'}
          aria-label={current ? `Project ${current.name}: switch or add a project` : 'Add a project'}
          aria-expanded={menu}
          className="no-drag flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-sm font-bold text-white hover:bg-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          {current ? current.name[0]!.toUpperCase() : '+'}
        </button>
        <span
          className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-panel-2 ${connected ? 'bg-emerald-400' : 'animate-pulse bg-red-500'}`}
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

      <div className="mt-2 flex shrink-0 flex-col items-center gap-1">
        {GROUPS.map((g, i) => (
          <div key={i} className="flex flex-col items-center gap-1">
            {i > 0 && <span className="my-0.5 h-px w-5 bg-line" aria-hidden />}
            {g.map(navButton)}
          </div>
        ))}
      </div>

      <div className="mt-2 flex min-h-0 w-full flex-1 flex-col items-center">{children}</div>

      <div className="flex shrink-0 flex-col items-center gap-1 pb-1.5 pt-1">
        {navButton(SETTINGS)}
        <button
          type="button"
          onClick={toggle}
          title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          className="no-drag flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-white/5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          <Icon name={theme === 'light' ? 'moon' : 'sun'} size={17} />
        </button>
        <span className="my-0.5 h-px w-5 bg-line" aria-hidden />
        <WindowControls />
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
