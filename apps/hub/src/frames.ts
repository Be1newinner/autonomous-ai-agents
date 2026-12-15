// Parsing of the frames a UI client sends over the WebSocket. Pure, so it can be tested without a server.
import type { ClientFrame } from '@crew/shared/types';

/** Subscribable channels: a project's events, or one agent's terminal. */
export const CHANNEL = /^(project|pty):[0-9a-f-]{36}$/;
const ID = /^[0-9a-f-]{36}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks a raw frame's shape. Returns the frame, or an error to send back.
 * Anything that isn't a well-formed frame is refused here, so a bad frame (`null`, an object where
 * an id belongs) can't throw inside the socket's message handler and take the whole Hub down.
 */
export function parseClientFrame(raw: string): { frame: ClientFrame } | { error: string } {
  let f: unknown;
  try {
    f = JSON.parse(raw);
  } catch {
    return { error: 'Invalid JSON' };
  }
  if (!isObject(f) || typeof f.t !== 'string') return { error: 'Invalid frame' };
  switch (f.t) {
    case 'sub':
    case 'unsub':
      if (typeof f.ch !== 'string' || !CHANNEL.test(f.ch)) return { error: 'Invalid channel' };
      return { frame: { t: f.t, ch: f.ch } };
    case 'pty-in':
      if (typeof f.agentId !== 'string' || !ID.test(f.agentId) || typeof f.data !== 'string') return { error: 'Invalid pty-in frame' };
      return { frame: { t: 'pty-in', agentId: f.agentId, data: f.data } };
    case 'pty-resize': {
      const cols = Number(f.cols);
      const rows = Number(f.rows);
      if (typeof f.agentId !== 'string' || !ID.test(f.agentId) || !Number.isFinite(cols) || !Number.isFinite(rows)) {
        return { error: 'Invalid pty-resize frame' };
      }
      return { frame: { t: 'pty-resize', agentId: f.agentId, cols, rows } };
    }
    default:
      return { error: 'Unknown frame' };
  }
}
