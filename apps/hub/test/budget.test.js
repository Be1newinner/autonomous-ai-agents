// Token budgets: pause once per multiple of the limit, per task and per session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CrewDb } from '@crew/db';

const { newBudgetLevel, freshTokens, enforceBudgets } = await import('../src/budget.ts');

test('newBudgetLevel: acts at the limit, then at each further multiple', () => {
  assert.equal(newBudgetLevel(999, 1000, 0), 0);
  assert.equal(newBudgetLevel(1000, 1000, 0), 1);
  assert.equal(newBudgetLevel(1500, 1000, 1), 0, 'already handled');
  assert.equal(newBudgetLevel(2100, 1000, 1), 2);
  assert.equal(newBudgetLevel(9e9, 0, 0), 0, 'no budget');
  assert.equal(freshTokens({ inputTokens: 10, outputTokens: 5, cacheCreationTokens: 1 }), 16);
});

function setup(settings) {
  const db = new CrewDb(':memory:');
  const p = db.createProject({ name: 'P', repoPath: '/tmp/x', baseBranch: 'main' });
  db.updateProject(p.id, { settings });
  const pm = db.createAgent({ projectId: p.id, handle: 'pm', role: 'lead', isLead: true, permissionMode: 'manual', personaNotes: '' });
  const dev = db.createAgent({ projectId: p.id, handle: 'dev', role: 'backend', permissionMode: 'manual', personaNotes: '' });
  const human = [];
  const sent = [];
  const messaging = { notifyHuman: (_p, b) => human.push(b), send: (m) => sent.push(m) };
  const paused = [];
  const session = (taskKey, tokens) => {
    for (const end = Date.now() + 2; Date.now() < end; ); // distinct start times
    const s = db.startSession({ agentId: dev.id, claudeSessionId: `c-${Math.random()}`, worktreePath: '/tmp/wt', branch: 'b', taskKey });
    db.setSessionUsage(s.id ?? s, { inputTokens: tokens, outputTokens: 0, cacheReadTokens: 5e6, cacheCreationTokens: 0, turns: 1, contextTokens: 0 });
  };
  const check = () => enforceBudgets(db, messaging, db.getAgent(dev.id), (a) => paused.push(a.handle));
  return { db, p, dev, pm, human, sent, paused, session, check, setTask: (k) => db.updateAgent(dev.id, { taskKey: k }) };
}

test('task budget: counts every session of the task, ignores cache reads, and acts once per level', () => {
  const t = setup({ taskTokenBudget: 1000 });
  t.setTask('K-1');
  t.session('K-1', 400);
  assert.deepEqual(t.check(), [], 'under budget (cache reads do not count)');
  t.session('K-1', 700); // a second session of the same task pushes it over
  const hit = t.check();
  assert.equal(hit.length, 1);
  assert.match(t.human[0], /K-1 used 1k tokens \(budget 1k\)/);
  assert.equal(t.sent[0].to, 'pm');
  assert.deepEqual(t.paused, ['dev']);

  assert.deepEqual(t.check(), [], 'same level: not asked again after a restart');
  t.session('K-1', 1000); // now 2100 >= 2x
  assert.equal(t.check().length, 1);
  assert.equal(t.paused.length, 2);

  t.setTask('K-2');
  t.session('K-2', 10);
  assert.deepEqual(t.check(), [], 'another task starts fresh');
});

test('session budget: only the current session counts', () => {
  const t = setup({ agentTokenBudget: 500 });
  t.session(null, 600);
  assert.equal(t.check().length, 1);
  assert.match(t.human[0], /session used/);
  t.session(null, 100); // a fresh session after the restart is under budget
  assert.deepEqual(t.check(), []);
});

test('no budgets set: nothing happens', () => {
  const t = setup({});
  t.setTask('K-1');
  t.session('K-1', 9e9);
  assert.deepEqual(t.check(), []);
  assert.equal(t.human.length, 0);
});
