import { createServer, type Server } from 'node:http';
import express from 'express';
import { CrewDb } from '@crew/db';
import { AgentManager } from './agents.ts';
import { Bus } from './bus.ts';
import type { HubConfig } from './config.ts';
import { Messaging } from './messaging.ts';
import { apiRouter } from './routes/api.ts';
import { internalRouter } from './routes/internal.ts';
import { cors, hostGuard, rejectBrowsers, requireUserToken } from './security.ts';
import { attachWebSocket } from './ws.ts';
import { discoverSkills } from '@crew/skills';
import type { Project, SkillInfo } from '@crew/shared/types';
import { HUB_APP_ID } from '@crew/shared/types';
import { JiraService } from './jira.ts';
import { jiraOps } from './jiraTools.ts';
import { ProjectConfigService } from './projectConfig.ts';
import { openSecretStore, type SecretStore } from './secrets.ts';
import { ReviewService } from './reviews.ts';
import { z } from 'zod';

export interface Hub {
  app: express.Express;
  server: Server;
  db: CrewDb;
  agents: AgentManager;
  messaging: Messaging;
  bus: Bus;
  jira: JiraService;
  config: ProjectConfigService;
  reviews: ReviewService;
  close(): Promise<void>;
}

export interface HubOptions {
  secrets?: SecretStore;
  /** Claude config dir to read skills from (tests point this at a fixture). */
  claudeDir?: string;
  /** Start background loops (Jira sync, crew.json watching). Off in tests. */
  background?: boolean;
}

export function createHub(cfg: HubConfig, dbFile: string, opts: HubOptions = {}): Hub {
  const db = new CrewDb(dbFile);
  const bus = new Bus();

  // Skill discovery reads many small files; cache it briefly per project.
  const skillCache = new Map<string, { at: number; skills: SkillInfo[] }>();
  const skillsFor = (p: Project, o: { refresh?: boolean; claudeDir?: string | null } = {}) => {
    const claudeDir = o.claudeDir ?? opts.claudeDir;
    const key = `${p.repoPath}\0${claudeDir ?? ''}`;
    const hit = skillCache.get(key);
    if (hit && !o.refresh && Date.now() - hit.at < 30_000) return hit.skills;
    const skills = discoverSkills({ projectDir: p.repoPath, claudeDir });
    skillCache.set(key, { at: Date.now(), skills });
    return skills;
  };

  const agents = new AgentManager(db, bus, cfg, (p, claudeConfigDir) => skillsFor(p, { claudeDir: claudeConfigDir }));
  const messaging = new Messaging(db, bus, agents);
  const secrets = opts.secrets ?? openSecretStore();
  const jira = new JiraService(db, bus, secrets, agents, messaging);
  const config = new ProjectConfigService(db, (projectId) => {
    for (const a of db.listAgents(projectId)) agents.publish(a.id);
  });
  if (opts.background !== false) {
    for (const p of db.listProjects()) {
      try {
        config.load(p.id);
        config.watch(p.id);
      } catch (err) {
        console.warn(`[config] ${p.name}: ${(err as Error).message}`);
      }
    }
    jira.start();
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(hostGuard(cfg));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => res.json({ ok: true, app: HUB_APP_ID }));
  const ops = jiraOps(db, agents, jira, messaging);
  const reviews = new ReviewService(db, bus, agents, messaging, cfg);
  const reviewTool = {
    request_review: (a: import('@crew/shared/types').Agent, body: unknown) => {
      const b = z
        .object({
          title: z.string().min(3).max(140),
          question: z.string().min(10).max(20000),
          details: z.string().max(40000).optional(),
          options: z
            .array(
              z.object({
                label: z.string().min(1).max(120),
                description: z.string().max(4000).optional(),
                pros: z.array(z.string().max(500)).max(10).optional(),
                cons: z.array(z.string().max(500)).max(10).optional(),
              }),
            )
            .min(2)
            .max(6),
          suggestion: z.string().min(3).max(8000),
        })
        .parse(body);
      const r = reviews.create(a, b);
      agents.setStatus(a.id, 'waiting-on-human', `review #${r.seq}: ${r.title}`.slice(0, 140));
      return (
        `Review #${r.seq} ("${r.title}") is with the human, together with your branch${r.taskKey ? ` and task ${r.taskKey}` : ''}. ` +
        'Their decision will arrive as a message from the human. Meanwhile, continue with work that does not depend on it, or end your turn.'
      );
    },
  };
  app.use('/internal', rejectBrowsers, internalRouter(db, agents, messaging, { ...ops.tools, ...reviewTool }));
  app.use('/api', cors(cfg), requireUserToken(cfg), apiRouter(db, agents, messaging, { jira, jiraOps: ops, config, skillsFor, reviews }));
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

  const server = createServer(app);
  // `ask` holds a request open until the teammate replies.
  server.requestTimeout = 15 * 60 * 1000;
  attachWebSocket(server, cfg, db, bus, agents);

  return {
    app,
    server,
    db,
    agents,
    messaging,
    bus,
    jira,
    config,
    reviews,
    async close() {
      reviews.stopAll();
      jira.stop();
      config.closeAll();
      await agents.shutdown();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}
