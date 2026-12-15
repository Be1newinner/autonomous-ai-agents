import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { CrewDb } from '@crew/db';
import type { ServerFrame } from '@crew/shared/types';
import type { AgentManager } from './agents.ts';
import type { Bus } from './bus.ts';
import { VERSION, type HubConfig } from './config.ts';
import { checkUpgrade } from './security.ts';
import { parseClientFrame } from './frames.ts';

export function attachWebSocket(server: Server, cfg: HubConfig, db: CrewDb, bus: Bus, agents: AgentManager) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') return socket.destroy();
    const problem = checkUpgrade(cfg, req);
    if (problem) {
      socket.write(`HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\n\r\n${problem}`);
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    const subs = new Map<string, () => void>();
    const send = (f: ServerFrame) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(f));
    send({ t: 'hello', version: VERSION });

    ws.on('message', (raw) => {
      const parsed = parseClientFrame(String(raw));
      if ('error' in parsed) return send({ t: 'error', error: parsed.error });
      const f = parsed.frame;
      switch (f.t) {
        case 'sub': {
          if (subs.has(f.ch)) return;
          subs.set(f.ch, bus.subscribe(f.ch, send));
          if (f.ch.startsWith('pty:')) {
            const agentId = f.ch.slice(4);
            const data = agents.scrollback(agentId);
            send({ t: 'pty-replay', agentId, data });
          }
          if (f.ch.startsWith('project:')) {
            for (const v of agents.views(f.ch.slice(8))) send({ t: 'agent', agent: v });
          }
          break;
        }
        case 'unsub':
          subs.get(f.ch)?.();
          subs.delete(f.ch);
          break;
        case 'pty-in':
          if (db.getAgent(f.agentId)) agents.writeFromHuman(f.agentId, f.data);
          break;
        case 'pty-resize':
          agents.resize(f.agentId, f.cols, f.rows);
          break;
      }
    });

    ws.on('close', () => {
      for (const off of subs.values()) off();
      subs.clear();
    });
  });

  return wss;
}
