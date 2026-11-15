// The Project Manager merges each finished task into its own branch.
import { existsSync } from 'node:fs';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import { branchExists, branchFor, currentBranch, isDirty, mergeBranchInto } from '@crew/git-worktrees';
import type { Agent } from '@crew/shared/types';
import { HttpError, type AgentManager } from './agents.ts';
import { SYSTEM, type Messaging } from './messaging.ts';

export function mergeTools(db: CrewDb, agents: AgentManager, messaging: Messaging) {
  return {
    /** PM-only: merge a developer's finished task branch into the PM's own branch. */
    merge_task: async (a: Agent, body: unknown) => {
      if (!a.isLead) throw new HttpError(403, 'Only the Project Manager merges finished tasks.');
      const b = z.object({ agent: z.string().min(1), task_key: z.string().min(1) }).parse(body);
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

      const result = await mergeBranchInto(view.worktreePath, branch, `Merge ${b.task_key} (@${dev.handle}) into ${mine}`);
      db.audit(a.handle, 'task.merge', dev.id, { task: b.task_key, branch, into: mine, status: result.status });

      if (result.status === 'already-merged') return `${b.task_key} (${branch}) is already merged into ${mine}.`;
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
        body: `[crew] ${b.task_key} was merged into ${mine} by the Project Manager. Nothing more to do for it.`,
      });
      return `Merged ${b.task_key} (${branch}) into ${mine} at ${result.head}:\n${result.commits.map((c) => '  ' + c).join('\n')}`;
    },
  };
}
