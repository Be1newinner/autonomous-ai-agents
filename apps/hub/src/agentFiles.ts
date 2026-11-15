import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent, Project } from '@crew/shared/types';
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
 *  - mcp.json: the crew MCP server (identity comes from env, not from this file)
 *  - settings.json: hooks that report status and deliver messages, plus deny rules
 *  - system-prompt.md: persona appended to Claude Code's default system prompt
 */
export function writeAgentFiles(
  project: Project,
  agent: Agent,
  wt: { path: string; branch: string; taskKey: string },
): AgentFiles {
  const dir = paths.agentDir(agent.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const node = process.execPath;

  const mcpConfig = join(dir, 'mcp.json');
  writeFileSync(
    mcpConfig,
    JSON.stringify({ mcpServers: { crew: { type: 'stdio', command: node, args: [MCP_SCRIPT] } } }, null, 2),
  );

  const hooks: Record<string, unknown[]> = {};
  for (const ev of HOOK_EVENTS) {
    const h = { type: 'command', command: `${quote(node)} ${quote(HOOK_SCRIPT)} ${ev}`, timeout: 10 };
    hooks[ev] = [ev === 'PostToolUse' ? { matcher: '*', hooks: [h] } : { hooks: [h] }];
  }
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
  const allow = ['mcp__crew'];
  writeFileSync(settings, JSON.stringify({ hooks, permissions: { allow, deny } }, null, 2));

  const workerTpl = readFileSync(join(REPO_ROOT, 'personas/worker.md'), 'utf8');
  const leadTpl = agent.isLead ? readFileSync(join(REPO_ROOT, 'personas/lead.md'), 'utf8') : '';
  const systemPrompt = fill(workerTpl, {
    handle: agent.handle,
    role: agent.isLead ? `lead (${agent.role})` : agent.role,
    project: project.name,
    worktree: wt.path,
    branch: wt.branch,
    baseBranch: project.baseBranch,
    task: wt.taskKey.startsWith('local-') ? 'none assigned yet; wait for the human or the Lead' : wt.taskKey,
    portBase: String(agent.portBase),
    portEnd: String(agent.portBase + 9),
    crewHome: home,
    lead: leadTpl,
    notes: agent.personaNotes ? `## Notes from the human\n${agent.personaNotes}\n` : '',
  });
  writeFileSync(join(dir, 'system-prompt.md'), systemPrompt);

  return { dir, mcpConfig, settings, systemPrompt };
}
