// End to end through the real Hub, a fake Jira, fake Claude processes and real git:
// the Project Manager assigns a task with acceptance criteria and scope, the developer starts it,
// is refused until it is complete (report, then checks), hands it over, the PM merges it
// (pre-merge review + checks on the merged branch), and the developer moves on to its next task.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeJira } from '@crew/jira/testing';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-e2e-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g(repo, 'commit', '-q', '--allow-empty', '-m', 'init');

const fake = new FakeJira({
  users: [
    { email: 'pm@x.io', token: 'tp', accountId: 'acc-pm', displayName: 'PM Bot', admin: true },
    { email: 'orion@x.io', token: 'to', accountId: 'acc-orion', displayName: 'Orion Bot' },
  ],
});

let cfg, hub, base;
before(async () => {
  await fake.start();
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  cfg.port = hub.server.address().port;
  base = `http://127.0.0.1:${cfg.port}`;
});
after(async () => {
  delete process.env.FAKE_REVIEW_VERDICT;
  await hub.close();
  await fake.stop();
});

const api = async (method, path, body) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await res.text();
  return { status: res.status, body: t ? JSON.parse(t) : null };
};
const call = async (token, kind, name, body = {}) => {
  const res = await fetch(`${base}/internal/${kind}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-crew-agent-token': token }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const tool = (token, name, body) => call(token, 'mcp', name, body);
const hook = (token, name) => call(token, 'hooks', name);
const launch = (handle) => {
  const f = join(process.env.CREW_HOME, `fake-${handle}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('assign → start → refused → hand over → review → merge → next task', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.equal((await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'SHOP', email: 'pm@x.io', token: 'tp' })).status, 200);
  await api('PATCH', `/projects/${p.id}`, { settings: { verifyCommands: ['test -f done.txt'], maxAttempts: 3 } });
  const pm = (await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.isLead);
  const orion = (await api('POST', `/projects/${p.id}/agents`, { handle: 'orion', role: 'backend', jira: { email: 'orion@x.io', token: 'to' } })).body;

  await api('POST', `/agents/${pm.id}/start`, {});
  const pmLaunch = await waitFor(() => launch(pm.handle));
  const pmToken = pmLaunch.env.CREW_SESSION_TOKEN;
  await hook(pmToken, 'SessionStart');

  // The PM assigns the first task with checkable criteria and a scope; the second one waits in orion's queue.
  const first = fake.addIssue({ summary: 'Add done marker', priority: 'High' });
  const second = fake.addIssue({ summary: 'Follow-up', priority: 'Low' });
  const assigned = await tool(pmToken, 'jira_assign', { key: first, agent: 'orion', acceptance: ['Adds done.txt', 'run: test -f done.txt'], scope: ['done.txt'] });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.equal((await tool(pmToken, 'jira_assign', { key: second, agent: 'orion', acceptance: ['Does the follow-up'] })).status, 200);

  // Orion starts and picks the first task (higher priority) in its own worktree.
  const started = await api('POST', `/agents/${orion.id}/start`, {});
  assert.equal(started.body.pickedTask, first);
  const l1 = await waitFor(() => launch('orion'));
  const t1 = l1.env.CREW_SESSION_TOKEN;
  await hook(t1, 'SessionStart');
  assert.ok(l1.cwd.endsWith(`/orion/${first}`), l1.cwd);

  const report = { summary: 'Added the done marker file', verification: 'ran test -f done.txt', criteria: [{ criterion: 'Adds done.txt', met: true, evidence: 'done.txt' }] };

  // 1. No report: refused, and it counts as a bounce.
  const noReport = await tool(t1, 'jira_transition', { key: first, to: 'In Review' });
  assert.equal(noReport.status, 422);
  assert.match(noReport.body.error, /Attach a completion report/);

  // 2. A report, but the work isn't there yet: the project check (and the `run:` criterion) fail.
  const noWork = await tool(t1, 'jira_transition', { key: first, to: 'In Review', report });
  assert.equal(noWork.status, 422);
  assert.match(noWork.body.error, /test -f done\.txt/);
  assert.equal(hub.db.getTaskState(p.id, first).attempts, 2);
  assert.equal(fake.issues.get(first).status, 'In Progress', 'the issue did not move');

  // 3. Uncommitted work: refused until it is committed.
  writeFileSync(join(l1.cwd, 'done.txt'), 'done\n');
  const dirty = await tool(t1, 'jira_transition', { key: first, to: 'In Review', report });
  assert.equal(dirty.status, 422);
  assert.match(dirty.body.error, /uncommitted/i);

  // 4. Committed: it goes through. New code without a test only warns, so the human isn't blocked by default.
  g(l1.cwd, 'add', 'done.txt');
  g(l1.cwd, 'commit', '-q', '-m', 'add done marker');
  const handedOver = await tool(t1, 'jira_transition', { key: first, to: 'In Review', report });
  assert.equal(handedOver.status, 200, JSON.stringify(handedOver.body));
  assert.match(handedOver.body.text, new RegExp(`Your next task is ${second}`));
  assert.equal(fake.issues.get(first).status, 'In Review');
  // 3 bounces so far were: no report, failing check, uncommitted → escalated at the cap of 3.
  assert.equal(hub.db.getTaskState(p.id, first).escalated, true);

  const pmInbox = () => hub.db.inbox(p.id, pm.handle, { unreadOnly: false }).map((m) => m.body).join('\n');
  assert.match(pmInbox(), /Escalation:/);
  assert.match(pmInbox(), new RegExp(`@orion moved ${first} to "In Review"[\\s\\S]*Their completion report:[\\s\\S]*\\[met\\] Adds done\\.txt — done\\.txt`));

  // 5. The PM merges: review passes, the checks pass on the merged branch.
  process.env.FAKE_REVIEW_VERDICT = 'PASS';
  const merged = await tool(pmToken, 'merge_task', { agent: 'orion', task_key: first });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.match(merged.body.text, /Pre-merge review: passed\.\nChecks passed on the merged branch\.\nMerged /);
  assert.equal(existsSync(join(pmLaunch.cwd, 'done.txt')), true, 'the PM branch now has the work');
  assert.deepEqual([hub.db.getTaskState(p.id, first).attempts, hub.db.getTaskState(p.id, first).escalated], [0, false], 'a merge clears the bounces');
  assert.match(hub.db.inbox(p.id, 'orion', { unreadOnly: false }).map((m) => m.body).join('\n'), new RegExp(`${first} was merged into`));

  // 6. End of turn: orion restarts in the next task's worktree with its ticket.
  await hook(t1, 'Stop');
  const l2 = await waitFor(() => {
    const l = launch('orion');
    return l && l.env.CREW_SESSION_TOKEN !== t1 && l;
  });
  assert.ok(l2.cwd.endsWith(`/orion/${second}`), l2.cwd);

  // 7. The whole story is on the task's timeline, in order.
  const tl = (await api('GET', `/projects/${p.id}/tasks/${first}/timeline`)).body;
  const actions = tl.events.map((e) => e.action);
  const order = ['jira.assign', 'jira.start', 'task.verify-failed', 'task.escalated', 'jira.transition', 'task.review', 'task.merge'];
  let at = -1;
  for (const a of order) {
    const i = actions.indexOf(a, at + 1);
    assert.ok(i > at, `${a} after position ${at} in ${actions.join(', ')}`);
    at = i;
  }
  assert.equal(actions.filter((a) => a === 'task.verify-failed').length, 3);
  assert.equal(tl.state.report.summary, report.summary);

  // And it no longer needs the human.
  const needs = (await api('GET', `/projects/${p.id}/attention`)).body;
  assert.equal(needs.some((i) => i.taskKey === first), false);
  await api('POST', `/projects/${p.id}/stop-all`);
});
