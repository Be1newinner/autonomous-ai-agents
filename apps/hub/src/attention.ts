// "Needs me": one prioritised list of everything that is waiting on the human, instead of
// hunting through Reviews, agent panes and Team comms.
import type { AgentView, Review } from '@crew/shared/types';

export type AttentionKind = 'usage-limit' | 'escalated' | 'budget' | 'plan' | 'review' | 'waiting' | 'bouncing';

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  /** 0 = most urgent. */
  priority: number;
  title: string;
  detail: string;
  handle?: string;
  taskKey?: string;
  reviewId?: string;
  at?: string;
}

export interface AttentionInput {
  reviews: readonly Review[];
  agents: readonly AgentView[];
  /** Tasks that bounced from the gate or the pre-merge review. */
  problemTasks: readonly { key: string; attempts: number; escalated: boolean }[];
  /** Agents paused for going over a token budget, newest first. */
  budgetPauses: readonly { handle: string; detail: string; at: string }[];
}

const PRIORITY: Record<AttentionKind, number> = { 'usage-limit': 0, escalated: 1, budget: 2, plan: 3, review: 4, waiting: 5, bouncing: 6 };

export function buildAttention(i: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  const add = (it: Omit<AttentionItem, 'priority'>) => items.push({ ...it, priority: PRIORITY[it.kind] });
  const open = i.reviews.filter((r) => r.status === 'open');

  for (const a of i.agents) {
    if (a.usageLimit) {
      add({
        id: `limit:${a.id}`,
        kind: 'usage-limit',
        title: `@${a.handle} hit its Claude usage limit`,
        detail: a.usageLimit.resetText ? `Resets ${a.usageLimit.resetText}. Switch it to another account or wait.` : 'Switch it to another account or wait for the reset.',
        handle: a.handle,
        at: a.usageLimit.hitAt,
      });
    }
  }
  for (const t of i.problemTasks.filter((t) => t.escalated)) {
    add({
      id: `escalated:${t.key}`,
      kind: 'escalated',
      title: `${t.key} keeps failing (${t.attempts} attempts)`,
      detail: 'Re-scope it, split it, or give the developer more direction. Open the timeline to see what happened.',
      taskKey: t.key,
    });
  }
  for (const b of i.budgetPauses) {
    if (i.agents.find((a) => a.handle === b.handle)?.status !== 'stopped') continue; // already restarted
    add({ id: `budget:${b.handle}:${b.at}`, kind: 'budget', title: `@${b.handle} was paused over its token budget`, detail: b.detail, handle: b.handle, at: b.at });
  }
  for (const r of open) {
    add({
      id: `review:${r.id}`,
      kind: r.source === 'plan' ? 'plan' : 'review',
      title: r.source === 'plan' ? `Plan #${r.seq} waits for approval` : `Review #${r.seq}: ${r.title}`,
      detail: `@${r.handle}${r.taskKey ? ` on ${r.taskKey}` : ''}${r.source === 'terminal' ? ' asked in its terminal' : ''}`,
      handle: r.handle,
      taskKey: r.taskKey ?? undefined,
      reviewId: r.id,
      at: r.createdAt,
    });
  }
  // Agents waiting on the human for something other than a review (a permission prompt, the trust question…).
  const withReview = new Set(open.map((r) => r.handle));
  for (const a of i.agents) {
    if (a.status === 'waiting-on-human' && !withReview.has(a.handle) && !a.usageLimit) {
      add({ id: `waiting:${a.id}`, kind: 'waiting', title: `@${a.handle} is waiting for you`, detail: a.statusDetail ?? 'Open its terminal.', handle: a.handle });
    }
  }
  for (const t of i.problemTasks.filter((t) => !t.escalated && t.attempts > 0)) {
    add({ id: `bouncing:${t.key}`, kind: 'bouncing', title: `${t.key} bounced ${t.attempts}×`, detail: 'Back with the developer for fixes. It escalates here if it keeps failing.', taskKey: t.key });
  }
  return items.sort((x, y) => x.priority - y.priority || (y.at ?? '').localeCompare(x.at ?? ''));
}
