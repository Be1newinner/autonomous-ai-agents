// The Project Manager merges each finished task into its own branch.
import { existsSync } from 'node:fs';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import { branchExists, branchFor, currentBranch, isDirty, mergeBranchInto } from '@crew/git-worktrees';
import type { Agent } from '@crew/shared/types';
import { HttpError, type AgentManager } from './agents.ts';
import { SYSTEM, type Messaging } from './messaging.ts';
import type { HubConfig } from './config.ts';
import { reviewTask } from './taskReview.ts';
import { git } from '@crew/git-worktrees';
import type { Rhythm } from './rhythm.ts';

export function mergeTools(db: CrewDb, agents: AgentManager, messaging: Messaging, cfg: HubConfig, rhythm?: Rhythm) {
  /** Review verdicts by branch head, so retrying a merge doesn't pay for the same review twice. */
  const reviewed = new Map<string, { verdict: 'pass' | 'fail' | 'inconclusive'; text: string }>();
  return {
    /** PM-only: merge a developer's finished task branch into the PM's own branch. */
    merge_task: async (a: Agent, body: unknown) => {
      if (!a.isLead) throw new HttpError(403, 'Only the Project Manager merges finished tasks.');
      const b = z.object({ agent: z.string().min(1), task_key: z.string().min(1), skip_review: z.boolean().optional() }).parse(body);
      const project = db.getProject(a.projectId)!;
      const dev = db.getAgentByHandle(a.projectId, b.agent.replace(/^@/, '').toLowerCase());
      if (!dev || dev.isLead) throw new HttpError(404, `No developer called "${b.agent}".`);

      // The branch the developer used for that task (its worktree may be on a later task by now).
      const session = db.listSessions(dev.id).find((s) => s.taskKey === b.task_key);
      const branch = session?.branch ?? branchFor(dev.handle, b.task_key);
      if (!(await branchExists(project.repoPath, branch))) {
        throw new HttpError(404, `Branch ${branch} doesn't exist, so @${dev.handle} has nothing committed for ${b.task_key}.`);
      }

      const view = agents.view(a);
      if (!view.worktreePath || !existsSync(view.worktreePath)) throw new HttpError(409, 'Your worktree does not exist yet. Start your session first.');
      const mine = await currentBranch(view.worktreePath);
      if (!mine || mine.startsWith('detached@')) throw new HttpError(409, 'You are on a detached HEAD. Switch to your branch first.');
      if (await isDirty(view.worktreePath)) throw new HttpError(409, `Your worktree has uncommitted changes. Commit or stash them, then merge again (you are on ${mine}).`);

      // A cheap model checks the diff against the acceptance criteria first (once per branch head).
      let reviewNote = '';
      if (project.settings.reviewBeforeMerge && !b.skip_review) {
        const head = await git(view.worktreePath, ['rev-parse', branch]);
        const cacheKey = `${project.id}:${b.task_key}:${head}:${mine}`;
        let r = reviewed.get(cacheKey);
        if (!r) {
          const task = db.listTasks(project.id).find((t) => t.key === b.task_key);
          const meta = db.getTaskMeta(project.id, b.task_key);
          r = await reviewTask(cfg, a, project, view.worktreePath, {
            taskKey: b.task_key,
            summary: task?.summary ?? b.task_key,
            criteria: meta.acceptance,
            handover: meta.handover,
            branch,
          });
          reviewed.set(cacheKey, r);
          db.audit(a.handle, 'task.review', dev.id, { task: b.task_key, verdict: r.verdict });
        }
        if (r.verdict === 'fail') {
          return (
            `Not merged: the pre-merge review found problems with ${b.task_key} (${branch}).\n\n${r.text}\n\n` +
            `Send it back to @${dev.handle} with these points. If you disagree with the review, call merge_task again with skip_review: true.`
          );
        }
        reviewNote = r.verdict === 'pass' ? `Pre-merge review: passed.\n` : `Pre-merge review: inconclusive (${r.text.split('\n')[0]!.slice(0, 160)}), merged anyway.\n`;
      }

      const result = await mergeBranchInto(view.worktreePath, branch, `Merge ${b.task_key} (@${dev.handle}) into ${mine}`);
      db.audit(a.handle, 'task.merge', dev.id, { task: b.task_key, branch, into: mine, status: result.status });

      if (result.status === 'already-merged') {
        rhythm?.recordMerge(a.projectId, dev.handle, b.task_key);
        return `${b.task_key} (${branch}) is already merged into ${mine}.`;
      }
      if (result.status === 'conflict') {
        messaging.send({
          projectId: a.projectId,
          from: SYSTEM,
          to: dev.handle,
          kind: 'system',
          body: `[crew] Merging ${b.task_key} into ${mine} hit conflicts in: ${result.files.join(', ')}. The Project Manager may ask you to resolve them.`,
        });
        return (
          `Merging ${branch} into ${mine} conflicts in: ${result.files.join(', ')}. Nothing was changed (the merge was aborted). ` +
          `Ask @${dev.handle} to merge ${mine} into ${branch}, resolve the conflicts and commit, then call merge_task again.`
        );
      }
      messaging.send({
        projectId: a.projectId,
        from: SYSTEM,
        to: dev.handle,
        kind: 'system',
        body:
          `[crew] ${b.task_key} was merged into ${mine} by the Project Manager. Nothing more to do for it.` +
          (rhythm?.enabled(a.projectId) ? ' Wait for the next round: end your turn; the Project Manager assigns your next task.' : ''),
      });
      rhythm?.recordMerge(a.projectId, dev.handle, b.task_key);
      return `${reviewNote}Merged ${b.task_key} (${branch}) into ${mine} at ${result.head}:\n${result.commits.map((c) => '  ' + c).join('\n')}`;
    },
  };
}
