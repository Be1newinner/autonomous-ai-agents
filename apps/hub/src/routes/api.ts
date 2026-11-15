// REST API for the Crew UI (Electron + Next.js) and the `crew` CLI.
import { basename } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { CrewDb } from '@crew/db';
import { GitError, changedPaths, inspectRepo, safeName, worktreeDiff } from '@crew/git-worktrees';
import { HttpError, type AgentManager } from '../agents.ts';
import { HUMAN, type Messaging } from '../messaging.ts';
import { VERSION } from '../config.ts';

const RESERVED = new Set(['human', 'crew', 'all', 'everyone', 'lead', 'me']);

const handleSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,23}$/, 'Use 2–24 lowercase letters, digits or dashes, starting with a letter')
  .refine((h) => !RESERVED.has(h), 'That name is reserved');

const permissionMode = z.enum(['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions']);

const newAgentSchema = z.object({
  handle: handleSchema,
  role: z.string().min(1).max(40),
  isLead: z.boolean().optional(),
  model: z.string().max(80).nullish(),
  permissionMode: permissionMode.optional(),
  personaNotes: z.string().max(8000).optional(),
});

const patchAgentSchema = z.object({
  role: z.string().min(1).max(40).optional(),
  model: z.string().max(80).nullish(),
  permissionMode: permissionMode.optional(),
  personaNotes: z.string().max(8000).optional(),
  taskKey: z.string().max(80).nullish(),
});

