import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Worktree } from '@crew/shared/types';

const run = promisify(execFile);

export class GitError extends Error {}

export async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 });
    return stdout.trim();
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new GitError(`git ${args.join(' ')}: ${(e.stderr || e.message).trim()}`);
  }
}

/** Task keys and handles become branch and folder names, so keep them to a safe set. */
export function safeName(s: string): string {
  const cleaned = s.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  if (!cleaned) throw new GitError(`"${s}" is not usable as a branch or folder name`);
  return cleaned;
}

export function branchFor(handle: string, taskKey: string): string {
  return `crew/${safeName(handle)}/${safeName(taskKey)}`;
}

export interface RepoInfo {
  root: string;
  currentBranch: string | null;
  hasCommits: boolean;
  remotes: string[];
}

/** Checks that `path` is inside a git repo and returns basic facts about it. */
export async function inspectRepo(path: string): Promise<RepoInfo> {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new GitError(`Folder does not exist: ${abs}`);
  let root: string;
  try {
    root = await git(abs, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new GitError(`Not a git repository: ${abs}`);
  }
  const hasCommits = await git(root, ['rev-parse', '--verify', 'HEAD']).then(
    () => true,
    () => false,
  );
  const currentBranch = await git(root, ['symbolic-ref', '--short', 'HEAD']).catch(() => null);
  const remotes = (await git(root, ['remote'])).split('\n').filter(Boolean);
  return { root, currentBranch, hasCommits, remotes };
}

/**
 * The branch new work should start from: the remote's default branch
 * (origin/HEAD), else main / master / trunk / develop, else the current branch.
 */
export async function defaultBaseBranch(repo: string): Promise<string | null> {
  const head = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => '');
  if (head.startsWith('origin/')) return head.slice('origin/'.length);
  const branches = await listBranches(repo);
  for (const name of ['main', 'master', 'trunk', 'develop']) if (branches.includes(name)) return name;
  return git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => null);
}

/** Local branches plus origin's branches (without the `origin/` prefix), de-duplicated and sorted. */
export async function listBranches(repo: string): Promise<string[]> {
  const out = await git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']).catch(() => '');
  const names = out
    .split('\n')
    .filter(Boolean)
    .map((r) => r.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/origin\//, ''))
    .filter((n) => n !== 'HEAD');
  return [...new Set(names)].sort();
}

/** True if `branch` exists locally or on origin. */
export async function branchExists(repo: string, branch: string): Promise<boolean> {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const ok = await git(repo, ['rev-parse', '--verify', '--quiet', ref]).then(
      () => true,
      () => false,
    );
    if (ok) return true;
  }
  return false;
}

/** True if `name` is a legal git branch name (no spaces, no `..`, etc.). */
export async function isValidBranchName(repo: string, name: string): Promise<boolean> {
  return git(repo, ['check-ref-format', '--branch', name]).then(
    () => true,
    () => false,
  );
}

export async function listWorktrees(repo: string): Promise<Worktree[]> {
  const out = await git(repo, ['worktree', 'list', '--porcelain']);
  const result: Worktree[] = [];
  let cur: Partial<Worktree> = {};
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) cur = { path: line.slice(9), head: null, branch: '' };
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === '' && cur.path) {
      result.push(cur as Worktree);
      cur = {};
    }
  }
  if (cur.path) result.push(cur as Worktree);
  return result;
}

export interface EnsureWorktreeOptions {
  repo: string;
  /** Folder that holds all of this project's worktrees, e.g. ~/.crew/worktrees/<project>. */
  root: string;
  handle: string;
  taskKey: string;
  baseBranch: string;
  /** Files that git doesn't track but the app needs, copied from the main checkout (e.g. .env.local). */
  copyFiles?: string[];
}

export interface EnsuredWorktree extends Worktree {
  created: boolean;
}

/**
 * Returns the worktree for (handle, taskKey), creating it on a new branch from
 * the base branch if needed. Prefers origin/<base> when a remote exists so new
 * work starts from the latest upstream code.
 */
