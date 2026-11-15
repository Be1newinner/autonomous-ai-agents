import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureWorktree, changedPaths, removeWorktree, safeName, inspectRepo, GitError } from '../src/index.ts';

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-wt-'));
  const repo = join(dir, 'repo');
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'test');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  writeFileSync(join(repo, '.env.local'), 'SECRET=1\n');
  writeFileSync(join(repo, '.gitignore'), '.env.local\n');
  g('add', 'a.txt', '.gitignore');
  g('commit', '-qm', 'init');
  return { dir, repo };
}

test('safeName strips unsafe characters', () => {
  assert.equal(safeName('PROJ-12: fix login!'), 'PROJ-12-fix-login');
  assert.throws(() => safeName('///'), GitError);
});

test('creates, reuses and removes a worktree', async () => {
  const { dir, repo } = makeRepo();
  const root = join(dir, 'wt');
  const o = { repo, root, handle: 'nova', taskKey: 'PROJ-1', baseBranch: 'main', copyFiles: ['.env.local'] };

  const wt = await ensureWorktree(o);
  assert.equal(wt.created, true);
  assert.equal(wt.branch, 'crew/nova/PROJ-1');
  assert.ok(existsSync(join(wt.path, '.env.local')), 'untracked file copied');

  const again = await ensureWorktree(o);
  assert.equal(again.created, false);
  assert.equal(again.path, wt.path);

  writeFileSync(join(wt.path, 'b.txt'), 'b\n');
  assert.deepEqual(await changedPaths(wt.path, 'main'), ['b.txt']);

  await assert.rejects(removeWorktree(repo, wt.path), /uncommitted/);
  await removeWorktree(repo, wt.path, { force: true });
  assert.equal(existsSync(wt.path), false);

  // Branch survives removal, so the worktree can be recreated from it.
  const back = await ensureWorktree(o);
  assert.equal(back.created, true);
});

test('reuses a branch that is already checked out in another worktree root', async () => {
  const { dir, repo } = makeRepo();
  const a = await ensureWorktree({ repo, root: join(dir, 'wt-old'), handle: 'nova', taskKey: 'T-1', baseBranch: 'main' });
  const b = await ensureWorktree({ repo, root: join(dir, 'wt-new'), handle: 'nova', taskKey: 'T-1', baseBranch: 'main' });
  assert.equal(b.created, false);
  assert.equal(b.path, a.path);
});

test('rejects non-repos and empty repos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-wt-'));
  await assert.rejects(inspectRepo(dir), /Not a git repository/);
  execFileSync('git', ['init', '-q', join(dir, 'empty')]);
  await assert.rejects(
    ensureWorktree({ repo: join(dir, 'empty'), root: join(dir, 'wt'), handle: 'a', taskKey: 'b', baseBranch: 'main' }),
    /no commits/,
  );
});
