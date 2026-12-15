// The pre-merge review: what goes into the reviewer's prompt (fewer wasted tokens) and when a
// second, stronger reviewer is asked (accuracy).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-reviewtokens-'));
process.env.CREW_HOME = join(tmp, 'home');
const fake = join(here, 'fixtures/fake-claude.mjs');

const { fitDiff, isGeneratedFile, diffFor, reviewPrompt, doubtfulPass, printArgs, reviewTask, REVIEW_MODEL, REVIEW_STRONG_MODEL } = await import(
  '../src/taskReview.ts'
);

const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();

/** A repo on main with a task branch `feat` checked out next to it; returns the repo path. */
function repoWith(change) {
  const repo = mkdtempSync(join(tmp, 'repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  writeFileSync(join(repo, 'old-name.ts'), Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'init');
  g(repo, 'checkout', '-q', '-b', 'feat');
  change(repo);
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'work');
  g(repo, 'checkout', '-q', 'main');
  return repo;
}

test('lockfiles and generated files are recognised', () => {
  for (const f of ['pnpm-lock.yaml', 'web/package-lock.json', 'yarn.lock', 'Cargo.lock', 'go.sum', 'dist/app.min.js', 'app.js.map', 'tsconfig.tsbuildinfo'])
    assert.ok(isGeneratedFile(f), f);
  for (const f of ['src/lock.ts', 'package.json', 'README.md', 'src/__snapshots__/a.snap', 'dist.ts']) assert.ok(!isGeneratedFile(f), f);
});

test('fitDiff keeps whole files and names the ones that did not fit', () => {
  const sec = (name, n) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n${'+x\n'.repeat(n)}`;
  const full = sec('a.ts', 10) + sec('big.ts', 400) + sec('c.ts', 10);
  const r = fitDiff(full, 200);
  assert.equal(r.truncated, true);
  assert.deepEqual(r.omitted, ['big.ts']);
  assert.match(r.diff, /b\/a\.ts/);
  assert.match(r.diff, /b\/c\.ts/);
  assert.doesNotMatch(r.diff, /big\.ts/);

  const small = fitDiff(full, 10_000);
  assert.deepEqual(small, { diff: full, truncated: false, omitted: [] });

  // Not even the first file fits: cut it rather than showing nothing.
  const one = fitDiff(sec('huge.ts', 500), 100);
  assert.equal(one.diff.length, 100);
  assert.equal(one.truncated, true);
  assert.deepEqual(one.omitted, []);
});

test('diffFor leaves lockfile contents out, keeps renames as renames, and keeps the real code', async () => {
  const repo = repoWith((r) => {
    writeFileSync(join(r, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n' + 'packages:\n'.repeat(2000));
    renameSync(join(r, 'old-name.ts'), join(r, 'new-name.ts'));
    writeFileSync(join(r, 'cart.ts'), 'export function addItem() { return 1; }\n');
  });
  const d = await diffFor(repo, 'feat');
  assert.deepEqual(d.skipped, ['pnpm-lock.yaml']);
  assert.match(d.stat, /pnpm-lock\.yaml/, 'the stat still shows the lockfile changed');
  assert.doesNotMatch(d.diff, /packages:/);
  assert.match(d.diff, /addItem/);
  assert.match(d.diff, /rename from old-name\.ts/);
  assert.equal(d.truncated, false);
  assert.equal(d.chars, d.diff.length);
});

test('a lockfile can no longer push the code out of a truncated review', async () => {
  const repo = repoWith((r) => {
    writeFileSync(join(r, 'pnpm-lock.yaml'), 'resolution: {integrity: sha512-abc}\n'.repeat(5000));
    writeFileSync(join(r, 'zz-last.ts'), 'export const important = true;\n');
  });
  const d = await diffFor(repo, 'feat', 2000);
  assert.match(d.diff, /important/);
  assert.equal(d.truncated, false);
});

test('the prompt leaves run: criteria to Crew and names skipped and omitted files', () => {
  const p = reviewPrompt({
    project: 'Shop',
    taskKey: 'SHOP-1',
    summary: 'Cart',
    criteria: ['adds items', 'run: pnpm test -- cart'],
    stat: 's',
    diff: 'd',
    truncated: true,
    skipped: ['pnpm-lock.yaml'],
    omitted: ['big.ts'],
  });
  assert.match(p, /1\. adds items\n/);
  assert.doesNotMatch(p, /2\. run:/);
  assert.match(p, /Crew runs these criteria as commands itself[^\n]*`pnpm test -- cart`/);
  assert.match(p, /their contents are left out[^\n]*pnpm-lock\.yaml/);
  assert.match(p, /didn't fit[^\n]*can't tell from the diff[^\n]*big\.ts/);

  const onlyRun = reviewPrompt({ project: 'Shop', taskKey: 'SHOP-1', summary: 'Cart', criteria: ['run: pnpm test'], stat: 's', diff: 'd', truncated: false });
  assert.match(onlyRun, /every criterion is a command Crew runs itself; judge the work against the task title: "Cart"/);
  const none = reviewPrompt({ project: 'Shop', taskKey: 'SHOP-1', summary: 'Cart', criteria: [], stat: 's', diff: 'd', truncated: false });
  assert.match(none, /none were written down/);
  assert.doesNotMatch(none, /Crew runs these criteria/);
});

test('a PASS that doubts a criterion is recognised', () => {
  assert.equal(doubtfulPass('VERDICT: PASS\n1. met: adds items'), false);
  assert.equal(doubtfulPass('VERDICT: PASS\n1. not met: no tests'), true);
  assert.equal(doubtfulPass("VERDICT: PASS\n1. can't tell from the diff"), true);
  assert.equal(doubtfulPass('VERDICT: FAIL\n1. not met'), false);
  assert.equal(doubtfulPass('no verdict, not met'), false);
});

test('short prompts stay on the command line; long ones go in on stdin', () => {
  assert.deepEqual(printArgs('hi', ['--model', 'haiku']), { args: ['-p', 'hi', '--model', 'haiku'], stdin: null });
  const big = '漢'.repeat(40_000); // 40k characters, 120 KB in UTF-8: over Linux's per-argument limit
  const r = printArgs(big, ['--model', 'haiku']);
  assert.deepEqual(r.args, ['-p', '--model', 'haiku']);
  assert.equal(r.stdin, big);
});

const lead = { claudeBin: fake, claudeConfigDir: null };
const cfg = { claudeBin: fake };
const project = { name: 'Shop' };
const info = { taskKey: 'SHOP-1', summary: 'Cart', criteria: ['adds items'], branch: 'feat' };

async function review(env, repo) {
  const log = join(tmp, `log-${Math.random().toString(36).slice(2)}.jsonl`);
  const saved = { ...process.env };
  Object.assign(process.env, env, { FAKE_REVIEW_LOG: log });
  try {
    const r = await reviewTask(cfg, lead, project, repo, info);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return { r, calls };
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test('a cheap PASS that says a criterion is not met gets a second opinion, which decides', async () => {
  const repo = repoWith((r) => writeFileSync(join(r, 'cart.ts'), 'export const x = 1;\n'));
  const { r, calls } = await review(
    { FAKE_REVIEW_BY_MODEL: JSON.stringify({ [REVIEW_MODEL]: 'VERDICT: PASS\n1. not met: addItem is missing', [REVIEW_STRONG_MODEL]: 'VERDICT: FAIL\n1. not met: addItem is missing' }) },
    repo,
  );
  assert.deepEqual(calls.map((c) => c.model), [REVIEW_MODEL, REVIEW_STRONG_MODEL]);
  assert.equal(r.verdict, 'fail');
  assert.match(r.text, /second opinion from .*passed it but doubted a criterion/);
});

test('a clean cheap PASS costs one review call', async () => {
  const repo = repoWith((r) => writeFileSync(join(r, 'cart.ts'), 'export const x = 1;\n'));
  const { r, calls } = await review({ FAKE_REVIEW_BY_MODEL: JSON.stringify({ [REVIEW_MODEL]: 'VERDICT: PASS\n1. met: cart.ts' }) }, repo);
  assert.deepEqual(calls.map((c) => c.model), [REVIEW_MODEL]);
  assert.equal(r.verdict, 'pass');
});

test('a review too big for one argument still reaches the reviewer (on stdin)', async () => {
  const repo = repoWith((r) => writeFileSync(join(r, 'text.ts'), `export const s = '${'漢'.repeat(50_000)}';\n`));
  const { r, calls } = await review({ FAKE_REVIEW_BY_MODEL: JSON.stringify({ [REVIEW_STRONG_MODEL]: 'VERDICT: PASS\n1. met' }) }, repo);
  assert.equal(calls[0].viaStdin, true);
  assert.match(calls[0].prompt, /漢漢漢/);
  assert.equal(r.verdict, 'pass');
});

test('only a lockfile changed: nothing to review, and the reviewer is not called', async () => {
  const repo = repoWith((r) => writeFileSync(join(r, 'pnpm-lock.yaml'), 'lockfileVersion: 10\n'));
  const r = await reviewTask(cfg, lead, project, repo, info);
  assert.equal(r.verdict, 'inconclusive');
  assert.match(r.text, /Only lockfiles or generated files changed \(pnpm-lock\.yaml\)/);
});
