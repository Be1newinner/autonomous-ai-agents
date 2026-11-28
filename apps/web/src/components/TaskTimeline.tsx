'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/hub';
import { timelineRows, type TimelineEvent } from '@/lib/timeline';

interface TimelineData {
  key: string;
  events: TimelineEvent[];
  state: { report: { summary: string; verification: string; criteria: { criterion: string; met: boolean; evidence: string }[] } | null; attempts: number; escalated: boolean };
  meta: { acceptance: string[]; scope: string[] };
}

const TONE: Record<string, string> = { neutral: 'bg-white/30', good: 'bg-emerald-400', bad: 'bg-red-400', warn: 'bg-amber-400' };

/** What happened to a task, step by step, with the developer's completion report. */
export function TaskTimeline({ projectId, taskKey }: { projectId: string; taskKey: string }) {
  const [data, setData] = useState<TimelineData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    api<TimelineData>('GET', `/projects/${projectId}/tasks/${encodeURIComponent(taskKey)}/timeline`)
      .then((d) => !stop && setData(d))
      .catch((e: Error) => !stop && setError(e.message));
    return () => {
      stop = true;
    };
  }, [projectId, taskKey]);

  if (error) return <p className="px-3 py-2 text-[11px] text-red-300">{error}</p>;
  if (!data) return <p className="px-3 py-2 text-[11px] text-muted">Loading…</p>;
  const rows = timelineRows(data.events);
  const r = data.state.report;
  return (
    <div className="space-y-2 rounded-md border border-line bg-panel px-3 py-2 text-[11px]">
      {data.state.escalated && <p className="rounded bg-red-500/10 px-2 py-1 text-red-300">Escalated: this task failed {data.state.attempts} times.</p>}
      {rows.length === 0 && <p className="text-muted">Nothing has happened to {data.key} yet.</p>}
      <ol className="space-y-1">
        {rows.map((row, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${TONE[row.tone]}`} />
            <span className="min-w-0 flex-1">{row.text}</span>
            <span className="shrink-0 text-muted">{new Date(row.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          </li>
        ))}
      </ol>
      {r && (
        <details className="rounded border border-line px-2 py-1">
          <summary className="cursor-pointer text-muted">Completion report</summary>
          <p className="mt-1">{r.summary}</p>
          <p className="mt-1 text-muted">Verified: {r.verification}</p>
          <ul className="mt-1 space-y-0.5">
            {r.criteria.map((c, i) => (
              <li key={i}>
                <span className={c.met ? 'text-emerald-300' : 'text-red-300'}>{c.met ? '✓' : '✗'}</span> {c.criterion} <span className="text-muted">— {c.evidence}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {data.meta.acceptance.length > 0 && (
        <details className="rounded border border-line px-2 py-1">
          <summary className="cursor-pointer text-muted">Acceptance criteria and scope</summary>
          <ul className="mt-1 list-disc pl-4">
            {data.meta.acceptance.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
          {data.meta.scope.length > 0 && <p className="mt-1 text-muted">Scope: {data.meta.scope.join(', ')}</p>}
        </details>
      )}
    </div>
  );
}
