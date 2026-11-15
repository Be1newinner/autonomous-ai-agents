import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  Agent,
  AgentJira,
  Message,
  MessageKind,
  MessagePriority,
  PermissionMode,
  Project,
  ProjectJira,
  ProjectSettings,
  Review,
  ReviewOption,
  Task,
  TaskStatusCategory,
} from '@crew/shared/types';

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  worktreeCopy: [],
  worktreeSetup: [],
  defaultModel: null,
  defaultSubagentModel: null,
  defaultPermissionMode: 'manual',
  autoStartLead: true,
  autoPickTasks: true,
  rootBranch: null,
  verifyCommands: [],
  requireAcceptance: true,
  reviewBeforeMerge: true,
  questionsViaPm: true,
  rhythm: false,
  scopeMode: 'warn',
  testsMode: 'warn',
  requireReport: true,
  postMergeChecks: true,
  maxAttempts: 3,
  taskTokenBudget: 0,
  agentTokenBudget: 0,
  approvePlans: false,
};

function parseSettings(raw: unknown): ProjectSettings {
  let s: Partial<ProjectSettings> = {};
  try {
    s = JSON.parse(String(raw ?? '{}'));
  } catch {}
  return { ...DEFAULT_PROJECT_SETTINGS, ...s };
}
import { migrations } from './migrations.ts';

type Row = Record<string, unknown>;

const now = () => new Date().toISOString();

function toProject(r: Row): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    repoPath: String(r.repo_path),
    baseBranch: String(r.base_branch),
    jira: r.jira_site
      ? {
          site: String(r.jira_site),
          projectKey: String(r.jira_project_key),
          adminEmail: String(r.jira_admin_email),
          adminAccountId: String(r.jira_admin_account_id),
          adminName: String(r.jira_admin_name ?? ''),
        }
      : null,
    settings: parseSettings(r.settings),
    createdAt: String(r.created_at),
  };
}

function toAgent(r: Row): Agent {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    handle: String(r.handle),
    role: String(r.role),
    isLead: Number(r.is_lead) === 1,
    color: String(r.color),
    model: r.model == null ? null : String(r.model),
    subagentModel: r.subagent_model == null ? null : String(r.subagent_model),
    permissionMode: String(r.permission_mode) as PermissionMode,
    skills: JSON.parse(String(r.skills ?? '[]')),
    onlySelectedSkills: Number(r.only_selected_skills) === 1,
    personaNotes: String(r.persona_notes),
    portBase: Number(r.port_base),
    taskKey: r.task_key == null ? null : String(r.task_key),
    jira: r.jira_account_id
      ? { email: String(r.jira_email), accountId: String(r.jira_account_id), displayName: String(r.jira_display_name ?? '') }
      : null,
    baseBranch: r.base_branch == null ? null : String(r.base_branch),
    claudeBin: r.claude_bin == null ? null : String(r.claude_bin),
    claudeConfigDir: r.claude_config_dir == null ? null : String(r.claude_config_dir),
    createdAt: String(r.created_at),
  };
}

function toTask(r: Row): Task {
  return {
    projectId: String(r.project_id),
    key: String(r.key),
    summary: String(r.summary),
    status: String(r.status),
    statusCategory: String(r.status_category) as TaskStatusCategory,
    assigneeAccountId: r.assignee_account_id == null ? null : String(r.assignee_account_id),
    assigneeName: r.assignee_name == null ? null : String(r.assignee_name),
    agentId: r.agent_id == null ? null : String(r.agent_id),
    priority: r.priority == null ? null : String(r.priority),
    issueType: r.issue_type == null ? null : String(r.issue_type),
    labels: JSON.parse(String(r.labels ?? '[]')),
    url: String(r.url),
    updatedAt: String(r.updated_at),
  };
}

/** What a developer says about finished work, checked per acceptance criterion. */
export interface CompletionReport {
  summary: string;
  /** How it was verified (commands run, manual checks). */
  verification: string;
  criteria: { criterion: string; met: boolean; evidence: string }[];
}

export interface TaskState {
  report: CompletionReport | null;
  reportAt: string | null;
  attempts: number;
  escalated: boolean;
}

export interface TimelineEvent {
  ts: string;
  actor: string;
  action: string;
  detail: Record<string, unknown> | null;
}

