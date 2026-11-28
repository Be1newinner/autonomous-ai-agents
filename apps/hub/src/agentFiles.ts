import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildBrief } from './brief.ts';
import { join } from 'node:path';
import type { Agent, Project, SkillInfo } from '@crew/shared/types';
import { crewHome, paths } from '@crew/shared';
import { REPO_ROOT } from './config.ts';

const HOOK_SCRIPT = join(REPO_ROOT, 'packages/hooks/src/hook.ts');
const MCP_SCRIPT = join(REPO_ROOT, 'packages/mcp-server/src/index.ts');
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'] as const;

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
}

export interface AgentFiles {
  dir: string;
  mcpConfig: string;
  settings: string;
  systemPrompt: string;
}

/**
 * Writes the files a `claude` process needs to join the crew:
 *  - mcp.json: the crew MCP server. Its identity (CREW_* incl. the session token) is written into
 *    the server's `env` block so sessions that do not inherit the launcher's environment (daemon
 *    forks, /mcp reconnects) still connect. Rewritten on every launch; the file is 0600.
 *  - settings.json: hooks that report status and deliver messages, plus deny rules
 *  - system-prompt.md: persona appended to Claude Code's default system prompt
 */
export function writeAgentFiles(
  project: Project,
  agent: Agent,
  wt: { path: string; branch: string; taskKey: string; startedFrom: string },
  allSkills: SkillInfo[],
  mcpEnv: Record<string, string> = {},
): AgentFiles {
  const dir = paths.agentDir(agent.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const node = process.execPath;

  const mcpConfig = join(dir, 'mcp.json');
  writeFileSync(
    mcpConfig,
    JSON.stringify({ mcpServers: { crew: { type: 'stdio', command: node, args: [MCP_SCRIPT], env: mcpEnv } } }, null, 2),
    { mode: 0o600 },
  );
  chmodSync(mcpConfig, 0o600); // writeFileSync's mode only applies when the file is created

  const hooks: Record<string, unknown[]> = {};
  for (const ev of HOOK_EVENTS) {
    const h = { type: 'command', command: `${quote(node)} ${quote(HOOK_SCRIPT)} ${ev}`, timeout: 10 };
    hooks[ev] = [ev === 'PostToolUse' ? { matcher: '*', hooks: [h] } : { hooks: [h] }];
  }
  // Claude's built-in question prompt: Crew mirrors it into Reviews so the human sees it.
  hooks.PreToolUse = [{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: `${quote(node)} ${quote(HOOK_SCRIPT)} PreToolUse`, timeout: 10 }] }];
  const home = crewHome();
  // Advisory only: Bash can still read these. Real isolation needs a sandbox (see README §9).
  const deny = [
    `Read(/${paths.token()})`,
    `Read(/${paths.db()})`,
    `Read(/${home}/agents/**)`,
    `Edit(/${home}/agents/**)`,
    `Edit(/${paths.token()})`,
  ];
  const settings = join(dir, 'settings.json');
  // The crew tools are scoped by the Hub to this agent, so they don't need a prompt each time.
  // The agent's chosen skills are pre-approved too.
  const known = new Set(allSkills.map((s) => s.name));
  const selected = agent.skills.filter((s) => known.has(s) || !s.includes(':'));
  const allow = ['mcp__crew', ...selected.map((s) => `Skill(${s})`)];
  // Changing a skill changes how every future session behaves, so always ask the human first,
  // even in auto-accept modes. (Bash can still bypass this; see README §9.)
  const ask = ['Edit', 'Write'].flatMap((tool) => [
    `${tool}(./.claude/skills/**)`,
    `${tool}(~/.claude/skills/**)`,
    `${tool}(~/.claude/plugins/**)`,
  ]);
  // "Only selected skills": hide every other skill from this agent.
  const skillOverrides = agent.onlySelectedSkills
    ? Object.fromEntries(allSkills.filter((s) => !selected.includes(s.name)).map((s) => [s.name, 'off']))
    : undefined;
  writeFileSync(
    settings,
    JSON.stringify({ hooks, permissions: { allow, ask, deny }, ...modeOptIn(agent.permissionMode), ...(skillOverrides ? { skillOverrides } : {}) }, null, 2),
  );

  const workerTpl = readFileSync(join(REPO_ROOT, 'personas/worker.md'), 'utf8');
  const leadTpl = agent.isLead ? readFileSync(join(REPO_ROOT, 'personas/lead.md'), 'utf8') : '';
  const systemPrompt = fill(workerTpl, {
    handle: agent.handle,
    role: agent.isLead ? 'Project Manager' : agent.role,
    project: project.name,
    worktree: wt.path,
    branch: wt.branch,
    baseBranch: wt.startedFrom,
    task: wt.taskKey.startsWith('local-') ? 'none assigned yet; wait for the human or the Lead' : wt.taskKey,
    portBase: String(agent.portBase),
    portEnd: String(agent.portBase + 9),
    crewHome: home,
    lead: leadTpl + (agent.isLead && project.settings.questionsViaPm ? PM_ANSWERS : ''),
    questions: questionsSection(project, agent),
    skills: skillsSection(agent, allSkills),
    jira: jiraSection(project, agent),
    brief: (() => {
      const b = buildBrief(project.repoPath, project.name);
      return b ? `## Project brief\nStart here instead of exploring from scratch; read the code only where the task needs it.\n${b}\n` : '';
    })(),
    root: project.settings.rootBranch
      ? `## Root branch\nThis project has a root branch, \`${project.settings.rootBranch}\`. Every agent's worktree, yours included, was created from it. Branch only from it, and don't base work on any other branch.\n`
      : '',
    notes: agent.personaNotes ? `## Notes from the human\n${agent.personaNotes}\n` : '',
    rhythm: project.settings.rhythm ? (agent.isLead ? RHYTHM_LEAD : RHYTHM_DEV) : '',
  });
  writeFileSync(join(dir, 'system-prompt.md'), systemPrompt);

  return { dir, mcpConfig, settings, systemPrompt };
}

