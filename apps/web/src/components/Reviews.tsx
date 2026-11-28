'use client';
import { useState, type ReactNode } from 'react';
import type { AgentView, Review } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { modelLabel } from '@/lib/options';
import { Button, ErrorText, inputCls } from './ui';

const STATUS_CLS: Record<Review['status'], string> = {
  open: 'bg-amber-500/15 text-amber-300',
  answered: 'bg-emerald-500/15 text-emerald-300',
  dismissed: 'bg-white/5 text-muted',
};

function ago(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(iso).toLocaleDateString();
}

/** Decisions agents need from you. Click one to see it in full, check it with the PM's AI, and answer. */
export function Reviews({
  reviews,
  agents,
  pmModel,
  onOpenComms,
}: {
  reviews: Review[];
  agents: AgentView[];
  pmModel: string | null;
  onOpenComms: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const open = reviews.find((r) => r.id === openId);
  const color = (h: string) => agents.find((a) => a.handle === h)?.color ?? '#8b93a7';

  if (open) return <ReviewDetail review={open} color={color(open.handle)} pmModel={pmModel} onBack={() => setOpenId(null)} onOpenComms={onOpenComms} />;

  const pending = reviews.filter((r) => r.status === 'open');
  const closed = reviews.filter((r) => r.status !== 'open');
  const row = (r: Review) => (
    <button key={r.id} onClick={() => setOpenId(r.id)} className="block w-full rounded-md border border-line bg-bg p-2.5 text-left hover:border-violet-500/60">
      <div className="flex items-center gap-1.5 text-[11px]">
        <span className="font-mono text-muted">#{r.seq}</span>
        <span className="font-semibold" style={{ color: color(r.handle) }}>
          @{r.handle}
        </span>
        {r.branch && <span className="truncate font-mono text-emerald-300/80">⎇ {r.branch}</span>}
        <span className={`ml-auto shrink-0 rounded px-1 text-[10px] ${STATUS_CLS[r.status]}`}>{r.status}</span>
      </div>
      <p className="mt-1 text-sm">{r.title}</p>
      <div className="mt-1 flex items-center gap-2 text-[10px] text-muted">
        {r.taskKey && <span className="font-mono">{r.taskKey}</span>}
        {r.source === 'terminal' ? <span className="text-sky-300">asked in terminal</span> : r.source === 'plan' ? <span className="text-violet-300">plan for approval</span> : <span>{r.options.length} options</span>}
        {r.analysisStatus === 'done' && <span className="text-violet-300">✓ PM checked</span>}
        {r.analysisStatus === 'running' && <span className="animate-pulse text-violet-300">PM checking…</span>}
        <span className="ml-auto">{ago(r.createdAt)}</span>
      </div>
    </button>
  );

  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
      {pending.length === 0 && (
        <p className="text-xs text-muted">
          No open reviews. When an agent needs your decision to continue, it sends a review here with the question, its options and its suggestion.
        </p>
      )}
      {pending.map(row)}
      {closed.length > 0 && (
        <button className="w-full pt-2 text-left text-[11px] text-muted hover:text-fg" onClick={() => setShowClosed((v) => !v)}>
          {showClosed ? '▾' : '▸'} Answered and dismissed ({closed.length})
        </button>
      )}
      {showClosed && closed.map(row)}
    </div>
  );
}

