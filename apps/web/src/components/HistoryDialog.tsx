'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { onThemeChange, readTheme } from '@/lib/theme';
import { MIN_CONTRAST, terminalTheme } from '@/lib/terminalTheme';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { ErrorText, Modal } from './ui';

export interface HistoryItem {
  id: string;
  agentId: string;
  handle: string;
  color: string;
  isLead: boolean;
  taskKey: string | null;
  taskSummary: string | null;
  taskStatus: string | null;
  branch: string;
  startedAt: string;
  endedAt: string | null;
  live: boolean;
  hasLog: boolean;
  /** Claude's transcript exists, so the conversation can be shown. */
  hasChat: boolean;
  /** The task is closed in Jira or was merged by the Project Manager. */
  done: boolean;
}

export const canOpen = (i: HistoryItem) => i.hasLog || i.hasChat || i.live;

export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Everything this agent worked on, task by task. Pick a session to replay what its terminal showed. */
export function HistoryDialog({ agent, onClose }: { agent: AgentView; onClose: () => void }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<HistoryItem[]>('GET', `/agents/${agent.id}/history`).then(
      (l) => {
        setItems(l);
        setSelected(l.find(canOpen)?.id ?? null);
      },
      (e: Error) => setError(e.message),
    );
  }, [agent.id]);

  // Group sessions by task, newest task first.
  const groups = useMemo(() => {
    const m = new Map<string, HistoryItem[]>();
    for (const i of items ?? []) {
      const k = i.taskKey ?? 'no task';
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    return [...m.entries()];
  }, [items]);

  return (
    <Modal title={`History of @${agent.handle}`} onClose={onClose} wide>
      <ErrorText>{error}</ErrorText>
      {!items && !error && <p className="text-sm text-muted">Loading…</p>}
      {items && items.length === 0 && <p className="text-sm text-muted">No sessions yet. Each task the agent works on will appear here, with its terminal output.</p>}
      {items && items.length > 0 && (
        <div className="flex h-[70vh] gap-3">
          <div className="w-64 shrink-0 space-y-3 overflow-y-auto pr-1">
            {groups.map(([key, list]) => (
              <div key={key}>
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="font-mono font-semibold">{key}</span>
                  {list[0]!.taskStatus && <span className="rounded bg-white/10 px-1 text-[10px]">{list[0]!.taskStatus}</span>}
                </div>
                {list[0]!.taskSummary && <p className="truncate text-[11px] text-muted" title={list[0]!.taskSummary}>{list[0]!.taskSummary}</p>}
                <div className="mt-1 space-y-1">
                  {list.map((i) => (
                    <button
                      key={i.id}
                      disabled={!canOpen(i)}
                      onClick={() => setSelected(i.id)}
                      className={`block w-full rounded-md border px-2 py-1 text-left text-[11px] disabled:opacity-40 ${
                        selected === i.id ? 'border-violet-500 bg-violet-500/10' : 'border-line hover:border-violet-500/60'
                      }`}
                    >
                      <div>{when(i.startedAt)}{i.live ? ' · running now' : i.endedAt ? ` → ${when(i.endedAt)}` : ''}</div>
                      <div className="truncate font-mono text-emerald-300/80">⎇ {i.branch}</div>
                      {!canOpen(i) && <div className="text-muted">no saved output</div>}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <SessionViewer item={items.find((i) => i.id === selected) ?? null} />
        </div>
      )}
    </Modal>
  );
}

interface ChatEntry {
  role: 'user' | 'assistant' | 'tool';
  text: string;
  at: string | null;
}

/**
 * One session: its conversation (from Claude's transcript) or a replay of its terminal.
 * The conversation is the default; a full-screen TUI's terminal replay often keeps only the last screen.
 */
export function SessionViewer({ item }: { item: HistoryItem | null }) {
  const [mode, setMode] = useState<'chat' | 'terminal'>('chat');
  const [chat, setChat] = useState<ChatEntry[] | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [toolsShown, setToolsShown] = useState(false);
  const id = item?.id ?? null;
  const effective = mode === 'chat' && item && !item.hasChat ? 'terminal' : mode;

  useEffect(() => {
    setChat(null);
    setLog(null);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    if (effective === 'chat' && chat === null) {
      api<{ entries: ChatEntry[] }>('GET', `/sessions/${id}/chat`).then(
        (r) => setChat(r.entries),
        () => setChat([]),
      );
    }
    if (effective === 'terminal' && log === null) {
      api<{ data: string }>('GET', `/sessions/${id}/log`).then(
        (r) => setLog(r.data),
        () => setLog(''),
      );
    }
  }, [id, effective, chat, log]);

  const tab = (m: 'chat' | 'terminal', label: string, disabled: boolean) => (
    <button
      onClick={() => setMode(m)}
      disabled={disabled}
      className={`rounded px-2 py-0.5 text-[11px] disabled:opacity-40 ${effective === m ? 'bg-violet-500/20 text-fg' : 'text-muted hover:text-fg'}`}
    >
      {label}
    </button>
  );
  const shown = (chat ?? []).filter((e) => toolsShown || e.role !== 'tool');

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-term-bg">
      {item && (
        <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
          {tab('chat', 'Chat', !item.hasChat)}
          {tab('terminal', 'Terminal', !item.hasLog && !item.live)}
          {effective === 'chat' && (
            <label className="ml-auto flex items-center gap-1.5 text-[11px] text-muted">
              <input type="checkbox" checked={toolsShown} onChange={(e) => setToolsShown(e.target.checked)} />
              Show tool calls
            </label>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        {!item ? (
          <p className="p-3 text-xs text-muted">Pick a session on the left to see its conversation.</p>
        ) : effective === 'chat' ? (
          chat === null ? (
            <p className="p-3 text-xs text-muted">Loading…</p>
          ) : shown.length === 0 ? (
            <p className="p-3 text-xs text-muted">{chat.length ? 'Only tool calls in this session. Tick "Show tool calls".' : 'No conversation saved for this session.'}</p>
          ) : (
            <ChatLog entries={shown} />
          )
        ) : log === null ? (
          <p className="p-3 text-xs text-muted">Loading…</p>
        ) : (
          <ReadOnlyTerminal data={log} />
        )}
      </div>
    </div>
  );
}

function ChatLog({ entries }: { entries: ChatEntry[] }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [entries]);
  return (
    <div className="h-full space-y-2 overflow-y-auto p-3 text-xs">
      {entries.map((e, i) =>
        e.role === 'tool' ? (
          <div key={i} className="truncate font-mono text-[11px] text-muted" title={e.text}>
            {e.text}
          </div>
        ) : (
          <div key={i} className={`flex ${e.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[85%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 ${
                e.role === 'user' ? 'bg-emerald-600/20 text-fg' : 'border border-line bg-panel text-fg'
              }`}
            >
              <div className="mb-0.5 text-[10px] text-muted">
                {e.role === 'user' ? 'Prompt' : 'Agent'}
                {e.at ? ` · ${when(e.at)}` : ''}
              </div>
              {e.text}
            </div>
          </div>
        ),
      )}
      <div ref={end} />
    </div>
  );
}

/** Replays saved terminal output (colors and all) without connecting to any agent. */
export function ReadOnlyTerminal({ data }: { data: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed || !host.current) return;
      const term = new XTerm({
        fontFamily: 'JetBrains Mono, ui-monospace, Menlo, Consolas, monospace',
        fontSize: 12,
        scrollback: 20_000,
        disableStdin: true,
        cursorInactiveStyle: 'none',
        theme: terminalTheme(readTheme()),
        minimumContrastRatio: MIN_CONTRAST[readTheme()],
      });
      const offTheme = onThemeChange((t) => {
        term.options.theme = terminalTheme(t);
        term.options.minimumContrastRatio = MIN_CONTRAST[t];
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host.current);
      const doFit = () => {
        try {
          fit.fit();
        } catch {}
      };
      doFit();
      term.write(data, () => term.scrollToBottom());
      const ro = new ResizeObserver(doFit);
      ro.observe(host.current);
      cleanup = () => {
        offTheme();
        ro.disconnect();
        term.dispose();
      };
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  }, [data]);
  return <div ref={host} className="h-full w-full p-1" />;
}
