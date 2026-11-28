// The gate before a task goes to review: the work must be committed, and the project's checks
// (typecheck, tests…) must pass in the developer's worktree. A failure is sent back to the
// developer, so unfinished work doesn't reach the Project Manager.
import { spawn } from 'node:child_process';
import { git } from '@crew/git-worktrees';

const CHECK_TIMEOUT_MS = 5 * 60 * 1000;
const TAIL_CHARS = 2500;

export interface VerifyResult {
  ok: boolean;
  /** What to tell the developer when it failed. */
  report: string;
}

/**
 * Files with uncommitted changes. Tracked files always count. Untracked files don't, unless `untrackedCounts`
 * says so for that path: a brand-new source file that was never committed would otherwise pass the checks and
 * then be missing from the merge, while files a setup command or Crew itself created (.env.local…) must not block.
 * Ignored files never count.
 */
export async function uncommittedFiles(cwd: string, untrackedCounts?: (path: string) => boolean): Promise<string[]> {
  const out = await git(cwd, ['status', '--porcelain', untrackedCounts ? '--untracked-files=all' : '--untracked-files=no']);
  return (
    out
      .split('\n')
      .filter(Boolean)
      // `git()` trims the output, which can eat the first line's leading space, so don't rely on fixed columns.
      .map((l) => ({ untracked: /^\s*\?\?/.test(l), file: l.replace(/^\s*\S+\s+/, '').trim() }))
      .filter((e) => e.file && (!e.untracked || (untrackedCounts?.(e.file) ?? false)))
      .map((e) => e.file)
  );
}

function runCommand(cmd: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    const child = spawn('bash', ['-lc', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const add = (b: Buffer) => {
      output += b.toString();
      if (output.length > TAIL_CHARS * 8) output = output.slice(-TAIL_CHARS * 4);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, output: output + String(e.message), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut });
    });
  });
}

export async function verifyWork(
  cwd: string,
  commands: string[],
  timeoutMs = CHECK_TIMEOUT_MS,
  opts: { untrackedCounts?: (path: string) => boolean } = {},
): Promise<VerifyResult> {
  const dirty = await uncommittedFiles(cwd, opts.untrackedCounts).catch(() => []);
  if (dirty.length) {
    return {
      ok: false,
      report: `You have uncommitted changes (${dirty.slice(0, 8).join(', ')}${dirty.length > 8 ? ', …' : ''}). Commit your work on your branch, then move the task to review again.`,
    };
  }
  for (const cmd of commands.map((c) => c.trim()).filter(Boolean)) {
    const r = await runCommand(cmd, cwd, timeoutMs);
    if (r.code !== 0 || r.timedOut) {
      const tail = r.output.trim().slice(-TAIL_CHARS);
      return {
        ok: false,
        report:
          `The check \`${cmd}\` ${r.timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : `failed (exit ${r.code})`}. ` +
          `Fix it, commit, and move the task to review again. Output (last part):\n${tail}`,
      };
    }
  }
  return { ok: true, report: '' };
}
