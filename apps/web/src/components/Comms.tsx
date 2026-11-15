'use client';
import { useEffect, useRef, useState } from 'react';
import type { AgentView, Message } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { Button, inputCls } from './ui';

const KIND_BADGE: Record<string, string> = {
  ask: 'bg-cyan-500/15 text-cyan-300',
  reply: 'bg-emerald-500/15 text-emerald-300',
  broadcast: 'bg-amber-500/15 text-amber-300',
  system: 'bg-red-500/15 text-red-300',
};

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function Comms({ projectId, agents, messages }: { projectId: string; agents: AgentView[]; messages: Message[] }) {
  const [to, setTo] = useState('*');
  const [body, setBody] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const color = (h: string) => agents.find((a) => a.handle === h)?.color ?? '#8b93a7';

  const shown = onlyMine ? messages.filter((m) => m.to === 'human' || m.from === 'human') : messages;

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [shown.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setError(null);
    try {
      await api('POST', `/projects/${projectId}/messages`, { to, body: body.trim(), urgent });
      setBody('');
      setUrgent(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <aside className="flex h-full min-h-0 flex-col border-l border-line bg-panel">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">Team comms</h2>
        <label className="flex items-center gap-1 text-[11px] text-muted">
          <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
          Only mine
        </label>
      </div>

      <div ref={list} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3">
        {shown.length === 0 && <p className="text-xs text-muted">No messages yet. Agents talk here, and you can join in below.</p>}
        {shown.map((m) => (
          <div key={m.id} className={`text-xs ${m.to === 'human' ? 'rounded-md bg-violet-500/10 p-2' : ''}`}>
            <div className="mb-0.5 flex items-center gap-1.5">
              <span className="font-semibold" style={{ color: m.from === 'human' ? '#e6e8ee' : color(m.from) }}>
                {m.from === 'human' ? 'You' : m.from === 'crew' ? 'Crew' : `@${m.from}`}
              </span>
              <span className="text-muted">→ {m.to === '*' ? 'everyone' : m.to === 'human' ? 'you' : `@${m.to}`}</span>
              {m.kind !== 'dm' && <span className={`rounded px-1 text-[10px] ${KIND_BADGE[m.kind] ?? ''}`}>{m.kind}</span>}
              {m.priority === 'urgent' && <span className="rounded bg-red-500/15 px-1 text-[10px] text-red-300">urgent</span>}
              <span className="ml-auto text-[10px] text-muted/70">{time(m.createdAt)}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-fg/90">{m.body}</p>
          </div>
        ))}
      </div>

      <form onSubmit={send} className="space-y-2 border-t border-line p-3">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">To</span>
          <select className={`${inputCls} py-1 text-xs`} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="*">Everyone</option>
            {agents.map((a) => (
              <option key={a.id} value={a.handle}>
                @{a.handle}
              </option>
            ))}
          </select>
        </div>
        <textarea
          className={`${inputCls} h-16 resize-none text-xs`}
          placeholder="Message the team… (Enter to send, Shift+Enter for a new line)"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              (e.currentTarget.form as HTMLFormElement).requestSubmit();
            }
          }}
        />
        {error && <p className="text-[11px] text-red-300">{error}</p>}
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-1 text-[11px] text-muted" title="Delivered mid-task instead of when the agent finishes its current step">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
            Interrupt (urgent)
          </label>
          <Button type="submit" variant="primary" disabled={!body.trim()}>
            Send
          </Button>
        </div>
      </form>
    </aside>
  );
}
