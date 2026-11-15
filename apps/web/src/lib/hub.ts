import type { ClientFrame, ServerFrame } from '@crew/shared/types';
import { loadHubConfig, type HubConfig } from './bridge';

let cfg: HubConfig | null = null;

export async function initHub(): Promise<HubConfig | null> {
  cfg = await loadHubConfig();
  if (cfg) socket.connect(cfg);
  return cfg;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  if (!cfg) throw new ApiError(0, 'Not connected to the Crew Hub');
  let res: Response;
  try {
    res = await fetch(cfg.hubUrl + '/api' + path, {
      method,
      headers: { authorization: `Bearer ${cfg.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach the Crew Hub. Is it running?");
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText);
  return data as T;
}

type FrameListener = (f: ServerFrame) => void;
type StateListener = (connected: boolean) => void;

/** One WebSocket for the whole UI. Re-subscribes to channels after reconnecting. */
class HubSocket {
  private ws: WebSocket | null = null;
  private cfg: HubConfig | null = null;
  private subs = new Map<string, number>();
  private frameListeners = new Set<FrameListener>();
  private stateListeners = new Set<StateListener>();
  private retry = 0;
  connected = false;

  connect(c: HubConfig) {
    this.cfg = c;
    this.open();
  }

  private open() {
    if (!this.cfg) return;
    const url = this.cfg.hubUrl.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(this.cfg.token);
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setConnected(true);
      for (const ch of this.subs.keys()) this.raw({ t: 'sub', ch });
    };
    ws.onmessage = (e) => {
      let f: ServerFrame;
      try {
        f = JSON.parse(String(e.data));
      } catch {
        return;
      }
      for (const fn of this.frameListeners) fn(f);
    };
    ws.onclose = () => {
      this.setConnected(false);
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.open(), delay);
    };
  }

  private setConnected(v: boolean) {
    this.connected = v;
    for (const fn of this.stateListeners) fn(v);
  }

  private raw(f: ClientFrame) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(f));
  }

  send(f: ClientFrame) {
    this.raw(f);
  }

  /** Reference-counted channel subscription. Returns an unsubscribe function. */
  subscribe(ch: string): () => void {
    const n = this.subs.get(ch) ?? 0;
    this.subs.set(ch, n + 1);
    if (n === 0) this.raw({ t: 'sub', ch });
    return () => {
      const m = (this.subs.get(ch) ?? 1) - 1;
      if (m <= 0) {
        this.subs.delete(ch);
        this.raw({ t: 'unsub', ch });
      } else this.subs.set(ch, m);
    };
  }

  onFrame(fn: FrameListener): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  onState(fn: StateListener): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }
}

export const socket = new HubSocket();