export interface TaskMeta {
  /** What "done" means, one criterion per entry. */
  acceptance: string[];
  /** Paths (files or folders) the task is expected to touch. */
  scope: string[];
}

export type TaskInput = Omit<Task, 'projectId' | 'agentId'>;

function toReview(r: Row): Review {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    seq: Number(r.seq),
    agentId: r.agent_id == null ? null : String(r.agent_id),
    handle: String(r.handle),
    branch: r.branch == null ? null : String(r.branch),
    taskKey: r.task_key == null ? null : String(r.task_key),
    title: String(r.title),
    question: String(r.question),
    details: String(r.details ?? ''),
    options: JSON.parse(String(r.options ?? '[]')) as ReviewOption[],
    suggestion: String(r.suggestion ?? ''),
    source: r.source === 'terminal' ? 'terminal' : r.source === 'plan' ? 'plan' : 'tool',
    status: String(r.status) as Review['status'],
    answer: r.answer == null ? null : String(r.answer),
    analysis: r.analysis == null ? null : String(r.analysis),
    analysisStatus: String(r.analysis_status) as Review['analysisStatus'],
    createdAt: String(r.created_at),
    answeredAt: r.answered_at == null ? null : String(r.answered_at),
  };
}

export interface NewReview {
  projectId: string;
  agentId: string | null;
  handle: string;
  branch: string | null;
  taskKey: string | null;
  title: string;
  question: string;
  details: string;
  options: ReviewOption[];
  suggestion: string;
  source?: 'tool' | 'terminal' | 'plan';
}

function toMessage(r: Row): Message {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    from: String(r.from_handle),
    to: String(r.to_handle),
    kind: String(r.kind) as MessageKind,
    replyTo: r.reply_to == null ? null : String(r.reply_to),
    body: String(r.body),
    priority: String(r.priority) as MessagePriority,
    createdAt: String(r.created_at),
    deliveredAt: r.delivered_at == null ? null : String(r.delivered_at),
    readAt: r.read_at == null ? null : String(r.read_at),
  };
}

const AGENT_COLORS = ['#7c3aed', '#0891b2', '#16a34a', '#ea580c', '#db2777', '#2563eb', '#ca8a04', '#dc2626'];
const PORT_START = 41000;
const PORTS_PER_AGENT = 10;

export interface NewAgent {
  projectId: string;
  handle: string;
  role: string;
  isLead?: boolean;
  model?: string | null;
  subagentModel?: string | null;
  permissionMode?: PermissionMode;
  skills?: string[];
  onlySelectedSkills?: boolean;
  personaNotes?: string;
  claudeBin?: string | null;
  claudeConfigDir?: string | null;
  baseBranch?: string | null;
}

export type AgentPatch = Partial<
  Pick<
    Agent,
    | 'role'
    | 'isLead'
    | 'model'
    | 'subagentModel'
    | 'permissionMode'
    | 'skills'
    | 'onlySelectedSkills'
    | 'personaNotes'
    | 'taskKey'
    | 'claudeBin'
    | 'claudeConfigDir'
    | 'baseBranch'
  >
>;

export interface NewMessage {
  projectId: string;
  from: string;
  to: string;
  kind: MessageKind;
  body: string;
  replyTo?: string | null;
  priority?: MessagePriority;
}

