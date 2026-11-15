// Row mappers, defaults and record types for the database. CrewDb (index.ts) holds the queries.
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

export function parseSettings(raw: unknown): ProjectSettings {
  let s: Partial<ProjectSettings> = {};
  try {
    s = JSON.parse(String(raw ?? '{}'));
  } catch {}
  return { ...DEFAULT_PROJECT_SETTINGS, ...s };
}

export type Row = Record<string, unknown>;

export const now = () => new Date().toISOString();

export function toProject(r: Row): Project {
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

export function toAgent(r: Row): Agent {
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

export function toTask(r: Row): Task {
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

export function toReview(r: Row): Review {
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

export function toMessage(r: Row): Message {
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

export const AGENT_COLORS = ['#7c3aed', '#0891b2', '#16a34a', '#ea580c', '#db2777', '#2563eb', '#ca8a04', '#dc2626'];
export const PORT_START = 41000;
export const PORTS_PER_AGENT = 10;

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

export function toSessionRecord(r: Row): SessionRecord {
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
