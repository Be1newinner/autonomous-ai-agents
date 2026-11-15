import { readFileSync } from 'node:fs';
import { paths } from './paths.ts';
import { HUB_DEFAULT_PORT } from './types.ts';

export interface HubInfo {
  url: string;
  pid: number;
}

/** Where the running Hub listens. Written by the Hub at startup. */
export function readHubInfo(): HubInfo {
  try {
    return JSON.parse(readFileSync(paths.hubInfo(), 'utf8')) as HubInfo;
  } catch {
    return { url: `http://127.0.0.1:${HUB_DEFAULT_PORT}`, pid: 0 };
  }
}

/** Small fetch wrapper used by the CLI, MCP shim and hooks. */
export async function hubRequest<T>(
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string>; url?: string; timeoutMs?: number } = {},
): Promise<T> {
  const base = opts.url ?? process.env.CREW_HUB_URL ?? readHubInfo().url;
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = data && typeof data === 'object' && 'error' in data ? String(data.error) : res.statusText;
    throw new Error(`Hub ${method} ${path} failed (${res.status}): ${msg}`);
  }
  return data as T;
}
