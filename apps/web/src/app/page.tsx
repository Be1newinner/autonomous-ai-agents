'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api, initHub, socket } from '@/lib/hub';
import { useProject } from '@/lib/useProject';
import { AgentPane } from '@/components/AgentPane';
import { Comms } from '@/components/Comms';
import { DiffDialog } from '@/components/DiffDialog';
import { NewAgentDialog } from '@/components/NewAgentDialog';
import { Sidebar, type ProjectWithAgents } from '@/components/Sidebar';
import { Button } from '@/components/ui';

const LAST_PROJECT = 'crew.lastProject';

function gridCols(n: number) {
  if (n <= 1) return 'grid-cols-1';
  if (n <= 4) return 'grid-cols-2';
  return 'grid-cols-3';
}

export default function Home() {
  const [ready, setReady] = useState<'loading' | 'ok' | 'no-config'>('loading');
  const [connected, setConnected] = useState(false);
  const [projects, setProjects] = useState<ProjectWithAgents[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [maximized, setMaximized] = useState<string | null>(null);
  const [showComms, setShowComms] = useState(true);
  const [newAgent, setNewAgent] = useState(false);
  const [diffFor, setDiffFor] = useState<AgentView | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<{ file: string; handles: string[] }[]>([]);

  const { project, agents, messages, error } = useProject(selected);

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
    window.addEventListener('crew:toast', onToast);
    return () => {
      off();
      window.removeEventListener('crew:toast', onToast);
    };
  }, [loadProjects]);

  // Reload the project list after a reconnect (the Hub may have restarted).
  useEffect(() => {
    if (connected && ready === 'ok') loadProjects().catch(() => undefined);
  }, [connected, ready, loadProjects]);

  useEffect(() => {
    if (selected) safeSet(LAST_PROJECT, selected);
    setMaximized(null);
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
  const visible = maximized ? agents.filter((a) => a.id === maximized) : agents;

  return (
    <div className="grid h-screen" style={{ gridTemplateColumns: `240px 1fr ${showComms && project ? '340px' : ''}` }}>
      <Sidebar projects={sidebarProjects} selected={selected} onSelect={setSelected} onChanged={(id) => loadProjects(id)} connected={connected} />

      <main className="flex min-h-0 min-w-0 flex-col">
        <div className="drag flex h-11 shrink-0 items-center gap-3 border-b border-line px-3">
          {project ? (
            <>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{project.name}</div>
                <div className="truncate text-[11px] text-muted">
                  {project.repoPath} · base <span className="font-mono">{project.baseBranch}</span>
                </div>
              </div>
              <div className="ml-auto flex items-center gap-1.5">
                <span className="text-[11px] text-muted">
                  {running}/{agents.length} running
                </span>
                <Button variant="primary" onClick={() => setNewAgent(true)}>
                  + Agent
                </Button>
                <Button
                  variant="danger"
                  disabled={running === 0}
                  title="Kill switch: stop every agent in this project"
                  onClick={() => api('POST', `/projects/${project.id}/stop-all`).catch((e: Error) => setToast(e.message))}
                >
                  Stop all
                </Button>
                <Button variant="ghost" onClick={() => setShowComms((v) => !v)}>
                  {showComms ? 'Hide comms' : 'Comms'}
                </Button>
              </div>
            </>
          ) : (
            <span className="text-sm text-muted">No project selected</span>
          )}
        </div>

        {conflicts.length > 0 && (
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

        {project && agents.length === 0 && (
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

        {project && agents.length > 0 && (
          <div className={`grid min-h-0 flex-1 auto-rows-fr gap-2 p-2 ${gridCols(visible.length)}`}>
            {visible.map((a) => (
              <AgentPane
                key={a.id}
                agent={a}
                maximized={maximized === a.id}
                onToggleMaximize={() => setMaximized((m) => (m === a.id ? null : a.id))}
                onShowDiff={() => setDiffFor(a)}
                onError={setToast}
              />
            ))}
          </div>
        )}
      </main>

      {showComms && project && <Comms projectId={project.id} agents={agents} messages={messages} />}

      {newAgent && project && <NewAgentDialog projectId={project.id} hasLead={agents.some((a) => a.isLead)} onClose={() => setNewAgent(false)} />}
      {diffFor && <DiffDialog agent={diffFor} onClose={() => setDiffFor(null)} />}
      {toast && (
        <div className="fixed bottom-4 left-1/2 z-50 max-w-lg -translate-x-1/2 rounded-lg border border-line bg-panel-2 px-4 py-2 text-sm shadow-xl" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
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