export async function ensureWorktree(o: EnsureWorktreeOptions): Promise<EnsuredWorktree> {
  const info = await inspectRepo(o.repo);
  if (!info.hasCommits) throw new GitError('The repository has no commits yet. Make an initial commit first.');

  const branch = branchFor(o.handle, o.taskKey);
  const path = join(o.root, safeName(o.handle), safeName(o.taskKey));

  const all = await listWorktrees(info.root);
  const existing = all.find((w) => resolve(w.path) === resolve(path));
  if (existing && existsSync(path)) return { ...existing, created: false };
  // The branch can only be checked out once. If it already lives in another
  // worktree (e.g. the project was removed and added again), keep using that one.
  const elsewhere = all.find((w) => w.branch === branch && existsSync(w.path));
  if (elsewhere) return { ...elsewhere, created: false };
  if (all.some((w) => !existsSync(w.path))) await git(info.root, ['worktree', 'prune']);

  mkdirSync(dirname(path), { recursive: true });

  const agentBranchExists = await git(info.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );

  if (agentBranchExists) {
    await git(info.root, ['worktree', 'add', path, branch]);
  } else {
    let start = o.baseBranch;
    if (info.remotes.includes('origin')) {
      await git(info.root, ['fetch', 'origin', o.baseBranch]).catch(() => undefined);
      const hasRemoteBase = await git(info.root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${o.baseBranch}`]).then(
        () => true,
        () => false,
      );
      if (hasRemoteBase) start = `origin/${o.baseBranch}`;
    }
    if (!(await branchExists(info.root, o.baseBranch))) {
      throw new GitError(
        `The project's base branch "${o.baseBranch}" doesn't exist (locally or on origin), so there's nothing to start this agent's branch from. ` +
          `Pick an existing branch for this agent (its ⚙ settings → Branch), or a new default in Settings → Project.`,
      );
    }
    await git(info.root, ['worktree', 'add', '--no-track', '-b', branch, path, start]);
  }

  for (const rel of o.copyFiles ?? []) {
    const src = join(info.root, rel);
    if (existsSync(src)) {
      mkdirSync(dirname(join(path, rel)), { recursive: true });
      copyFileSync(src, join(path, rel));
    }
  }

  const head = await git(path, ['rev-parse', 'HEAD']);
  return { path, branch, head, created: true };
}

/** The branch checked out in a worktree right now, or `detached@<sha>` if none. */
export async function currentBranch(worktreePath: string): Promise<string | null> {
  const b = await git(worktreePath, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
  if (b) return b;
  const sha = await git(worktreePath, ['rev-parse', '--short', 'HEAD']).catch(() => '');
  return sha ? `detached@${sha}` : null;
}

export async function isDirty(worktreePath: string): Promise<boolean> {
  return (await git(worktreePath, ['status', '--porcelain'])).length > 0;
}

/** Removes a worktree. Refuses when it has uncommitted changes unless `force` is set. */
export async function removeWorktree(repo: string, worktreePath: string, opts: { force?: boolean } = {}) {
  if (!opts.force && existsSync(worktreePath) && (await isDirty(worktreePath))) {
    throw new GitError(`Worktree has uncommitted changes: ${worktreePath}`);
  }
  await git(repo, ['worktree', 'remove', ...(opts.force ? ['--force'] : []), worktreePath]);
}

/** Diff of the worktree against the commit it branched from on the base branch. */
export async function worktreeDiff(worktreePath: string, baseBranch: string): Promise<{ stat: string; patch: string }> {
  const base = await git(worktreePath, ['merge-base', 'HEAD', baseBranch]).catch(() => 'HEAD');
  // Include untracked files by diffing with intent-to-add would touch the index; list them separately instead.
  const stat = await git(worktreePath, ['diff', '--stat', base]);
  const patch = await git(worktreePath, ['diff', base]);
  const untracked = await git(worktreePath, ['ls-files', '--others', '--exclude-standard']);
  return {
    stat: untracked ? `${stat}\nUntracked:\n${untracked}` : stat,
    patch,
  };
}

/** Paths changed in a worktree relative to the base branch, for the conflict radar. */
export async function changedPaths(worktreePath: string, baseBranch: string): Promise<string[]> {
  const base = await git(worktreePath, ['merge-base', 'HEAD', baseBranch]).catch(() => 'HEAD');
  const tracked = await git(worktreePath, ['diff', '--name-only', base]);
  const untracked = await git(worktreePath, ['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].filter(Boolean))];
}

export type MergeResult =
  | { status: 'already-merged' }
  | { status: 'merged'; commits: string[]; head: string }
  | { status: 'conflict'; files: string[] };

/**
 * Merges `branch` into whatever is checked out in `worktreePath` (a --no-ff merge commit).
 * Never leaves a half-done merge behind: on conflicts it aborts and lists the files.
 * The caller makes sure the worktree is clean and on the right branch first.
 */
export async function mergeBranchInto(worktreePath: string, branch: string, message: string): Promise<MergeResult> {
  const merged = await git(worktreePath, ['merge-base', '--is-ancestor', branch, 'HEAD']).then(
    () => true,
    () => false,
  );
  if (merged) return { status: 'already-merged' };
  const commits = (await git(worktreePath, ['log', '--format=%h %s', `HEAD..${branch}`])).split('\n').filter(Boolean);
  try {
    await git(worktreePath, ['merge', '--no-ff', '-m', message, branch]);
  } catch (err) {
    const files = (await git(worktreePath, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    await git(worktreePath, ['merge', '--abort']).catch(() => undefined);
    if (files.length) return { status: 'conflict', files };
    throw err;
  }
  return { status: 'merged', commits, head: await git(worktreePath, ['rev-parse', '--short', 'HEAD']) };
}
