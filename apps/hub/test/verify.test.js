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

test('a failed check reports its first error lines even when the tail is only a summary', async () => {
  const { failureExcerpt, KeyLines, stripAnsi } = await import('../src/verify.ts');
  // tsc-like: the first (root-cause) error, then thousands of lines, then a summary.
  const script = [
    `echo "src/cart.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'."`,
    `for i in $(seq 1 3000); do echo "    at compile (node_modules/x/index.js:$i:1)"; done`,
    `echo "Found 1 error."`,
    'exit 2',
  ].join('; ');
  const r = await verifyWork(repo, [script]);
  assert.equal(r.ok, false);
  assert.match(r.report, /First error lines:\nsrc\/cart\.ts\(3,5\): error TS2322/);
  assert.match(r.report, /Output \(last part\):[\s\S]*Found 1 error\./);
  const firstLines = r.report.split('First error lines:')[1].split('Output (last part)')[0];
  assert.doesNotMatch(firstLines, /node_modules/, 'stack frames are not error lines');

  // Error lines already in the tail are not repeated, and colour codes are dropped.
  const k = new KeyLines();
  k.add('\x1b[31mFAIL\x1b[0m test/a.test.js\n  ✕ adds');
  const lines = k.result();
  assert.deepEqual(lines, ['FAIL test/a.test.js', '  ✕ adds']);
  assert.equal(failureExcerpt('\x1b[31mFAIL\x1b[0m test/a.test.js\n  ✕ adds', lines), 'Output (last part):\nFAIL test/a.test.js\n  ✕ adds');
  assert.equal(stripAnsi('\x1b[1;32mok\x1b[0m'), 'ok');

  // The error-lines section is bounded.
  const many = new KeyLines(200);
  many.add(Array.from({ length: 100 }, (_, i) => `error ${i}`).join('\n') + '\n');
  assert.ok(many.result().join('\n').length <= 220);
});
