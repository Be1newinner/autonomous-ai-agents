'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api, initHub, socket } from '@/lib/hub';
import { useProject } from '@/lib/useProject';
import { useAttention } from '@/lib/useAttention';
import { NeedsMe } from '@/components/NeedsMe';
import { AgentPane } from '@/components/AgentPane';
import { HistoryView } from '@/components/HistoryView';
import { AgentList } from '@/components/AgentList';
import { Comms } from '@/components/Comms';
import { Reviews } from '@/components/Reviews';
import { JiraTasks } from '@/components/JiraTasks';
import { DiffDialog } from '@/components/DiffDialog';
import { AgentDialog } from '@/components/AgentDialog';
import { BoardView } from '@/components/BoardView';
import { SettingsView } from '@/components/SettingsView';
import { SkillsView } from '@/components/SkillsView';
import { Sidebar, RAIL_WIDTH, type ProjectWithAgents, type View } from '@/components/Sidebar';
import { Button } from '@/components/ui';
import { TeamLayout } from '@/components/TeamLayout';
import { useHorizontalDrag, useLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import type { PaneLayoutControls } from '@/components/PaneMenu';

const LAST_PROJECT = 'crew.lastProject';
const VIEW_TITLE: Record<View, string> = {
  attention: 'Needs me',
  agents: 'Agents',
  comms: 'Team comms',
  reviews: 'Reviews',
  jira: 'Jira tasks',
  board: 'Jira board',
  history: 'History',
  skills: 'Claude skills',
  settings: 'Project settings',
};


export default function Home() {
  const [ready, setReady] = useState<'loading' | 'ok' | 'no-config'>('loading');
  const [connected, setConnected] = useState(false);
  const [projects, setProjects] = useState<ProjectWithAgents[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [maximized, setMaximized] = useState<string | null>(null);
  const lay = useLayout(selected);
  // The agent list sits right of the rail; dragging its edge resizes it.
  const listDrag = useHorizontalDrag(useCallback((x: number) => lay.setSidebarWidth(x - RAIL_WIDTH), [lay.setSidebarWidth]));
  const [selectedAgents, setSelectedAgents] = useState<string[] | null>(null);
  const [newAgent, setNewAgent] = useState(false);
  const [editAgent, setEditAgent] = useState<AgentView | null>(null);
  const [view, setView] = useState<View>('agents');
  const [diffFor, setDiffFor] = useState<AgentView | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<{ file: string; handles: string[] }[]>([]);

  const { project, agents, messages, tasks, reviews, error, reload } = useProject(selected);
  // Refresh "Needs me" right away when a review opens or an agent starts waiting.
  const attention = useAttention(selected, `${reviews.filter((r) => r.status === 'open').length}:${agents.map((a) => a.status).join(',')}`);
  // Which agents are on screen: remembered per project; first time, the Project Manager.
  useEffect(() => {
    if (!selected) return;
    try {
      const raw = JSON.parse(safeGet(`crew.sel.${selected}`) ?? 'null');
      setSelectedAgents(Array.isArray(raw) ? raw : null);
    } catch {
      setSelectedAgents(null);
    }
  }, [selected]);
  const pickAgents = useCallback(
    (ids: string[]) => {
      setSelectedAgents(ids);
      if (selected) safeSet(`crew.sel.${selected}`, JSON.stringify(ids));
    },
    [selected],
  );
  const refreshAll = () => {
    reload();
    loadProjects().catch(() => undefined);
  };

  const loadProjects = useCallback(async (selectId?: string) => {
    const list = await api<ProjectWithAgents[]>('GET', '/projects');
    setProjects(list);
    setSelected((cur) => {
      const want = selectId ?? cur ?? safeGet(LAST_PROJECT);
      return list.some((p) => p.id === want) ? want : (list[0]?.id ?? null);
    });
  }, []);

  useEffect(() => {
    const off = socket.onState(setConnected);
    initHub().then((cfg) => {
      if (!cfg) return setReady('no-config');
      setReady('ok');
      loadProjects().catch((e: Error) => setToast(e.message));
    });
    const onToast = (e: Event) => setToast(String((e as CustomEvent).detail));
    const onView = (e: Event) => setView(String((e as CustomEvent).detail) as View);
    window.addEventListener('crew:toast', onToast);
    window.addEventListener('crew:view', onView);
    return () => {
      off();
      window.removeEventListener('crew:toast', onToast);
      window.removeEventListener('crew:view', onView);
    };
  }, [loadProjects]);

  // Reload the project list after a reconnect (the Hub may have restarted).
  useEffect(() => {
    if (connected && ready === 'ok') loadProjects().catch(() => undefined);
  }, [connected, ready, loadProjects]);

  useEffect(() => {
    if (selected) safeSet(LAST_PROJECT, selected);
    setMaximized(null);
    setView('agents');
    // Opening a project makes sure its Lead (the main CLI) exists and is running.
    if (selected) {
      api<{ warning: string | null }>('POST', `/projects/${selected}/open`)
        .then((r) => r.warning && setToast(r.warning))
        .catch((e: Error) => setToast(e.message));
    }
  }, [selected]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  // Conflict radar: poll which files more than one agent has changed.
  useEffect(() => {
    if (!selected) return;
    let stop = false;
    const tick = () =>
      api<{ file: string; handles: string[] }[]>('GET', `/projects/${selected}/conflicts`)
        .then((c) => !stop && setConflicts(c))
        .catch(() => undefined);
    tick();
    const id = setInterval(tick, 15_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [selected]);

  const onScreen = useMemo(() => {
    const valid = (selectedAgents ?? []).filter((id) => agents.some((a) => a.id === id));
    if (selectedAgents === null) {
      const lead = agents.find((a) => a.isLead) ?? agents[0];
      return lead ? [lead.id] : [];
    }
    return valid;
  }, [selectedAgents, agents]);
  const sidebarProjects = useMemo(
    () => projects.map((p) => (p.id === selected ? { ...p, agents } : p)),
    [projects, selected, agents],
  );

  if (ready === 'loading') return <Centered>Connecting to the Crew Hub…</Centered>;
  if (ready === 'no-config')
    return (
      <Centered>
        <p className="mb-2 font-semibold">Not connected to a Crew Hub</p>
        <p className="max-w-md text-sm text-muted">
          Open Crew through the desktop app (<code>pnpm dev</code>). To use a browser instead, open the link the Hub prints at startup, which includes
          your token.
        </p>
      </Centered>
    );

  const running = agents.filter((a) => a.status !== 'stopped').length;
  const lead = agents.find((a) => a.isLead) ?? null;
  const workers = agents.filter((a) => !a.isLead);
  const paneProps = (a: AgentView, layoutControls?: PaneLayoutControls) => ({
    layout: layoutControls,
    agent: a,
    maximized: maximized === a.id,
    onToggleMaximize: () => setMaximized((m) => (m === a.id ? null : a.id)),
    onShowDiff: () => setDiffFor(a),
    onEdit: () => setEditAgent(a),
    onError: setToast,
    defaults: {
      model: project?.settings.defaultModel ?? null,
      subagentModel: project?.settings.defaultSubagentModel ?? null,
      baseBranch: a.isLead || !lead ? (project?.baseBranch ?? 'main') : (lead.branch ?? lead.baseBranch ?? project?.baseBranch ?? 'main'),
    },
    jiraRequired: Boolean(project?.jira) && !a.isLead && !a.jira,
  });

  const openReviews = reviews.filter((r) => r.status === 'open').length;
  const unreadForYou = messages.filter((m) => m.to === 'human' && !m.readAt).length;
  const openTasks = tasks.tasks.filter((t) => t.statusCategory !== 'done').length;
  const listAvailable = view === 'agents' && Boolean(project);
  const showList = listAvailable && !lay.layout.sidebarHidden;
  const screenAgents = onScreen.map((id) => agents.find((a) => a.id === id)!).filter(Boolean);

  return (
    <div
      className="grid h-screen"
      style={{ gridTemplateColumns: [`${RAIL_WIDTH}px`, showList ? `${lay.layout.sidebarWidth}px 4px` : '', 'minmax(0, 1fr)'].filter(Boolean).join(' ') }}
    >
      <Sidebar
        projects={sidebarProjects}
        selected={selected}
        onSelect={setSelected}
        onChanged={(id) => loadProjects(id)}
        connected={connected}
        view={view}
        onView={setView}
        badges={{ attention: attention.length, comms: unreadForYou, reviews: openReviews, jira: openTasks }}
      />

      {showList && (
        <>
          <AgentList agents={agents} selectedIds={onScreen} onSelect={pickAgents} onAdd={() => setNewAgent(true)} onHide={lay.toggleSidebar} />
          <ResizeHandle onMouseDown={listDrag.start} active={listDrag.dragging} title="Drag to resize the agent list" />
        </>
      )}

      <main className="flex min-h-0 min-w-0 flex-col">
        <div className="drag flex h-11 shrink-0 items-center gap-3 border-b border-line px-3">
          {project ? (
            <>
              {listAvailable && lay.layout.sidebarHidden && (
                <Button variant="ghost" className="no-drag shrink-0 px-2" onClick={lay.toggleSidebar} title="Show the agent list" aria-label="Show the agent list">
                  » Agents
                </Button>
              )}
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">
                  {project.name} <span className="font-normal text-muted">· {VIEW_TITLE[view]}</span>
                </div>
                <div className="truncate text-[11px] text-muted">
                  {project.repoPath} · base <span className="font-mono">{project.baseBranch}</span>
                </div>
              </div>
              <div className="ml-auto flex items-center gap-1.5">
                <span className="text-[11px] text-muted">
                  {running}/{agents.length} running
                </span>
                <Button
                  variant="danger"
                  disabled={running === 0}
                  title="Kill switch: stop every agent in this project"
                  onClick={() => api('POST', `/projects/${project.id}/stop-all`).catch((e: Error) => setToast(e.message))}
                >
                  Stop all
                </Button>
              </div>
            </>
          ) : (
            <span className="text-sm text-muted">No project selected</span>
          )}
          <ThemeToggle className={project ? '' : 'ml-auto'} />
        </div>

        {project && project.baseBranchOk === false && (
          <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
            <span>
              The base branch <code>{project.baseBranch}</code> doesn't exist any more. Agents without a picked branch start from the repo's main branch instead.
            </span>
            <button
              className="underline"
              onClick={async () => {
                try {
                  const b = await api<{ suggested: string | null }>('GET', `/projects/${project.id}/branches`);
                  if (!b.suggested) return setView('settings');
                  await api('PATCH', `/projects/${project.id}`, { baseBranch: b.suggested });
                  refreshAll();
                } catch {
                  setView('settings');
                }
              }}
            >
              Use the main branch
            </button>
            <button className="underline" onClick={() => setView('settings')}>
              Pick another in Settings → Project
            </button>
          </div>
        )}

        {project?.config.error && (
          <div className="border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-200">
            crew.json has a problem, so Crew is using its last good settings: {project.config.error}
          </div>
        )}

        {view === 'agents' && conflicts.length > 0 && (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
            ⚠ Overlapping changes:{' '}
            {conflicts.slice(0, 4).map((c) => (
              <span key={c.file} className="mr-3">
                <span className="font-mono">{c.file}</span> ({c.handles.map((h) => '@' + h).join(', ')})
              </span>
            ))}
            {conflicts.length > 4 && `and ${conflicts.length - 4} more`}
          </div>
        )}

        {error && <div className="p-3 text-sm text-red-300">{error}</div>}

        {project && view === 'attention' && (
          <NeedsMe
            projectId={project.id}
            items={attention}
            onOpenReviews={() => setView('reviews')}
            onOpenAgent={(handle) => {
              const a = agents.find((x) => x.handle === handle);
              if (a) pickAgents([a.id]);
              setView('agents');
            }}
          />
        )}
        {project && view === 'comms' && <Comms projectId={project.id} agents={agents} messages={messages} />}
        {project && view === 'reviews' && (
          <Reviews reviews={reviews} agents={agents} pmModel={lead?.model ?? project.settings.defaultModel} onOpenComms={() => setView('comms')} />
        )}
        {project && view === 'jira' && <JiraTasks projectId={project.id} agents={agents} tasks={tasks} jiraConnected={Boolean(project.jira)} />}
        {project && view === 'board' && <BoardView project={project} agents={agents} tasks={tasks} onOpenSettings={() => setView('settings')} />}
        {project && view === 'history' && <HistoryView key={project.id} projectId={project.id} agents={agents} />}
        {project && view === 'skills' && <SkillsView projectId={project.id} agents={agents} />}
        {project && view === 'settings' && <SettingsView key={project.id} project={project} agents={agents} onChanged={refreshAll} />}

        {project && view === 'agents' && agents.length === 0 && (
          <Centered>
            <p className="mb-1 font-semibold">No agents yet</p>
            <p className="mb-4 max-w-sm text-sm text-muted">
              Create a Lead to plan and hand out work, then a few workers. Each one runs its own Claude Code in its own git worktree.
            </p>
            <Button variant="primary" onClick={() => setNewAgent(true)}>
              + Create first agent
            </Button>
          </Centered>
        )}

        {project && view === 'agents' && agents.length > 0 && screenAgents.length === 0 && (
          <Centered>
            <p className="mb-1 font-semibold">Pick an agent</p>
            <p className="max-w-sm text-sm text-muted">Choose an agent in the list to open its terminal. Use "Select multiple" to see several side by side.</p>
          </Centered>
        )}

        {project && view === 'agents' && maximized && screenAgents.some((a) => a.id === maximized) && (
          <div className="grid min-h-0 flex-1 p-2">
            <AgentPane key={maximized} {...paneProps(agents.find((a) => a.id === maximized)!)} />
          </div>
        )}

        {project && view === 'agents' && screenAgents.length > 0 && !(maximized && screenAgents.some((a) => a.id === maximized)) && (
          <TeamLayout
            lead={null}
            workers={screenAgents}
            lay={lay}
            renderPane={(a, controls) => <AgentPane key={a.id} {...paneProps(a, controls)} />}
            onAddWorker={() => setNewAgent(true)}
            onDeselect={(id) => pickAgents(onScreen.filter((x) => x !== id))}
          />
        )}
      </main>

      {newAgent && project && <AgentDialog project={project} agents={agents} onClose={() => setNewAgent(false)} />}
      {editAgent && project && <AgentDialog project={project} agents={agents} agent={agents.find((a) => a.id === editAgent.id) ?? editAgent} onClose={() => setEditAgent(null)} />}
      {diffFor && <DiffDialog agent={diffFor} onClose={() => setDiffFor(null)} />}
      {toast && (
        <div className="fixed bottom-4 left-1/2 z-50 max-w-lg -translate-x-1/2 rounded-lg border border-line bg-panel-2 px-4 py-2 text-sm shadow-xl" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  );
}

/** Header button that switches between the dark and light themes. */
function ThemeToggle({ className = '' }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const label = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
  return (
    <Button variant="ghost" className={`px-2 text-sm ${className}`} onClick={toggle} title={label} aria-label={label}>
      {theme === 'light' ? (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      )}
    </Button>
  );
}

/** A thin vertical bar between columns; drag it to resize. */
function ResizeHandle({ onMouseDown, active, title }: { onMouseDown: (e: React.MouseEvent) => void; active: boolean; title: string }) {
  return (
    <div role="separator" aria-orientation="vertical" title={title} onMouseDown={onMouseDown} className="group relative z-10 cursor-col-resize">
      <div className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${active ? 'bg-violet-500' : 'bg-line group-hover:bg-violet-500/70'}`} />
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full flex-1 flex-col items-center justify-center p-6 text-center">{children}</div>;
}

function safeGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function safeSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}
