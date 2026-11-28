// Quality rules: scope, tests, completion report, `run:` criteria, and escalation after repeated bounces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CrewDb, DEFAULT_PROJECT_SETTINGS } from '@crew/db';

const { isWorkFile, outOfScope, missingTests, criterionCommands, judgedCriteria, reportProblems, formatReport, gateTask, recordBounce } = await import('../src/quality.ts');
const { pickReviewModel, reviewPrompt } = await import('../src/taskReview.ts');

test('outOfScope: only real files outside every scope path count', () => {
  const scope = ['src/cart', 'docs/cart.md'];
  assert.deepEqual(outOfScope(['src/cart/a.ts', 'src/cart/deep/b.ts', 'docs/cart.md'], scope), []);
  assert.deepEqual(outOfScope(['src/cart/a.ts', 'src/checkout/c.ts'], scope), ['src/checkout/c.ts']);
  assert.deepEqual(outOfScope(['src/cartography/x.ts'], scope), ['src/cartography/x.ts'], 'on a path boundary');
  assert.deepEqual(outOfScope(['pnpm-lock.yaml', 'src/cart/a.test.ts', 'test/x.test.js'], scope), [], 'lockfiles and tests are never stray');
  assert.deepEqual(outOfScope(['anything.ts'], []), [], 'no declared scope: nothing is outside it');
});

test('missingTests: source without a test is flagged; docs, config and tests-only are not', () => {
  assert.equal(missingTests(['src/a.ts']), true);
  assert.equal(missingTests(['src/a.ts', 'src/a.test.ts']), false);
  assert.equal(missingTests(['src/a.py', 'tests/test_a.py']), false);
  assert.equal(missingTests(['README.md', 'package.json']), false);
  assert.equal(missingTests(['src/a.test.js']), false);
  assert.equal(missingTests(['pnpm-lock.yaml']), false);
  assert.equal(missingTests([]), false);
});

test('run: criteria become checks and are left out of the judged list', () => {
  const c = ['Adds the endpoint', 'run: pnpm test -- cart', 'RUN : node scripts/check.mjs', 'Documented'];
  assert.deepEqual(criterionCommands(c), ['pnpm test -- cart', 'node scripts/check.mjs']);
  assert.deepEqual(judgedCriteria(c), ['Adds the endpoint', 'Documented']);
});

test('reportProblems: a report must cover every criterion with evidence', () => {
  const good = { summary: 'Added the cart endpoint', verification: 'ran pnpm test', criteria: [{ criterion: 'Adds it', met: true, evidence: 'src/cart.ts + test' }] };
  assert.deepEqual(reportProblems(good, ['Adds it']), []);
  assert.match(reportProblems(null, ['x'])[0], /No completion report/);
  assert.match(reportProblems({ ...good, criteria: [] }, ['a', 'b']).join(' '), /2 acceptance criteria but the report covers 0/);
  assert.match(reportProblems({ ...good, criteria: [{ criterion: 'Adds it', met: false, evidence: 'n/a' }] }, ['Adds it']).join(' '), /not met/);
  assert.match(reportProblems({ ...good, criteria: [{ criterion: 'Adds it', met: true, evidence: '' }] }, ['Adds it']).join(' '), /no evidence/);
  assert.match(reportProblems({ ...good, summary: 'x' }, []).join(' '), /summary/);
  assert.deepEqual(reportProblems(good, ['run: pnpm test']), [], 'run: criteria need no manual evidence');
  assert.match(formatReport(good), /1\. \[met\] Adds it — src\/cart\.ts/);
});

test('review model: cheap by default, stronger for big diffs and shared contracts', () => {
  const small = ' src/a.ts | 2 +-\n 1 file changed, 1 insertion(+)';
  assert.equal(pickReviewModel(small, 500).reason, null);
  assert.match(pickReviewModel(small, 30_000).reason, /large diff/);
  assert.match(pickReviewModel(' packages/shared/src/types.ts | 4 ++\n 1 file changed', 500).reason, /shared contract/);
  assert.match(pickReviewModel(' packages/db/src/migrations.ts | 4 ++\n 1 file changed', 500).reason, /shared contract/);
  assert.notEqual(pickReviewModel(small, 500).model, pickReviewModel(small, 30_000).model);
  assert.match(reviewPrompt({ project: 'P', taskKey: 'K-1', summary: 's', criteria: [], stat: '', diff: '', truncated: false, report: 'Summary: did it' }), /Treat every claim as unverified[\s\S]*Summary: did it/);
});

