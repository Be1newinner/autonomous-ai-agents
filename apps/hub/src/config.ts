import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUB_DEFAULT_PORT, WEB_DEFAULT_PORT, paths } from '@crew/shared';

export const VERSION = '0.1.0';

/** Repo root, used to find personas and the hook / MCP scripts. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export interface HubConfig {
  host: string;
  port: number;
  webOrigins: string[];
  token: string;
  claudeBin: string;
}

/** Reads ~/.crew/token, creating it (mode 600) on first run. */
function loadOrCreateToken(): string {
  const file = paths.token();
  if (existsSync(file)) {
    const t = readFileSync(file, 'utf8').trim();
    if (t.length >= 32) return t;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const t = randomBytes(32).toString('base64url');
  writeFileSync(file, t + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return t;
}

export function loadConfig(): HubConfig {
  const port = Number(process.env.CREW_HUB_PORT ?? HUB_DEFAULT_PORT);
  const webPort = Number(process.env.CREW_WEB_PORT ?? WEB_DEFAULT_PORT);
  const extra = (process.env.CREW_WEB_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    // Never bind to 0.0.0.0: the Hub can start processes on this machine.
    host: '127.0.0.1',
    port,
    // Next.js dev server (loaded by Electron in development) and the packaged app's custom protocol.
    webOrigins: [`http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`, 'app://crew', ...extra],
    token: loadOrCreateToken(),
    claudeBin: process.env.CREW_CLAUDE_BIN ?? 'claude',
  };
}

export function writeHubInfo(url: string) {
  writeFileSync(paths.hubInfo(), JSON.stringify({ url, pid: process.pid }, null, 2) + '\n');
}
