// Per-project configuration kept in the repo as `crew.json`, so it can be
// committed and shared. The database holds runtime state (sessions, messages,
// Jira accounts); crew.json holds the team definition and project settings.
//
// Sync rules:
//  - On project add, Hub start, and whenever the file changes on disk, Crew
//    reads crew.json and applies it (file wins for the fields it contains).
//  - Changes made in the UI are written back to crew.json.
//  - Agents are never deleted because they're missing from the file; they're
//    added back to it instead. Deleting an agent in the UI removes it from both.
//  - Secrets and personal data (API tokens, Jira emails) never go in this file.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import type { Project, ProjectConfigStatus } from '@crew/shared/types';

export const CONFIG_FILE = 'crew.json';

const permissionMode = z.enum(['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions']);

const agentSchema = z.object({
  handle: z.string().regex(/^[a-z][a-z0-9-]{1,23}$/),
  role: z.string().min(1).max(40),
  lead: z.boolean().optional(),
  model: z.string().max(80).nullish(),
  subagentModel: z.string().max(80).nullish(),
  permissionMode: permissionMode.optional(),
  skills: z.array(z.string().max(120)).max(200).optional(),
  onlySelectedSkills: z.boolean().optional(),
  notes: z.string().max(8000).optional(),
  /** Branch this agent starts from; omitted = the project's baseBranch. */
  baseBranch: z.string().max(200).nullish(),
});

export const configSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  name: z.string().max(80).optional(),
  baseBranch: z.string().max(200).optional(),
  /** Strict root branch: every agent's worktree (the Project Manager's too) is created from it. */
  rootBranch: z.string().max(200).nullish(),
  quality: z
    .object({
      verify: z.array(z.string()).optional(),
      requireAcceptance: z.boolean().optional(),
      reviewBeforeMerge: z.boolean().optional(),
      scopeMode: z.enum(['off', 'warn', 'block']).optional(),
      testsMode: z.enum(['off', 'warn', 'block']).optional(),
      requireReport: z.boolean().optional(),
      postMergeChecks: z.boolean().optional(),
      maxAttempts: z.number().int().min(0).max(20).optional(),
      taskTokenBudget: z.number().int().min(0).optional(),
      agentTokenBudget: z.number().int().min(0).optional(),
      approvePlans: z.boolean().optional(),
    })
    .optional(),
  team: z
    .object({
      /** Developers ask the Project Manager; only the PM asks the human. */
      questionsViaPm: z.boolean().optional(),
      /** Developers work in rounds; the Project Manager starts each round in a fresh session. */
      rhythm: z.boolean().optional(),
    })
    .optional(),
  worktrees: z.object({ copy: z.array(z.string()).optional(), setup: z.array(z.string()).optional() }).optional(),
  defaults: z
    .object({
      model: z.string().max(80).nullish(),
      subagentModel: z.string().max(80).nullish(),
      permissionMode: permissionMode.optional(),
      autoStartLead: z.boolean().optional(),
      autoPickTasks: z.boolean().optional(),
    })
    .optional(),
  jira: z.object({ site: z.string(), projectKey: z.string() }).nullish(),
  agents: z.array(agentSchema).optional(),
});

export type CrewConfig = z.infer<typeof configSchema>;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

interface State {
  error: string | null;
  lastWritten: string | null;
  watcher: FSWatcher | null;
  writeTimer: NodeJS.Timeout | null;
  /** Jira site/key from crew.json when Jira isn't connected yet, to prefill the settings form. */
  jiraHint: { site: string; projectKey: string } | null;
}

export class ProjectConfigService {
  private db: CrewDb;
  private onApplied: (projectId: string) => void;
  private state = new Map<string, State>();

  constructor(db: CrewDb, onApplied: (projectId: string) => void) {
    this.db = db;
    this.onApplied = onApplied;
  }

  private st(projectId: string): State {
    let s = this.state.get(projectId);
    if (!s) this.state.set(projectId, (s = { error: null, lastWritten: null, watcher: null, writeTimer: null, jiraHint: null }));
    return s;
  }

  path(p: Project) {
    return join(p.repoPath, CONFIG_FILE);
  }

  status(projectId: string): ProjectConfigStatus & { jiraHint: State['jiraHint'] } {
    const p = this.db.getProject(projectId)!;
    const s = this.st(projectId);
    return { path: this.path(p), exists: existsSync(this.path(p)), error: s.error, jiraHint: p.jira ? null : s.jiraHint };
  }

