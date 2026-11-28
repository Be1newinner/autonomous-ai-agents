#!/usr/bin/env node
// Launched by Claude Code through the agent's mcp.json. stdout belongs to the
// MCP protocol, so log only to stderr.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { hubRequest } from '@crew/shared';

const token = process.env.CREW_SESSION_TOKEN;
const handle = process.env.CREW_AGENT ?? 'unknown';
if (!token) {
  console.error('[crew-mcp] CREW_SESSION_TOKEN is not set; this server must be started by the Crew Hub.');
  process.exit(1);
}

async function call(tool: string, args: unknown, timeoutMs = 15_000): Promise<string> {
  const res = await hubRequest<{ text: string }>('POST', `/internal/mcp/${tool}`, {
    body: args ?? {},
    headers: { 'x-crew-agent-token': token! },
    timeoutMs,
  });
  return res.text;
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (err: unknown) => ({ content: [{ type: 'text' as const, text: String((err as Error).message ?? err) }], isError: true });

async function run(tool: string, args: unknown, timeoutMs?: number) {
  try {
    return text(await call(tool, args, timeoutMs));
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    if (e.message === 'fetch failed') return fail(`Can't reach the Crew Hub (${e.cause?.code ?? 'connection failed'}). Is the Crew app running?`);
    return fail(err);
  }
}

// ---- What this agent may do (role, Jira, who it asks) ------------------------------

interface Manifest {
  handle: string;
  isLead: boolean;
  jira: boolean;
  ownJira: boolean;
  /** Set when this agent must ask the Project Manager instead of the human. */
  pm?: string | null;
}

let manifest: Manifest | null = null;
for (let i = 0; i < 3 && !manifest; i++) {
  try {
    manifest = await hubRequest<Manifest>('GET', '/internal/manifest', { headers: { 'x-crew-agent-token': token }, timeoutMs: 3000 });
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}

const server = new McpServer({ name: 'crew', version: '0.1.0' });
const pm = manifest?.pm ?? null;

server.registerTool(
  'list_agents',
  {
    description: `List your teammates in this Crew project: handle, role, status, current task. You are @${handle}.`,
    inputSchema: {},
  },
  async () => run('list_agents', {}),
);

server.registerTool(
  'send_message',
  {
    description: pm
      ? `Message a teammate without waiting (use \`ask\` if you need the answer). Questions for the human go to the Project Manager (@${pm}).`
      : 'Message a teammate without waiting (use `ask` if you need the answer). to="human" reaches the person running Crew.',
    inputSchema: {
      to: z.string().describe('Teammate handle without the @, or "human"'),
      body: z.string().min(1).describe('Message text. Be specific and self-contained.'),
      urgent: z.boolean().optional().describe('Interrupt the teammate mid-task. Only for blockers.'),
    },
  },
  async (args) => run('send_message', args),
);

server.registerTool(
  'ask',
  {
    description: 'Ask a teammate a question and wait for the reply (timeout_s, default 180). On timeout, carry on and check read_inbox later.',
    inputSchema: {
      to: z.string().describe('Teammate handle without the @'),
      question: z.string().min(1),
      timeout_s: z.number().int().min(10).max(600).optional(),
    },
  },
  async (args) => run('ask', args, ((args.timeout_s ?? 180) + 15) * 1000),
);

server.registerTool(
  'reply',
  {
    description: 'Reply to a message or question you received. Use the message id shown in your inbox.',
    inputSchema: {
      message_id: z.string(),
      body: z.string().min(1),
    },
  },
  async (args) => run('reply', args),
);

server.registerTool(
  'read_inbox',
  {
    description: 'Read messages sent to you. Marks them as read.',
    inputSchema: {
      include_read: z.boolean().optional().describe('Also return recent messages you have already read'),
    },
  },
  async (args) => run('read_inbox', args),
);

server.registerTool(
  'request_review',
  {
    description:
      `Ask ${pm ? `the Project Manager (@${pm})` : 'the human'} for a decision you need to continue (design choice, unclear requirement, risky change). Give 2–6 options with pros/cons and your suggestion. ` +
      'The answer arrives later as a message; meanwhile do independent work or end your turn.',
    inputSchema: {
      title: z.string().min(3).describe('Short title, e.g. "Store sessions in Redis or Postgres?"'),
      question: z.string().min(10).describe('The decision needed, in detail: what, why it matters, what is blocked'),
      details: z.string().optional().describe('Context: relevant files, findings, constraints, links'),
      options: z
        .array(
          z.object({
            label: z.string().describe('Short name of the option'),
            description: z.string().optional().describe('What this option means concretely'),
            pros: z.array(z.string()).optional(),
            cons: z.array(z.string()).optional(),
          }),
        )
        .min(2)
        .max(6),
      suggestion: z.string().min(3).describe('Which option you recommend, and why'),
    },
  },
  async (args) => run('request_review', args),
);

server.registerTool(
  'notify_human',
  {
    description: pm
      ? `Tell the Project Manager (@${pm}) something the human may need to know (missing access, you are stuck). In this project only @${pm} contacts the human.`
      : 'Notify the human: missing access, or you are stuck.',
    inputSchema: {
      body: z.string().min(1),
      urgency: z.enum(['low', 'normal', 'high']).optional(),
    },
  },
  async (args) => run('notify_human', args),
);

if (manifest?.jira) {
  const key = z.string().describe('Issue key, e.g. SHOP-12');

  server.registerTool(
    'jira_get',
    {
      description: 'Read a Jira issue: summary, status, assignee and a trimmed description. Pass full=true for links and comments too.',
      inputSchema: { key, full: z.boolean().optional() },
    },
    async (args) => run('jira_get', args, 30_000),
  );
  server.registerTool(
    'jira_comment',
    {
      description: manifest.isLead ? 'Add a comment to a Jira issue.' : 'Add a progress comment to a Jira issue assigned to you.',
      inputSchema: { key, body: z.string().min(1) },
    },
    async (args) => run('jira_comment', args, 30_000),
  );
  server.registerTool(
    'jira_transition',
    {
      description: manifest.isLead
        ? 'Move a Jira issue to another status, e.g. "In Review" or "Done".'
        : 'Move a Jira issue assigned to you to another status, e.g. "In Review". Only the Lead or the human can close issues.',
      inputSchema: {
        key,
        to: z.string().describe('Target status name, e.g. "In Review"'),
        report: z
          .object({
            summary: z.string().describe('What changed and why, in a few sentences'),
            verification: z.string().describe('How you verified it: commands run and what you checked'),
            criteria: z
              .array(z.object({ criterion: z.string(), met: z.boolean(), evidence: z.string().describe('File, test or command that shows it') }))
              .describe('One entry per acceptance criterion'),
          })
          .optional()
          .describe('Completion report. Required when moving your current task to review.'),
      },
    },
    async (args) => run('jira_transition', args, 30_000),
  );

  if (!manifest.isLead && manifest.ownJira) {
    server.registerTool(
      'jira_my_tasks',
      {
        description: 'List open Jira issues assigned to you, highest priority first.',
        inputSchema: { include_done: z.boolean().optional() },
      },
      async (args) => run('jira_my_tasks', args, 30_000),
    );
    server.registerTool(
      'jira_start',
      {
        description: 'Start a Jira issue assigned to you: Crew restarts you in its own worktree with the full ticket. End your turn after calling.',
        inputSchema: { key },
      },
      async (args) => run('jira_start', args, 30_000),
    );
    server.registerTool(
      'jira_next_task',
      {
        description: 'Start your next Jira issue (in-progress first, then priority), like jira_start. Use when you have no task. End your turn after calling.',
        inputSchema: {},
      },
      async () => run('jira_next_task', {}, 30_000),
    );
  }

  if (manifest.isLead) {
    server.registerTool(
      'jira_backlog',
      {
        description: 'List open Jira issues in the project (or run your own JQL), with who each is assigned to.',
        inputSchema: {
          unassigned_only: z.boolean().optional(),
          jql: z.string().optional().describe('Custom JQL; overrides the default query'),
        },
      },
      async (args) => run('jira_backlog', args, 30_000),
    );
    server.registerTool(
      'jira_assign',
      {
        description: 'Assign a Jira issue to a teammate (by handle, or "none" to unassign). The teammate is messaged automatically.',
        inputSchema: {
          key,
          agent: z.string().describe('Teammate handle without @, or "none"'),
          note: z.string().optional().describe('Context for the teammate: goal, who to talk to'),
          acceptance: z.array(z.string()).optional().describe('Acceptance criteria: what must be true for this to be done, one checkable item each. Required unless the issue already lists them.'),
          scope: z.array(z.string()).optional().describe('Repo paths (files or folders) this task will touch. Crew warns if another open task overlaps.'),
        },
      },
      async (args) => run('jira_assign', args, 30_000),
    );
    server.registerTool(
      'jira_create',
      {
        description: 'Create a Jira issue in the project, e.g. to split a large story into agent-sized tasks.',
        inputSchema: {
          summary: z.string().min(3),
          description: z.string().optional(),
          type: z.string().optional().describe('Issue type name, default "Task"'),
          labels: z.array(z.string()).optional(),
          acceptance_criteria: z.array(z.string()).optional().describe('What must be true for this to be done, one checkable item each (required)'),
          scope: z.array(z.string()).optional().describe('Repo paths this task will touch'),
        },
      },
      async (args) => run('jira_create', args, 30_000),
    );
  }
}

if (manifest?.isLead) server.registerTool(
  'broadcast',
  {
    description: 'Post a short update to every teammate. Use sparingly: decisions, contract changes, "main is broken".',
    inputSchema: { body: z.string().min(1) },
  },
  async (args) => run('broadcast', args),
);

if (manifest?.isLead) {
  server.registerTool(
    'propose_plan',
    {
      description:
        'Put your task split in front of the human for approval BEFORE assigning or creating tasks (required when the project has plan approval on; jira_assign and jira_create refuse until it is approved). ' +
        'Each task needs a title, who should do it, acceptance criteria and the files it touches. Approval arrives as a message.',
      inputSchema: {
        goal: z.string().describe('What the human asked for, in one or two sentences'),
        tasks: z
          .array(
            z.object({
              title: z.string(),
              summary: z.string().optional(),
              assignee: z.string().optional().describe('Developer handle without @'),
              acceptance: z.array(z.string()).optional().describe('Checkable done-criteria; write `run: <command>` for ones Crew can execute'),
              scope: z.array(z.string()).optional().describe('Repo paths the task touches'),
            }),
          )
          .describe('The proposed tasks'),
      },
    },
    async (args) => run('propose_plan', args),
  );
  server.registerTool(
    'merge_task',
    {
      description:
        "Merge a developer's finished task branch into YOUR OWN branch. A cheap model first checks the diff against the acceptance criteria and blocks the merge on a clear FAIL. " +
        'Afterwards the project checks run on the merged branch; if they fail the merge is rolled back. ' +
        'Needs your worktree clean. On conflicts nothing changes and the files are listed.',
      inputSchema: {
        agent: z.string().describe('Developer handle without @'),
        task_key: z.string().describe('The task that was finished, e.g. SHOP-12'),
        skip_review: z.boolean().optional().describe('Merge even though the pre-merge review failed (only if you disagree with it)'),
      },
    },
    async (args) => run('merge_task', args, 12 * 60_000),
  );
  server.registerTool(
    'end_round',
    {
      description:
        'Rhythm mode only: close the current round now. After this turn Crew restarts you in a fresh session with a short brief, and you assign the next round. ' +
        'With Jira, Crew ends rounds on its own once every developer\'s task is merged; call this without Jira, or when a task can\'t be finished this round.',
      inputSchema: {},
    },
    async (args) => run('end_round', args, 30_000),
  );
}

await server.connect(new StdioServerTransport());
console.error(`[crew-mcp] ready for @${handle}`);