/**
 * The human already chose this mode for the agent in Crew, so Claude Code's own one-time opt-in
 * dialog for it is pre-accepted. Otherwise every agent with its own config folder (and every fresh
 * one) stops at the dialog on launch.
 */
export function modeOptIn(mode: Agent['permissionMode']): Record<string, boolean> {
  if (mode === 'auto') return { skipAutoPermissionPrompt: true };
  if (mode === 'bypassPermissions') return { skipDangerousModePermissionPrompt: true };
  return {};
}

const RHYTHM_DEV = `## Rhythm mode
The team works in rounds: one task per developer per round. When you've handed yours over, don't pick up anything else: end your turn and wait. If the Project Manager sends it back, fix it on the same branch. Your next task arrives when every developer has finished and the next round starts.
`;

const RHYTHM_LEAD = `## Rhythm mode
The developers work in rounds. At the start of a round, give every free developer one task (sized so they finish at roughly the same time). Developers who finish early wait; you don't: review and merge each task as it arrives, and send back what isn't done. When every developer's task is merged, Crew restarts you in a fresh session with a short brief to save tokens, and you assign the next round. So keep the plan where the next session can read it (Jira issues, or a short status message to the human), not only in this conversation. If a task can't be finished this round, call \`end_round\` to close the round anyway; without Jira, always end rounds with \`end_round\` once everything is merged.
`;

const PM_ANSWERS = `
- **You answer the developers' questions; they don't ask the human.** Their questions and decisions (\`request_review\`, \`notify_human\`, questions at their prompt) come to you as \`ask\` messages. Answer quickly with \`reply\`: decide yourself from the task, the code and what the human told you. Only when it truly needs the human (product direction, credentials, risky or irreversible changes) raise it with your own \`request_review\`, then \`reply\` to the developer with the decision.
- **Never leave a developer waiting.** If you can't answer right away, give them another task that doesn't depend on the answer and doesn't overlap a teammate's files. Crew reminds you when a developer has waited too long.
`;

function questionsSection(project: Project, agent: Agent): string {
  if (agent.isLead) {
    return "- When you need the human's **decision**, use `request_review`: the question in detail, concrete options with pros and cons, and your suggestion. Use `notify_human` for everything else that needs the human.\n";
  }
  if (project.settings.questionsViaPm) {
    return [
      "- **You don't contact the human. Every question goes to the Project Manager.** For a quick answer, `ask` the Project Manager. For a decision (a design choice, an unclear requirement, a risky change), use `request_review` with the question in detail, concrete options with pros and cons, and your suggestion: it goes to the Project Manager, who decides or asks the human. `notify_human` and messages to \"human\" also go to the Project Manager. Don't use Claude's own question prompt, and don't end your turn with a question for the human.",
      '- While you wait, continue with work that does not depend on the answer, or end your turn. If the Project Manager gives you another task first, commit your work in progress, start it, and return to the blocked task when the answer arrives.',
      '',
    ].join('\n');
  }
  return [
    "- When you need the human's **decision** to continue (a design choice, an unclear requirement, a risky change), use `request_review`: describe the question in detail, give concrete options with pros and cons, and your suggestion. Then don't wait idle: `ask` the Project Manager whether there is another task you can do without that decision, and if they name one, start it. When the decision arrives, return to the blocked task. If there is nothing else, end your turn; the decision arrives as a message.",
    "- Use `notify_human` for everything else that needs the human: missing access, or you've been stuck for a while.",
    '',
  ].join('\n');
}

