// Jira endpoints of the REST API: connecting the project and agents, the task list, and assigning from the Board.
import type { Router } from 'express';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import { HttpError, type AgentManager } from '../agents.ts';
import type { JiraService } from '../jira.ts';
import type { ProjectConfigService } from '../projectConfig.ts';
import { HUMAN, type Messaging } from '../messaging.ts';
import type { Project } from '@crew/shared/types';
import type { RouteHelpers } from './insights.ts';

export function jiraRoutes(
  r: Router,
  d: { db: CrewDb; agents: AgentManager; messaging: Messaging; jira: JiraService; config: ProjectConfigService; withMeta: (p: Project) => object } & RouteHelpers,
) {
  const { db, agents, messaging, jira, config, withMeta, project, agent } = d;
  // ---- Jira --------------------------------------------------------------------

  r.put('/projects/:id/jira', async (req, res) => {
    const p = project(req.params.id);
    const b = z
      .object({ site: z.string().min(1).max(200), projectKey: z.string().min(1).max(20), email: z.string().email(), token: z.string().max(500).nullish() })
      .parse(req.body);
    const out = await jira.configureProject(p.id, b);
    config.scheduleWrite(p.id);
    for (const a of db.listAgents(p.id)) agents.publish(a.id);
    res.json({ ...withMeta(out.project), jiraProjectName: out.jiraProjectName, connectedAs: out.connectedAs });
  });

  r.delete('/projects/:id/jira', (req, res) => {
    const p = project(req.params.id);
    const updated = jira.disconnectProject(p.id)!;
    config.scheduleWrite(p.id);
    res.json(withMeta(updated));
  });

  r.get('/projects/:id/tasks', (req, res) => {
    const p = project(req.params.id);
    res.json({ tasks: db.listTasks(p.id), ...jira.syncState(p.id) });
  });

  r.post('/projects/:id/tasks/sync', async (req, res) => {
    const p = project(req.params.id);
    await jira.sync(p.id);
    res.json({ tasks: db.listTasks(p.id), ...jira.syncState(p.id) });
  });

  /** The human assigns an issue to an agent (or unassigns it) from the Board. */
  r.post('/projects/:id/tasks/:key/assign', async (req, res) => {
    const p = project(req.params.id);
    const b = z.object({ agentId: z.string().nullable() }).parse(req.body);
    const key = String(req.params.key);
    const client = jira.adminClient(p);
    if (b.agentId === null) {
      await client.assign(key, null);
      db.patchTask(p.id, key, { assigneeAccountId: null, assigneeName: null });
    } else {
      const target = agent(b.agentId);
      if (!target.jira) throw new HttpError(400, `@${target.handle} has no Jira account connected.`);
      const issue = await client.getIssue(key);
      await client.assign(key, target.jira.accountId);
      db.patchTask(p.id, key, { assigneeAccountId: target.jira.accountId, assigneeName: target.jira.displayName });
      messaging.send({
        projectId: p.id,
        from: HUMAN,
        to: target.handle,
        body: `I've assigned you ${key}: "${issue.summary}". When you're free, call jira_start("${key}") to begin.`,
      });
    }
    db.audit(HUMAN, 'jira.assign', key, { agentId: b.agentId });
    jira.publishTasks(p.id);
    void jira.sync(p.id).catch(() => undefined);
    res.json({ ok: true });
  });

  r.put('/agents/:id/jira', async (req, res) => {
    const a = agent(req.params.id);
    const b = z.object({ email: z.string().email(), token: z.string().min(1).max(500) }).parse(req.body);
    const updated = await jira.connectAgent(a.id, b);
    res.json({ ...agents.view(updated), restartRequired: agents.isRunning(a.id) });
  });

  r.delete('/agents/:id/jira', (req, res) => {
    const a = agent(req.params.id);
    const updated = jira.disconnectAgent(a.id)!;
    res.json({ ...agents.view(updated), restartRequired: agents.isRunning(a.id) });
  });
}
