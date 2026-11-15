// Types shared by the Hub, the MCP server, the hooks, the CLI and the Next.js UI.
// Keep this file free of runtime imports so the UI can import it with `import type`.

export type AgentStatus =
  | 'stopped'
  | 'starting'
  | 'idle'
  | 'working'
  | 'waiting-on-human'
  | 'waiting-on-agent'
  | 'rate-limited'
  | 'error';

export type AgentRole = 'lead' | 'frontend' | 'backend' | 'fullstack' | 'qa' | 'reviewer' | 'docs' | string;

/** Claude Code `--permission-mode` choices. */
export type PermissionMode = 'manual' | 'acceptEdits' | 'auto' | 'plan' | 'dontAsk' | 'bypassPermissions';

export interface ProjectJira {
  site: string;
  projectKey: string;
  /** The Lead's (admin) Jira account. The API token is in the OS keychain. */
  adminEmail: string;
  adminAccountId: string;
  adminName: string;
}

/** Project-level settings. Mirrored in the repo's crew.json. */
export interface ProjectSettings {
  /** Untracked files copied from the main checkout into each new worktree (e.g. .env.local). */
  worktreeCopy: string[];
  /** Shell commands run in each new worktree before Claude starts (e.g. pnpm install). */
  worktreeSetup: string[];
  defaultModel: string | null;
  defaultSubagentModel: string | null;
  defaultPermissionMode: PermissionMode;
  /** Start the Lead (the project's main CLI) as soon as the project is opened in the UI. */
  autoStartLead: boolean;
  /** With Jira: developers start their next assigned open issue on their own (on start, and after finishing one). */
  autoPickTasks: boolean;
  /**
   * The project's root branch. When set, every agent's worktree (the Project Manager's included)
   * is created strictly from it: no per-agent branch, no fallback. null = the flexible behaviour.
   */
  rootBranch: string | null;
  /**
   * Shell commands (typecheck, tests…) that must pass in a developer's worktree before it can
   * hand a task over for review. Empty = no gate (the work still has to be committed).
   */
  verifyCommands: string[];
  /** jira_assign / jira_create need acceptance criteria, so every task has an explicit definition of done. */
  requireAcceptance: boolean;
  /** merge_task first has a cheap model check the diff against the task's acceptance criteria. */
  reviewBeforeMerge: boolean;
  /**
   * Developers bring their questions to the Project Manager, never to the human directly. Only the
   * PM asks the human (and decides what's worth asking). A developer left waiting gets another task.
   */
  questionsViaPm: boolean;
  /**
   * Developers work in rounds: one task each, and whoever finishes waits for the rest. When every
   * developer's task is merged, the Project Manager restarts in a fresh session (small context)
   * and assigns the next round.
   */
  rhythm: boolean;
  /** A developer's diff must stay inside the task's declared scope: off, warn (default) or block the hand-over. */
  scopeMode: EnforceMode;
  /** Changed source code must come with a changed test file: off, warn (default) or block. */
  testsMode: EnforceMode;
  /** A developer must attach a structured completion report (per-criterion evidence) when moving a task to review. */
  requireReport: boolean;
  /** After merge_task merges, run the checks on the merged branch; if they fail the merge is rolled back. */
  postMergeChecks: boolean;
  /** Gate or review failures on one task before it is escalated to the human (0 = never). */
  maxAttempts: number;
  /** Fresh tokens one task may use (across agents) before its agent is paused and the human is told (0 = no budget). */
  taskTokenBudget: number;
  /** Fresh tokens one agent session may use before it is paused and the human is told (0 = no budget). */
  agentTokenBudget: number;
  /** The Project Manager must propose its task split with propose_plan and wait for approval before assigning. */
  approvePlans: boolean;
}

export type EnforceMode = 'off' | 'warn' | 'block';

export interface Project {
  id: string;
  name: string;
  repoPath: string;
  baseBranch: string;
  jira: ProjectJira | null;
  settings: ProjectSettings;
  createdAt: string;
}

/** Status of the repo's crew.json, returned alongside a project. */
export interface ProjectConfigStatus {
  path: string;
  exists: boolean;
  error: string | null;
}

export interface AgentJira {
  email: string;
  accountId: string;
  displayName: string;
}

export type TaskStatusCategory = 'new' | 'indeterminate' | 'done';

/** A Jira issue as cached by the Hub for the Board. */
export interface Task {
  projectId: string;
  key: string;
  summary: string;
  status: string;
  statusCategory: TaskStatusCategory;
  assigneeAccountId: string | null;
  assigneeName: string | null;
  /** Crew agent the issue is assigned to, when the assignee is an agent's Jira account. */
  agentId: string | null;
  priority: string | null;
  issueType: string | null;
  labels: string[];
  url: string;
  updatedAt: string;
}

