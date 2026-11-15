// Choosing and checking the project's base branch (where every agent's branch starts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { branchExists, defaultBaseBranch, ensureWorktree, listBranches } from '../src/index.ts';

function repoOnFeatureBranch() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-base-'));
  const repo = join(dir, 'repo');
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  g('-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  g('checkout', '-q', '-b', 'feature-x'); // the user is on a feature branch when adding the project
  return { dir, repo, g };
}

test('the default base branch is main, not the checked-out feature branch', async () => {
  const { repo } = repoOnFeatureBranch();
  assert.equal(await defaultBaseBranch(repo), 'main');
  assert.deepEqual(await listBranches(repo), ['feature-x', 'main']);
  assert.equal(await branchExists(repo, 'main'), true);
  assert.equal(await branchExists(repo, 'gone'), false);
});

test('a base branch that no longer exists gives a clear error, not a raw git one', async () => {
  const { dir, repo } = repoOnFeatureBranch();
  await assert.rejects(
    ensureWorktree({ repo, root: join(dir, 'wt'), handle: 'dev', taskKey: 'local-dev', baseBranch: 'a6-deleted' }),
    /base branch "a6-deleted" doesn.t exist[\s\S]*⚙ settings → Branch/,
  );
});
