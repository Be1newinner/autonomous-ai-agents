'use client';
import { useEffect, useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { Terminal } from './Terminal';
import { HistoryDialog } from './HistoryDialog';
import { Button, IconButton, STATUS, StatusDot, inputCls } from './ui';
import { Icon } from './icons';
import { modelLabel } from '@/lib/options';
import { PaneMenu, layoutItems, type MenuItem, type PaneLayoutControls } from './PaneMenu';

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

  const model = modelLabel(agent.model ?? defaults.model) ?? 'default';
  const subModel = modelLabel(agent.subagentModel ?? defaults.subagentModel);
  const modelTitle = `Main model: ${model} · Subagents: ${subModel ?? 'default'}${agent.skills.length ? ` · Skills: ${agent.skills.join(', ')}` : ''}`;
  const name = agent.isLead ? 'Project Manager' : `@${agent.handle}`;
  const statusText = agent.statusDetail ? `${s.label}: ${agent.statusDetail}` : s.label;
  const start = (fresh?: boolean) =>
    act(async () => {
      const r = await api<{ pickedTask: string | null; warning: string | null }>('POST', `/agents/${agent.id}/start`, fresh ? { fresh: true } : {});
      if (r.warning) onError(r.warning);
      else if (r.pickedTask) onError(`@${agent.handle} picked up ${r.pickedTask} and is starting on it.`);
    });

  const menu: MenuItem[] = [
    { label: 'History', onClick: () => setShowHistory(true), hint: 'past tasks' },
    { label: 'Diff', onClick: agent.worktreePath ? onShowDiff : undefined, hint: 'worktree changes' },
    ...(bridge() && agent.worktreePath ? [{ label: 'Open in editor', onClick: () => bridge()!.openInEditor(agent.worktreePath!) }] : []),
    { label: 'Change task…', onClick: () => setEditingTask(true), hint: agent.taskKey ?? 'none' },
    ...(!running && agent.claudeSessionId ? [{ label: 'New conversation', onClick: () => start(true), hint: 'same worktree' }] : []),
    { label: 'Agent settings…', onClick: onEdit, hint: 'role, models, Jira' },
    ...(layout && !maximized ? (['divider', ...layoutItems(layout)] as MenuItem[]) : []),
  ];

  return (
    <section
      className="group/pane flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-term-bg"
      aria-label={`${name} terminal`}
    >
      <header
        className={`@container flex h-8 shrink-0 items-center gap-1.5 border-b border-line bg-panel pl-2 pr-1 group-focus-within/pane:bg-panel-2 ${layout?.draggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
        style={{ boxShadow: `inset 0 2px 0 ${agent.color}` }}
        draggable={layout?.draggable && !editingTask}
        onDragStart={layout?.onDragStart}
        onDoubleClick={(e) => (e.target as HTMLElement).closest('button,input') === null && onToggleMaximize()}
        title={layout?.draggable ? 'Drag to move this pane · double-click to maximize' : 'Double-click to maximize'}
      >
        <span className="h-[18px] w-[18px] shrink-0 rounded-full text-center text-[10px] font-bold leading-[18px] text-white" style={{ background: agent.color }} aria-hidden>
          {agent.handle[0]!.toUpperCase()}
        </span>
        <span className="shrink-0 text-[13px] font-semibold">{name}</span>
        {agent.isLead && <span className="hidden shrink-0 rounded bg-violet-500/20 px-1 text-[9px] font-medium text-violet-300 @md:inline">MAIN</span>}
        {!agent.isLead && <span className="hidden min-w-0 max-w-[10rem] shrink truncate text-[11px] text-muted @2xl:inline">{agent.role}</span>}
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px]" title={statusText}>
          <StatusDot status={agent.status} />
          <span className={`hidden truncate @xs:inline ${s.text}`}>{statusText}</span>
        </span>
        {editingTask ? (
          <input
            autoFocus
            className={`${inputCls} w-48 py-0 text-[11px]`}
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
          <button
            className="hidden max-w-[8rem] shrink-0 truncate rounded px-1 font-mono text-[11px] text-muted hover:bg-white/5 hover:text-fg @xl:inline"
            title="Change task (restarts the agent in that task's worktree)"
            onClick={() => setEditingTask(true)}
          >
            {agent.taskKey ?? 'no task'}
          </button>
        )}
        <span className="hidden @3xl:contents">
          <BranchChip branch={agent.branch} from={agent.baseBranch ?? defaults.baseBranch} />
        </span>
        <span className="hidden shrink-0 truncate rounded bg-white/5 px-1 text-[10px] text-muted @4xl:inline" title={modelTitle}>
          {model}
          {subModel && ` / ${subModel}`}
        </span>
        {agent.unread > 0 && (
          <span className="shrink-0 rounded-full bg-violet-600 px-1.5 text-[10px] font-semibold text-white" title="Unread messages for this agent">
            {agent.unread}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          {running ? (
            <Button variant="danger" className="h-6 px-2 py-0" disabled={busy} onClick={() => act(() => api('POST', `/agents/${agent.id}/stop`))}>
              Stop
            </Button>
          ) : (
            <Button
              variant="primary"
              className="h-6 px-2 py-0"
              disabled={busy || jiraRequired}
              title={jiraRequired ? 'Connect a Jira account first' : agent.claudeSessionId ? 'Resume the last conversation' : undefined}
              onClick={() => start()}
            >
              {agent.claudeSessionId ? 'Resume' : 'Start'}
            </Button>
          )}
          <IconButton label="Diff: changes in this agent's worktree" className="hidden @lg:inline-flex" onClick={onShowDiff} disabled={!agent.worktreePath}>
            <Icon name="diff" size={14} />
          </IconButton>
          <IconButton label="History: past tasks and their terminal output" className="hidden @lg:inline-flex" onClick={() => setShowHistory(true)}>
            <Icon name="history" size={14} />
          </IconButton>
          <PaneMenu items={menu} tip={layout?.draggable && !maximized ? 'Tip: drag a pane by its header to move it.' : undefined} />
          <IconButton label={maximized ? 'Back to all panes' : 'Maximize this pane'} onClick={onToggleMaximize}>
            <Icon name={maximized ? 'restore' : 'maximize'} size={13} />
          </IconButton>
        </div>
      </header>

      {agent.usageLimit && <UsageLimitBar agent={agent} onError={onError} />}
      {!agent.usageLimit && agent.status === 'waiting-on-human' && (
        <div className="flex shrink-0 items-center gap-2 border-b border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-200">
          <span className="min-w-0 flex-1 truncate">Waiting for you{agent.statusDetail ? `: ${agent.statusDetail}` : ''}</span>
          <button className="shrink-0 underline" onClick={() => window.dispatchEvent(new CustomEvent('crew:view', { detail: 'attention' }))}>
            Needs me
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <Terminal agentId={agent.id} running={running} focused={maximized} />
        {jiraRequired && !running && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-term-bg/90 p-4 text-center">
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
      className="max-w-[14rem] shrink-0 truncate rounded bg-emerald-500/10 px-1.5 font-mono text-[11px] font-normal text-emerald-300"
      title={`On branch ${branch} (started from ${from})`}
    >
      ⎇ {branch}
    </span>
  ) : (
    <span className="max-w-[14rem] shrink-0 truncate rounded bg-white/5 px-1.5 font-mono text-[11px] font-normal text-muted" title="Branch this agent will start from">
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
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-orange-500/30 bg-orange-500/10 px-2.5 py-1 text-[11px] text-orange-200">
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
