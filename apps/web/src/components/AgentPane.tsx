'use client';
import { useEffect, useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { Terminal } from './Terminal';
import { HistoryDialog } from './HistoryDialog';
import { Button, STATUS, StatusDot, inputCls } from './ui';
import { modelLabel } from '@/lib/options';
import { PaneMenu, type PaneLayoutControls } from './PaneMenu';

export function AgentPane({
  agent,
  maximized,
  onToggleMaximize,
  onShowDiff,
  onEdit,
  onError,
  defaults,
  jiraRequired,
  layout,
}: {
  agent: AgentView;
  maximized: boolean;
  onToggleMaximize: () => void;
  onShowDiff: () => void;
  onEdit: () => void;
  onError: (msg: string) => void;
  defaults: { model: string | null; subagentModel: string | null; baseBranch: string };
  /** True when the project uses Jira and this developer has no Jira account yet: it can't start. */
  jiraRequired?: boolean;
  /** Size / move / hide controls from the window layout. */
  layout?: PaneLayoutControls;
}) {
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [editingTask, setEditingTask] = useState(false);
  const [task, setTask] = useState(agent.taskKey ?? '');
  const running = agent.status !== 'stopped';
  const s = STATUS[agent.status];

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveTask() {
    setEditingTask(false);
    const taskKey = task.trim() || null;
    if (taskKey === agent.taskKey) return;
    await act(async () => {
      await api('PATCH', `/agents/${agent.id}`, { taskKey });
      if (running) await api('POST', `/agents/${agent.id}/restart`, {});
    });
  }

  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-bg"
      style={{ borderTopColor: agent.color, borderTopWidth: 2 }}
    >
      <header
        className={`flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-panel px-2.5 py-1.5 ${layout?.draggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
        draggable={layout?.draggable}
        onDragStart={layout?.onDragStart}
        title={layout?.draggable ? 'Drag to move this pane' : undefined}
      >
        <span className="h-5 w-5 shrink-0 rounded-full text-center text-[11px] font-bold leading-5 text-white" style={{ background: agent.color }}>
          {agent.handle[0]!.toUpperCase()}
        </span>
        <div className="min-w-[9rem] flex-1">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            {agent.isLead ? (
              <>
                Project Manager
                <span className="text-xs font-normal text-muted">@{agent.handle}</span>
                <span className="rounded bg-violet-500/20 px-1 text-[10px] font-medium text-violet-300">MAIN</span>
              </>
            ) : (
              <>
                @{agent.handle}
                <span className="truncate text-xs font-normal text-muted">{agent.role}</span>
              </>
            )}
            <BranchChip branch={agent.branch} from={agent.baseBranch ?? defaults.baseBranch} />
          </div>
          <div className="flex items-center gap-1.5 text-[11px]">
            <StatusDot status={agent.status} />
            <span className={`truncate ${s.text}`}>{agent.statusDetail ? `${s.label}: ${agent.statusDetail}` : s.label}</span>
            <span
              className="truncate rounded bg-white/5 px-1 text-[10px] text-muted"
              title={`Main model: ${modelLabel(agent.model ?? defaults.model) ?? 'default'} · Subagents: ${modelLabel(agent.subagentModel ?? defaults.subagentModel) ?? 'default'}${agent.skills.length ? ` · Skills: ${agent.skills.join(', ')}` : ''}`}
            >
              {modelLabel(agent.model ?? defaults.model) ?? 'default'}
              {(agent.subagentModel ?? defaults.subagentModel) && ` / ${modelLabel(agent.subagentModel ?? defaults.subagentModel)}`}
              {agent.skills.length > 0 && ` · ${agent.skills.length} skill${agent.skills.length === 1 ? '' : 's'}`}
            </span>
            <span className="text-muted/50">·</span>
            {editingTask ? (
            <input
              autoFocus
              className={`${inputCls} w-56 py-0 text-[11px]`}
              placeholder="Task key, e.g. PROJ-123 (empty = none)"
              value={task}
              onChange={(e) => setTask(e.target.value)}
              onBlur={saveTask}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveTask();
                if (e.key === 'Escape') setEditingTask(false);
              }}
            />
          ) : (
            <button className="min-w-0 truncate text-muted hover:text-fg" title="Change task (restarts the agent in that task's worktree)" onClick={() => setEditingTask(true)}>
              <span className="font-mono">{agent.taskKey ?? 'no task'}</span>

            </button>
          )}
          </div>
        </div>

        {agent.unread > 0 && (
          <span className="rounded-full bg-violet-600 px-1.5 text-[10px] font-semibold text-white" title="Unread messages for this agent">
            {agent.unread}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {running ? (
            <Button variant="danger" disabled={busy} onClick={() => act(() => api('POST', `/agents/${agent.id}/stop`))}>
              Stop
            </Button>
          ) : (
            <>
              <Button
                variant="primary"
                disabled={busy || jiraRequired}
                title={jiraRequired ? 'Connect a Jira account first' : undefined}
                onClick={() =>
                  act(async () => {
                    const r = await api<{ pickedTask: string | null; warning: string | null }>('POST', `/agents/${agent.id}/start`, {});
                    if (r.warning) onError(r.warning);
                    else if (r.pickedTask) onError(`@${agent.handle} picked up ${r.pickedTask} and is starting on it.`);
                  })
                }
              >
                {agent.claudeSessionId ? 'Resume' : 'Start'}
              </Button>
              {agent.claudeSessionId && (
                <Button disabled={busy} title="Start a new conversation in the same worktree" onClick={() => act(() => api('POST', `/agents/${agent.id}/start`, { fresh: true }))}>
                  New
                </Button>
              )}
            </>
          )}
          <Button variant="ghost" title="Past tasks and their terminal output" onClick={() => setShowHistory(true)}>
            History
          </Button>
          <Button variant="ghost" title="Show changes in this agent's worktree" onClick={onShowDiff} disabled={!agent.worktreePath}>
            Diff
          </Button>
          {bridge() && agent.worktreePath && (
            <Button variant="ghost" title="Open worktree in your editor" onClick={() => bridge()!.openInEditor(agent.worktreePath!)}>
              Open
            </Button>
          )}
          <Button variant="ghost" title="Agent settings: role, models, skills, Jira" onClick={onEdit}>
            ⚙
          </Button>
          {layout && !maximized && <PaneMenu c={layout} />}
          <Button variant="ghost" title={maximized ? 'Back to grid' : 'Maximize'} onClick={onToggleMaximize}>
            {maximized ? '⤡' : '⤢'}
          </Button>
        </div>
      </header>

      {agent.usageLimit && <UsageLimitBar agent={agent} onError={onError} />}
      {!agent.usageLimit && agent.status === 'waiting-on-human' && (
        <div className="flex items-center gap-2 border-b border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-200">
          <span className="min-w-0 flex-1 truncate">Waiting for you{agent.statusDetail ? `: ${agent.statusDetail}` : ''}</span>
          <button className="shrink-0 underline" onClick={() => window.dispatchEvent(new CustomEvent('crew:view', { detail: 'attention' }))}>
            Needs me
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <Terminal agentId={agent.id} running={running} focused={maximized} />
        {jiraRequired && !running && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-bg/90 p-4 text-center">
            <p className="text-sm font-semibold">@{agent.handle} needs a Jira account</p>
            <p className="max-w-xs text-xs text-muted">
              Developers work only on Jira issues assigned to their own account. Connect the Jira user you've set up for @{agent.handle}.
            </p>
            <Button variant="primary" onClick={onEdit}>
              Connect Jira account
            </Button>
          </div>
        )}
        {!jiraRequired && !running && !agent.claudeSessionId && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted">
            Press Start to launch {agent.isLead ? 'the Project Manager' : `Claude Code for @${agent.handle}`}
          </div>
        )}
      </div>
      {showHistory && <HistoryDialog agent={agent} onClose={() => setShowHistory(false)} />}
    </section>
  );
}

/** The branch the agent is on, next to its name. Before its first start: the branch it will start from. */
function BranchChip({ branch, from }: { branch: string | null; from: string }) {
  return branch ? (
    <span
      className="max-w-[16rem] truncate rounded bg-emerald-500/10 px-1.5 font-mono text-[11px] font-normal text-emerald-300"
      title={`On branch ${branch} (started from ${from})`}
    >
      ⎇ {branch}
    </span>
  ) : (
    <span className="max-w-[16rem] truncate rounded bg-white/5 px-1.5 font-mono text-[11px] font-normal text-muted" title="Branch this agent will start from">
      ⎇ from {from}
    </span>
  );
}

interface ClaudeAccount {
  key: string;
  label: string;
  claudeBin: string | null;
  claudeConfigDir: string | null;
  agents: string[];
  usageLimit: { resetText: string | null } | null;
}

/** Shown when the agent's Claude account hit its usage limit: pick another account and switch (manual). */
function UsageLimitBar({ agent, onError }: { agent: AgentView; onError: (msg: string) => void }) {
  const [accounts, setAccounts] = useState<ClaudeAccount[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const limit = agent.usageLimit!;

  useEffect(() => {
    api<ClaudeAccount[]>('GET', `/projects/${agent.projectId}/claude-accounts`)
      .then(setAccounts)
      .catch(() => setAccounts([]));
  }, [agent.projectId]);

  // Every account except the one this agent is on (the hub groups installs by account).
  const others = accounts.filter((a) => !a.agents.includes(agent.handle));
  const chosen = others.find((a) => a.key === pick);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-orange-500/30 bg-orange-500/10 px-2.5 py-1.5 text-[11px] text-orange-200">
      <span className="font-semibold">Usage limit reached</span>
      <span className="text-orange-200/80">{limit.resetText ? `resets ${limit.resetText}` : 'reset time unknown'}</span>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <select className={`${inputCls} w-52 py-0 text-[11px]`} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{others.length ? 'Switch to account…' : 'No other account known (add one in Settings)'}</option>
          {others.map((a) => (
            <option key={a.key} value={a.key} disabled={Boolean(a.usageLimit)}>
              {a.label}
              {a.agents.length ? ` · ${a.agents.map((h) => '@' + h).join(' ')}` : ''}
              {a.usageLimit ? ' (also at limit)' : ''}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          disabled={busy || !chosen}
          title="Restarts this agent on that account, in the same worktree, as a new conversation"
          onClick={() => run(() => api('POST', `/agents/${agent.id}/switch-account`, { claudeBin: chosen!.claudeBin, claudeConfigDir: chosen!.claudeConfigDir }))}
        >
          Switch &amp; restart
        </Button>
        <Button disabled={busy} title="The limit has lifted: clear this warning" onClick={() => run(() => api('POST', `/agents/${agent.id}/clear-limit`, {}))}>
          Mark available
        </Button>
      </div>
    </div>
  );
}
