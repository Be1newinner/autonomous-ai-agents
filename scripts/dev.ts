// `pnpm dev`: starts the Hub, the Next.js dev server, then the Electron window.
// Ctrl+C stops all three (and with them, any running agents).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HUB = `http://127.0.0.1:${process.env.CREW_HUB_PORT ?? 4317}/health`;
const WEB = 'http://127.0.0.1:3000/';
const procs: ChildProcess[] = [];

function start(name: string, cmd: string, args: string[], color: number, cwd = root) {
  const p = spawn(cmd, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (chunk: Buffer) => process.stdout.write(chunk.toString().replace(/^(?=.)/gm, tag));
  p.stdout!.on('data', pipe);
  p.stderr!.on('data', pipe);
  p.on('exit', (code) => {
    console.log(`${tag}exited (${code})`);
    if (name === 'desktop') shutdown();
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
function shutdown() {
  if (down) return;
  down = true;
  for (const p of procs) p.kill('SIGTERM');
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const hubUp = await fetch(HUB).then((r) => r.ok, () => false);
if (hubUp) console.log('[dev] Reusing the Crew Hub that is already running.');
else start('hub', process.execPath, ['apps/hub/src/index.ts'], 35);
start('web', 'pnpm', ['--filter', '@crew/web', 'dev'], 36);

await Promise.all([waitFor(HUB), waitFor(WEB)]);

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
