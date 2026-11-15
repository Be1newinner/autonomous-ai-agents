import { createServer, type Server } from 'node:http';
import express from 'express';
import { CrewDb } from '@crew/db';
import { AgentManager } from './agents.ts';
import { Bus } from './bus.ts';
import type { HubConfig } from './config.ts';
import { Messaging, SYSTEM } from './messaging.ts';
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
import { mergeTools } from './merge.ts';
import { Rhythm } from './rhythm.ts';
import { PmQuestions } from './pmQuestions.ts';
import { ConflictWatcher } from './conflicts.ts';
import { enforceBudgets } from './budget.ts';
import { planTools } from './plans.ts';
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
  pmQuestions: PmQuestions;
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
  // A Claude account hit its usage limit: tell the human and the Project Manager, who can switch the agent to another account.
  agents.onUsageLimit = (a, limit) => {
    const when = limit.resetText ? ` It resets ${limit.resetText}.` : '';
    const body = `@${a.handle}'s Claude account hit its usage limit.${when} Switch @${a.handle} to another Claude account in the Crew app, or wait for the reset.`;
    messaging.notifyHuman(a.projectId, body);
    const lead = db.listAgents(a.projectId).find((x) => x.isLead);
    if (lead && lead.id !== a.id && agents.usageLimitFor(lead) === null) {
      messaging.send({ projectId: a.projectId, from: SYSTEM, to: lead.handle, kind: 'system', body });
    }
  };
  // Over a token budget: pause the agent once its turn has ended (the Stop hook still needs to answer first).
  agents.onUsageRecorded = (a) => {
    enforceBudgets(db, messaging, a, (paused) => {
      setTimeout(() => void agents.stop(paused.id).catch(() => undefined), 1500).unref();
    });
  };
  const secrets = opts.secrets ?? openSecretStore();
  const jira = new JiraService(db, bus, secrets, agents, messaging);
  const config = new ProjectConfigService(db, (projectId) => {
    for (const a of db.listAgents(projectId)) agents.publish(a.id);
  });
  const pmQuestions = new PmQuestions(db, agents, messaging);
  if (opts.background !== false) {
    pmQuestions.start();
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

  // Developers who edit the same files get told, once, so they coordinate before merge time.
  const conflictWatcher = ConflictWatcher.forHub(db, agents, messaging);
  if (opts.background !== false) conflictWatcher.start();

  const app = express();
  app.disable('x-powered-by');
  app.use(hostGuard(cfg));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => res.json({ ok: true, app: HUB_APP_ID }));
  const rhythm = new Rhythm(db, agents);
  const ops = jiraOps(db, agents, jira, messaging, rhythm);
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
      // Developers bring decisions to the Project Manager; only the PM asks the human.
      const pm = pmQuestions.pmFor(a);
      if (pm) return pmQuestions.decision(a, pm, b);
      const r = reviews.create(a, b);
      agents.setStatus(a.id, 'waiting-on-human', `review #${r.seq}: ${r.title}`.slice(0, 140));
      // Don't let a blocked developer sit idle: the PM is told, and the developer is told to ask for other work.
      const lead = db.listAgents(a.projectId).find((x) => x.isLead);
      const jiraOn = Boolean(db.getProject(a.projectId)?.jira);
      if (lead && lead.id !== a.id) {
        messaging.send({
          projectId: a.projectId,
          from: SYSTEM,
          to: lead.handle,
          kind: 'system',
          body:
            `@${a.handle} raised review #${r.seq} "${r.title}"${r.taskKey ? ` on ${r.taskKey}` : ''} and is waiting for the human's decision. ` +
            `They will ask you whether there is other work. If there is a task that doesn't depend on that decision, ${jiraOn ? 'assign it with jira_assign and ' : ''}answer with its key; if not, say so.`,
        });
      }
      return (
        `Review #${r.seq} ("${r.title}") is with the human, together with your branch${r.taskKey ? ` and task ${r.taskKey}` : ''}. ` +
        'Their decision will arrive as a message from the human. ' +
        (lead && lead.id !== a.id
          ? `Don't sit idle: use \`ask\` to ask @${lead.handle} whether there is another task you can do without that decision. ` +
            (jiraOn
              ? `If they name one, start it with jira_start; when the decision arrives, finish or return to ${r.taskKey ?? 'the blocked task'} with jira_start. `
              : 'If they name one, work on it; when the decision arrives, return to the blocked task. ') +
            'If there is nothing, end your turn.'
          : 'Meanwhile, continue with work that does not depend on it, or end your turn.')
      );
    },
  };
  app.use('/internal', rejectBrowsers, internalRouter(db, agents, messaging, { ...ops.tools, ...reviewTool, ...mergeTools(db, agents, messaging, cfg, rhythm), ...planTools(db, agents, reviews), end_round: (a) => rhythm.endRound(a) }, reviews, pmQuestions));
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
    pmQuestions,
    async close() {
      pmQuestions.stop();
      conflictWatcher.stop();
      reviews.stopAll();
      messaging.stop();
      jira.stop();
      config.closeAll();
      await agents.shutdown();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}
