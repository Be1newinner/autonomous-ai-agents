// Read-only views of what the team is doing: conflicts, what needs the human, a task's timeline,
// session history, token usage and saved terminal output.
import { existsSync, readFileSync } from 'node:fs';
import type { Router } from 'express';
import type { CrewDb } from '@crew/db';
import type { Agent, Project } from '@crew/shared/types';
import { HttpError, type AgentManager } from '../agents.ts';
import { buildAttention } from '../attention.ts';
import { findConflicts } from '../conflicts.ts';
import { chatFromTranscriptFile } from '../transcript.ts';

export interface RouteHelpers {
  project: (id: string) => Project;
  agent: (id: string) => Agent;
}

export function insightRoutes(r: Router, db: CrewDb, agents: AgentManager, { project, agent }: RouteHelpers) {
  /** Conflict radar: files changed by more than one running developer. */
  r.get('/projects/:id/conflicts', async (req, res) => {
    res.json(await findConflicts(db, agents, project(req.params.id).id));
  });

  /** Everything waiting on the human, most urgent first. */
  r.get('/projects/:id/attention', (req, res) => {
    const p = project(req.params.id);
    res.json(
      buildAttention({
        reviews: db.listReviews(p.id),
        agents: agents.views(p.id),
        problemTasks: db.listProblemTasks(p.id),
        budgetPauses: db.recentBudgetPauses(p.id, new Date(Date.now() - 24 * 3600_000).toISOString()),
      }),
    );
  });

  /** What happened to one task: assigned, started, gate failures, review, merge… plus its report and bounce count. */
  r.get('/projects/:id/tasks/:key/timeline', (req, res) => {
    const p = project(req.params.id);
    const key = String(req.params.key).toUpperCase();
    res.json({ key, events: db.taskTimeline(key), state: db.getTaskState(p.id, key), meta: db.getTaskMeta(p.id, key) });
  });

  /** Session records as the History views show them: with the task's Jira summary/status and whether output was saved. */
  const historyItems = (projectId: string, sessions: ReturnType<typeof db.listSessions>) => {
    const tasks = new Map(db.listTasks(projectId).map((t) => [t.key, t]));
    const merged = db.mergedTasks();
    return sessions.map((s) => {
      const t = s.taskKey ? tasks.get(s.taskKey) : undefined;
      const ag = db.getAgent(s.agentId);
      return {
        id: s.id,
        agentId: s.agentId,
        handle: ag?.handle ?? '?',
        color: ag?.color ?? '#8b93a7',
        isLead: ag?.isLead ?? false,
        taskKey: s.taskKey,
        taskSummary: t?.summary ?? null,
        taskStatus: t?.status ?? null,
        // Done: closed in Jira, or merged by the Project Manager.
        done: Boolean(s.taskKey && (t?.statusCategory === 'done' || merged.has(`${s.agentId}\0${s.taskKey}`))),
        branch: s.branch,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        live: !s.endedAt && agents.isRunning(s.agentId),
        hasLog: Boolean(s.logPath && existsSync(s.logPath)),
        hasChat: Boolean(s.transcriptPath && existsSync(s.transcriptPath)),
      };
    });
  };

  /** An agent's work history: every session, with the task it was on, newest first. */
  r.get('/agents/:id/history', (req, res) => {
    const a = agent(req.params.id);
    res.json(historyItems(a.projectId, db.listSessions(a.id)));
  });

  /** The whole team's work history, for the History page. */
  r.get('/projects/:id/history', (req, res) => {
    const p = project(req.params.id);
    res.json(historyItems(p.id, db.listProjectSessions(p.id)));
  });

  /** Token usage per agent and per task, summed over their sessions. */
  r.get('/projects/:id/usage', (req, res) => {
    const p = project(req.params.id);
    const sessions = db.listProjectSessions(p.id, 5000);
    const sum = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, turns: 0, sessions: 0 });
    const add = (t: ReturnType<typeof sum>, s: (typeof sessions)[number]) => {
      t.inputTokens += s.inputTokens;
      t.outputTokens += s.outputTokens;
      t.cacheReadTokens += s.cacheReadTokens;
      t.cacheCreationTokens += s.cacheCreationTokens;
      t.turns += s.turns;
      t.sessions++;
    };
    const total = sum();
    const byAgent = new Map<string, ReturnType<typeof sum>>();
    const byTask = new Map<string, ReturnType<typeof sum>>();
    for (const s of sessions) {
      add(total, s);
      const h = db.getAgent(s.agentId)?.handle ?? '?';
      add(byAgent.get(h) ?? byAgent.set(h, sum()).get(h)!, s);
      if (s.taskKey) add(byTask.get(s.taskKey) ?? byTask.set(s.taskKey, sum()).get(s.taskKey)!, s);
    }
    res.json({
      total,
      byAgent: [...byAgent].map(([handle, u]) => ({ handle, ...u })),
      byTask: [...byTask].map(([taskKey, u]) => ({ taskKey, ...u })),
    });
  });

  /** The conversation of one session (what was asked, what the agent said and did), from Claude's transcript. */
  r.get('/sessions/:id/chat', (req, res) => {
    const s = db.getSession(String(req.params.id));
    if (!s) throw new HttpError(404, 'Session not found');
    if (!s.transcriptPath || !existsSync(s.transcriptPath)) return res.json({ entries: [] });
    res.json({ entries: chatFromTranscriptFile(s.transcriptPath, { from: s.startedAt, to: s.endedAt }) });
  });

  /** The saved terminal output of one past session (raw, for a terminal to replay). */
  r.get('/sessions/:id/log', (req, res) => {
    const s = db.getSession(String(req.params.id));
    if (!s) throw new HttpError(404, 'Session not found');
    if (!s.endedAt && agents.isRunning(s.agentId)) return res.json({ data: agents.scrollback(s.agentId) });
    if (!s.logPath || !existsSync(s.logPath)) throw new HttpError(404, 'No saved output for this session');
    res.json({ data: readFileSync(s.logPath, 'utf8') });
  });
}
