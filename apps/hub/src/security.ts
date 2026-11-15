import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import type { HubConfig } from './config.ts';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function allowedHosts(cfg: HubConfig): Set<string> {
  return new Set([`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, `[::1]:${cfg.port}`]);
}

/**
 * Blocks DNS rebinding: a page on evil.com that resolves to 127.0.0.1 still
 * sends `Host: evil.com`, so we reject anything that isn't a loopback host.
 */
export function hostGuard(cfg: HubConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!allowedHosts(cfg).has(String(req.headers.host ?? ''))) return res.status(421).json({ error: 'Host not allowed' });
    next();
  };
}

/** CORS for the Next.js UI only. */
export function cors(cfg: HubConfig) {
  const origins = new Set(cfg.webOrigins);
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!origins.has(origin)) return res.status(403).json({ error: 'Origin not allowed' });
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };
}

/** Requires `Authorization: Bearer <install token>` (from ~/.crew/token). */
export function requireUserToken(cfg: HubConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const h = String(req.headers.authorization ?? '');
    const t = h.startsWith('Bearer ') ? h.slice(7) : '';
    if (!t || !safeEqual(t, cfg.token)) return res.status(401).json({ error: 'Missing or invalid Crew token' });
    next();
  };
}

/** Internal routes are for agent processes, never browsers. */
export function rejectBrowsers(req: Request, res: Response, next: NextFunction) {
  if (req.headers.origin) return res.status(403).json({ error: 'Internal endpoint' });
  next();
}

/** Checks a WebSocket upgrade: loopback host, known origin, token in the query string. */
export function checkUpgrade(cfg: HubConfig, req: IncomingMessage): string | null {
  if (!allowedHosts(cfg).has(String(req.headers.host ?? ''))) return 'Host not allowed';
  const origin = req.headers.origin;
  if (origin && !cfg.webOrigins.includes(origin)) return 'Origin not allowed';
  const url = new URL(req.url ?? '/', 'http://x');
  const t = url.searchParams.get('token') ?? '';
  if (!t || !safeEqual(t, cfg.token)) return 'Missing or invalid Crew token';
  return null;
}
