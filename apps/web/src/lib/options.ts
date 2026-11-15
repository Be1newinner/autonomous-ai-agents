import type { ProjectConfigStatus, Project, AgentView } from '@crew/shared/types';

export const ROLES = [
  { value: 'frontend', label: 'Frontend' },
  { value: 'backend', label: 'Backend' },
  { value: 'fullstack', label: 'Full-stack' },
  { value: 'mobile', label: 'Mobile' },
  { value: 'qa', label: 'QA / testing' },
  { value: 'reviewer', label: 'Code reviewer' },
  { value: 'devops', label: 'DevOps / infra' },
  { value: 'data', label: 'Data / ML' },
  { value: 'security', label: 'Security' },
  { value: 'designer', label: 'UI / UX designer' },
  { value: 'docs', label: 'Docs writer' },
  { value: 'project-manager', label: 'Project manager (Lead)' },
  { value: 'planner', label: 'Planner' },
];

/** Model aliases Claude Code accepts. Empty = inherit. */
export const MODELS = [
  { value: 'opus', label: 'Opus (most capable)' },
  { value: 'sonnet', label: 'Sonnet (balanced)' },
  { value: 'haiku', label: 'Haiku (fast, cheap)' },
  { value: 'fable', label: 'Fable' },
];

/** How long a developer waits for the Project Manager's answer before the PM is told to give it other work (Hub: CREW_PM_ANSWER_WAIT_MS). */
export const PM_ANSWER_WAIT_MIN = 15;

export const PERMISSION_MODES = [
  { value: 'manual', label: 'Ask before edits and commands (safest)' },
  { value: 'acceptEdits', label: 'Auto-accept file edits' },
  { value: 'auto', label: 'Auto' },
  { value: 'plan', label: 'Plan only (read-only)' },
];

export type ProjectFull = Project & {
  agents: AgentView[];
  config: ProjectConfigStatus & { jiraHint: { site: string; projectKey: string } | null };
  /** False when the base branch no longer exists in the repo (agents can't start). */
  baseBranchOk?: boolean;
};

export const modelLabel = (m: string | null | undefined) => MODELS.find((x) => x.value === m)?.label.split(' (')[0] ?? m ?? null;
