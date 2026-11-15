// Next.js allows one dev server per app folder and records it in .next/dev/lock.
// A leftover one (for example from a Crew run on old ports) blocks `pnpm dev`.
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface StaleNext {
  pid: number;
  appUrl: string | null;
  startedAt: number | null;
}

/** Returns the running dev server recorded in `<appDir>/.next/dev/lock`, or null if none is alive. */
export function findRunningNextServer(appDir: string): StaleNext | null {
  const lock = join(appDir, '.next/dev/lock');
  if (!existsSync(lock)) return null;
  let info: { pid?: number; appUrl?: string; startedAt?: number };
  try {
    info = JSON.parse(readFileSync(lock, 'utf8'));
  } catch {
    return null;
  }
  if (!info.pid || !isAlive(info.pid)) return null;
  return { pid: info.pid, appUrl: info.appUrl ?? null, startedAt: info.startedAt ?? null };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * True only when we can prove `pid` is a Next.js server whose working folder is `appDir`
 * (Linux /proc). Anywhere we can't prove it, we don't touch the process.
 */
export function isNextServerFor(pid: number, appDir: string): boolean {
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
    const cwd = readlinkSync(`/proc/${pid}/cwd`);
    return /next-server|next[/\\]dist|\bnext dev\b/.test(cmd) && resolve(cwd) === resolve(appDir);
  } catch {
    return false;
  }
}

/** Sends SIGTERM, then SIGKILL after `graceMs`. Resolves true once the process is gone. */
export async function stopProcess(pid: number, graceMs = 5000): Promise<boolean> {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return !isAlive(pid);
  }
  const end = Date.now() + graceMs;
  while (Date.now() < end) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
  await new Promise((r) => setTimeout(r, 200));
  return !isAlive(pid);
}