export interface Agent {
  id: string;
  projectId: string;
  handle: string;
  role: AgentRole;
  isLead: boolean;
  color: string;
  /** Main agent model (`claude --model`). null = the user's Claude Code default. */
  model: string | null;
  /** Model for subagents the agent spawns (CLAUDE_CODE_SUBAGENT_MODEL). null = Claude Code's default. */
  subagentModel: string | null;
  permissionMode: PermissionMode;
  /** Claude skills this agent should use. Pre-approved, and listed in its system prompt. */
  skills: string[];
  /** When true, every other discovered skill is turned off for this agent. */
  onlySelectedSkills: boolean;
  personaNotes: string;
  portBase: number;
  /** Current task key, e.g. PROJ-123, or `local-<handle>` when there's no Jira task. */
  taskKey: string | null;
  /** This agent's own Jira account (token in the OS keychain), or null. */
  jira: AgentJira | null;
  /** Branch this agent's work starts from (its worktree branch is created from it). null = the project's base branch. */
  baseBranch: string | null;
  /** Claude Code executable for this agent. null = the default `claude` (CREW_CLAUDE_BIN or PATH). Local only. */
  claudeBin: string | null;
  /** CLAUDE_CONFIG_DIR for this agent: a separate Claude login/account, settings and skills. null = default (~/.claude). Local only. */
  claudeConfigDir: string | null;
  createdAt: string;
}

/** A Claude usage limit hit by the account an agent runs on. */
export interface UsageLimit {
  hitAt: string;
  /** The line Claude printed. */
  message: string;
  /** e.g. "3pm" or "Oct 9 at 3pm", as Claude wrote it. */
  resetText: string | null;
  /** Parsed reset time (ISO), when it could be read. */
  resetAt: string | null;
}

/** Runtime view of an agent: the stored agent plus live session state. */
export interface AgentView extends Agent {
  status: AgentStatus;
  statusDetail: string | null;
  branch: string | null;
  worktreePath: string | null;
  claudeSessionId: string | null;
  unread: number;
  /** Set while this agent's Claude account is at its usage limit. */
  usageLimit: UsageLimit | null;
}

export type MessageKind = 'dm' | 'ask' | 'reply' | 'broadcast' | 'system';
export type MessagePriority = 'normal' | 'urgent';

export interface Message {
  id: string;
  projectId: string;
  /** Agent handle, or `human`, or `crew` for system messages. */
  from: string;
  /** Agent handle, or `*` for a broadcast. */
  to: string;
  kind: MessageKind;
  replyTo: string | null;
  body: string;
  priority: MessagePriority;
  createdAt: string;
  deliveredAt: string | null;
  readAt: string | null;
}

export interface Worktree {
  path: string;
  branch: string;
  head: string | null;
}

export interface ReviewOption {
  label: string;
  description: string;
  pros: string[];
  cons: string[];
}

export type ReviewStatus = 'open' | 'answered' | 'dismissed';
export type AnalysisStatus = 'none' | 'running' | 'done' | 'error';

/** A decision an agent needs from the human before it can continue. */
export interface Review {
  id: string;
  projectId: string;
  /** Per-project number shown as #N. */
  seq: number;
  agentId: string | null;
  handle: string;
  branch: string | null;
  taskKey: string | null;
  title: string;
  question: string;
  details: string;
  options: ReviewOption[];
  suggestion: string;
  /** `tool`: sent with request_review. `terminal`: Crew picked up a question the agent asked in its terminal. `plan`: the Project Manager's task split, proposed with propose_plan. */
  source: 'tool' | 'terminal' | 'plan';
  status: ReviewStatus;
  answer: string | null;
  /** Detailed check by the Project Manager's AI. */
  analysis: string | null;
  analysisStatus: AnalysisStatus;
  createdAt: string;
  answeredAt: string | null;
}

export type SkillSource = 'project' | 'user' | 'synced' | 'plugin';

/** A Claude skill found on this machine or in the project repo. */
export interface SkillInfo {
  /** Name Claude Code uses (`Skill(name)`, skillOverrides), e.g. `pdf` or `engineering:debug`. */
  name: string;
  description: string;
  source: SkillSource;
  /** Plugin name for plugin skills. */
  plugin: string | null;
  path: string;
}

// ---- WebSocket protocol (UI <-> Hub) --------------------------------------

export type ClientFrame =
  | { t: 'sub'; ch: string }
  | { t: 'unsub'; ch: string }
  | { t: 'pty-in'; agentId: string; data: string }
  | { t: 'pty-resize'; agentId: string; cols: number; rows: number };

export type ServerFrame =
  | { t: 'hello'; version: string }
  | { t: 'pty-out'; agentId: string; data: string }
  | { t: 'pty-replay'; agentId: string; data: string }
  | { t: 'agent'; agent: AgentView }
  | { t: 'agent-removed'; agentId: string }
  | { t: 'message'; message: Message }
  | { t: 'tasks'; projectId: string; tasks: Task[]; syncedAt: string; error: string | null }
  | { t: 'review'; review: Review }
  | { t: 'error'; error: string };

/** Channel names used with `sub` frames. */
export const channels = {
  project: (projectId: string) => `project:${projectId}`,
  pty: (agentId: string) => `pty:${agentId}`,
};

// Uncommon ports so Crew doesn't collide with dev servers (3000, 5173, 8080…) on the same machine.
// Override with CREW_HUB_PORT / CREW_WEB_PORT.
export const HUB_DEFAULT_PORT = 34596;
export const WEB_DEFAULT_PORT = 34597;
/** Value of `app` in the Hub's /health response, so clients can tell Crew apart from whatever else holds the port. */
export const HUB_APP_ID = 'crew-hub';
