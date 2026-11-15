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

const server = new McpServer({ name: 'crew', version: '0.1.0' });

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
    description:
      'Send a direct message to a teammate. Does not wait for an answer. Use `ask` when you need a reply before continuing. ' +
      'Use to="human" to message the person running Crew.',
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
    description:
      'Ask a teammate a question and wait for their reply (up to timeout_s, default 180). ' +
      'Returns their answer, or a timeout notice so you can carry on and check read_inbox later.',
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
  'broadcast',
  {
    description: 'Post a short update to every teammate. Use sparingly: decisions, contract changes, "main is broken".',
    inputSchema: { body: z.string().min(1) },
  },
  async (args) => run('broadcast', args),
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
  'notify_human',
  {
    description:
      'Get the attention of the person running Crew: a decision only they can make, missing access, or you are stuck. Shows a notification in the UI.',
    inputSchema: {
      body: z.string().min(1),
      urgency: z.enum(['low', 'normal', 'high']).optional(),
    },
  },
  async (args) => run('notify_human', args),
);

await server.connect(new StdioServerTransport());
console.error(`[crew-mcp] ready for @${handle}`);
