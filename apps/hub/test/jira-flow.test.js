// The Jira work loop for developers: an own Jira account is required, the next
// assigned issue is picked automatically, and the Project Manager hears about
// finished work and free developers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeJira } from '@crew/jira/testing';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-jflow-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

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
  await hub.close();
  await fake.stop();
});

async function api(method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const internal = (token, path, body = {}) =>
  fetch(`${base}/internal${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-crew-agent-token': token },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const launch = (handle) => {
  const f = join(process.env.CREW_HOME, `fake-${handle}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const REPORT = { summary: 'Implemented the change', verification: 'ran the tests by hand', criteria: [] };
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('developers need their own Jira account, then pick and finish tasks on their own', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.equal((await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'SHOP', email: 'pm@x.io', token: 'tp' })).status, 200);
  const pm = p.agents.find((a) => a.isLead);

  // A developer without a Jira account can be created (e.g. from crew.json) but can't work.
  const nova = (await api('POST', `/projects/${p.id}/agents`, { handle: 'nova', role: 'frontend' })).body;
  const blocked = await api('POST', `/agents/${nova.id}/start`, {});
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /needs its own Jira account/);

  // A bad token never leaves a half-created developer behind.
  const bad = await api('POST', `/projects/${p.id}/agents`, { handle: 'orion', role: 'backend', jira: { email: 'orion@x.io', token: 'nope' } });
  assert.equal(bad.status, 400);
  assert.equal((await api('GET', `/projects/${p.id}`)).body.agents.some((a) => a.handle === 'orion'), false);

  const orion = (await api('POST', `/projects/${p.id}/agents`, { handle: 'orion', role: 'backend', jira: { email: 'orion@x.io', token: 'to' } })).body;
  assert.equal(orion.jira.displayName, 'Orion Bot');

  // Two issues assigned in Jira; starting picks the higher-priority one.
  const low = fake.addIssue({ summary: 'Tidy logs', priority: 'Low', assignee: 'acc-orion' });
  const high = fake.addIssue({ summary: 'Orders API', priority: 'High', assignee: 'acc-orion', description: 'Paginate orders.' });
  fake.addIssue({ summary: 'Not mine', priority: 'Highest' });
  const started = await api('POST', `/agents/${orion.id}/start`, {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.pickedTask, high);
  assert.equal(fake.issues.get(high).status, 'In Progress');
  const l1 = await waitFor(() => launch('orion'));
  assert.ok(l1.cwd.endsWith(`/orion/${high}`), l1.cwd);
  assert.match(l1.args.at(-1), /Orders API[\s\S]*Paginate orders/);
  const t1 = l1.env.CREW_SESSION_TOKEN;
  await internal(t1, '/hooks/SessionStart');

  // Finishing: move to review -> PM is told, and the next issue is started.
  // Handing over without a completion report is refused and nothing moves.
  const noReport = await internal(t1, '/mcp/jira_transition', { key: high, to: 'In Review' });
  assert.equal(noReport.status, 422, JSON.stringify(noReport.body));
  assert.match(noReport.body.error, /completion report/);
  assert.equal(fake.issues.get(high).status, 'In Progress');

  // Finishing: move to review with a report -> PM gets the report, and the next issue is started.
  const done1 = await internal(t1, '/mcp/jira_transition', { key: high, to: 'In Review', report: REPORT });
  assert.equal(done1.status, 200, JSON.stringify(done1.body));
  assert.equal(hub.db.getTaskState(p.id, high).report.summary, REPORT.summary);
  assert.match(done1.body.text, new RegExp(`Your next task is ${low}`));
  assert.equal(fake.issues.get(low).status, 'In Progress');
  const pmInbox = () => hub.db.inbox(p.id, pm.handle, { unreadOnly: true }).map((m) => m.body).join('\n');
  assert.match(pmInbox(), new RegExp(`@orion moved ${high} to "In Review"`));
  assert.match(pmInbox(), /Their completion report:\nSummary: Implemented the change\nVerification: ran the tests by hand/);
  assert.match(pmInbox(), /call merge_task \(agent "orion"/);

  // End of turn -> restarted in the next issue's worktree.
  await internal(t1, '/hooks/Stop');
  const l2 = await waitFor(() => {
    const l = launch('orion');
    return l && l.env.CREW_SESSION_TOKEN !== t1 && l;
  });
  assert.ok(l2.cwd.endsWith(`/orion/${low}`), l2.cwd);
  const t2 = l2.env.CREW_SESSION_TOKEN;
  await internal(t2, '/hooks/SessionStart');

  // Last one done -> PM hears the developer is free.
  const done2 = await internal(t2, '/mcp/jira_transition', { key: low, to: 'In Review', report: REPORT });
  assert.match(done2.body.text, /no more open issues/);
  assert.match(pmInbox(), /@orion has no more open Jira issues/);
  assert.match((await internal(t2, '/mcp/jira_next_task')).body.text, /No open issues are assigned to you/);

  // Developers still can't close issues.
  assert.equal((await internal(t2, '/mcp/jira_transition', { key: low, to: 'Done' })).status, 403);
  await api('POST', `/projects/${p.id}/stop-all`);
});

test('autoPickTasks=false: starting does not pick a task', async () => {
  const repo2 = join(tmp, 'repo2');
  execFileSync('git', ['init', '-q', '-b', 'main', repo2]);
  execFileSync('git', ['-C', repo2, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const p = (await api('POST', '/projects', { repoPath: repo2 })).body;
  await api('PATCH', `/projects/${p.id}`, { settings: { autoPickTasks: false } });
  await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'SHOP', email: 'pm@x.io', token: 'tp' });
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'orion2', role: 'backend', jira: { email: 'orion@x.io', token: 'to' } })).body;
  fake.addIssue({ summary: 'Waiting', assignee: 'acc-orion' });
  const r = await api('POST', `/agents/${dev.id}/start`, {});
  assert.equal(r.body.pickedTask, null);
  assert.ok((await waitFor(() => launch('orion2'))).cwd.endsWith('/orion2/local-orion2'));
  await api('POST', `/projects/${p.id}/stop-all`);
});
