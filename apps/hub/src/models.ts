// Which Claude model an agent runs on. Explicit choices always win (the agent's own setting,
// then the project default). Only when nothing is chosen do we fall back to a cheap default:
// the Project Manager mostly routes and checks work, and subagents mostly search and read,
// so neither needs the most expensive model. Opus stays available: pick it for an agent.
import type { Agent, Project } from '@crew/shared/types';

export const DEFAULT_MODEL = 'sonnet';
export const DEFAULT_SUBAGENT_MODEL = 'haiku';

type Settings = Pick<Project['settings'], 'defaultModel' | 'defaultSubagentModel'>;

/** The `--model` value for the agent's main session. */
export function mainModel(agent: Pick<Agent, 'model'>, settings: Settings): string {
  return agent.model ?? settings.defaultModel ?? DEFAULT_MODEL;
}

/** CLAUDE_CODE_SUBAGENT_MODEL for the agent. */
export function subagentModel(agent: Pick<Agent, 'subagentModel'>, settings: Settings): string {
  return agent.subagentModel ?? settings.defaultSubagentModel ?? DEFAULT_SUBAGENT_MODEL;
}
