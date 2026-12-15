import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { verifyWork } = await import('../src/verify.ts');

const repo = mkdtempSync(join(tmpdir(), 'crew-verify-'));
const g = (...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd: repo });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(join(repo, 'a.txt'), '1');
g('add', '.');
g('commit', '-q', '-m', 'init');

test('clean worktree with no checks passes; untracked files are ignored', async () => {
  writeFileSync(join(repo, '.env.local'), 'SECRET=1');
  assert.deepEqual(await verifyWork(repo, []), { ok: true, report: '' });
});

test('with untrackedCounts, only the untracked files it accepts are refused', async () => {
  const counts = (f) => f.endsWith('.ts');
  writeFileSync(join(repo, 'new-file.ts'), 'x');
  writeFileSync(join(repo, 'made-by-setup'), 'x');
  const r = await verifyWork(repo, [], undefined, { untrackedCounts: counts });
  assert.equal(r.ok, false);
  assert.match(r.report, /uncommitted changes \(new-file\.ts\)/);
  assert.doesNotMatch(r.report, /made-by-setup|\.env\.local/);
  g('add', 'new-file.ts');
  g('commit', '-q', '-m', 'add new file');
  assert.equal((await verifyWork(repo, [], undefined, { untrackedCounts: counts })).ok, true);
});

test('uncommitted tracked changes are refused', async () => {
  writeFileSync(join(repo, 'a.txt'), '2');
  const r = await verifyWork(repo, []);
  assert.equal(r.ok, false);
  assert.match(r.report, /uncommitted changes \(a\.txt\)/);
  g('checkout', '--', 'a.txt');
});

test('a failing check reports its command and output; passing checks continue', async () => {
  const bad = await verifyWork(repo, ['true', 'echo "3 tests failed" && exit 3', 'echo never']);
  assert.equal(bad.ok, false);
  assert.match(bad.report, /`echo "3 tests failed" && exit 3` failed \(exit 3\)[\s\S]*3 tests failed/);
  assert.doesNotMatch(bad.report, /never/);
  assert.equal((await verifyWork(repo, ['true', 'test -f a.txt'])).ok, true);
});

test('a hanging check is killed at the timeout', async () => {
  const r = await verifyWork(repo, ['sleep 30'], 300);
  assert.equal(r.ok, false);
  assert.match(r.report, /timed out/);
});

test('a hanging check is killed at the timeout even when it started child processes', async () => {
  // `bash -lc` forks `sleep` here (it can't exec it directly), so killing only bash would leave
  // `sleep` holding the output pipe open, and the check would wait the full 30 seconds.
  const started = Date.now();
  const r = await verifyWork(repo, ['sleep 30; echo never'], 300);
  assert.equal(r.ok, false);
  assert.match(r.report, /timed out/);
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started}ms`);
});

test('a folder git cannot read is refused rather than treated as clean', async () => {
  const notRepo = mkdtempSync(join(tmpdir(), 'crew-verify-norepo-'));
  const r = await verifyWork(notRepo, ['true']);
  assert.equal(r.ok, false);
  assert.match(r.report, /couldn't check for uncommitted changes/i);
});
