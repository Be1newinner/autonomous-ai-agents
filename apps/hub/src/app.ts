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

export interface Hub {
  app: express.Express;
  server: Server;
  db: CrewDb;
  agents: AgentManager;
  messaging: Messaging;
  bus: Bus;
  close(): Promise<void>;
}

export function createHub(cfg: HubConfig, dbFile: string): Hub {
  const db = new CrewDb(dbFile);
  const bus = new Bus();
  const agents = new AgentManager(db, bus, cfg);
  const messaging = new Messaging(db, bus, agents);

  const app = express();
  app.disable('x-powered-by');
  app.use(hostGuard(cfg));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/internal', rejectBrowsers, internalRouter(db, agents, messaging));
  app.use('/api', cors(cfg), requireUserToken(cfg), apiRouter(db, agents, messaging));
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
    async close() {
      await agents.stopAll();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}