  /** Builds crew.json content from the database. */
  serialize(projectId: string): CrewConfig {
    const p = this.db.getProject(projectId)!;
    const s = p.settings;
    return {
      $schema: 'https://crew.local/schema/crew.v1.json',
      version: 1,
      name: p.name,
      baseBranch: p.baseBranch,
      ...(s.rootBranch ? { rootBranch: s.rootBranch } : {}),
      worktrees: { copy: s.worktreeCopy, setup: s.worktreeSetup },
      quality: {
        verify: s.verifyCommands,
        requireAcceptance: s.requireAcceptance,
        reviewBeforeMerge: s.reviewBeforeMerge,
        scopeMode: s.scopeMode,
        testsMode: s.testsMode,
        requireReport: s.requireReport,
        postMergeChecks: s.postMergeChecks,
        maxAttempts: s.maxAttempts,
        taskTokenBudget: s.taskTokenBudget,
        agentTokenBudget: s.agentTokenBudget,
        approvePlans: s.approvePlans,
      },
      team: { questionsViaPm: s.questionsViaPm, rhythm: s.rhythm },
      defaults: {
        model: s.defaultModel,
        subagentModel: s.defaultSubagentModel,
        permissionMode: s.defaultPermissionMode,
        autoStartLead: s.autoStartLead,
        autoPickTasks: s.autoPickTasks,
      },
      jira: p.jira ? { site: p.jira.site, projectKey: p.jira.projectKey } : (this.st(projectId).jiraHint ?? null),
      agents: this.db.listAgents(projectId).map((a) => ({
        handle: a.handle,
        role: a.role,
        ...(a.isLead ? { lead: true } : {}),
        model: a.model,
        subagentModel: a.subagentModel,
        permissionMode: a.permissionMode,
        skills: a.skills,
        onlySelectedSkills: a.onlySelectedSkills,
        notes: a.personaNotes,
        ...(a.baseBranch ? { baseBranch: a.baseBranch } : {}),
      })),
    };
  }

  /** Writes crew.json now if its content would change. */
  write(projectId: string) {
    const p = this.db.getProject(projectId);
    if (!p) return;
    const s = this.st(projectId);
    if (s.error) return; // Don't overwrite a file the human is in the middle of fixing.
    const text = JSON.stringify(this.serialize(projectId), null, 2) + '\n';
    const file = this.path(p);
    if (existsSync(file) && readFileSync(file, 'utf8') === text) {
      s.lastWritten = hash(text);
      return;
    }
    s.lastWritten = hash(text);
    writeFileSync(file, text);
  }

  /** Writes crew.json from the database even if the file currently has an error (used by "reset"). */
  forceWrite(projectId: string) {
    const s = this.st(projectId);
    s.error = null;
    s.jiraHint = null;
    this.write(projectId);
  }

  scheduleWrite(projectId: string) {
    const s = this.st(projectId);
    if (s.writeTimer) clearTimeout(s.writeTimer);
    s.writeTimer = setTimeout(() => {
      s.writeTimer = null;
      try {
        this.write(projectId);
      } catch (err) {
        console.error('[config] write failed', err);
      }
    }, 250);
  }

  /** Reads crew.json (creating it if missing) and applies it to the database. */
  load(projectId: string): ProjectConfigStatus {
    const p = this.db.getProject(projectId);
    if (!p) throw new Error('Project not found');
    const s = this.st(projectId);
    const file = this.path(p);

    if (!existsSync(file)) {
      s.error = null;
      this.write(projectId);
      return this.status(projectId);
    }

    const text = readFileSync(file, 'utf8');
    let cfg: CrewConfig;
    try {
      cfg = configSchema.parse(JSON.parse(text));
    } catch (err) {
      s.error = err instanceof z.ZodError ? `crew.json is invalid: ${z.prettifyError(err)}` : `crew.json is not valid JSON: ${(err as Error).message}`;
      this.onApplied(projectId);
      return this.status(projectId);
    }
    s.error = null;
    this.apply(p, cfg);
    s.lastWritten = hash(text);
    // Write back anything the file was missing (e.g. agents only in the database).
    this.write(projectId);
    this.onApplied(projectId);
    return this.status(projectId);
  }