function ReviewDetail({
  review: r,
  color,
  pmModel,
  onBack,
  onOpenComms,
}: {
  review: Review;
  color: string;
  pmModel: string | null;
  onBack: () => void;
  onOpenComms: () => void;
}) {
  const [choice, setChoice] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isOpen = r.status === 'open';

  async function call(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <button onClick={onBack} className="text-xs text-muted hover:text-fg">
          ← Reviews
        </button>
        <span className={`ml-auto rounded px-1.5 text-[10px] ${STATUS_CLS[r.status]}`}>{r.status}</span>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 text-xs">
        <div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-mono text-muted">#{r.seq}</span>
            <span className="font-semibold" style={{ color }}>
              @{r.handle}
            </span>
            {r.branch && <span className="rounded bg-emerald-500/10 px-1 font-mono text-emerald-300">⎇ {r.branch}</span>}
            {r.taskKey && <span className="font-mono text-muted">{r.taskKey}</span>}
            <span className="text-muted">· {ago(r.createdAt)}</span>
          </div>
          <h3 className="mt-1 text-sm font-semibold">{r.title}</h3>
        </div>

        <Section title="Question">
          <p className="whitespace-pre-wrap">{r.question}</p>
        </Section>
        {r.details && (
          <Section title="Details">
            <p className="whitespace-pre-wrap text-fg/80">{r.details}</p>
          </Section>
        )}

        <Section title="Options">
          <div className="space-y-1.5">
            {r.options.map((o, i) => (
              <label
                key={o.label}
                className={`block rounded-md border p-2 ${choice === o.label ? 'border-violet-500 bg-violet-500/10' : 'border-line'} ${isOpen ? 'cursor-pointer hover:border-violet-500/60' : ''}`}
              >
                <div className="flex items-center gap-2">
                  {isOpen && <input type="radio" name={`opt-${r.id}`} checked={choice === o.label} onChange={() => setChoice(o.label)} />}
                  <span className="font-semibold">
                    {i + 1}. {o.label}
                  </span>
                </div>
                {o.description && <p className="mt-0.5 whitespace-pre-wrap text-fg/80">{o.description}</p>}
                {o.pros.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-emerald-300/90">
                    {o.pros.map((p) => (
                      <li key={p}>+ {p}</li>
                    ))}
                  </ul>
                )}
                {o.cons.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5 text-red-300/90">
                    {o.cons.map((c) => (
                      <li key={c}>− {c}</li>
                    ))}
                  </ul>
                )}
              </label>
            ))}
          </div>
        </Section>

        {r.suggestion && (
          <Section title={`@${r.handle} suggests`}>
            <p className="whitespace-pre-wrap rounded-md bg-sky-500/10 p-2 text-sky-100">{r.suggestion}</p>
          </Section>
        )}

        <Section title="Project Manager's check">
          {r.analysisStatus === 'none' && <p className="text-muted">Not checked yet.</p>}
          {(r.analysisStatus === 'running' || r.analysisStatus === 'done' || r.analysisStatus === 'error') && (
            <div
              className={`rounded-md border p-2 ${r.analysisStatus === 'error' ? 'border-red-500/40' : 'border-violet-500/40'} ${r.analysisStatus === 'running' ? 'animate-pulse' : ''}`}
            >
              {r.analysisStatus === 'running' && !r.analysis && <p className="text-muted">The Project Manager's AI is reading the code…</p>}
              {r.analysis && <Markdown text={r.analysis} />}
            </div>
          )}
          <Button
            className="mt-2"
            disabled={busy || r.analysisStatus === 'running'}
            onClick={() => call(() => api('POST', `/reviews/${r.id}/analyze`))}
            title="Runs the Project Manager's Claude Code (same install, account and model) once, read-only, in this developer's worktree"
          >
            {r.analysisStatus === 'running'
              ? 'Checking…'
              : `${r.analysisStatus === 'none' ? 'Check in detail' : 'Check again'} with the PM's AI${pmModel ? ` (${modelLabel(pmModel)})` : ''}`}
          </Button>
        </Section>

        {!isOpen && r.answer && (
          <Section title={r.status === 'answered' ? 'Your answer' : 'Dismissed'}>
            <p className="whitespace-pre-wrap rounded-md bg-emerald-500/10 p-2">{r.answer}</p>
          </Section>
        )}
        <ErrorText>{error}</ErrorText>
      </div>

      {isOpen && (
        <div className="space-y-2 border-t border-line p-3">
          <textarea
            className={`${inputCls} h-16 resize-none text-xs`}
            placeholder={`Message to @${r.handle} (sent through Team comms)${choice ? '' : '. Pick an option above, write a message, or both.'}`}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="flex items-center gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => call(() => api('POST', `/reviews/${r.id}/dismiss`, { note: message || null }))}>
              Dismiss
            </Button>
            <button className="text-[11px] text-muted hover:text-fg" onClick={onOpenComms}>
              Team comms →
            </button>
            <Button
              className="ml-auto"
              variant="primary"
              disabled={busy || (!choice && !message.trim())}
              onClick={() => call(() => api('POST', `/reviews/${r.id}/answer`, { option: choice, message: message || null }))}
            >
              Send to @{r.handle}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">{title}</h4>
      {children}
    </section>
  );
}

/** Just enough Markdown for analysis text: headings, bullets, **bold**, `code`. */
function Markdown({ text }: { text: string }) {
  const inline = (s: string, key: number) => {
    const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <span key={key}>
        {parts.map((p, i) =>
          p.startsWith('**') && p.endsWith('**') ? (
            <b key={i}>{p.slice(2, -2)}</b>
          ) : p.startsWith('`') && p.endsWith('`') ? (
            <code key={i} className="rounded bg-white/10 px-1 font-mono text-[11px]">
              {p.slice(1, -1)}
            </code>
          ) : (
            p
          ),
        )}
      </span>
    );
  };
  return (
    <div className="space-y-1 [overflow-wrap:anywhere]">
      {text.split('\n').map((line, i) => {
        if (/^#{1,6}\s/.test(line)) return <p key={i} className="pt-1 font-semibold">{inline(line.replace(/^#+\s/, ''), i)}</p>;
        if (/^\s*[-*]\s/.test(line)) return <p key={i} className="pl-3 -indent-2">• {inline(line.replace(/^\s*[-*]\s/, ''), i)}</p>;
        if (!line.trim()) return <div key={i} className="h-1" />;
        return <p key={i}>{inline(line, i)}</p>;
      })}
    </div>
  );
}
