// Jira work for agents. The Hub runs every call with the right credential: a
// developer's own Jira account, or the admin account for the Project Manager
// (the Lead). Developers can only act on issues assigned to them, can't close
// issues, and can't work at all until they have their own Jira account.
import { existsSync } from 'node:fs';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import { branchFor } from '@crew/git-worktrees';
import { issueBrief, issueLine, issueText, type JiraIssueSummary } from '@crew/jira';
import type { Agent } from '@crew/shared/types';
import { HttpError, type AgentManager } from './agents.ts';
import type { JiraService } from './jira.ts';
import { SYSTEM, type Messaging } from './messaging.ts';
import { verifyWork } from './verify.ts';
import { criteriaText, descriptionHasCriteria, normalizeCriteria, normalizeScope, scopeOverlaps, specText } from './taskSpec.ts';

type Tool = (a: Agent, body: unknown) => Promise<string>;

const PRIORITY_RANK: Record<string, number> = { Highest: 0, Blocker: 0, Critical: 0, High: 1, Medium: 2, Low: 3, Lowest: 4, Trivial: 4 };
const rank = (i: JiraIssueSummary) => PRIORITY_RANK[i.priority ?? ''] ?? 2;

export interface JiraOps {
  /** Issues assigned to the developer that aren't done, best first: in-progress work, then by priority. */
  openTasks(a: Agent): Promise<JiraIssueSummary[]>;
  /** The issue the developer should work on next, or null. */
  nextTask(a: Agent, exclude?: string): Promise<JiraIssueSummary | null>;
  /**
   * Makes `key` the developer's current task: checks it's theirs, moves it to
   * In Progress, comments, and switches the developer into the task's worktree
   * with the ticket as its first message (now if stopped, after this turn if running).
   */
  startTask(a: Agent, key: string): Promise<{ status: string; branch: string }>;
  tools: Record<string, Tool>;
}