test('isWorkFile: new source or in-scope files are work; setup output and copied files are not', () => {
  assert.equal(isWorkFile('src/new.ts', []), true);
  assert.equal(isWorkFile('docs/notes.md', ['docs']), true, 'inside the declared scope');
  assert.equal(isWorkFile('docs/notes.md', []), false, 'a markdown file outside any scope is not forced');
  assert.equal(isWorkFile('made-by-setup', []), false);
  assert.equal(isWorkFile('.env.local', ['.']), false);
  assert.equal(isWorkFile('config/local.ts', [], ['config']), false, 'copied by worktreeCopy');
  assert.equal(isWorkFile('dist/out.js', []), false);
});

// ---- the gate against a real repository -------------------------------------------------

const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
function repoWithBranch(files) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-quality-'));
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  g(dir, 'checkout', '-q', '-b', 'work');
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  g(dir, 'add', '.');
  g(dir, 'commit', '-q', '-m', 'work');
  return dir;
}
const settings = (patch = {}) => ({ ...DEFAULT_PROJECT_SETTINGS, ...patch });

test('gate: warns by default, blocks in block mode, and passes clean work', async () => {
  const dir = repoWithBranch({ 'src/cart/a.ts': 'export {}\n', 'src/other/b.ts': 'export {}\n' });
  const warn = await gateTask(dir, { base: 'main', settings: settings(), scope: ['src/cart'], criteria: [] });
  assert.equal(warn.ok, true);
  assert.equal(warn.warnings.length, 2);
  assert.match(warn.warnings.join('\n'), /outside the task's declared scope[\s\S]*src\/other\/b\.ts/);
  assert.match(warn.warnings.join('\n'), /no test file/);

  const block = await gateTask(dir, { base: 'main', settings: settings({ scopeMode: 'block', testsMode: 'block' }), scope: ['src/cart'], criteria: [] });
  assert.equal(block.ok, false);
  assert.match(block.report, /outside the task's declared scope/);
  assert.match(block.report, /no test file/);

  const off = await gateTask(dir, { base: 'main', settings: settings({ scopeMode: 'off', testsMode: 'off' }), scope: ['src/cart'], criteria: [] });
  assert.deepEqual([off.ok, off.warnings], [true, []]);

  const clean = repoWithBranch({ 'src/cart/a.ts': 'export {}\n', 'src/cart/a.test.ts': 'export {}\n' });
  const ok = await gateTask(clean, { base: 'main', settings: settings({ scopeMode: 'block', testsMode: 'block' }), scope: ['src/cart'], criteria: [] });
  assert.deepEqual([ok.ok, ok.warnings], [true, []]);
});

test('gate: run: acceptance criteria are executed and a failing one blocks', async () => {
  const dir = repoWithBranch({ 'README.md': 'x\n' });
  const pass = await gateTask(dir, { base: 'main', settings: settings(), scope: [], criteria: ['run: test -f README.md'] });
  assert.equal(pass.ok, true);
  const fail = await gateTask(dir, { base: 'main', settings: settings(), scope: [], criteria: ['run: test -f missing.txt'] });
  assert.equal(fail.ok, false);
  assert.match(fail.report, /test -f missing\.txt/);
});

// ---- bounce counting and escalation --------------------------------------------------------

test('bounces escalate once at the cap, notify the human and the lead, and reset on merge', () => {
  const db = new CrewDb(':memory:');
  const p = db.createProject({ name: 'P', repoPath: '/tmp/x', baseBranch: 'main' });
  db.createAgent({ projectId: p.id, handle: 'pm', role: 'lead', isLead: true, permissionMode: 'manual', personaNotes: '' });
  db.updateProject(p.id, { settings: { maxAttempts: 2 } });
  const human = [];
  const sent = [];
  const messaging = { notifyHuman: (_p, body) => human.push(body), send: (m) => sent.push(m) };
  const bounce = () => recordBounce(db, messaging, { projectId: p.id, taskKey: 'K-1', handle: 'dev', kind: 'gate', reason: 'tests fail' });

  assert.equal(bounce(), '', 'first bounce: under the cap');
  assert.equal(human.length, 0);
  assert.match(bounce(), /failed 2 times[\s\S]*request_review/);
  assert.equal(human.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'pm');
  assert.equal(bounce(), '', 'only escalated once');
  assert.equal(human.length, 1);
  assert.equal(db.getTaskState(p.id, 'K-1').escalated, true);

  db.resetTaskAttempts(p.id, 'K-1');
  assert.deepEqual([db.getTaskState(p.id, 'K-1').attempts, db.getTaskState(p.id, 'K-1').escalated], [0, false]);
  assert.ok(db.taskTimeline('K-1').some((e) => e.action === 'task.escalated'));

  db.updateProject(p.id, { settings: { maxAttempts: 0 } });
  for (let i = 0; i < 5; i++) assert.equal(bounce(), '', 'cap 0 never escalates');
});
