// The gate before a task goes to review: the work must be committed, and the project's checks
// (typecheck, tests…) must pass in the developer's worktree. A failure is sent back to the
// developer, so unfinished work doesn't reach the Project Manager.
import { spawn } from 'node:child_process';
import { git } from '@crew/git-worktrees';

const CHECK_TIMEOUT_MS = 5 * 60 * 1000;
const TAIL_CHARS = 2500;
/** Room for the first error lines, which the tail often misses (tsc's first error, a test's assertion above a long summary). */
const KEY_CHARS = 1500;

/** A line that says what went wrong, as opposed to progress, passing tests or stack frames. */
const KEY_LINE = /\b(error|errors|failed|failing|failure|assertion|assertionerror|expected|exception|panic(?:ked)?|traceback|cannot find|not ok)\b|[✗✕✖×]|^\s*FAIL\b/i;
const STACK_FRAME = /^\s+at\s|node:internal|node_modules\//;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;

/** Colour codes and cursor moves are tokens the developer pays for and can't read. */
export const stripAnsi = (s: string) => s.replace(ANSI, '');

/** Collects the first lines that report an error while a check streams its output. */
export class KeyLines {
  private partial = '';
  private lines: string[] = [];
  private used = 0;
  private max: number;
  constructor(max = KEY_CHARS) {
    this.max = max;
  }
  add(chunk: string): void {
    if (this.used >= this.max) return;
    const parts = (this.partial + chunk).split('\n');
    this.partial = parts.pop()!.slice(-2000);
    for (const raw of parts) this.take(raw);
  }
  private take(raw: string): void {
    const line = stripAnsi(raw).trimEnd();
    if (!line.trim() || STACK_FRAME.test(line) || !KEY_LINE.test(line) || this.used >= this.max) return;
    const cut = line.length > 300 ? line.slice(0, 300) + '…' : line;
    this.lines.push(cut);
    this.used += cut.length + 1;
  }
  result(): string[] {
    if (this.partial) {
      this.take(this.partial);
      this.partial = '';
    }
    return this.lines;
  }
}

/**
 * What the developer is told about a failed check: the first error lines (so it doesn't have to run the whole
 * suite again to find them) and the end of the output. Error lines already in the tail aren't repeated.
 */
export function failureExcerpt(output: string, keyLines: string[], tailChars = TAIL_CHARS): string {
  const tail = stripAnsi(output).trim().slice(-tailChars);
  const extra = keyLines.filter((l) => !tail.includes(l.trim()));
  return extra.length ? `First error lines:\n${extra.join('\n')}\n\nOutput (last part):\n${tail}` : `Output (last part):\n${tail}`;
}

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

/** Process groups of checks still running, stopped if the Hub exits (detached groups don't get the terminal's Ctrl-C). */
const running = new Set<number>();
let exitHook = false;

function killGroup(pid: number | undefined) {
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

function runCommand(cmd: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; output: string; timedOut: boolean; keyLines: string[] }> {
  return new Promise((resolve) => {
    let output = '';
    const key = new KeyLines();
    let timedOut = false;
    // Its own process group, so a timeout can stop everything the check started (a test runner's workers,
    // `sleep` in `a; b`), not just bash. A child left behind would keep the output pipe open, and
    // 'close' would not fire until it exited on its own.
    const child = spawn('bash', ['-lc', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const pid = child.pid;
    if (pid) running.add(pid);
    if (!exitHook) {
      exitHook = true;
      process.once('exit', () => running.forEach(killGroup));
    }
    const add = (b: Buffer) => {
      const text = b.toString();
      key.add(text);
      output += text;
      if (output.length > TAIL_CHARS * 8) output = output.slice(-TAIL_CHARS * 4);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      if (pid) running.delete(pid);
      resolve({ code: 1, output: output + String(e.message), timedOut, keyLines: key.result() });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pid) running.delete(pid);
      resolve({ code, output, timedOut, keyLines: key.result() });
    });
  });
}

export async function verifyWork(
  cwd: string,
  commands: string[],
  timeoutMs = CHECK_TIMEOUT_MS,
  opts: { untrackedCounts?: (path: string) => boolean } = {},
): Promise<VerifyResult> {
  let dirty: string[];
  try {
    dirty = await uncommittedFiles(cwd, opts.untrackedCounts);
  } catch (err) {
    // Fail closed: a worktree git can't read must not pass as "nothing uncommitted".
    return {
      ok: false,
      report: `Crew couldn't check for uncommitted changes in ${cwd}: ${(err as Error).message}. Make sure your worktree is intact, then move the task to review again.`,
    };
  }
  if (dirty.length) {
    return {
      ok: false,
      report: `You have uncommitted changes (${dirty.slice(0, 8).join(', ')}${dirty.length > 8 ? ', …' : ''}). Commit your work on your branch, then move the task to review again.`,
    };
  }
  for (const cmd of commands.map((c) => c.trim()).filter(Boolean)) {
    const r = await runCommand(cmd, cwd, timeoutMs);
    if (r.code !== 0 || r.timedOut) {
      return {
        ok: false,
        report:
          `The check \`${cmd}\` ${r.timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : `failed (exit ${r.code})`}. ` +
          `Fix it, commit, and move the task to review again. ${failureExcerpt(r.output, r.keyLines)}`,
      };
    }
  }
  return { ok: true, report: '' };
}
