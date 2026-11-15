// Endpoints called by agent processes: the crew MCP server and Claude Code hooks.
// Authenticated with the per-session token the Hub gave the agent at launch.
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import type { Agent } from '@crew/shared/types';
import { HttpError, type AgentManager } from '../agents.ts';
import { formatForAgent, isInterrupting, HUMAN, type Messaging } from '../messaging.ts';
import { JiraError } from '@crew/jira';
import type { ReviewService } from '../reviews.ts';
import { questionFromTranscriptFile } from '../terminalQuestion.ts';
import type { PmQuestions } from '../pmQuestions.ts';

type ToolFn = (a: Agent, body: unknown) => Promise<string> | string;

export function internalRouter(db: CrewDb, agents: AgentManager, messaging: Messaging, extraTools: Record<string, ToolFn> = {}, reviews?: ReviewService, pmQuestions?: PmQuestions): Router {
  const r = Router();

  r.use((req: Request, res: Response, next: NextFunction) => {
    const agent = agents.agentForToken(String(req.headers['x-crew-agent-token'] ?? ''));
    if (!agent) return res.status(401).json({ error: 'Unknown agent session. Was this agent restarted?' });
    res.locals.agent = agent;
    next();
  });

  /** Which tools the crew MCP server should offer this agent. */
  r.get('/manifest', (_req, res) => {
    const a = res.locals.agent as Agent;
    const p = db.getProject(a.projectId)!;
    const pm = pmQuestions?.pmFor(a);
    res.json({ handle: a.handle, isLead: a.isLead, jira: Boolean(p.jira), ownJira: Boolean(a.jira), pm: pm?.handle ?? null });
  });

  // ---- MCP tools -------------------------------------------------------------

  const tools: Record<string, ToolFn> = {
    ...extraTools,
    list_agents: (a) => {
      const jiraOn = Boolean(db.getProject(a.projectId)?.jira);
      const lines = agents.views(a.projectId).map((v) => {
        const me = v.id === a.id ? ', you' : '';
        const lead = v.isLead ? 'lead, ' : '';
        const task = v.taskKey ?? 'no task';
        const skills = v.skills.length ? `; skills: ${v.skills.join(', ')}` : '';
        const jira = jiraOn ? (v.jira || v.isLead ? '; has Jira' : '; no Jira account') : '';
        return `@${v.handle} (${lead}${v.role}${me}): ${v.status}${v.statusDetail ? ` (${v.statusDetail})` : ''}, task ${task}${jira}${skills}`;
      });
      return `${lines.join('\n')}\n@human: the person running Crew`;
    },

    send_message: (a, body) => {
      const b = z.object({ to: z.string(), body: z.string().min(1), urgent: z.boolean().optional() }).parse(body);
      const pm = b.to.replace(/^@/, '') === HUMAN ? pmQuestions?.pmFor(a) : null;
      if (pm) return pmQuestions!.relay(a, pm, b.body);
      const m = messaging.send({ projectId: a.projectId, from: a.handle, to: b.to, body: b.body, urgent: b.urgent });
      return `Sent to ${m.to === HUMAN ? 'the human' : '@' + m.to} (id ${m.id}).`;
    },

    ask: async (a, body) => {
      const b = z
        .object({ to: z.string(), question: z.string().min(1), timeout_s: z.number().int().min(10).max(600).optional() })
        .parse(body);
      const reply = await messaging.ask(a.projectId, a.handle, b.to, b.question, (b.timeout_s ?? 180) * 1000);
      if (!reply) return `No reply from @${b.to} yet. Carry on with something else; their answer will show up in your inbox.`;
      db.markRead(a.handle, [reply.id]);
      return `@${reply.from} replied:\n${reply.body}`;
    },

    reply: (a, body) => {
      const b = z.object({ message_id: z.string(), body: z.string().min(1) }).parse(body);
      const m = messaging.reply(a.projectId, a.handle, b.message_id, b.body);
      return `Replied to @${m.to}.`;
    },

    broadcast: (a, body) => {
      const b = z.object({ body: z.string().min(1) }).parse(body);
      messaging.send({ projectId: a.projectId, from: a.handle, to: '*', body: b.body });
      return 'Broadcast sent to the team.';
    },

    read_inbox: (a, body) => {
      const b = z.object({ include_read: z.boolean().optional() }).parse(body ?? {});
      if (b.include_read) {
        const all = db.inbox(a.projectId, a.handle, { limit: 30 });
        messaging.takeUnread(a);
        return all.length ? formatForAgent(all).replace(/^\[crew\] \d+ new messages?/, '[crew] Recent messages') : 'No messages.';
      }
      const msgs = messaging.takeUnread(a);
      return msgs.length ? formatForAgent(msgs) : 'No new messages.';
    },

    notify_human: (a, body) => {
      const b = z.object({ body: z.string().min(1), urgency: z.enum(['low', 'normal', 'high']).optional() }).parse(body);
      const pm = pmQuestions?.pmFor(a);
      if (pm) return pmQuestions!.relay(a, pm, b.body);
      messaging.notifyHuman(a.projectId, b.body, a.handle, b.urgency === 'high');
      return 'The human has been notified in the Crew app.';
    },
  };

  r.post('/mcp/:tool', async (req, res) => {
    const fn = tools[String(req.params.tool)];
    if (!fn) return res.status(404).json({ error: `Unknown tool ${req.params.tool}` });
    const a = res.locals.agent as Agent;
    // A tool call means the agent is mid-turn, whatever the last hook said.
    if (agents.status(a.id) === 'idle') agents.setStatus(a.id, 'working');
    try {
      res.json({ text: await fn(a, req.body) });
    } catch (err) {
      if (err instanceof z.ZodError) return res.status(400).json({ error: z.prettifyError(err) });
      if (err instanceof JiraError) return res.status(err.status >= 400 ? err.status : 502).json({ error: err.message });
      throw err;
    }
  });

  // ---- Claude Code hooks ------------------------------------------------------
  // Each returns { output } where output is the JSON the hook prints for Claude Code.

  r.post('/hooks/:event', (req, res) => {
    const a = res.locals.agent as Agent;
    const p = (req.body ?? {}) as Record<string, unknown>;
    const event = String(req.params.event);
    let output: unknown = null;

    switch (event) {
      case 'SessionStart': {
        if (typeof p.transcript_path === 'string') agents.recordTranscript(a.id, p.transcript_path);
        agents.markReady(a.id);
        agents.setStatus(a.id, 'idle');
        const unread = messaging.takeUnread(a);
        if (unread.length) {
          output = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: formatForAgent(unread) } };
        }
        break;
      }
      case 'PreToolUse': {
        // Developers ask the Project Manager, not the human: refuse Claude's question prompt and say who to ask.
        const pm = p.tool_name === 'AskUserQuestion' ? pmQuestions?.pmFor(a) : null;
        if (pm) {
          output = {
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: pmQuestions!.terminalPromptRefusal(pm) },
          };
          break;
        }
        // Claude's own question prompt (AskUserQuestion): mirror each question into Reviews.
        if (p.tool_name === 'AskUserQuestion' && reviews) {
          const qs = ((p.tool_input as { questions?: { question?: string; header?: string; options?: { label?: string; description?: string }[] }[] })?.questions ?? []);
          for (const q of qs) {
            if (!q.question) continue;
            reviews.createFromTerminal(a, {
              title: (q.header ? `${q.header}: ` : '') + q.question.slice(0, 100),
              question: q.question,
              options: (q.options ?? []).filter((o) => o.label).map((o) => ({ label: String(o.label), description: o.description })),
            });
          }
          if (qs.length) agents.setStatus(a.id, 'waiting-on-human', 'asking you a question in its terminal');
        }
        break;
      }
      case 'UserPromptSubmit': {
        // The human typed the answer into the terminal themselves.
        if (reviews && agents.humanTypedRecently(a.id)) reviews.closeTerminalReviews(a.id);
        agents.markPrompted(a.id);
        agents.setStatus(a.id, 'working');
        const unread = messaging.takeUnread(a);
        if (unread.length) {
          output = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: formatForAgent(unread) } };
        }
        break;
      }
      case 'PostToolUse': {
        if (p.tool_name === 'AskUserQuestion' && reviews) reviews.closeTerminalReviews(a.id);
        if (agents.status(a.id) !== 'waiting-on-agent') agents.setStatus(a.id, 'working');
        // The agent may have created or switched branches.
        if (p.tool_name === 'Bash') void agents.refreshBranch(a.id);
        const urgent = messaging.takeUnread(a, isInterrupting);
        if (urgent.length) {
          output = { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: formatForAgent(urgent) } };
        }
        break;
      }
      case 'Notification': {
        const msg = String(p.message ?? '');
        if (/permission|approve|allow/i.test(msg)) agents.setStatus(a.id, 'waiting-on-human', msg.slice(0, 140));
        else {
          agents.setStatus(a.id, 'idle', null);
          // Idle at its prompt: if its last message asks the human something, put it in Reviews.
          const path = typeof p.transcript_path === 'string' ? p.transcript_path : null;
          const q = path ? questionFromTranscriptFile(path) : null;
          const pm = q ? pmQuestions?.pmFor(a) : null;
          // A developer's question goes to the Project Manager instead of Reviews.
          if (q && pm) pmQuestions!.forwardTerminalQuestion(a, pm, q);
          else if (q && reviews?.createFromTerminal(a, q)) agents.setStatus(a.id, 'waiting-on-human', 'asked you a question');
        }
        break;
      }
      case 'Stop': {
        void agents.refreshBranch(a.id);
        agents.recordUsage(a.id, typeof p.transcript_path === 'string' ? p.transcript_path : undefined);
        // A task switch is waiting: let the turn end; messages are delivered in the new session.
        if (agents.hasPendingSwitch(a.id)) {
          agents.setStatus(a.id, 'idle');
          break;
        }
        // Before going idle, hand over anything that arrived during the turn.
        const unread = messaging.takeUnread(a);
        if (unread.length) {
          agents.setStatus(a.id, 'working', 'handling new messages');
          output = { decision: 'block', reason: formatForAgent(unread) };
        } else {
          agents.setStatus(a.id, 'idle');
        }
        break;
      }
      case 'SessionEnd':
        agents.setStatus(a.id, 'stopped');
        break;
      default:
        break;
    }
    db.audit(a.handle, `hook.${event}`, a.id, event === 'PostToolUse' ? { tool: p.tool_name } : undefined);
    res.json({ output });
  });

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    console.error('[internal]', err);
    res.status(500).json({ error: (err as Error).message ?? 'Internal error' });
  });

  return r;
}
