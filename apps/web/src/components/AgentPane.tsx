'use client';
import { useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { Terminal } from './Terminal';
import { Button, STATUS, StatusDot, inputCls } from './ui';

export function AgentPane({
  agent,
  maximized,
  onToggleMaximize,
  onShowDiff,
  onError,
}: {
  agent: AgentView;
  maximized: boolean;
  onToggleMaximize: () => void;
  onShowDiff: () => void;
  onError: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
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
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-bg"
      style={{ borderTopColor: agent.color, borderTopWidth: 2 }}
    >
      <header className="flex items-center gap-2 border-b border-line bg-panel px-2.5 py-1.5">
        <span className="h-5 w-5 shrink-0 rounded-full text-center text-[11px] font-bold leading-5 text-white" style={{ background: agent.color }}>
          {agent.handle[0]!.toUpperCase()}
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            @{agent.handle}
            {agent.isLead && <span className="rounded bg-violet-500/20 px-1 text-[10px] font-medium text-violet-300">LEAD</span>}
            <span className="truncate text-xs font-normal text-muted">{agent.role}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px]">
            <StatusDot status={agent.status} />
            <span className={s.text}>{agent.statusDetail ? `${s.label}: ${agent.statusDetail}` : s.label}</span>
          </div>
        </div>

        <div className="ml-2 min-w-0 flex-1 truncate text-[11px] text-muted">
          {editingTask ? (
            <input
              autoFocus
              className={`${inputCls} py-0.5 text-xs`}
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
            <button className="truncate hover:text-fg" title="Change task (restarts the agent in that task's worktree)" onClick={() => setEditingTask(true)}>
              <span className="font-mono">{agent.taskKey ?? 'no task'}</span>
              {agent.branch && <span className="font-mono text-muted/70"> · {agent.branch}</span>}
            </button>
          )}
        </div>

        {agent.unread > 0 && (
          <span className="rounded-full bg-violet-600 px-1.5 text-[10px] font-semibold text-white" title="Unread messages for this agent">
            {agent.unread}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {running ? (
            <Button variant="danger" disabled={busy} onClick={() => act(() => api('POST', `/agents/${agent.id}/stop`))}>
              Stop
            </Button>
          ) : (
            <>
              <Button variant="primary" disabled={busy} onClick={() => act(() => api('POST', `/agents/${agent.id}/start`, {}))}>
                {agent.claudeSessionId ? 'Resume' : 'Start'}
              </Button>
              {agent.claudeSessionId && (
                <Button disabled={busy} title="Start a new conversation in the same worktree" onClick={() => act(() => api('POST', `/agents/${agent.id}/start`, { fresh: true }))}>
                  New
                </Button>
              )}
            </>
          )}
          <Button variant="ghost" title="Show changes in this agent's worktree" onClick={onShowDiff} disabled={!agent.worktreePath}>
            Diff
          </Button>
          {bridge() && agent.worktreePath && (
            <Button variant="ghost" title="Open worktree in your editor" onClick={() => bridge()!.openInEditor(agent.worktreePath!)}>
              Open
            </Button>
          )}
          <Button variant="ghost" title={maximized ? 'Back to grid' : 'Maximize'} onClick={onToggleMaximize}>
            {maximized ? '⤡' : '⤢'}
          </Button>
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <Terminal agentId={agent.id} running={running} focused={maximized} />
        {!running && !agent.claudeSessionId && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted">
            Press Start to launch Claude Code for @{agent.handle}
          </div>
        )}
      </div>
    </section>
  );
}
