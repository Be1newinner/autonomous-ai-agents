// REST API for the Crew UI (Electron + Next.js) and the `crew` CLI.
import { basename, dirname } from 'node:path';
import { chatFromTranscriptFile } from '../transcript.ts';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { DEFAULT_PROJECT_SETTINGS, type CrewDb } from '@crew/db';
import { GitError, isValidBranchName, branchExists, defaultBaseBranch, inspectRepo, listBranches, safeName, worktreeDiff } from '@crew/git-worktrees';
import { HttpError, type AgentManager } from '../agents.ts';
import { findConflicts } from '../conflicts.ts';
import { buildAttention } from '../attention.ts';
import { HUMAN, type Messaging } from '../messaging.ts';
import { VERSION } from '../config.ts';
import { JiraError } from '@crew/jira';
import type { Project, SkillInfo, UsageLimit } from '@crew/shared/types';
import type { JiraService } from '../jira.ts';
import type { JiraOps } from '../jiraTools.ts';
import type { ReviewService } from '../reviews.ts';
import type { Agent } from '@crew/shared/types';
import type { ProjectConfigService } from '../projectConfig.ts';
import { ensureLead } from '../lead.ts';
import { checkClaudeBinary, detectClaudeInstalls, resolveClaude, type ClaudeInstall } from '../claudeInstalls.ts';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** Expands a leading ~ and requires an absolute path. */
function absPath(p: string): string {
  const v = p.trim().replace(/^~(?=$|\/)/, homedir());
  if (!isAbsolute(v)) throw new HttpError(400, `Use a full path (got "${p}").`);
  return v;
}

export interface ApiServices {
  jira: JiraService;
  jiraOps: JiraOps;
  reviews: ReviewService;
  config: ProjectConfigService;
  skillsFor: (project: Project, opts?: { refresh?: boolean; claudeDir?: string | null }) => SkillInfo[];
}

const RESERVED = new Set(['human', 'crew', 'all', 'everyone', 'lead', 'me']);

const handleSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,23}$/, 'Use 2–24 lowercase letters, digits or dashes, starting with a letter')
  .refine((h) => !RESERVED.has(h), 'That name is reserved');

const permissionMode = z.enum(['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions']);

const skillsSchema = z.array(z.string().min(1).max(120)).max(200);

const newAgentSchema = z.object({
  handle: handleSchema,
  role: z.string().min(1).max(40),
  isLead: z.boolean().optional(),
  model: z.string().max(80).nullish(),
  subagentModel: z.string().max(80).nullish(),
  permissionMode: permissionMode.optional(),
  skills: skillsSchema.optional(),
  onlySelectedSkills: z.boolean().optional(),
  personaNotes: z.string().max(8000).optional(),
  /** The agent's own Jira account. Checked against Jira before the agent is created. */
  jira: z.object({ email: z.string().email(), token: z.string().min(1).max(500) }).optional(),
  claudeBin: z.string().max(1000).nullish(),
  claudeConfigDir: z.string().max(1000).nullish(),
  /** Branch this agent's work starts from. null = the project's base branch. */
  baseBranch: z.string().max(200).nullish(),
});

const patchAgentSchema = z.object({
  role: z.string().min(1).max(40).optional(),
  /** Make this agent the Project Manager (Lead). The previous Lead becomes a regular developer. */
  isLead: z.literal(true).optional(),
  model: z.string().max(80).nullish(),
  subagentModel: z.string().max(80).nullish(),
  permissionMode: permissionMode.optional(),
  skills: skillsSchema.optional(),
  onlySelectedSkills: z.boolean().optional(),
  personaNotes: z.string().max(8000).optional(),
  taskKey: z.string().max(80).nullish(),
  claudeBin: z.string().max(1000).nullish(),
  claudeConfigDir: z.string().max(1000).nullish(),
  baseBranch: z.string().max(200).nullish(),
});

const projectPatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  baseBranch: z.string().min(1).max(200).optional(),
  settings: z
    .object({
      worktreeCopy: z.array(z.string().max(300)).max(50).optional(),
      worktreeSetup: z.array(z.string().max(1000)).max(20).optional(),
      defaultModel: z.string().max(80).nullish(),
      defaultSubagentModel: z.string().max(80).nullish(),
      defaultPermissionMode: permissionMode.optional(),
      autoStartLead: z.boolean().optional(),
      autoPickTasks: z.boolean().optional(),
      rootBranch: z.string().max(200).nullish(),
      verifyCommands: z.array(z.string().max(1000)).max(10).optional(),
      requireAcceptance: z.boolean().optional(),
      reviewBeforeMerge: z.boolean().optional(),
      questionsViaPm: z.boolean().optional(),
      rhythm: z.boolean().optional(),
      scopeMode: z.enum(['off', 'warn', 'block']).optional(),
      testsMode: z.enum(['off', 'warn', 'block']).optional(),
      requireReport: z.boolean().optional(),
      postMergeChecks: z.boolean().optional(),
      maxAttempts: z.number().int().min(0).max(20).optional(),
      taskTokenBudget: z.number().int().min(0).max(1e10).optional(),
      agentTokenBudget: z.number().int().min(0).max(1e10).optional(),
      approvePlans: z.boolean().optional(),
    })
    .optional(),
  /** Also switch every existing agent to `settings.defaultPermissionMode`. */
  applyPermissionModeToAgents: z.boolean().optional(),
});

