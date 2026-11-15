import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mergeBranchInto, isDirty } from '../src/index.ts';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' }).trim();
const commit = (cwd, file, text, msg) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', msg);
};

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-merge-'));
  git(dir, 'init', '-q', '-b', 'pm');
  commit(dir, 'a.txt', 'base\n', 'init');
  return dir;
}

test('merges a finished task branch into the current branch, then reports it as already merged', async () => {
  const dir = repo();
  git(dir, 'branch', 'crew/dev1/KAN-1');
  git(dir, 'switch', '-q', 'crew/dev1/KAN-1');
  commit(dir, 'b.txt', 'feature\n', 'add feature');
  git(dir, 'switch', '-q', 'pm');

  const r = await mergeBranchInto(dir, 'crew/dev1/KAN-1', 'Merge KAN-1');
  assert.equal(r.status, 'merged');
  assert.deepEqual(r.commits.map((c) => c.replace(/^\w+ /, '')), ['add feature']);
  assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'feature\n');
  assert.equal((await mergeBranchInto(dir, 'crew/dev1/KAN-1', 'again')).status, 'already-merged');
});

test('conflicts abort the merge and leave the worktree clean', async () => {
  const dir = repo();
  git(dir, 'switch', '-q', '-c', 'crew/dev1/KAN-2');
  commit(dir, 'a.txt', 'dev change\n', 'dev edit');
  git(dir, 'switch', '-q', 'pm');
  commit(dir, 'a.txt', 'pm change\n', 'pm edit');

  const r = await mergeBranchInto(dir, 'crew/dev1/KAN-2', 'Merge KAN-2');
  assert.equal(r.status, 'conflict');
  assert.deepEqual(r.files, ['a.txt']);
  assert.equal(await isDirty(dir), false);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'pm change\n');
});