export function apiRouter(db: CrewDb, agents: AgentManager, messaging: Messaging): Router {
  const r = Router();

  const project = (id: string) => {
    const p = db.getProject(id);
    if (!p) throw new HttpError(404, 'Project not found');
    return p;
  };
  const agent = (id: string) => {
    const a = db.getAgent(id);
    if (!a) throw new HttpError(404, 'Agent not found');
    return a;
  };

  r.get('/health', (_req, res) => res.json({ ok: true, version: VERSION }));

  // ---- projects --------------------------------------------------------------

  r.get('/projects', (_req, res) => {
    res.json(db.listProjects().map((p) => ({ ...p, agents: agents.views(p.id) })));
  });

  r.post('/projects', async (req, res) => {
    const b = z
      .object({ repoPath: z.string().min(1), name: z.string().max(80).optional(), baseBranch: z.string().max(200).optional() })
      .parse(req.body);
    const info = await inspectRepo(b.repoPath);
    if (db.listProjects().some((p) => p.repoPath === info.root)) throw new HttpError(409, 'That repository is already a project.');
    const p = db.createProject({
      name: b.name?.trim() || basename(info.root),
      repoPath: info.root,
      baseBranch: b.baseBranch?.trim() || info.currentBranch || 'main',
    });
    db.audit(HUMAN, 'project.create', p.id, { repoPath: p.repoPath });
    res.status(201).json({ ...p, agents: [], warning: info.hasCommits ? null : 'This repository has no commits yet. Agents need at least one commit to create worktrees.' });
  });

  r.get('/projects/:id', (req, res) => {
    const p = project(req.params.id);
    res.json({ ...p, agents: agents.views(p.id) });
  });

  r.delete('/projects/:id', async (req, res) => {
    const p = project(req.params.id);
    await agents.stopAll(p.id);
    db.deleteProject(p.id);
    db.audit(HUMAN, 'project.delete', p.id);
    res.status(204).end();
  });

  /** Kill switch: stop every agent in the project. */
  r.post('/projects/:id/stop-all', async (req, res) => {
    const p = project(req.params.id);
    const stopped = await agents.stopAll(p.id);
    db.audit(HUMAN, 'project.stop-all', p.id, { stopped });
    res.json({ stopped });
  });

  /** Conflict radar: files changed by more than one running agent. */
  r.get('/projects/:id/conflicts', async (req, res) => {
    const p = project(req.params.id);
    const byFile = new Map<string, string[]>();
    for (const v of agents.views(p.id)) {
      if (!v.worktreePath) continue;
      const files = await changedPaths(v.worktreePath, p.baseBranch).catch(() => []);
      for (const f of files) byFile.set(f, [...(byFile.get(f) ?? []), v.handle]);
    }
    res.json([...byFile].filter(([, hs]) => hs.length > 1).map(([file, handles]) => ({ file, handles })));
  });

  // ---- agents ----------------------------------------------------------------

  r.post('/projects/:id/agents', (req, res) => {
    const p = project(req.params.id);
    const b = newAgentSchema.parse(req.body);
    if (db.getAgentByHandle(p.id, b.handle)) throw new HttpError(409, `@${b.handle} already exists in this project.`);
    if (b.isLead && db.listAgents(p.id).some((a) => a.isLead)) throw new HttpError(409, 'This project already has a Lead.');
    const a = db.createAgent({ projectId: p.id, ...b });
    db.audit(HUMAN, 'agent.create', a.id, { handle: a.handle });
    agents.publish(a.id);
    res.status(201).json(agents.view(a));
  });

  r.patch('/agents/:id', (req, res) => {
    const a = agent(req.params.id);
    const b = patchAgentSchema.parse(req.body);
    if (b.taskKey) b.taskKey = safeName(b.taskKey);
    const updated = db.updateAgent(a.id, b)!;
    db.audit(HUMAN, 'agent.update', a.id, b);
    agents.publish(a.id);
    res.json({ ...agents.view(updated), restartRequired: agents.isRunning(a.id) });
  });

  r.delete('/agents/:id', async (req, res) => {
    const a = agent(req.params.id);
    await agents.stop(a.id);
    db.deleteAgent(a.id);
    agents.publishRemoved(a.projectId, a.id);
    db.audit(HUMAN, 'agent.delete', a.id, { handle: a.handle });
    res.status(204).end();
  });

  r.post('/agents/:id/start', async (req, res) => {
    const b = z
      .object({ fresh: z.boolean().optional(), cols: z.number().int().optional(), rows: z.number().int().optional() })
      .parse(req.body ?? {});
    res.json(await agents.start(agent(req.params.id).id, b));
  });

  r.post('/agents/:id/stop', async (req, res) => {
    const a = agent(req.params.id);
    await agents.stop(a.id);
    db.audit(HUMAN, 'agent.stop', a.id);
    res.json(agents.view(a));
  });

  r.post('/agents/:id/restart', async (req, res) => {
    const a = agent(req.params.id);
    await agents.stop(a.id);
    res.json(await agents.start(a.id, { fresh: Boolean(req.body?.fresh) }));
  });

  r.get('/agents/:id/diff', async (req, res) => {
    const a = agent(req.params.id);
    const v = agents.view(a);
    if (!v.worktreePath) return res.json({ stat: '', patch: '' });
    res.json(await worktreeDiff(v.worktreePath, project(a.projectId).baseBranch));
  });

  // ---- messages --------------------------------------------------------------

  r.get('/projects/:id/messages', (req, res) => {
    res.json(db.projectMessages(project(req.params.id).id));
  });

  /** The human sends a message to an agent (or everyone). */
  r.post('/projects/:id/messages', (req, res) => {
    const p = project(req.params.id);
    const b = z.object({ to: z.string().min(1), body: z.string().min(1).max(20000), urgent: z.boolean().optional() }).parse(req.body);
    res.status(201).json(messaging.send({ projectId: p.id, from: HUMAN, to: b.to, body: b.body, urgent: b.urgent }));
  });

  r.post('/projects/:id/messages/read', (req, res) => {
    const p = project(req.params.id);
    const ids = db.projectMessages(p.id).filter((m) => m.to === HUMAN && !m.readAt).map((m) => m.id);
    db.markRead(HUMAN, ids);
    res.json({ read: ids.length });
  });

  r.get('/audit', (_req, res) => res.json(db.recentAudit(200)));

  // ---- errors ------------------------------------------------------------------

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) return res.status(400).json({ error: z.prettifyError(err) });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof GitError) return res.status(400).json({ error: err.message });
    console.error('[api]', err);
    res.status(500).json({ error: (err as Error).message ?? 'Internal error' });
  });

  return r;
}