export class CrewDb {
  readonly sql: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    this.migrate();
  }

  private migrate() {
    const { user_version } = this.sql.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = user_version; v < migrations.length; v++) {
      this.sql.exec('BEGIN');
      try {
        this.sql.exec(migrations[v]!);
        this.sql.exec(`PRAGMA user_version = ${v + 1}`);
        this.sql.exec('COMMIT');
      } catch (err) {
        this.sql.exec('ROLLBACK');
        throw err;
      }
    }
  }

  close() {
    this.sql.close();
  }

  // ---- projects ------------------------------------------------------------

  createProject(p: { name: string; repoPath: string; baseBranch: string }): Project {
    const id = randomUUID();
    this.sql
      .prepare('INSERT INTO projects (id, name, repo_path, base_branch, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, p.name, p.repoPath, p.baseBranch, now());
    return this.getProject(id)!;
  }

  getProject(id: string): Project | null {
    const r = this.sql.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? toProject(r) : null;
  }

  listProjects(): Project[] {
    return (this.sql.prepare('SELECT * FROM projects ORDER BY created_at').all() as Row[]).map(toProject);
  }

  updateProject(id: string, patch: { name?: string; baseBranch?: string; settings?: Partial<ProjectSettings> }) {
    const p = this.getProject(id);
    if (!p) return null;
    const settings = { ...p.settings, ...(patch.settings ?? {}) };
    this.sql
      .prepare('UPDATE projects SET name = ?, base_branch = ?, settings = ? WHERE id = ?')
      .run(patch.name ?? p.name, patch.baseBranch ?? p.baseBranch, JSON.stringify(settings), id);
    return this.getProject(id);
  }

  setProjectJira(id: string, j: ProjectJira | null) {
    this.sql
      .prepare(
        `UPDATE projects SET jira_site = ?, jira_project_key = ?, jira_admin_email = ?, jira_admin_account_id = ?, jira_admin_name = ? WHERE id = ?`,
      )
      .run(j?.site ?? null, j?.projectKey ?? null, j?.adminEmail ?? null, j?.adminAccountId ?? null, j?.adminName ?? null, id);
    if (!j) this.sql.prepare('DELETE FROM tasks WHERE project_id = ?').run(id);
    return this.getProject(id);
  }

  deleteProject(id: string) {
    this.sql.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  // ---- agents --------------------------------------------------------------

  createAgent(a: NewAgent): Agent {
    const id = randomUUID();
    const existing = this.listAgents(a.projectId);
    const color = AGENT_COLORS[existing.length % AGENT_COLORS.length]!;
    // Give each agent a block of ports that doesn't overlap any other agent in any project.
    const maxPort = this.sql.prepare('SELECT MAX(port_base) AS m FROM agents').get() as { m: number | null };
    const portBase = maxPort.m == null ? PORT_START : maxPort.m + PORTS_PER_AGENT;
    this.sql
      .prepare(
        `INSERT INTO agents (id, project_id, handle, role, is_lead, color, model, subagent_model, permission_mode, skills,
                             only_selected_skills, persona_notes, port_base, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        a.projectId,
        a.handle,
        a.role,
        a.isLead ? 1 : 0,
        color,
        a.model ?? null,
        a.subagentModel ?? null,
        a.permissionMode ?? 'manual',
        JSON.stringify(a.skills ?? []),
        a.onlySelectedSkills ? 1 : 0,
        a.personaNotes ?? '',
        portBase,
        now(),
      );
    if (a.claudeBin || a.claudeConfigDir || a.baseBranch) {
      this.updateAgent(id, { claudeBin: a.claudeBin ?? null, claudeConfigDir: a.claudeConfigDir ?? null, baseBranch: a.baseBranch ?? null });
    }
    return this.getAgent(id)!;
  }

  getAgent(id: string): Agent | null {
    const r = this.sql.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    return r ? toAgent(r) : null;
  }

  getAgentByHandle(projectId: string, handle: string): Agent | null {
    const r = this.sql.prepare('SELECT * FROM agents WHERE project_id = ? AND handle = ?').get(projectId, handle) as
      | Row
      | undefined;
    return r ? toAgent(r) : null;
  }

  listAgents(projectId: string): Agent[] {
    return (this.sql.prepare('SELECT * FROM agents WHERE project_id = ? ORDER BY created_at').all(projectId) as Row[]).map(
      toAgent,
    );
  }

  updateAgent(id: string, patch: AgentPatch) {
    const cols: Record<string, string> = {
      role: 'role',
      isLead: 'is_lead',
      model: 'model',
      subagentModel: 'subagent_model',
      permissionMode: 'permission_mode',
      skills: 'skills',
      onlySelectedSkills: 'only_selected_skills',
      personaNotes: 'persona_notes',
      taskKey: 'task_key',
      claudeBin: 'claude_bin',
      claudeConfigDir: 'claude_config_dir',
      baseBranch: 'base_branch',
    };
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in cols) || v === undefined) continue;
      sets.push(`${cols[k]} = ?`);
      vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : Array.isArray(v) ? JSON.stringify(v) : (v as string | null));
    }
    if (sets.length) this.sql.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getAgent(id);
  }

  setAgentJira(id: string, j: AgentJira | null) {
    this.sql
      .prepare('UPDATE agents SET jira_email = ?, jira_account_id = ?, jira_display_name = ? WHERE id = ?')
      .run(j?.email ?? null, j?.accountId ?? null, j?.displayName ?? null, id);
    return this.getAgent(id);
  }

  agentByJiraAccount(projectId: string, accountId: string): Agent | null {
    const r = this.sql.prepare('SELECT * FROM agents WHERE project_id = ? AND jira_account_id = ?').get(projectId, accountId) as Row | undefined;
    return r ? toAgent(r) : null;
  }

  deleteAgent(id: string) {
    this.sql.prepare('DELETE FROM agents WHERE id = ?').run(id);
  }

  // ---- sessions ------------------------------------------------------------

  startSession(s: { agentId: string; claudeSessionId: string; worktreePath: string; branch: string; taskKey?: string | null }) {
    const id = randomUUID();
    this.sql
      .prepare(
        'INSERT INTO sessions (id, agent_id, claude_session_id, worktree_path, branch, started_at, task_key) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, s.agentId, s.claudeSessionId, s.worktreePath, s.branch, now(), s.taskKey ?? null);
    return id;
  }

  setSessionLog(id: string, logPath: string) {
    this.sql.prepare('UPDATE sessions SET log_path = ? WHERE id = ?').run(logPath, id);
  }

  /** An agent's past and current sessions, newest first: its work history, task by task. */
  listSessions(agentId: string, limit = 200): SessionRecord[] {
    return (this.sql.prepare('SELECT * FROM sessions WHERE agent_id = ? ORDER BY started_at DESC LIMIT ?').all(agentId, limit) as Row[]).map(toSessionRecord);
  }

  /** Sessions of every agent in a project, newest first. */
  listProjectSessions(projectId: string, limit = 500): SessionRecord[] {
    return (
      this.sql
        .prepare('SELECT s.* FROM sessions s JOIN agents a ON a.id = s.agent_id WHERE a.project_id = ? ORDER BY s.started_at DESC LIMIT ?')
        .all(projectId, limit) as Row[]
    ).map(toSessionRecord);
  }

  getSession(id: string): SessionRecord | null {
    const r = this.sql.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    return r ? toSessionRecord(r) : null;
  }

  setTranscriptPath(sessionRowId: string, transcriptPath: string) {
    this.sql.prepare('UPDATE sessions SET transcript_path = ? WHERE id = ?').run(transcriptPath, sessionRowId);
  }

  setSessionUsage(id: string, u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; turns: number; contextTokens: number }) {
    this.sql
      .prepare('UPDATE sessions SET input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?, turns = ?, context_tokens = ? WHERE id = ?')
      .run(u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheCreationTokens, u.turns, u.contextTokens, id);
  }

  endSession(id: string, exitCode: number | null) {
    this.sql.prepare('UPDATE sessions SET ended_at = ?, exit_code = ? WHERE id = ?').run(now(), exitCode, id);
  }

  /** Most recent session of this agent in this worktree, so a task resumes its own conversation. */
  lastSessionInWorktree(agentId: string, worktreePath: string) {
    const r = this.sql
      .prepare('SELECT * FROM sessions WHERE agent_id = ? AND worktree_path = ? ORDER BY started_at DESC LIMIT 1')
      .get(agentId, worktreePath) as Row | undefined;
    if (!r) return null;
    return {
      claudeSessionId: String(r.claude_session_id),
      transcriptPath: r.transcript_path == null ? null : String(r.transcript_path),
      contextTokens: Number(r.context_tokens ?? 0),
    };
  }

  lastSession(agentId: string) {
    const r = this.sql
      .prepare('SELECT * FROM sessions WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(agentId) as Row | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      claudeSessionId: String(r.claude_session_id),
      worktreePath: String(r.worktree_path),
      branch: String(r.branch),
      transcriptPath: r.transcript_path == null ? null : String(r.transcript_path),
      startedAt: String(r.started_at),
      endedAt: r.ended_at == null ? null : String(r.ended_at),
    };
  }

  // ---- messages ------------------------------------------------------------

  addMessage(m: NewMessage): Message {
    const id = randomUUID();
    this.sql
      .prepare(
        `INSERT INTO messages (id, project_id, from_handle, to_handle, kind, reply_to, body, priority, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, m.projectId, m.from, m.to, m.kind, m.replyTo ?? null, m.body, m.priority ?? 'normal', now());
    return this.getMessage(id)!;
  }

  getMessage(id: string): Message | null {
    const r = this.sql.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return r ? toMessage(r) : null;
  }

  /** Direct messages to `handle` plus broadcasts from others, oldest first. */
  inbox(projectId: string, handle: string, opts: { unreadOnly?: boolean; limit?: number } = {}): Message[] {
    const limit = opts.limit ?? 50;
    const rows = this.sql
      .prepare(
        `SELECT m.*, CASE WHEN m.to_handle = '*' THEN br.read_at ELSE m.read_at END AS eff_read_at
         FROM messages m
         LEFT JOIN broadcast_reads br ON br.message_id = m.id AND br.handle = ?
         WHERE m.project_id = ?
           AND (m.to_handle = ? OR (m.to_handle = '*' AND m.from_handle != ?))
           ${opts.unreadOnly ? "AND (CASE WHEN m.to_handle = '*' THEN br.read_at ELSE m.read_at END) IS NULL" : ''}
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(handle, projectId, handle, handle, limit) as Row[];
    return rows.reverse().map((r) => toMessage({ ...r, read_at: r.eff_read_at }));
  }

  unreadCount(projectId: string, handle: string): number {
    return this.inbox(projectId, handle, { unreadOnly: true, limit: 1000 }).length;
  }

  /** Marks messages as read for `handle`. Broadcasts are tracked per reader. */
  markRead(handle: string, messageIds: string[]) {
    const ts = now();
    const getTo = this.sql.prepare('SELECT to_handle FROM messages WHERE id = ?');
    const dm = this.sql.prepare('UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND to_handle = ?');
    const bc = this.sql.prepare('INSERT OR IGNORE INTO broadcast_reads (message_id, handle, read_at) VALUES (?, ?, ?)');
    for (const id of messageIds) {
      const r = getTo.get(id) as { to_handle: string } | undefined;
      if (!r) continue;
      if (r.to_handle === '*') bc.run(id, handle, ts);
      else dm.run(ts, ts, id, handle);
    }
  }

  /** Recent project-wide messages for the Comms view. */
  projectMessages(projectId: string, limit = 200): Message[] {
    const rows = this.sql
      .prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as Row[];
    return rows.reverse().map(toMessage);
  }

  /** Messages between two handles (either direction) since `sinceIso`. Used by the loop guard. */
  countPairMessagesSince(projectId: string, a: string, b: string, sinceIso: string): number {
    const r = this.sql
      .prepare(
        `SELECT COUNT(*) AS n FROM messages WHERE project_id = ? AND created_at >= ?
         AND ((from_handle = ? AND to_handle = ?) OR (from_handle = ? AND to_handle = ?))`,
      )
      .get(projectId, sinceIso, a, b, b, a) as { n: number };
    return Number(r.n);
  }

  findReply(askId: string): Message | null {
    const r = this.sql.prepare("SELECT * FROM messages WHERE reply_to = ? AND kind = 'reply' ORDER BY created_at LIMIT 1").get(askId) as
      | Row
      | undefined;
    return r ? toMessage(r) : null;
  }

  /**
   * Questions (`ask`) sent to `to` between `after` and `before` that are still unanswered: no reply
   * to them, and no later message to the asker from `to` or from the human.
   */
  unansweredAsks(projectId: string, to: string, after: string, before: string): Message[] {
    return (
      this.sql
        .prepare(
          `SELECT * FROM messages m
           WHERE m.project_id = ? AND m.to_handle = ? AND m.kind = 'ask' AND m.created_at > ? AND m.created_at <= ?
             AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.reply_to = m.id)
             AND NOT EXISTS (
               SELECT 1 FROM messages r
               WHERE r.project_id = m.project_id AND r.to_handle = m.from_handle
                 AND r.from_handle IN (m.to_handle, 'human') AND r.created_at > m.created_at
             )
           ORDER BY m.created_at`,
        )
        .all(projectId, to, after, before) as Row[]
    ).map(toMessage);
  }

  // ---- tasks (Jira cache) ----------------------------------------------------

  /**
   * Replaces the cached issues for a project. Returns the previous assignee of
   * each key so the caller can spot assignments made directly in Jira.
   */
  replaceTasks(projectId: string, tasks: TaskInput[]): Map<string, string | null> {
    const before = new Map<string, string | null>();
    for (const r of this.sql.prepare('SELECT key, assignee_account_id FROM tasks WHERE project_id = ?').all(projectId) as Row[]) {
      before.set(String(r.key), r.assignee_account_id == null ? null : String(r.assignee_account_id));
    }
    const ins = this.sql.prepare(
      `INSERT INTO tasks (project_id, key, summary, status, status_category, assignee_account_id, assignee_name, priority, issue_type, labels, url, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.sql.exec('BEGIN');
    try {
      this.sql.prepare('DELETE FROM tasks WHERE project_id = ?').run(projectId);
      for (const t of tasks) {
        ins.run(projectId, t.key, t.summary, t.status, t.statusCategory, t.assigneeAccountId, t.assigneeName, t.priority, t.issueType, JSON.stringify(t.labels), t.url, t.updatedAt);
      }
      this.sql.exec('COMMIT');
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
    return before;
  }

  /** Updates one cached issue after Crew changes it, without waiting for the next sync. */
  patchTask(projectId: string, key: string, patch: Partial<Pick<Task, 'status' | 'statusCategory' | 'assigneeAccountId' | 'assigneeName'>>) {
    const cols: Record<string, string> = {
      status: 'status',
      statusCategory: 'status_category',
      assigneeAccountId: 'assignee_account_id',
      assigneeName: 'assignee_name',
    };
    const sets: string[] = [];
    const vals: (string | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      sets.push(`${cols[k]} = ?`);
      vals.push(v as string | null);
    }
    if (sets.length) this.sql.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE project_id = ? AND key = ?`).run(...vals, projectId, key);
  }

  getTaskMeta(projectId: string, key: string): TaskMeta {
    const r = this.sql.prepare('SELECT acceptance, scope FROM task_meta WHERE project_id = ? AND key = ?').get(projectId, key) as Row | undefined;
    return { acceptance: JSON.parse(String(r?.acceptance ?? '[]')), scope: JSON.parse(String(r?.scope ?? '[]')) };
  }

  getTaskState(projectId: string, key: string): TaskState {
    const r = this.sql.prepare('SELECT report, report_at, attempts, escalated FROM task_state WHERE project_id = ? AND key = ?').get(projectId, key) as Row | undefined;
    let report: CompletionReport | null = null;
    try {
      report = r?.report ? JSON.parse(String(r.report)) : null;
    } catch {}
    return { report, reportAt: r?.report_at ? String(r.report_at) : null, attempts: Number(r?.attempts ?? 0), escalated: Boolean(r?.escalated) };
  }

  private ensureTaskState(projectId: string, key: string) {
    this.sql.prepare('INSERT OR IGNORE INTO task_state (project_id, key) VALUES (?, ?)').run(projectId, key);
  }

  setTaskReport(projectId: string, key: string, report: CompletionReport) {
    this.ensureTaskState(projectId, key);
    this.sql.prepare('UPDATE task_state SET report = ?, report_at = ? WHERE project_id = ? AND key = ?').run(JSON.stringify(report), now(), projectId, key);
  }

  /** Counts one more bounce (failed gate or failed pre-merge review) and returns the new total. */
  bumpTaskAttempts(projectId: string, key: string): number {
    this.ensureTaskState(projectId, key);
    this.sql.prepare('UPDATE task_state SET attempts = attempts + 1 WHERE project_id = ? AND key = ?').run(projectId, key);
    return this.getTaskState(projectId, key).attempts;
  }

  /** A task that merged (or was reset by a human) starts over. */
  resetTaskAttempts(projectId: string, key: string) {
    this.sql.prepare('UPDATE task_state SET attempts = 0, escalated = 0 WHERE project_id = ? AND key = ?').run(projectId, key);
  }

  markTaskEscalated(projectId: string, key: string) {
    this.ensureTaskState(projectId, key);
    this.sql.prepare('UPDATE task_state SET escalated = 1 WHERE project_id = ? AND key = ?').run(projectId, key);
  }

  /** Tasks that bounced at least once (and whether they were escalated). */
  listProblemTasks(projectId: string): { key: string; attempts: number; escalated: boolean }[] {
    return (
      this.sql.prepare('SELECT key, attempts, escalated FROM task_state WHERE project_id = ? AND (attempts > 0 OR escalated = 1)').all(projectId) as Row[]
    ).map((r) => ({ key: String(r.key), attempts: Number(r.attempts), escalated: Boolean(r.escalated) }));
  }

  /** Recent token-budget pauses for a project's agents, newest first. */
  recentBudgetPauses(projectId: string, sinceIso: string): { handle: string; detail: string; at: string }[] {
    const rows = this.sql
      .prepare(`SELECT payload, ts FROM audit_log WHERE action = 'budget.exceeded' AND ts >= ? AND target LIKE ? ORDER BY id DESC LIMIT 50`)
      .all(sinceIso, `%:${projectId}:%`) as Row[];
    const out: { handle: string; detail: string; at: string }[] = [];
    for (const r of rows) {
      try {
        const p = JSON.parse(String(r.payload)) as { agent?: string; used?: number; limit?: number; task?: string };
        if (p.agent) out.push({ handle: p.agent, detail: `${p.task ?? 'Its session'} used ${p.used} tokens (budget ${p.limit}).`, at: String(r.ts) });
      } catch {}
    }
    return out;
  }

  /** Everything that happened to a task, oldest first (from the audit log). */
  taskTimeline(key: string, limit = 200): TimelineEvent[] {
    const rows = this.sql
      .prepare(`SELECT actor, action, payload, ts FROM audit_log WHERE target = ? OR payload LIKE ? ORDER BY id ASC LIMIT ?`)
      .all(key, `%"task":"${key.replace(/[%_"\\]/g, '')}"%`, limit) as Row[];
    return rows.map((r) => {
      let detail: Record<string, unknown> | null = null;
      try {
        detail = r.payload ? JSON.parse(String(r.payload)) : null;
      } catch {}
      return { ts: String(r.ts), actor: String(r.actor), action: String(r.action), detail };
    });
  }

  /** Sets what "done" means and/or the files a task may touch. Fields left out are kept. */
  setTaskMeta(projectId: string, key: string, patch: Partial<TaskMeta>) {
    const cur = this.getTaskMeta(projectId, key);
    const next = { acceptance: patch.acceptance ?? cur.acceptance, scope: patch.scope ?? cur.scope };
    this.sql
      .prepare(
        `INSERT INTO task_meta (project_id, key, acceptance, scope) VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, key) DO UPDATE SET acceptance = excluded.acceptance, scope = excluded.scope`,
      )
      .run(projectId, key, JSON.stringify(next.acceptance), JSON.stringify(next.scope));
  }

  /** Scopes of every task that has one, with the task's current status (for overlap checks). */
  listTaskScopes(projectId: string): { key: string; scope: string[]; statusCategory: string | null; assigneeName: string | null }[] {
    return (
      this.sql
        .prepare(
          `SELECT m.key, m.scope, t.status_category, t.assignee_name FROM task_meta m
           LEFT JOIN tasks t ON t.project_id = m.project_id AND t.key = m.key
           WHERE m.project_id = ? AND m.scope != '[]'`,
        )
        .all(projectId) as Row[]
    ).map((r) => ({
      key: String(r.key),
      scope: JSON.parse(String(r.scope)),
      statusCategory: r.status_category == null ? null : String(r.status_category),
      assigneeName: r.assignee_name == null ? null : String(r.assignee_name),
    }));
  }

  listTasks(projectId: string): Task[] {
    const rows = this.sql
      .prepare(
        `SELECT t.*, a.id AS agent_id FROM tasks t
         LEFT JOIN agents a ON a.project_id = t.project_id AND a.jira_account_id = t.assignee_account_id
         WHERE t.project_id = ? ORDER BY t.updated_at DESC`,
      )
      .all(projectId) as Row[];
    return rows.map(toTask);
  }

  // ---- reviews -------------------------------------------------------------

  addReview(r: NewReview): Review {
    const id = randomUUID();
    const { n } = this.sql.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM reviews WHERE project_id = ?').get(r.projectId) as { n: number };
    this.sql
      .prepare(
        `INSERT INTO reviews (id, project_id, seq, agent_id, handle, branch, task_key, title, question, details, options, suggestion, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, r.projectId, Number(n), r.agentId, r.handle, r.branch, r.taskKey, r.title, r.question, r.details, JSON.stringify(r.options), r.suggestion, r.source ?? 'tool', now());
    return this.getReview(id)!;
  }

  getReview(id: string): Review | null {
    const r = this.sql.prepare('SELECT * FROM reviews WHERE id = ?').get(id) as Row | undefined;
    return r ? toReview(r) : null;
  }

  /** Open reviews this agent raised from its terminal (not through request_review). */
  openTerminalReviews(agentId: string): Review[] {
    return (this.sql.prepare("SELECT * FROM reviews WHERE agent_id = ? AND source = 'terminal' AND status = 'open'").all(agentId) as Row[]).map(toReview);
  }

  listReviews(projectId: string): Review[] {
    return (this.sql.prepare('SELECT * FROM reviews WHERE project_id = ? ORDER BY created_at DESC LIMIT 200').all(projectId) as Row[]).map(toReview);
  }

  updateReview(id: string, patch: Partial<Pick<Review, 'status' | 'answer' | 'analysis' | 'analysisStatus'>>) {
    const cols: Record<string, string> = { status: 'status', answer: 'answer', analysis: 'analysis', analysisStatus: 'analysis_status' };
    const sets: string[] = [];
    const vals: (string | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      sets.push(`${cols[k]} = ?`);
      vals.push(v as string | null);
    }
    if (patch.status && patch.status !== 'open') {
      sets.push('answered_at = ?');
      vals.push(now());
    }
    if (sets.length) this.sql.prepare(`UPDATE reviews SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getReview(id);
  }

  /** Deletes a project's messages, reviews and cached Jira tasks (for "reset"). */
  clearProjectHistory(projectId: string) {
    this.sql.prepare('DELETE FROM messages WHERE project_id = ?').run(projectId);
    this.sql.prepare('DELETE FROM reviews WHERE project_id = ?').run(projectId);
    this.sql.prepare('DELETE FROM tasks WHERE project_id = ?').run(projectId);
  }

  // ---- audit ---------------------------------------------------------------

  audit(actor: string, action: string, target?: string | null, payload?: unknown) {
    this.sql
      .prepare('INSERT INTO audit_log (actor, action, target, payload, ts) VALUES (?, ?, ?, ?, ?)')
      .run(actor, action, target ?? null, payload === undefined ? null : JSON.stringify(payload), now());
  }

  /** `${agentId}\0${taskKey}` for every task the Project Manager merged (or found already merged). */
  mergedTasks(): Set<string> {
    const rows = this.sql.prepare("SELECT target, payload FROM audit_log WHERE action = 'task.merge'").all() as Row[];
    const done = new Set<string>();
    for (const r of rows) {
      try {
        const p = JSON.parse(String(r.payload ?? '{}')) as { task?: string; status?: string };
        if (p.task && p.status !== 'conflict') done.add(`${r.target}\0${p.task}`);
      } catch {}
    }
    return done;
  }

  countAudit(action: string, target: string): number {
    const r = this.sql.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target = ?').get(action, target) as Row;
    return Number(r.n);
  }

  recentAudit(limit = 100) {
    return this.sql.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  }
}

export interface SessionRecord {
  id: string;
  agentId: string;
  taskKey: string | null;
  branch: string;
  worktreePath: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  logPath: string | null;
  /** Claude Code's transcript (JSONL) of this session, once its SessionStart hook reported it. */
  transcriptPath: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  turns: number;
}

function toSessionRecord(r: Row): SessionRecord {
  return {
    id: String(r.id),
    agentId: String(r.agent_id),
    taskKey: r.task_key == null ? null : String(r.task_key),
    branch: String(r.branch),
    worktreePath: String(r.worktree_path),
    startedAt: String(r.started_at),
    endedAt: r.ended_at == null ? null : String(r.ended_at),
    exitCode: r.exit_code == null ? null : Number(r.exit_code),
    logPath: r.log_path == null ? null : String(r.log_path),
    transcriptPath: r.transcript_path == null ? null : String(r.transcript_path),
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    cacheReadTokens: Number(r.cache_read_tokens ?? 0),
    cacheCreationTokens: Number(r.cache_creation_tokens ?? 0),
    turns: Number(r.turns ?? 0),
  };
}