function skillsSection(agent: Agent, all: SkillInfo[]): string {
  const rules = [
    '## Skills',
    "- Don't create, edit or delete Claude skills (`.claude/skills`, `~/.claude/skills`, plugins) on your own. If a skill should change, explain the change to the human with `notify_human` and wait for their go-ahead; Crew will also ask them to approve the edit.",
  ];
  if (!agent.skills.length) return rules.join('\n') + '\n';
  const byName = new Map(all.map((s) => [s.name, s]));
  rules.splice(
    1,
    0,
    `Your assigned skills${agent.onlySelectedSkills ? ' (the only ones enabled for you)' : ''}. Use them whenever they fit the task:`,
    ...agent.skills.map((n) => {
      const d = byName.get(n)?.description;
      return `- \`${n}\`${d ? `: ${d.slice(0, 160)}` : byName.has(n) ? '' : ' (not found on this machine)'}`;
    }),
  );
  return rules.join('\n') + '\n';
}

function jiraSection(project: Project, agent: Agent): string {
  if (!project.jira) return '';
  const key = project.jira.projectKey;
  if (agent.isLead) {
    return `## Jira (project ${key}, you act as ${agent.jira?.displayName ?? project.jira.adminName})
Tools: \`jira_backlog\`, \`jira_assign\`, \`jira_create\`, \`jira_get\`, \`jira_comment\`, \`jira_transition\`.
- Check \`jira_backlog\` for open work, then assign each issue to the teammate whose role and skills fit best with \`jira_assign\` (only teammates with a Jira account can be assigned; \`list_agents\` shows who has one). Keep one active task per teammate unless the human says otherwise.
- Every task needs \`acceptance\` (what must be true for it to count as done, each item checkable) on \`jira_assign\`, or \`acceptance_criteria\` on \`jira_create\`. Add a short \`note\` (goal, who to coordinate with).
- Give each task a \`scope\`: the files or folders it will touch. Crew warns you when two open tasks overlap; sequence or re-scope them instead of letting two developers edit the same files.
- If an issue is too big for one agent, split it with \`jira_create\` and assign the parts.
- Review work that reaches "In Review"; only you or the human move issues to Done.
`;
  }
  if (!agent.jira) {
    return `## Jira (project ${key})
You don't have a Jira account connected, so you can't take Jira issues. Ask the human to connect one in your agent settings.
`;
  }
  const auto = project.settings.autoPickTasks && !project.settings.rhythm;
  return `## Jira (project ${key}, you are ${agent.jira.displayName})
You work only on Jira issues assigned to your account. Tools: \`jira_next_task\`, \`jira_my_tasks\`, \`jira_start\`, \`jira_get\`, \`jira_comment\`, \`jira_transition\`.
- One issue at a time. Each issue gets its own worktree and branch; Crew restarts you there with the full ticket when you start it.
- ${auto ? 'Crew picks your next assigned issue automatically when you start and after you finish one. If you have no current task (for example after an assignment message), call `jira_next_task`.' : 'When you have no current task, call `jira_next_task` (or `jira_my_tasks` then `jira_start`).'} End your turn right after starting an issue.
- Keep the issue's status accurate: it's moved to In Progress when you start; post short progress notes with \`jira_comment\`.
- The acceptance criteria are your definition of done: check each one before you hand over, and stay inside the task's scope.
- When the work is committed on your branch, move the issue to "In Review" with \`jira_transition\`${project.settings.requireReport ? ' and a `report`: { summary, verification, criteria: [{ criterion, met, evidence }] } with one entry per acceptance criterion (evidence = the file, test or command that shows it). Be honest: the reviewer checks every claim against the diff' : ''}. Crew first checks that everything is committed${project.settings.verifyCommands.length ? ` and runs ${project.settings.verifyCommands.map((c) => '\`' + c + '\`').join(', ')}` : ''}${project.settings.scopeMode !== 'off' ? ', that you stayed inside the task scope' : ''}${project.settings.testsMode !== 'off' ? ' and that changed code comes with a changed test' : ''}; if that fails the issue stays where it is and you get the output, so fix it and try again. If the same task fails ${project.settings.maxAttempts || 'several'} times it is escalated to the human, so stop retrying blindly and use \`request_review\` when you're stuck. Acceptance criteria written as "run: <command>" are executed by Crew. Crew tells the Project Manager${auto ? ' and gives you your next issue' : ''}. Only the Project Manager or the human closes issues.
`;
}