export function jiraOps(db: CrewDb, agents: AgentManager, jira: JiraService, messaging: Messaging): JiraOps {
  const projectOf = (a: Agent) => {
    const p = db.getProject(a.projectId)!;
    if (!p.jira) throw new HttpError(400, 'Jira is not connected for this project.');
    return p as typeof p & { jira: NonNullable<typeof p.jira> };
  };
  const keyOf = (a: Agent, key: string) => {
    const k = key.trim().toUpperCase();
    const pk = projectOf(a).jira.projectKey;
    if (!k.startsWith(pk + '-')) throw new HttpError(400, `${k} is not in project ${pk}.`);
    return k;
  };
  const who = (projectId: string, accountId: string | null, name: string | null) => {
    if (!accountId) return 'unassigned';
    const ag = db.agentByJiraAccount(projectId, accountId);
    return ag ? `@${ag.handle}` : (name ?? 'someone else');
  };
  /** Developers may only change their own issues. */
  const requireOwn = async (a: Agent, key: string) => {
    if (a.isLead) return;
    const issue = await jira.agentClient(a).getIssue(key);
    if (issue.assigneeAccountId !== a.jira?.accountId) {
      throw new HttpError(
        403,
        `${key} is assigned to ${who(a.projectId, issue.assigneeAccountId, issue.assigneeName)}, not you. Ask the Project Manager to assign it to you first.`,
      );
    }
  };
  const refresh = (projectId: string) => void jira.sync(projectId).catch(() => undefined);
  const lead = (projectId: string) => db.listAgents(projectId).find((x) => x.isLead) ?? null;
  const tellLead = (a: Agent, body: string) => {
    const l = lead(a.projectId);
    if (l && l.id !== a.id) messaging.send({ projectId: a.projectId, from: SYSTEM, to: l.handle, kind: 'system', body });
  };

  async function openTasks(a: Agent) {
    const p = projectOf(a);
    const issues = await jira
      .agentClient(a)
      .search(`project = "${p.jira.projectKey}" AND assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC`, 50);
    // Finish what's already in progress before starting something new; then by priority.
    return issues.sort((x, y) => Number(x.statusCategory !== 'indeterminate') - Number(y.statusCategory !== 'indeterminate') || rank(x) - rank(y));
  }

  async function nextTask(a: Agent, exclude?: string) {
    // Issues waiting for review are the reviewer's turn, not more work for this developer.
    const list = (await openTasks(a)).filter((i) => i.key !== exclude && !/review|qa|test/i.test(i.status));
    return list[0] ?? null;
  }

  async function startTask(a: Agent, rawKey: string) {
    const key = keyOf(a, rawKey);
    if (a.isLead) throw new HttpError(400, 'The Project Manager delegates; assign the issue to a developer with jira_assign instead.');
    const client = jira.agentClient(a);
    const issue = await client.getIssue(key);
    if (issue.assigneeAccountId !== a.jira?.accountId) {
      throw new HttpError(403, `${key} is assigned to ${who(a.projectId, issue.assigneeAccountId, issue.assigneeName)}, not you.`);
    }
    if (issue.statusCategory === 'done') throw new HttpError(400, `${key} is already ${issue.status}.`);
    let status = issue.status;
    if (issue.statusCategory === 'new') {
      const options = await client.transitions(key);
      const t = options.find((o) => /in progress/i.test(o.to)) ?? options.find((o) => o.toCategory === 'indeterminate');
      if (t) {
        await client.transition(key, t.id);
        status = t.to;
        db.patchTask(a.projectId, key, { status: t.to, statusCategory: t.toCategory });
      }
    }
    const branch = branchFor(a.handle, key);
    await client.comment(key, `@${a.handle} (Crew agent) started work on branch ${branch}.`).catch(() => undefined);

    db.updateAgent(a.id, { taskKey: key });
    jira.publishTasks(a.projectId);
    agents.publish(a.id);
    const fresh = await client.getIssue(key).catch(() => ({ ...issue, status }));
    const prompt =
      `[crew] You're now working on ${key} in its own worktree (branch ${branch}). Here is the ticket:\n\n` +
      issueText(fresh) +
      (specText(db.getTaskMeta(a.projectId, key)) ? `\n\n${specText(db.getTaskMeta(a.projectId, key))}` : '') +
      `\n\nPlan the work, implement it with tests, and commit on ${branch}. ` +
      `Use jira_comment for short progress notes. When it's done, check each acceptance criterion, then move the issue to "In Review" with jira_transition ` +
      `(Crew runs the project's checks first and sends failures back to you); ` +
      `Crew then tells the Project Manager and gives you your next task.`;
    agents.scheduleSwitch(a.id, prompt);
    db.audit(a.handle, 'jira.start', key);
    return { status, branch };
  }

  const tools: Record<string, Tool> = {
    // ---- everyone ---------------------------------------------------------------

    jira_get: async (a, body) => {
      const b = z.object({ key: z.string(), full: z.boolean().optional() }).parse(body);
      const issue = await jira.clientFor(a).getIssue(keyOf(a, b.key));
      return b.full ? issueText(issue) : issueBrief(issue);
    },

    jira_comment: async (a, body) => {
      const b = z.object({ key: z.string(), body: z.string().min(1).max(20000) }).parse(body);
      const key = keyOf(a, b.key);
      await requireOwn(a, key);
      await jira.clientFor(a).comment(key, b.body);
      return `Comment added to ${key}.`;
    },

    jira_transition: async (a, body) => {
      const b = z.object({ key: z.string(), to: z.string().min(1) }).parse(body);
      const key = keyOf(a, b.key);
      await requireOwn(a, key);
      const client = jira.clientFor(a);
      const t = await client.findTransition(key, b.to);
      if (!a.isLead && t.toCategory === 'done') {
        throw new HttpError(403, `Only the Project Manager or the human can move issues to "${t.to}". Move it to review instead.`);
      }
      // Quality gate: unfinished or failing work doesn't go to review.
      const handingOver = !a.isLead && key === db.getAgent(a.id)?.taskKey && (t.toCategory === 'done' || /review|qa|test/i.test(t.to));
      if (handingOver) {
        const wt = agents.view(a).worktreePath;
        if (wt && existsSync(wt)) {
          const check = await verifyWork(wt, db.getProject(a.projectId)!.settings.verifyCommands);
          if (!check.ok) {
            db.audit(a.handle, 'task.verify-failed', key);
            throw new HttpError(422, `${key} was not moved to "${t.to}". ${check.report}`);
          }
        }
      }
      await client.transition(key, t.id);
      db.patchTask(a.projectId, key, { status: t.to, statusCategory: t.toCategory });
      jira.publishTasks(a.projectId);
      refresh(a.projectId);
      let reply = `${key} is now "${t.to}".`;

      // A developer handing its current task over for review: tell the PM, then move on.
      const finished = !a.isLead && key === db.getAgent(a.id)?.taskKey && (t.toCategory === 'done' || /review|qa|test/i.test(t.to));
      if (finished) {
        tellLead(
          a,
          `@${a.handle} moved ${key} to "${t.to}". Please review it. If it's good, merge it into your own branch with merge_task (agent "${a.handle}", task_key "${key}"); ` +
            `if not, send it back to them with what's missing.`,
        );
        const p = db.getProject(a.projectId)!;
        if (p.settings.autoPickTasks) {
          const next = await nextTask(a, key).catch(() => null);
          if (next) {
            const s = await startTask(db.getAgent(a.id)!, next.key);
            reply += ` Your next task is ${next.key} ("${next.summary}"), now "${s.status}". When you end this turn, Crew restarts you in its worktree (branch ${s.branch}) with the full ticket. End your turn now.`;
          } else {
            tellLead(a, `@${a.handle} has no more open Jira issues assigned. Assign the next one when ready.`);
            reply += ' You have no more open issues assigned. The Project Manager has been told you are free; wait for the next assignment.';
          }
        }
      }
      return reply;
    },

    // ---- developers ---------------------------------------------------------------

    jira_my_tasks: async (a, body) => {
      const b = z.object({ include_done: z.boolean().optional() }).parse(body ?? {});
      const p = projectOf(a);
      const issues = b.include_done
        ? await jira.agentClient(a).search(`project = "${p.jira.projectKey}" AND assignee = currentUser() ORDER BY updated DESC`, 50)
        : await openTasks(a);
      if (!issues.length) return 'No open issues are assigned to you. Tell the Project Manager you are free, or wait for an assignment.';
      const current = db.getAgent(a.id)!.taskKey;
      return issues.map((i) => issueLine(i) + (i.key === current ? '  ← your current task' : '')).join('\n');
    },

    jira_start: async (a, body) => {
      const b = z.object({ key: z.string() }).parse(body);
      const s = await startTask(a, b.key);
      const key = keyOf(a, b.key);
      return (
        `${key} is "${s.status}" and is now your current task. When you end this turn, Crew restarts you in the ${key} worktree ` +
        `(branch ${s.branch}) with the full ticket as your first message. End your turn now.`
      );
    },

    jira_next_task: async (a) => {
      if (a.isLead) throw new HttpError(400, 'The Project Manager delegates rather than taking tasks.');
      const current = db.getAgent(a.id)!.taskKey ?? undefined;
      const next = await nextTask(a, current);
      if (!next) {
        tellLead(a, `@${a.handle} has no open Jira issues assigned and is free for more work.`);
        return 'No open issues are assigned to you. The Project Manager has been told you are free.';
      }
      const s = await startTask(a, next.key);
      return `Picked ${next.key} ("${next.summary}"), now "${s.status}". When you end this turn, Crew restarts you in its worktree (branch ${s.branch}) with the full ticket. End your turn now.`;
    },

    // ---- Project Manager (Lead) ----------------------------------------------------

    jira_backlog: async (a, body) => {
      if (!a.isLead) throw new HttpError(403, 'Only the Project Manager can browse the whole backlog.');
      const b = z.object({ jql: z.string().max(2000).optional(), unassigned_only: z.boolean().optional() }).parse(body ?? {});
      const p = projectOf(a);
      const jql =
        b.jql?.trim() ||
        `project = "${p.jira.projectKey}" AND statusCategory != Done${b.unassigned_only ? ' AND assignee is EMPTY' : ''} ORDER BY priority DESC, updated DESC`;
      const issues = await jira.clientFor(a).search(jql, 100);
      if (!issues.length) return 'No matching issues.';
      return issues.map((i) => issueLine(i, who(a.projectId, i.assigneeAccountId, i.assigneeName))).join('\n');
    },

    jira_assign: async (a, body) => {
      if (!a.isLead) throw new HttpError(403, 'Only the Project Manager can assign issues.');
      const b = z
        .object({
          key: z.string(),
          agent: z.string(),
          note: z.string().max(4000).optional(),
          acceptance: z.array(z.string().max(500)).max(30).optional(),
          scope: z.array(z.string().max(300)).max(30).optional(),
        })
        .parse(body);
      const p = projectOf(a);
      const key = keyOf(a, b.key);
      const handle = b.agent.replace(/^@/, '').toLowerCase();
      const client = jira.clientFor(a);
      const noPermission = (err: unknown) => {
        if ((err as { status?: number }).status === 403 && a.jira) {
          throw new HttpError(
            403,
            `Your Jira account (${a.jira.displayName}) isn't allowed to assign issues. Ask the human to give it the "Assign issues" permission, ` +
              `or to disconnect it so you use the project's admin account.`,
          );
        }
        throw err;
      };

      if (handle === 'none' || handle === 'unassigned') {
        await client.assign(key, null).catch(noPermission);
        db.patchTask(a.projectId, key, { assigneeAccountId: null, assigneeName: null });
        jira.publishTasks(a.projectId);
        return `${key} is now unassigned.`;
      }
      const target = db.getAgentByHandle(a.projectId, handle);
      if (!target) throw new HttpError(404, `No developer called @${handle}.`);
      if (!target.jira) {
        throw new HttpError(400, `@${handle} has no Jira account connected, so it can't work on Jira issues. Ask the human to connect one in @${handle}'s settings.`);
      }
      const issue = await client.getIssue(key);

      // Every task needs an explicit definition of done before it goes to a developer.
      const given = normalizeCriteria(b.acceptance);
      const known = db.getTaskMeta(a.projectId, key);
      if (p.settings.requireAcceptance && !given.length && !known.acceptance.length && !descriptionHasCriteria(issue.description)) {
        throw new HttpError(
          400,
          `${key} has no acceptance criteria. Call jira_assign again with acceptance: ["...", "..."] (what must be true for this to count as done, each one checkable), ` +
            `or add an "Acceptance criteria" section to the issue.`,
        );
      }
      const scope = normalizeScope(b.scope);
      if (given.length || scope.length) {
        db.setTaskMeta(a.projectId, key, { ...(given.length ? { acceptance: given } : {}), ...(scope.length ? { scope } : {}) });
      }
      if (given.length && !descriptionHasCriteria(issue.description)) {
        await client.comment(key, `Acceptance criteria:\n${criteriaText(given)}`).catch(() => undefined);
      }
      // Two developers editing the same files at once is the main source of conflicts: say so up front.
      const clashes = scope.length
        ? db
            .listTaskScopes(a.projectId)
            .filter((o) => o.key !== key && o.statusCategory !== 'done')
            .map((o) => ({ o, hit: scopeOverlaps(scope, o.scope) }))
            .filter((x) => x.hit.length)
        : [];
      const clashText = clashes.map((x) => `${x.o.key}${x.o.assigneeName ? ` (${x.o.assigneeName})` : ''} on ${x.hit.join(', ')}`).join('; ');
      await client.assign(key, target.jira.accountId).catch(noPermission);
      db.patchTask(a.projectId, key, { assigneeAccountId: target.jira.accountId, assigneeName: target.jira.displayName });
      jira.publishTasks(a.projectId);
      db.audit(a.handle, 'jira.assign', key, { to: handle });
      const auto = p.settings.autoPickTasks;
      messaging.send({
        projectId: a.projectId,
        from: a.handle,
        to: handle,
        body:
          `I've assigned you ${key}: "${issue.summary}".${b.note ? `\n\n${b.note}` : ''}` +
          (given.length ? `\n\nAcceptance criteria:\n${criteriaText(given)}` : '') +
          (scope.length ? `\n\nScope: ${scope.join(', ')}.` : '') +
          (clashText ? `\n\nHeads-up: this overlaps with ${clashText}. Coordinate with them before touching those files.` : '') +
          `\n\n` +
          (auto ? `If you're free, call jira_next_task (or jira_start("${key}")) to begin.` : `When you're free, call jira_start("${key}") to begin.`),
      });
      refresh(a.projectId);
      return (
        `${key} assigned to @${handle}, and they've been told.` +
        (clashText ? ` Warning: its scope overlaps with ${clashText}; consider re-scoping or sequencing them.` : '')
      );
    },

    jira_create: async (a, body) => {
      if (!a.isLead) throw new HttpError(403, 'Only the Project Manager can create issues.');
      const b = z
        .object({
          summary: z.string().min(3).max(250),
          description: z.string().max(30000).optional(),
          type: z.string().max(40).optional(),
          labels: z.array(z.string().max(60)).max(10).optional(),
          acceptance_criteria: z.array(z.string().max(500)).max(30).optional(),
          scope: z.array(z.string().max(300)).max(30).optional(),
        })
        .parse(body);
      const p = projectOf(a);
      const criteria = normalizeCriteria(b.acceptance_criteria);
      if (p.settings.requireAcceptance && !criteria.length && !descriptionHasCriteria(b.description)) {
        throw new HttpError(400, 'Add acceptance_criteria: what must be true for this issue to count as done, one checkable item each.');
      }
      const description = [b.description?.trim(), criteria.length ? `Acceptance criteria:\n${criteriaText(criteria)}` : ''].filter(Boolean).join('\n\n');
      const key = await jira.clientFor(a).createIssue({
        projectKey: p.jira.projectKey,
        summary: b.summary,
        description: description || undefined,
        issueType: b.type,
        labels: b.labels,
      });
      if (criteria.length || b.scope?.length) db.setTaskMeta(a.projectId, key, { acceptance: criteria, scope: normalizeScope(b.scope) });
      db.audit(a.handle, 'jira.create', key);
      refresh(a.projectId);
      return `Created ${key}. Assign it with jira_assign("${key}", "<developer>").`;
    },
  };

  return { openTasks, nextTask, startTask, tools };
}
