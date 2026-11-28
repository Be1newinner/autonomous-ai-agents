// Plan approval: with `approvePlans` on, the Project Manager proposes its task split with
// `propose_plan`. The proposal shows up in Reviews with Approve / Approve with changes / Reject,
// and jira_assign / jira_create stay locked until the latest proposal is approved.
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import type { Agent, Review } from '@crew/shared/types';
import { HttpError, type AgentManager } from './agents.ts';
import type { ReviewService } from './reviews.ts';
import { normalizeCriteria, normalizeScope } from './taskSpec.ts';

export const PLAN_OPTIONS = [
  { label: 'Approve', description: 'Go ahead and assign these tasks as proposed.' },
  { label: 'Approve with changes', description: 'Go ahead, but apply the changes in my message first.' },
  { label: 'Reject', description: "Don't assign anything yet; revise the plan using my message." },
];

const taskSchema = z.object({
  title: z.string().min(3).max(250),
  summary: z.string().max(2000).optional(),
  assignee: z.string().max(60).optional(),
  acceptance: z.array(z.string().max(500)).max(30).default([]),
  scope: z.array(z.string().max(300)).max(30).default([]),
});

export type PlanTask = z.infer<typeof taskSchema>;

export function formatPlan(tasks: readonly PlanTask[]): string {
  return tasks
    .map((t, i) => {
      const lines = [`${i + 1}. ${t.title}${t.assignee ? ` → @${t.assignee.replace(/^@/, '')}` : ''}`];
      if (t.summary?.trim()) lines.push(`   ${t.summary.trim()}`);
      const acc = normalizeCriteria(t.acceptance);
      if (acc.length) lines.push(`   Done when:\n${acc.map((c) => `   - ${c}`).join('\n')}`);
      const scope = normalizeScope(t.scope);
      if (scope.length) lines.push(`   Touches: ${scope.join(', ')}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

/** Tasks that name the same file or folder, for the "who works on what" check in the plan. */
export function planOverlaps(tasks: readonly PlanTask[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = normalizeScope(tasks[i]!.scope);
      const b = normalizeScope(tasks[j]!.scope);
      const hit = a.find((x) => b.some((y) => x === y || x.startsWith(y + '/') || y.startsWith(x + '/')));
      if (hit) out.push(`"${tasks[i]!.title}" and "${tasks[j]!.title}" both touch ${hit}`);
    }
  }
  return out;
}

const isPlan = (r: Review) => r.source === 'plan';
export const planIsApproved = (r: Review) => r.status === 'answered' && /Decision:\s*Approve/i.test(r.answer ?? '');

/** True when the latest plan proposal was approved (or plan approval is switched off). */
export function planApproved(db: CrewDb, projectId: string): boolean {
  if (!db.getProject(projectId)?.settings.approvePlans) return true;
  const latest = db
    .listReviews(projectId)
    .filter(isPlan)
    .sort((x, y) => y.seq - x.seq)[0];
  return Boolean(latest && planIsApproved(latest));
}

export function requireApprovedPlan(db: CrewDb, projectId: string) {
  if (planApproved(db, projectId)) return;
  throw new HttpError(
    409,
    'This project requires the human to approve your plan before you assign or create tasks. ' +
      'Call propose_plan with the task split (title, assignee, acceptance criteria and scope for each), then wait for the answer; it arrives as a message.',
  );
}

export function planTools(db: CrewDb, agents: AgentManager, reviews: ReviewService) {
  return {
    /** PM-only: put the task split in front of the human for approval. */
    propose_plan: (a: Agent, body: unknown) => {
      if (!a.isLead) throw new HttpError(403, 'Only the Project Manager proposes plans.');
      const b = z.object({ goal: z.string().min(5).max(2000), tasks: z.array(taskSchema).min(1).max(30) }).parse(body);
      const overlaps = planOverlaps(b.tasks);
      const r = reviews.create(a, {
        title: `Plan: ${b.goal.slice(0, 100)}`,
        question: `Approve this task split for: ${b.goal}`,
        details: formatPlan(b.tasks) + (overlaps.length ? `\n\nHeads-up, overlapping scopes:\n- ${overlaps.join('\n- ')}` : ''),
        options: PLAN_OPTIONS,
        suggestion: overlaps.length ? 'Approve once the overlapping tasks are sequenced.' : 'Approve.',
        source: 'plan',
      });
      agents.setStatus(a.id, 'waiting-on-human', `plan #${r.seq} awaiting approval`);
      return (
        `Plan #${r.seq} is with the human. Don't assign or create tasks until it's approved; the answer arrives as a message. ` +
        (overlaps.length ? `Note: ${overlaps.join('; ')}. Consider sequencing those. ` : '') +
        'If they approve with changes, apply the changes before assigning.'
      );
    },
  };
}
