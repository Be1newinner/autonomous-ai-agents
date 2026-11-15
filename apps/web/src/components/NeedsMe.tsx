'use client';
import { useState } from 'react';
import type { AttentionItem, AttentionKind } from '@/lib/useAttention';
import { TaskTimeline } from './TaskTimeline';

const KIND: Record<AttentionKind, { label: string; cls: string }> = {
  'usage-limit': { label: 'Usage limit', cls: 'bg-red-500/15 text-red-300' },
  escalated: { label: 'Escalated', cls: 'bg-red-500/15 text-red-300' },
  budget: { label: 'Over budget', cls: 'bg-amber-500/15 text-amber-300' },
  plan: { label: 'Plan', cls: 'bg-violet-500/15 text-violet-300' },
  review: { label: 'Review', cls: 'bg-amber-500/15 text-amber-300' },
  waiting: { label: 'Waiting', cls: 'bg-sky-500/15 text-sky-300' },
  bouncing: { label: 'Bouncing', cls: 'bg-white/10 text-muted' },
};

/** One list of everything waiting on you: usage limits, escalations, plans, reviews, prompts. */
export function NeedsMe({
  projectId,
  items,
  onOpenReviews,
  onOpenAgent,
}: {
  projectId: string;
  items: AttentionItem[];
  onOpenReviews: () => void;
  onOpenAgent: (handle: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);

  if (items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <p className="mb-1 font-semibold">Nothing needs you</p>
        <p className="max-w-sm text-sm text-muted">Decisions, plans, usage limits and stuck tasks show up here the moment they need you.</p>
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
      {items.map((it) => (
        <div key={it.id} className="rounded-md border border-line bg-bg p-3">
          <div className="flex items-center gap-2">
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${KIND[it.kind].cls}`}>{KIND[it.kind].label}</span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{it.title}</span>
          </div>
          <p className="mt-1 text-xs text-muted">{it.detail}</p>
          <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
            {it.reviewId && (
              <button className="rounded border border-line px-2 py-0.5 hover:border-violet-500" onClick={onOpenReviews}>
                Open in Reviews
              </button>
            )}
            {it.handle && (
              <button className="rounded border border-line px-2 py-0.5 hover:border-violet-500" onClick={() => onOpenAgent(it.handle!)}>
                Open @{it.handle}
              </button>
            )}
            {it.taskKey && (
              <button className="rounded border border-line px-2 py-0.5 hover:border-violet-500" onClick={() => setOpen(open === it.id ? null : it.id)}>
                {open === it.id ? 'Hide timeline' : `Timeline for ${it.taskKey}`}
              </button>
            )}
          </div>
          {open === it.id && it.taskKey && (
            <div className="mt-2">
              <TaskTimeline projectId={projectId} taskKey={it.taskKey} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