export function apiRouter(db: CrewDb, agents: AgentManager, messaging: Messaging, svc: ApiServices): Router {
  const r = Router();
  const { jira, config, jiraOps } = svc;

  /** Validates per-agent Claude settings in place: the binary must really be Claude Code. */
  async function normalizeClaude(b: { claudeBin?: string | null; claudeConfigDir?: string | null }) {
    if (b.claudeBin) {
      const bin = absPath(b.claudeBin);
      const check = await checkClaudeBinary(bin);
      if (!check.ok) throw new HttpError(400, check.error);
      // The raw binary behind a launcher (claude-real behind claude-tsd) would skip the launcher's account.
      b.claudeBin = check.launcher ?? bin;
    } else if (b.claudeBin !== undefined) b.claudeBin = null;
    if (b.claudeConfigDir) b.claudeConfigDir = absPath(b.claudeConfigDir);
    else if (b.claudeConfigDir !== undefined) b.claudeConfigDir = null;
  }

  let installCache: { at: number; list: ClaudeInstall[] } | null = null;

  /** An agent's starting branch must exist in the repo (locally or on origin). */
  async function checkAgentBranch(p: Project, b: { baseBranch?: string | null }) {
    if (b.baseBranch === undefined) return;
    b.baseBranch = b.baseBranch?.trim() || null;
    if (b.baseBranch && p.settings.rootBranch && b.baseBranch !== p.settings.rootBranch) {
      throw new HttpError(
        400,
        `This project has a root branch ("${p.settings.rootBranch}"): every agent's worktree is created from it, so agents can't start from another branch. Clear the root branch in Settings first.`,
      );
    }
    if (b.baseBranch && !(await branchExists(p.repoPath, b.baseBranch))) {
      throw new HttpError(400, `There's no branch called "${b.baseBranch}" in this repository (locally or on origin).`);
    }
  }

  /** With Jira connected, a developer can't work until it has its own Jira account. */
  const requireJiraAccount = (a: Agent) => {
    const p = db.getProject(a.projectId)!;
    if (p.jira && !a.isLead && !a.jira) {
      throw new HttpError(409, `@${a.handle} needs its own Jira account before it can work. Connect one in @${a.handle}'s settings.`);
    }
  };

  /**
   * Starts an agent. A developer in a Jira project resumes its current issue, or
   * (with autoPickTasks) picks its next assigned open issue and starts in that
   * issue's worktree with the ticket as its first message.
   */
  async function startAgent(a: Agent, opts: { fresh?: boolean; cols?: number; rows?: number } = {}) {
    requireJiraAccount(a);
    const p = db.getProject(a.projectId)!;
    let warning: string | null = null;
    if (p.jira && !a.isLead && p.settings.autoPickTasks) {
      const current = a.taskKey && a.taskKey.startsWith(p.jira.projectKey + '-') ? db.listTasks(p.id).find((t) => t.key === a.taskKey) : null;
      const currentOpen = current && current.statusCategory !== 'done' && !/review|qa|test/i.test(current.status);
      // Rhythm mode: a developer whose task is in review waits for the next round instead of picking more work.
      const waitingForRound = p.settings.rhythm && current && /review|qa|test/i.test(current.status);
      if (!currentOpen && !waitingForRound) {
        try {
          const next = await jiraOps.nextTask(a);
          if (next) {
            await jiraOps.startTask(a, next.key);
            return { ...agents.view(db.getAgent(a.id)!), pickedTask: next.key, warning };
          }
        } catch (err) {
          warning = `Couldn't check Jira for @${a.handle}'s next task: ${(err as Error).message}`;
        }
      }
    }
    return { ...(await agents.start(a.id, opts)), pickedTask: null, warning };
  }
  // Whether each project's base branch still exists; refreshed on project reads (cheap git calls, cached briefly).
  const baseOk = new Map<string, { at: number; ok: boolean }>();
  const baseBranchOk = (p: Project) => {
    const hit = baseOk.get(p.id + p.baseBranch);
    if (!hit || Date.now() - hit.at > 10_000) {
      baseOk.set(p.id + p.baseBranch, { at: Date.now(), ok: hit?.ok ?? true });
      void branchExists(p.repoPath, p.baseBranch).then((ok) => baseOk.set(p.id + p.baseBranch, { at: Date.now(), ok }), () => undefined);
    }
    return baseOk.get(p.id + p.baseBranch)!.ok;
  };
  const withMeta = (p: Project) => ({ ...p, agents: agents.views(p.id), config: config.status(p.id), baseBranchOk: p.settings.rootBranch ? true : baseBranchOk(p) });

  const project = (id: string) => {
    const p = db.getProject(id);
    if (!p) throw new HttpError(404, 'Project not found');
    return p;
  };
  const agent = (id: string) => {
    const a = db.getAgent(id);
    if (!a) throw new HttpError(404, 'Agent not found');
    return a;
  };

  r.get('/health', (_req, res) => res.json({ ok: true, version: VERSION }));

  // ---- Claude Code installations ------------------------------------------------

  /** Claude Code installations found on this machine (cached for a minute). */
  r.get('/claude/installations', async (req, res) => {
    if (!installCache || req.query.refresh === '1' || Date.now() - installCache.at > 60_000) {
      installCache = { at: Date.now(), list: await detectClaudeInstalls({ defaultBin: process.env.CREW_CLAUDE_BIN }) };
    }
    res.json(installCache.list);
  });

  /**
   * Claude accounts this project can use: those its agents already run on, plus
   * installs that bring their own config folder (e.g. a claude-dev2 launcher).
   */
  r.get('/projects/:id/claude-accounts', async (req, res) => {
    const p = project(req.params.id);
    if (!installCache || Date.now() - installCache.at > 60_000) {
      installCache = { at: Date.now(), list: await detectClaudeInstalls({ defaultBin: process.env.CREW_CLAUDE_BIN }) };
    }
    // One entry per account (config folder), however many installs or agents point at it.
    // claudeBin/claudeConfigDir are what an agent is set to when switched onto it.
    type Acct = { key: string; label: string; claudeBin: string | null; claudeConfigDir: string | null; agents: string[]; usageLimit: UsageLimit | null };
    const list = db.listAgents(p.id);
    const out = new Map<string, Acct>();
    const add = (bin: string | null, dir: string | null) => {
      const probe = { ...list[0]!, claudeBin: bin, claudeConfigDir: dir };
      const key = agents.accountKeyOf(probe);
      if (!out.has(key)) {
        const own = resolveClaude(bin ?? process.env.CREW_CLAUDE_BIN ?? 'claude', dir).configDir;
        out.set(key, { key, label: accountLabel(own), claudeBin: bin, claudeConfigDir: dir, agents: [], usageLimit: agents.usageLimitFor(probe) });
      }
      return out.get(key)!;
    };
    if (list.length) {
      add(null, null); // your main ~/.claude account
      for (const i of installCache.list) if (i.configDir) add(i.path, null); // launchers with their own account
      for (const a of list) add(a.claudeBin, a.claudeConfigDir).agents.push(a.handle);
    }
    res.json([...out.values()]);
  });

  /** Checks a Claude Code path or config folder the human typed in. */
  r.post('/claude/check', async (req, res) => {
    const b = z.object({ path: z.string().max(1000).optional(), configDir: z.string().max(1000).optional() }).parse(req.body);
    const out: Record<string, unknown> = {};
    if (b.path) out.binary = await checkClaudeBinary(absPath(b.path));
    if (b.configDir) {
      const dir = absPath(b.configDir);
      // A config folder that has never been used makes Claude ask you to log in, in the agent's terminal.
      out.configDir = { path: dir, exists: existsSync(dir), loggedInBefore: existsSync(join(dir, '.claude.json')) || existsSync(join(dir, '.credentials.json')) };
    }
    res.json(out);
  });

  // ---- projects --------------------------------------------------------------

  r.get('/projects', (_req, res) => {
    res.json(db.listProjects().map(withMeta));
  });

  r.post('/projects', async (req, res) => {
    const b = z
      .object({ repoPath: z.string().min(1), name: z.string().max(80).optional(), baseBranch: z.string().max(200).optional() })
      .parse(req.body);
    const info = await inspectRepo(b.repoPath);
    if (db.listProjects().some((p) => p.repoPath === info.root)) throw new HttpError(409, 'That repository is already a project.');
    // New work starts from the repo's main branch, not whatever feature branch happens to be checked out.
    const base = b.baseBranch?.trim() || (await defaultBaseBranch(info.root)) || info.currentBranch || 'main';
    const created = db.createProject({ name: b.name?.trim() || basename(info.root), repoPath: info.root, baseBranch: base });
    db.audit(HUMAN, 'project.create', created.id, { repoPath: created.repoPath });
    // Adopt an existing crew.json (agents, settings), or create one.
    const cfg = config.load(created.id);
    config.watch(created.id);
    // Every project gets a main CLI (the Lead / project manager) unless crew.json already names one.
    if (!cfg.error && ensureLead(db, created.id).created) config.scheduleWrite(created.id);
    const p = db.getProject(created.id)!;
    const warnings = [
      info.hasCommits ? null : 'This repository has no commits yet. Agents need at least one commit to create worktrees.',
      cfg.error,
    ].filter(Boolean);
    res.status(201).json({ ...withMeta(p), warning: warnings.join(' ') || null });
  });

  r.get('/projects/:id', (req, res) => {
    res.json(withMeta(project(req.params.id)));
  });

  /**
   * Called when the human selects a project: makes sure the Lead exists and,
   * if the project allows it, starts it so the main CLI is ready to take work.
   * Starting is free; nothing is sent to the model until someone gives it a task.
   */
  r.post('/projects/:id/open', async (req, res) => {
    const p = project(req.params.id);
    const { lead, created } = ensureLead(db, p.id);
    if (created) {
      config.scheduleWrite(p.id);
      agents.publish(lead.id);
    }
    let started = false;
    let warning: string | null = null;
    if (p.settings.autoStartLead && !agents.isRunning(lead.id)) {
      try {
        await agents.start(lead.id);
        started = true;
      } catch (err) {
        warning = `Couldn't start @${lead.handle}: ${(err as Error).message}`;
      }
    }
    res.json({ ...withMeta(db.getProject(p.id)!), leadId: lead.id, leadStarted: started, warning });
  });

  /** Branches that can be a base branch: local plus origin's; and the branch developers start from by default. */
  r.get('/projects/:id/branches', async (req, res) => {
    const p = project(req.params.id);
    res.json({
      branches: await listBranches(p.repoPath),
      suggested: await defaultBaseBranch(p.repoPath),
      current: p.baseBranch,
      rootBranch: p.settings.rootBranch,
      // Where agents without a picked branch really start (after any fallback).
      defaultBranch: await agents.projectDefaultBranch(p),
      leadBranch: await (async () => {
        const b = await agents.leadBranch(p.id);
        return b && (await branchExists(p.repoPath, b)) ? b : agents.projectDefaultBranch(p);
      })(),
    });
  });

  r.patch('/projects/:id', async (req, res) => {
    const p = project(req.params.id);
    const b = projectPatchSchema.parse(req.body);
    if (b.baseBranch && b.baseBranch !== p.baseBranch && !(await branchExists(p.repoPath, b.baseBranch))) {
      throw new HttpError(400, `There's no branch called "${b.baseBranch}" in this repository (locally or on origin).`);
    }
    if (b.baseBranch) baseOk.delete(p.id + b.baseBranch);
    if (b.settings && 'rootBranch' in b.settings) {
      const root = b.settings.rootBranch?.trim() || null;
      if (root) {
        if (!(await isValidBranchName(p.repoPath, root))) {
          throw new HttpError(400, `"${root}" isn't a valid git branch name (no spaces or special characters). Try "${root.trim().toLowerCase().replace(/[^a-z0-9._/-]+/g, '-')}".`);
        }
        if (!(await branchExists(p.repoPath, root))) {
          throw new HttpError(400, `There's no branch called "${root}" in this repository (locally or on origin). Create it first.`);
        }
      }
      b.settings.rootBranch = root;
    }
    const { applyPermissionModeToAgents, ...patch } = b;
    const updated = db.updateProject(p.id, patch)!;
    db.audit(HUMAN, 'project.update', p.id, b);
    let restartRequired = false;
    if (applyPermissionModeToAgents) {
      const mode = updated.settings.defaultPermissionMode;
      for (const a of db.listAgents(p.id)) {
        if (a.permissionMode === mode) continue;
        db.updateAgent(a.id, { permissionMode: mode });
        agents.publish(a.id);
        restartRequired ||= agents.isRunning(a.id);
      }
    }
    config.scheduleWrite(p.id);
    res.json({ ...withMeta(updated), restartRequired });
  });

  /** Re-read crew.json from the repo (it's also watched for changes). */
  r.post('/projects/:id/config/reload', (req, res) => {
    const p = project(req.params.id);
    const status = config.load(p.id);
    for (const a of db.listAgents(p.id)) agents.publish(a.id);
    res.json({ ...withMeta(db.getProject(p.id)!), config: status });
  });

  /** Claude skills available in this project, and which agents use each. */
  r.get('/projects/:id/skills', (req, res) => {
    const p = project(req.params.id);
    // An agent with its own Claude config folder sees the skills installed there.
    const forAgent = typeof req.query.agentId === 'string' ? db.getAgent(req.query.agentId) : null;
    const launcherDir = forAgent?.claudeBin ? resolveClaude(forAgent.claudeBin, null).configDir : null;
    const skills = svc.skillsFor(p, { refresh: req.query.refresh === '1', claudeDir: launcherDir ?? forAgent?.claudeConfigDir ?? null });
    const list = db.listAgents(p.id);
    res.json(skills.map((s) => ({ ...s, agents: list.filter((a) => a.skills.includes(s.name)).map((a) => a.handle) })));
  });

  r.delete('/projects/:id', async (req, res) => {
    const p = project(req.params.id);
    await agents.stopAll(p.id);
    config.unwatch(p.id);
    db.deleteProject(p.id);
    db.audit(HUMAN, 'project.delete', p.id);
    res.status(204).end();
  });

  /** Kill switch: stop every agent in the project. */
  r.post('/projects/:id/stop-all', async (req, res) => {
    const p = project(req.params.id);
    const stopped = await agents.stopAll(p.id);
    db.audit(HUMAN, 'project.stop-all', p.id, { stopped });
    res.json({ stopped });
  });

  /**
   * Resets Crew's configuration for a project. Never touches the code: agent
   * worktrees and git branches stay on disk.
   */
  r.post('/projects/:id/reset', async (req, res) => {
    const p = project(req.params.id);
    const b = z
      .object({ settings: z.boolean().optional(), agents: z.boolean().optional(), jira: z.boolean().optional(), history: z.boolean().optional() })
      .parse(req.body ?? {});
    if (!b.settings && !b.agents && !b.jira && !b.history) throw new HttpError(400, 'Choose at least one thing to reset.');

    if (b.agents) {
      await agents.stopAll(p.id);
      for (const a of db.listAgents(p.id)) {
        jira.disconnectAgent(a.id);
        db.deleteAgent(a.id);
        agents.publishRemoved(p.id, a.id);
      }
    }
    if (b.jira) jira.disconnectProject(p.id);
    if (b.settings) {
      db.updateProject(p.id, { baseBranch: (await defaultBaseBranch(p.repoPath)) ?? p.baseBranch, settings: { ...DEFAULT_PROJECT_SETTINGS } });
    }
    if (b.history) db.clearProjectHistory(p.id);

    const { lead } = ensureLead(db, p.id); // a project always has a Project Manager
    agents.publish(lead.id);
    for (const a of db.listAgents(p.id)) agents.publish(a.id);
    jira.publishTasks(p.id);
    config.forceWrite(p.id); // crew.json now matches the reset state (so the old team isn't loaded back)
    db.audit(HUMAN, 'project.reset', p.id, b);
    res.json(withMeta(db.getProject(p.id)!));
  });

  /** Conflict radar: files changed by more than one running developer. */
  r.get('/projects/:id/conflicts', async (req, res) => {
    res.json(await findConflicts(db, agents, project(req.params.id).id));
  });

  /** Everything waiting on the human, most urgent first. */
  r.get('/projects/:id/attention', (req, res) => {
    const p = project(req.params.id);
    res.json(
      buildAttention({
        reviews: db.listReviews(p.id),
        agents: agents.views(p.id),
        problemTasks: db.listProblemTasks(p.id),
        budgetPauses: db.recentBudgetPauses(p.id, new Date(Date.now() - 24 * 3600_000).toISOString()),
      }),
    );
  });

  /** What happened to one task: assigned, started, gate failures, review, merge… plus its report and bounce count. */
  r.get('/projects/:id/tasks/:key/timeline', (req, res) => {
    const p = project(req.params.id);
    const key = String(req.params.key).toUpperCase();
    res.json({ key, events: db.taskTimeline(key), state: db.getTaskState(p.id, key), meta: db.getTaskMeta(p.id, key) });
  });

  // ---- agents ----------------------------------------------------------------

  r.post('/projects/:id/agents', async (req, res) => {
    const p = project(req.params.id);
    const b = newAgentSchema.parse(req.body);
    await normalizeClaude(b);
    await checkAgentBranch(p, b);
    if (db.getAgentByHandle(p.id, b.handle)) throw new HttpError(409, `@${b.handle} already exists in this project.`);
    if (b.isLead && db.listAgents(p.id).some((a) => a.isLead)) throw new HttpError(409, 'This project already has a Lead.');
    const { jira: creds, ...fields } = b;
    if (creds && !p.jira) throw new HttpError(400, 'Connect Jira for the project first (Settings → Jira).');
    let a = db.createAgent({ projectId: p.id, ...fields });
    if (creds) {
      try {
        a = await jira.connectAgent(a.id, creds);
      } catch (err) {
        db.deleteAgent(a.id); // don't leave a developer behind that can't work
        throw err;
      }
    }
    db.audit(HUMAN, 'agent.create', a.id, { handle: a.handle });
    config.scheduleWrite(p.id);
    agents.publish(a.id);
    res.status(201).json(agents.view(a));
  });

  r.patch('/agents/:id', async (req, res) => {
    const a = agent(req.params.id);
    const b = patchAgentSchema.parse(req.body);
    if (b.taskKey) b.taskKey = safeName(b.taskKey);
    await normalizeClaude(b);
    await checkAgentBranch(db.getProject(a.projectId)!, b);
    // Only one Lead per project: hand the role over.
    const previousLead = b.isLead ? db.listAgents(a.projectId).find((x) => x.isLead && x.id !== a.id) : undefined;
    if (previousLead) {
      db.updateAgent(previousLead.id, { isLead: false });
      agents.publish(previousLead.id);
    }
    const updated = db.updateAgent(a.id, b)!;
    db.audit(HUMAN, 'agent.update', a.id, b);
    config.scheduleWrite(a.projectId);
    agents.publish(a.id);
    res.json({ ...agents.view(updated), restartRequired: agents.isRunning(a.id) });
  });

  r.delete('/agents/:id', async (req, res) => {
    const a = agent(req.params.id);
    await agents.stop(a.id);
    jira.disconnectAgent(a.id);
    db.deleteAgent(a.id);
    agents.publishRemoved(a.projectId, a.id);
    config.scheduleWrite(a.projectId);
    db.audit(HUMAN, 'agent.delete', a.id, { handle: a.handle });
    res.status(204).end();
  });

  r.post('/agents/:id/start', async (req, res) => {
    const b = z
      .object({ fresh: z.boolean().optional(), cols: z.number().int().optional(), rows: z.number().int().optional() })
      .parse(req.body ?? {});
    res.json(await startAgent(agent(req.params.id), b));
  });

  /**
   * Manual account switch, e.g. after a usage limit: points the agent at another
   * Claude account and restarts it there. A conversation can't follow it across
   * accounts, so it starts fresh in the same worktree with a hand-over note.
   */
  r.post('/agents/:id/switch-account', async (req, res) => {
    const a = agent(req.params.id);
    const b = z
      .object({ claudeBin: z.string().max(1000).nullish(), claudeConfigDir: z.string().max(1000).nullish(), allowLimited: z.boolean().optional() })
      .parse(req.body ?? {});
    const patch = { claudeBin: b.claudeBin ?? null, claudeConfigDir: b.claudeConfigDir ?? null };
    await normalizeClaude(patch);
    const target = { ...a, ...patch };
    if (agents.accountKeyOf(target) === agents.accountKeyOf(a)) throw new HttpError(400, `@${a.handle} already uses that account.`);
    const lim = agents.usageLimitFor(target);
    if (lim && !b.allowLimited) throw new HttpError(409, `That account is at its usage limit too${lim.resetText ? ` (resets ${lim.resetText})` : ''}.`);
    requireJiraAccount(a);
    await agents.stop(a.id);
    const updated = db.updateAgent(a.id, patch)!;
    db.audit(HUMAN, 'agent.switch-account', a.id, patch);
    config.scheduleWrite(a.projectId);
    const task = updated.taskKey && !updated.taskKey.startsWith('local-') ? ` Your current task is ${updated.taskKey}.` : '';
    const view = await agents.start(a.id, {
      fresh: true,
      initialPrompt:
        'Crew moved you to a different Claude account because the previous one hit its usage limit. ' +
        `Your earlier conversation could not be carried over.${task} Run git status and git log in this worktree to see what you already did, then continue from there.`,
    });
    agents.publish(a.id);
    res.json(view);
  });

  /** The human says a limited account works again. */
  r.post('/agents/:id/clear-limit', (req, res) => {
    const a = agent(req.params.id);
    agents.clearLimit(a);
    res.json(agents.view(a));
  });

  /** Session records as the History views show them: with the task's Jira summary/status and whether output was saved. */
  const historyItems = (projectId: string, sessions: ReturnType<typeof db.listSessions>) => {
    const tasks = new Map(db.listTasks(projectId).map((t) => [t.key, t]));
    const merged = db.mergedTasks();
    return sessions.map((s) => {
      const t = s.taskKey ? tasks.get(s.taskKey) : undefined;
      const ag = db.getAgent(s.agentId);
      return {
        id: s.id,
        agentId: s.agentId,
        handle: ag?.handle ?? '?',
        color: ag?.color ?? '#8b93a7',
        isLead: ag?.isLead ?? false,
        taskKey: s.taskKey,
        taskSummary: t?.summary ?? null,
        taskStatus: t?.status ?? null,
        // Done: closed in Jira, or merged by the Project Manager.
        done: Boolean(s.taskKey && (t?.statusCategory === 'done' || merged.has(`${s.agentId}\0${s.taskKey}`))),
        branch: s.branch,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        live: !s.endedAt && agents.isRunning(s.agentId),
        hasLog: Boolean(s.logPath && existsSync(s.logPath)),
        hasChat: Boolean(s.transcriptPath && existsSync(s.transcriptPath)),
      };
    });
  };

  /** An agent's work history: every session, with the task it was on, newest first. */
  r.get('/agents/:id/history', (req, res) => {
    const a = agent(req.params.id);
    res.json(historyItems(a.projectId, db.listSessions(a.id)));
  });

  /** The whole team's work history, for the History page. */
  r.get('/projects/:id/history', (req, res) => {
    const p = project(req.params.id);
    res.json(historyItems(p.id, db.listProjectSessions(p.id)));
  });

  /** Token usage per agent and per task, summed over their sessions. */
  r.get('/projects/:id/usage', (req, res) => {
    const p = project(req.params.id);
    const sessions = db.listProjectSessions(p.id, 5000);
    const sum = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, turns: 0, sessions: 0 });
    const add = (t: ReturnType<typeof sum>, s: (typeof sessions)[number]) => {
      t.inputTokens += s.inputTokens;
      t.outputTokens += s.outputTokens;
      t.cacheReadTokens += s.cacheReadTokens;
      t.cacheCreationTokens += s.cacheCreationTokens;
      t.turns += s.turns;
      t.sessions++;
    };
    const total = sum();
    const byAgent = new Map<string, ReturnType<typeof sum>>();
    const byTask = new Map<string, ReturnType<typeof sum>>();
    for (const s of sessions) {
      add(total, s);
      const h = db.getAgent(s.agentId)?.handle ?? '?';
      add(byAgent.get(h) ?? byAgent.set(h, sum()).get(h)!, s);
      if (s.taskKey) add(byTask.get(s.taskKey) ?? byTask.set(s.taskKey, sum()).get(s.taskKey)!, s);
    }
    res.json({
      total,
      byAgent: [...byAgent].map(([handle, u]) => ({ handle, ...u })),
      byTask: [...byTask].map(([taskKey, u]) => ({ taskKey, ...u })),
    });
  });

  /** The conversation of one session (what was asked, what the agent said and did), from Claude's transcript. */
  r.get('/sessions/:id/chat', (req, res) => {
    const s = db.getSession(String(req.params.id));
    if (!s) throw new HttpError(404, 'Session not found');
    if (!s.transcriptPath || !existsSync(s.transcriptPath)) return res.json({ entries: [] });
    res.json({ entries: chatFromTranscriptFile(s.transcriptPath, { from: s.startedAt, to: s.endedAt }) });
  });

  /** The saved terminal output of one past session (raw, for a terminal to replay). */
  r.get('/sessions/:id/log', (req, res) => {
    const s = db.getSession(String(req.params.id));
    if (!s) throw new HttpError(404, 'Session not found');
    if (!s.endedAt && agents.isRunning(s.agentId)) return res.json({ data: agents.scrollback(s.agentId) });
    if (!s.logPath || !existsSync(s.logPath)) throw new HttpError(404, 'No saved output for this session');
    res.json({ data: readFileSync(s.logPath, 'utf8') });
  });

  r.post('/agents/:id/stop', async (req, res) => {
    const a = agent(req.params.id);
    await agents.stop(a.id);
    db.audit(HUMAN, 'agent.stop', a.id);
    res.json(agents.view(a));
  });

  r.post('/agents/:id/restart', async (req, res) => {
    const a = agent(req.params.id);
    requireJiraAccount(a);
    await agents.stop(a.id);
    res.json(await startAgent(db.getAgent(a.id)!, { fresh: Boolean(req.body?.fresh) }));
  });

  r.get('/agents/:id/diff', async (req, res) => {
    const a = agent(req.params.id);
    const v = agents.view(a);
    if (!v.worktreePath) return res.json({ stat: '', patch: '' });
    res.json(await worktreeDiff(v.worktreePath, project(a.projectId).baseBranch));
  });

  // ---- messages --------------------------------------------------------------

  r.get('/projects/:id/messages', (req, res) => {
    res.json(db.projectMessages(project(req.params.id).id));
  });

  /** The human sends a message to an agent (or everyone). */
  r.post('/projects/:id/messages', (req, res) => {
    const p = project(req.params.id);
    const b = z.object({ to: z.string().min(1), body: z.string().min(1).max(20000), urgent: z.boolean().optional() }).parse(req.body);
    res.status(201).json(messaging.send({ projectId: p.id, from: HUMAN, to: b.to, body: b.body, urgent: b.urgent }));
  });

  r.post('/projects/:id/messages/read', (req, res) => {
    const p = project(req.params.id);
    const ids = db.projectMessages(p.id).filter((m) => m.to === HUMAN && !m.readAt).map((m) => m.id);
    db.markRead(HUMAN, ids);
    res.json({ read: ids.length });
  });

  // ---- Jira --------------------------------------------------------------------

  r.put('/projects/:id/jira', async (req, res) => {
    const p = project(req.params.id);
    const b = z
      .object({ site: z.string().min(1).max(200), projectKey: z.string().min(1).max(20), email: z.string().email(), token: z.string().max(500).nullish() })
      .parse(req.body);
    const out = await jira.configureProject(p.id, b);
    config.scheduleWrite(p.id);
    for (const a of db.listAgents(p.id)) agents.publish(a.id);
    res.json({ ...withMeta(out.project), jiraProjectName: out.jiraProjectName, connectedAs: out.connectedAs });
  });

  r.delete('/projects/:id/jira', (req, res) => {
    const p = project(req.params.id);
    const updated = jira.disconnectProject(p.id)!;
    config.scheduleWrite(p.id);
    res.json(withMeta(updated));
  });

  r.get('/projects/:id/tasks', (req, res) => {
    const p = project(req.params.id);
    res.json({ tasks: db.listTasks(p.id), ...jira.syncState(p.id) });
  });

  r.post('/projects/:id/tasks/sync', async (req, res) => {
    const p = project(req.params.id);
    await jira.sync(p.id);
    res.json({ tasks: db.listTasks(p.id), ...jira.syncState(p.id) });
  });

  /** The human assigns an issue to an agent (or unassigns it) from the Board. */
  r.post('/projects/:id/tasks/:key/assign', async (req, res) => {
    const p = project(req.params.id);
    const b = z.object({ agentId: z.string().nullable() }).parse(req.body);
    const key = String(req.params.key);
    const client = jira.adminClient(p);
    if (b.agentId === null) {
      await client.assign(key, null);
      db.patchTask(p.id, key, { assigneeAccountId: null, assigneeName: null });
    } else {
      const target = agent(b.agentId);
      if (!target.jira) throw new HttpError(400, `@${target.handle} has no Jira account connected.`);
      const issue = await client.getIssue(key);
      await client.assign(key, target.jira.accountId);
      db.patchTask(p.id, key, { assigneeAccountId: target.jira.accountId, assigneeName: target.jira.displayName });
      messaging.send({
        projectId: p.id,
        from: HUMAN,
        to: target.handle,
        body: `I've assigned you ${key}: "${issue.summary}". When you're free, call jira_start("${key}") to begin.`,
      });
    }
    db.audit(HUMAN, 'jira.assign', key, { agentId: b.agentId });
    jira.publishTasks(p.id);
    void jira.sync(p.id).catch(() => undefined);
    res.json({ ok: true });
  });

  r.put('/agents/:id/jira', async (req, res) => {
    const a = agent(req.params.id);
    const b = z.object({ email: z.string().email(), token: z.string().min(1).max(500) }).parse(req.body);
    const updated = await jira.connectAgent(a.id, b);
    res.json({ ...agents.view(updated), restartRequired: agents.isRunning(a.id) });
  });

  r.delete('/agents/:id/jira', (req, res) => {
    const a = agent(req.params.id);
    const updated = jira.disconnectAgent(a.id)!;
    res.json({ ...agents.view(updated), restartRequired: agents.isRunning(a.id) });
  });

  // ---- reviews -------------------------------------------------------------------

  r.get('/projects/:id/reviews', (req, res) => {
    res.json(svc.reviews.list(project(req.params.id).id));
  });

  /** Answer a review: the decision goes to the developer through Team comms. */
  r.post('/reviews/:id/answer', (req, res) => {
    const b = z.object({ option: z.string().max(120).nullish(), message: z.string().max(20000).nullish() }).parse(req.body);
    res.json(svc.reviews.answer(String(req.params.id), b));
  });

  r.post('/reviews/:id/dismiss', (req, res) => {
    const b = z.object({ note: z.string().max(4000).nullish() }).parse(req.body ?? {});
    res.json(svc.reviews.dismiss(String(req.params.id), b.note));
  });

  /** Check the review in detail with the Project Manager's AI (runs in the background; progress arrives over the WebSocket). */
  r.post('/reviews/:id/analyze', (req, res) => {
    res.json(svc.reviews.analyze(String(req.params.id)));
  });

  r.get('/audit', (_req, res) => res.json(db.recentAudit(200)));

  // ---- errors ------------------------------------------------------------------

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) return res.status(400).json({ error: z.prettifyError(err) });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof GitError) return res.status(400).json({ error: err.message });
    if (err instanceof JiraError) return res.status(err.status >= 400 && err.status < 500 ? 400 : 502).json({ error: err.message });
    console.error('[api]', err);
    res.status(500).json({ error: (err as Error).message ?? 'Internal error' });
  });

  return r;
}

/** "Main account (~/.claude)", or the account's folder, e.g. "~/.tsd" for ~/.tsd/config. */
function accountLabel(configDir: string | null): string {
  if (!configDir) return 'Main account (~/.claude)';
  const dir = basename(configDir) === 'config' ? dirname(configDir) : configDir;
  const home = homedir();
  return dir.startsWith(home + '/') ? '~' + dir.slice(home.length) : dir;
}
