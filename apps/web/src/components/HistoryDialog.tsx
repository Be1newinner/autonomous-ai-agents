'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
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
}

export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Everything this agent worked on, task by task. Pick a session to replay what its terminal showed. */
export function HistoryDialog({ agent, onClose }: { agent: AgentView; onClose: () => void }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<HistoryItem[]>('GET', `/agents/${agent.id}/history`).then(
      (l) => {
        setItems(l);
        setSelected(l.find((i) => i.hasLog || i.live)?.id ?? null);
      },
      (e: Error) => setError(e.message),
    );
  }, [agent.id]);

  useEffect(() => {
    if (!selected) return setLog(null);
    setLog(null);
    api<{ data: string }>('GET', `/sessions/${selected}/log`).then(
      (r) => setLog(r.data),
      () => setLog(''),
    );
  }, [selected]);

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
                      disabled={!i.hasLog && !i.live}
                      onClick={() => setSelected(i.id)}
                      className={`block w-full rounded-md border px-2 py-1 text-left text-[11px] disabled:opacity-40 ${
                        selected === i.id ? 'border-violet-500 bg-violet-500/10' : 'border-line hover:border-violet-500/60'
                      }`}
                    >
                      <div>{when(i.startedAt)}{i.live ? ' · running now' : i.endedAt ? ` → ${when(i.endedAt)}` : ''}</div>
                      <div className="truncate font-mono text-emerald-300/80">⎇ {i.branch}</div>
                      {!i.hasLog && !i.live && <div className="text-muted">no saved output</div>}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="min-w-0 flex-1 overflow-hidden rounded-md border border-line bg-[#0b0d12]">
            {selected && log === null ? <p className="p-3 text-xs text-muted">Loading…</p> : <ReadOnlyTerminal data={log ?? ''} />}
          </div>
        </div>
      )}
    </Modal>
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
        theme: { background: '#0b0d12', foreground: '#e6e8ee' },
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
