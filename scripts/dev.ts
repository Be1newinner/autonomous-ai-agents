// `pnpm dev`: starts the Hub, the Next.js dev server, then the Electron window.
// Ctrl+C stops all three (and with them, any running agents).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { findRunningNextServer, isNextServerFor, stopProcess } from './lib/staleNext.ts';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
import { HUB_APP_ID, HUB_DEFAULT_PORT, WEB_DEFAULT_PORT } from '../packages/shared/src/types.ts';

const HUB_PORT = Number(process.env.CREW_HUB_PORT ?? HUB_DEFAULT_PORT);
const WEB_PORT = Number(process.env.CREW_WEB_PORT ?? WEB_DEFAULT_PORT);
const HUB = `http://127.0.0.1:${HUB_PORT}/health`;
const WEB = `http://127.0.0.1:${WEB_PORT}/`;
// Child processes (Hub, Next.js, Electron) all read these.
process.env.CREW_HUB_PORT = String(HUB_PORT);
process.env.CREW_WEB_PORT = String(WEB_PORT);
const procs: ChildProcess[] = [];
/** Set once the Hub, the web server and the window are all up. Before that, any exit aborts the whole run. */
let ready = false;

function start(name: string, cmd: string, args: string[], color: number, cwd = root) {
  const p = spawn(cmd, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (chunk: Buffer) => process.stdout.write(chunk.toString().replace(/^(?=.)/gm, tag));
  p.stdout!.on('data', pipe);
  p.stderr!.on('data', pipe);
  p.on('exit', (code) => {
    console.log(`${tag}exited (${code})`);
    if (name === 'desktop') shutdown();
    else if (!ready && !down) fail(`The ${name} process stopped during startup (exit ${code}). See its output above.`);
  });
  procs.push(p);
  return p;
}

async function waitFor(url: string, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

let down = false;
function shutdown(code = 0) {
  if (down) return;
  down = true;
  for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM');
  setTimeout(() => process.exit(code), 3000).unref();
  if (procs.every((p) => p.exitCode !== null)) process.exit(code);
}

/** Stops everything started so far, so nothing (like the Hub) is left running in the background. */
function fail(message: string): never {
  console.error(`\x1b[31m[dev] ${message}\x1b[0m`);
  shutdown(1);
  // Keep the event loop alive until shutdown() exits.
  return undefined as never;
}

/**
 * A leftover Next.js dev server for Crew's own UI blocks ours (one per folder).
 * If we can prove it's Crew's UI server, stop it; otherwise explain what to do.
 */
async function handleStaleNextServer() {
  const appDir = join(root, 'apps/web');
  const stale = findRunningNextServer(appDir);
  if (!stale) return;
  const since = stale.startedAt ? ` since ${new Date(stale.startedAt).toLocaleTimeString()}` : '';
  const what = `Next.js dev server for Crew's UI (PID ${stale.pid}, ${stale.appUrl ?? 'unknown URL'}${since})`;
  if (isNextServerFor(stale.pid, appDir)) {
    console.log(`[dev] Stopping a leftover ${what}.`);
    if (await stopProcess(stale.pid)) return;
    console.error(`\x1b[31m[dev] Couldn't stop PID ${stale.pid}. Stop it yourself and run pnpm dev again.\x1b[0m`);
    process.exit(1);
  }
  console.error(
    `\x1b[31m[dev] Another ${what} is running, and Next.js allows only one per folder.\n` +
      `[dev] Stop it, then run pnpm dev again:\n      kill ${stale.pid}\x1b[0m`,
  );
  process.exit(1);
}

await handleStaleNextServer();

/** 'crew' | 'other' | 'free': who, if anyone, is answering on a port. */
async function probe(url: string, isCrew: (r: Response) => Promise<boolean>) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
    return (await isCrew(r)) ? 'crew' : 'other';
  } catch (err) {
    return (err as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED' ? 'free' : 'other';
  }
}

const hubState = await probe(HUB, async (r) => (await r.json().catch(() => null))?.app === HUB_APP_ID);
if (hubState === 'other') {
  console.error(`[dev] Port ${HUB_PORT} is used by another program. Run with CREW_HUB_PORT=<free port> pnpm dev`);
  process.exit(1);
}
const webState = await probe(WEB, async () => false);
if (webState !== 'free') {
  console.error(`[dev] Port ${WEB_PORT} is already in use. Run with CREW_WEB_PORT=<free port> pnpm dev`);
  process.exit(1);
}
if (hubState === 'crew') console.log('[dev] Reusing the Crew Hub that is already running.');
else start('hub', process.execPath, ['apps/hub/src/index.ts'], 35);
start('web', 'pnpm', ['--filter', '@crew/web', 'dev'], 36);

try {
  await Promise.all([waitFor(HUB), waitFor(WEB)]);
} catch (err) {
  fail(`${(err as Error).message}. Stopping.`);
}
if (down) await new Promise(() => {}); // a process failed while we waited; shutdown() will exit

// Electron on Linux needs its chrome-sandbox helper to be root-owned and setuid,
// which a package manager can't do. Explain the one-time fix and fall back to
// --no-sandbox for local development (the window only loads Crew's own UI).
const electronBin = createRequire(join(root, 'apps/desktop/package.json'))('electron') as unknown as string;
const electronArgs = ['.'];
if (process.platform === 'linux') {
  const helper = join(dirname(electronBin), 'chrome-sandbox');
  const st = existsSync(helper) ? statSync(helper) : null;
  if (st && !(st.uid === 0 && (st.mode & 0o4000) !== 0)) {
    console.warn(
      `\x1b[33m[dev] Electron's sandbox helper isn't set up, so the window runs with --no-sandbox.\n` +
        `[dev] One-time fix:\n      sudo chown root:root ${helper} && sudo chmod 4755 ${helper}\x1b[0m`,
    );
    electronArgs.push('--no-sandbox');
  }
}
start('desktop', electronBin, electronArgs, 33, join(root, 'apps/desktop'));
ready = true;