  private apply(p: Project, cfg: CrewConfig) {
    this.db.updateProject(p.id, {
      name: cfg.name ?? p.name,
      baseBranch: cfg.baseBranch ?? p.baseBranch,
      settings: {
        ...('rootBranch' in cfg ? { rootBranch: cfg.rootBranch?.trim() || null } : {}),
        ...(cfg.quality?.verify ? { verifyCommands: cfg.quality.verify } : {}),
        ...(cfg.quality?.requireAcceptance !== undefined ? { requireAcceptance: cfg.quality.requireAcceptance } : {}),
        ...(cfg.quality?.reviewBeforeMerge !== undefined ? { reviewBeforeMerge: cfg.quality.reviewBeforeMerge } : {}),
        ...(cfg.team?.questionsViaPm !== undefined ? { questionsViaPm: cfg.team.questionsViaPm } : {}),
        ...(cfg.team?.rhythm !== undefined ? { rhythm: cfg.team.rhythm } : {}),
        ...Object.fromEntries(
          (['scopeMode', 'testsMode', 'requireReport', 'postMergeChecks', 'maxAttempts', 'taskTokenBudget', 'agentTokenBudget', 'approvePlans'] as const)
            .filter((k) => cfg.quality?.[k] !== undefined)
            .map((k) => [k, cfg.quality![k]]),
        ),
        ...(cfg.worktrees?.copy ? { worktreeCopy: cfg.worktrees.copy } : {}),
        ...(cfg.worktrees?.setup ? { worktreeSetup: cfg.worktrees.setup } : {}),
        ...(cfg.defaults && 'model' in cfg.defaults ? { defaultModel: cfg.defaults.model ?? null } : {}),
        ...(cfg.defaults && 'subagentModel' in cfg.defaults ? { defaultSubagentModel: cfg.defaults.subagentModel ?? null } : {}),
        ...(cfg.defaults?.permissionMode ? { defaultPermissionMode: cfg.defaults.permissionMode } : {}),
        ...(cfg.defaults?.autoStartLead !== undefined ? { autoStartLead: cfg.defaults.autoStartLead } : {}),
        ...(cfg.defaults?.autoPickTasks !== undefined ? { autoPickTasks: cfg.defaults.autoPickTasks } : {}),
      },
    });

    const st = this.st(p.id);
    st.jiraHint = cfg.jira && !p.jira ? { site: cfg.jira.site, projectKey: cfg.jira.projectKey } : null;

    let leadSeen = false;
    for (const a of cfg.agents ?? []) {
      const isLead = Boolean(a.lead) && !leadSeen;
      if (isLead) leadSeen = true;
      const fields = {
        role: a.role,
        isLead,
        ...('model' in a ? { model: a.model ?? null } : {}),
        ...('subagentModel' in a ? { subagentModel: a.subagentModel ?? null } : {}),
        ...(a.permissionMode ? { permissionMode: a.permissionMode } : {}),
        ...(a.skills ? { skills: a.skills } : {}),
        ...(a.onlySelectedSkills !== undefined ? { onlySelectedSkills: a.onlySelectedSkills } : {}),
        ...(a.notes !== undefined ? { personaNotes: a.notes } : {}),
        ...('baseBranch' in a ? { baseBranch: a.baseBranch ?? null } : {}),
      };
      const existing = this.db.getAgentByHandle(p.id, a.handle);
      if (existing) this.db.updateAgent(existing.id, fields);
      else this.db.createAgent({ projectId: p.id, handle: a.handle, ...fields });
    }
    // If the file names a lead, nobody else is lead.
    if (leadSeen) {
      const leadHandle = cfg.agents!.find((a) => a.lead)!.handle;
      for (const a of this.db.listAgents(p.id)) if (a.isLead && a.handle !== leadHandle) this.db.updateAgent(a.id, { isLead: false });
    }
  }

  /** Re-applies crew.json when it's edited outside Crew (editor, git pull, branch switch). */
  watch(projectId: string) {
    const p = this.db.getProject(projectId);
    const s = this.st(projectId);
    if (!p || s.watcher) return;
    let timer: NodeJS.Timeout | null = null;
    try {
      // Watch the folder, not the file: editors often replace files on save.
      s.watcher = watch(p.repoPath, (_event, name) => {
        if (name !== CONFIG_FILE) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          const file = this.path(p);
          if (!existsSync(file)) return;
          const text = readFileSync(file, 'utf8');
          if (hash(text) === s.lastWritten) return;
          try {
            this.load(projectId);
          } catch (err) {
            console.error('[config] reload failed', err);
          }
        }, 300);
      });
      s.watcher.on('error', () => this.unwatch(projectId));
    } catch (err) {
      console.warn(`[config] can't watch ${p.repoPath}: ${(err as Error).message}`);
    }
  }

  unwatch(projectId: string) {
    const s = this.state.get(projectId);
    s?.watcher?.close();
    if (s?.writeTimer) clearTimeout(s.writeTimer);
    this.state.delete(projectId);
  }

  closeAll() {
    for (const id of [...this.state.keys()]) this.unwatch(id);
  }
}
