'use client';
import { useMemo, useState } from 'react';
import type { AgentView, Task, TaskStatusCategory } from '@crew/shared/types';
import type { TasksState } from '@/lib/useProject';
import { TaskTimeline } from './TaskTimeline';

const CATEGORY_ORDER: Record<TaskStatusCategory, number> = { new: 0, indeterminate: 1, done: 2 };
const STATUS_CLS: Record<TaskStatusCategory, string> = {
  new: 'bg-white/10 text-fg',
  indeterminate: 'bg-sky-500/15 text-sky-300',
  done: 'bg-emerald-500/15 text-emerald-300',
};

/** Jira issues as a list, with filters at the bottom: by status (To do, In review, Done…) and by developer. */
export function JiraTasks({ projectId, agents, tasks, jiraConnected }: { projectId: string; agents: AgentView[]; tasks: TasksState; jiraConnected: boolean }) {
  const [timelineFor, setTimelineFor] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('all');
  const [who, setWho] = useState<string>('all'); // 'all' | 'none' | agent id

  const developers = agents.filter((a) => !a.isLead || a.jira);
  const byAgent = new Map(agents.map((a) => [a.id, a]));
  // Tasks agents have as their current task. Running agents are "working now"; stopped ones just hold it.
  const current = new Map<string, AgentView[]>();
  for (const a of agents) if (a.taskKey && !a.taskKey.startsWith('local-')) current.set(a.taskKey, [...(current.get(a.taskKey) ?? []), a]);
  const workingNow = (key: string) => (current.get(key) ?? []).some((a) => a.status !== 'stopped');

  // Statuses that actually exist, in workflow order (to do → in progress → done).
  const statuses = useMemo(() => {
    const m = new Map<string, { name: string; cat: TaskStatusCategory; n: number }>();
    for (const t of tasks.tasks) {
      const cur = m.get(t.status) ?? { name: t.status, cat: t.statusCategory, n: 0 };
      cur.n++;
      m.set(t.status, cur);
    }
    return [...m.values()].sort((a, b) => CATEGORY_ORDER[a.cat] - CATEGORY_ORDER[b.cat] || a.name.localeCompare(b.name));
  }, [tasks.tasks]);

  const matchesWho = (t: Task) => (who === 'all' ? true : who === 'none' ? !t.assigneeAccountId : t.agentId === who);
  const matchesStatus = (t: Task) => (status === 'all' ? true : status === '__now' ? workingNow(t.key) : t.status === status);
  const shown = tasks.tasks.filter((t) => matchesStatus(t) && matchesWho(t));
  // Counts on each chip respect the other filter.
  const statusCount = (name: string) => tasks.tasks.filter((t) => matchesWho(t) && (name === 'all' ? true : name === '__now' ? workingNow(t.key) : t.status === name)).length;
  const whoCount = (id: string) => tasks.tasks.filter((t) => matchesStatus(t) && (id === 'all' ? true : id === 'none' ? !t.assigneeAccountId : t.agentId === id)).length;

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

  if (!jiraConnected) {
    return <p className="p-4 text-xs text-muted">Jira isn't connected for this project. Connect it in Settings to see tasks here.</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tasks.error && <p className="mx-3 mt-2 rounded bg-red-500/10 px-2 py-1 text-[11px] text-red-300">{tasks.error}</p>}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-3">
        {shown.length === 0 && <p className="text-xs text-muted">No tasks match these filters.</p>}
        {shown.map((t) => {
          const a = t.agentId ? byAgent.get(t.agentId) : null;
          const holders = current.get(t.key) ?? [];
          const active = holders.find((h) => h.status !== 'stopped');
          const outline = active ?? holders[0];
          return (
            <div key={t.key}>
            <a
              href={t.url}
              target="_blank"
              rel="noreferrer"
              className={`block rounded-md border bg-bg p-2.5 hover:border-violet-500/60 ${outline ? '' : 'border-line'}`}
              style={outline ? { borderColor: outline.color, borderStyle: active ? 'solid' : 'dashed', boxShadow: active ? `0 0 0 1px ${outline.color}` : undefined } : undefined}
            >
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="font-mono text-muted">{t.key}</span>
                {outline && (
                  <span className="rounded px-1 text-[10px] font-medium" style={{ background: `${outline.color}33`, color: outline.color }}>
                    {active ? `● @${outline.handle} working` : `@${outline.handle}'s current task`}
                  </span>
                )}
                {t.priority && <span className="text-muted">{t.priority}</span>}
                <span className={`ml-auto shrink-0 rounded px-1 text-[10px] ${STATUS_CLS[t.statusCategory]}`}>{t.status}</span>
              </div>
              <p className="mt-1 text-sm">{t.summary}</p>
              <div className="mt-1 flex items-center text-[10px]" style={{ color: a?.color ?? '#8b93a7' }}>
                <span>{a ? `@${a.handle}` : (t.assigneeName ?? 'Unassigned')}</span>
                <button
                  className="ml-auto rounded border border-line px-1.5 text-muted hover:text-fg"
                  onClick={(e) => {
                    e.preventDefault();
                    setTimelineFor(timelineFor === t.key ? null : t.key);
                  }}
                >
                  {timelineFor === t.key ? 'Hide timeline' : 'Timeline'}
                </button>
              </div>
            </a>
            {timelineFor === t.key && (
              <div className="mt-1">
                <TaskTimeline projectId={projectId} taskKey={t.key} />
              </div>
            )}
            </div>
          );
        })}
      </div>

      <div className="space-y-1.5 border-t border-line bg-panel px-3 py-2">
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {chip(status === 'all', 'All', statusCount('all'), () => setStatus('all'))}
          {chip(status === '__now', '● Working now', statusCount('__now'), () => setStatus('__now'))}
          {statuses.map((s) => chip(status === s.name, s.name, statusCount(s.name), () => setStatus(s.name)))}
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {chip(who === 'all', 'Everyone', whoCount('all'), () => setWho('all'))}
          {developers.map((a) => chip(who === a.id, `@${a.handle}`, whoCount(a.id), () => setWho(a.id), a.color))}
          {chip(who === 'none', 'Unassigned', whoCount('none'), () => setWho('none'))}
        </div>
      </div>
    </div>
  );
}
