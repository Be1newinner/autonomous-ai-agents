'use client';
import { useState } from 'react';
import type { AgentView, Task, TaskStatusCategory } from '@crew/shared/types';
import { api } from '@/lib/hub';
import type { TasksState } from '@/lib/useProject';
import type { ProjectFull } from '@/lib/options';
import { Button, ErrorText } from './ui';

const COLUMNS: { key: TaskStatusCategory; label: string }[] = [
  { key: 'new', label: 'To do' },
  { key: 'indeterminate', label: 'In progress' },
  { key: 'done', label: 'Done (last 14 days)' },
];

const PRIORITY_CLS: Record<string, string> = {
  Highest: 'text-red-300',
  High: 'text-orange-300',
  Medium: 'text-amber-200',
  Low: 'text-sky-300',
  Lowest: 'text-muted',
};

export function BoardView({
  project,
  agents,
  tasks,
  onOpenSettings,
}: {
  project: ProjectFull;
  agents: AgentView[];
  tasks: TasksState;
  onOpenSettings: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!project.jira) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="font-semibold">Jira isn't connected</p>
        <p className="max-w-md text-sm text-muted">
          Connect Jira with the Lead's admin account, then give each worker its own Jira account. The Lead hands out issues, and workers pick up
          what's assigned to them.
        </p>
        <Button variant="primary" onClick={onOpenSettings}>
          Connect Jira
        </Button>
      </div>
    );
  }

  const assignable = agents.filter((a) => a.jira);
  const byAgent = new Map(agents.map((a) => [a.id, a]));

  async function sync() {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/projects/${project.id}/tasks/sync`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function assign(t: Task, agentId: string) {
    setError(null);
    try {
      await api('POST', `/projects/${project.id}/tasks/${t.key}/assign`, { agentId: agentId || null });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-line px-3 py-2 text-xs">
        <span className="font-semibold">{project.jira.projectKey}</span>
        <span className="text-muted">{project.jira.site.replace(/^https?:\/\//, '')}</span>
        <span className="text-muted">· {tasks.syncedAt ? `synced ${new Date(tasks.syncedAt).toLocaleTimeString()}` : 'not synced yet'}</span>
        {assignable.length === 0 && <span className="text-amber-300">No developer has a Jira account yet: connect one in a developer's ⚙ settings.</span>}
        <Button className="ml-auto" disabled={busy} onClick={sync}>
          {busy ? 'Syncing…' : '↻ Sync'}
        </Button>
      </div>
      {(error || tasks.error) && (
        <div className="px-3 pt-2">
          <ErrorText>{error ?? tasks.error}</ErrorText>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-3 gap-2 p-2">
        {COLUMNS.map((col) => {
          const list = tasks.tasks.filter((t) => t.statusCategory === col.key);
          return (
            <section key={col.key} className="flex min-h-0 flex-col rounded-lg border border-line bg-panel">
              <h3 className="border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted">
                {col.label} <span className="opacity-60">{list.length}</span>
              </h3>
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                {list.map((t) => {
                  const ag = t.agentId ? byAgent.get(t.agentId) : null;
                  return (
                    <div key={t.key} className="rounded-md border border-line bg-bg p-2.5" style={ag ? { borderLeft: `3px solid ${ag.color}` } : undefined}>
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <a href={t.url} target="_blank" rel="noreferrer" className="font-mono text-violet-300 hover:underline">
                          {t.key}
                        </a>
                        <span className="text-muted">{t.issueType}</span>
                        {t.priority && <span className={PRIORITY_CLS[t.priority] ?? 'text-muted'}>{t.priority}</span>}
                        <span className="ml-auto truncate text-muted">{t.status}</span>
                      </div>
                      <p className="mt-1 text-sm">{t.summary}</p>
                      <div className="mt-2 flex items-center gap-2 text-[11px]">
                        {col.key === 'done' ? (
                          <span className="text-muted">{ag ? `@${ag.handle}` : (t.assigneeName ?? 'unassigned')}</span>
                        ) : (
                          <select
                            className="rounded border border-line bg-panel px-1.5 py-0.5 text-[11px]"
                            value={t.agentId ?? (t.assigneeAccountId ? 'other' : '')}
                            onChange={(e) => e.target.value !== 'other' && assign(t, e.target.value)}
                          >
                            <option value="">Unassigned</option>
                            {t.assigneeAccountId && !t.agentId && <option value="other">{t.assigneeName ?? 'Someone else'}</option>}
                            {assignable.map((a) => (
                              <option key={a.id} value={a.id}>
                                @{a.handle} ({a.role})
                              </option>
                            ))}
                          </select>
                        )}
                        {ag?.taskKey === t.key && ag.status !== 'stopped' && <span className="text-emerald-300">● working on it</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
