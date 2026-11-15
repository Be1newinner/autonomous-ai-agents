import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { FakeJira } from '@crew/jira/testing';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-jira-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

// A repo with one project skill, and a Claude config dir with one user skill.
const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
mkdirSync(join(repo, '.claude/skills/deploy'), { recursive: true });
writeFileSync(join(repo, '.claude/skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: Deploy the app\n---\n');
execFileSync('git', ['-C', repo, 'add', '.']);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '-m', 'init']);
const claudeDir = join(tmp, 'claude');
mkdirSync(join(claudeDir, 'skills/notes'), { recursive: true });
writeFileSync(join(claudeDir, 'skills/notes/SKILL.md'), '---\nname: notes\ndescription: Take notes\n---\n');

const fake = new FakeJira({
  users: [
    { email: 'lead@x.io', token: 'tl', accountId: 'acc-lead', displayName: 'Lead Bot', admin: true },
    { email: 'nova@x.io', token: 'tn', accountId: 'acc-nova', displayName: 'Nova Bot' },
    { email: 'orion@x.io', token: 'to', accountId: 'acc-orion', displayName: 'Orion Bot' },
  ],
});

let cfg: ReturnType<typeof loadConfig>;
let hub: ReturnType<typeof createHub>;
let base = '';

before(async () => {
  await fake.start();
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir });
  await new Promise<void>((r) => hub.server.listen(0, '127.0.0.1', () => r()));
  cfg.port = (hub.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${cfg.port}`;
});
after(async () => {
  await hub.close();
  await fake.stop();
});

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + '/api' + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const tool = (token: string, name: string, body: unknown = {}) =>
  fetch(`${base}/internal/mcp/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-crew-agent-token': token },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const hook = (token: string, event: string, body: unknown = {}) =>
  fetch(`${base}/internal/hooks/${event}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-crew-agent-token': token },
    body: JSON.stringify(body),
  }).then((r) => r.json());
const launch = (handle: string) => JSON.parse(readFileSync(join(process.env.CREW_HOME!, `fake-${handle}.json`), 'utf8'));
async function waitFor<T>(fn: () => T | undefined | false | null, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('crew.json, skills, models, Jira tools and task switching', async () => {
  // Pre-existing crew.json in the repo defines the team; Crew adopts it.
  writeFileSync(
    join(repo, 'crew.json'),
    JSON.stringify({
      version: 1,
      worktrees: { setup: ['echo hello-from-setup', 'touch made-by-setup'] },
      defaults: { subagentModel: 'haiku' },
      agents: [
        { handle: 'atlas', role: 'planner', lead: true, model: 'opus' },
        { handle: 'nova', role: 'frontend', skills: ['deploy'], onlySelectedSkills: true },
      ],
    }),
  );
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.deepEqual(p.agents.map((a: { handle: string }) => a.handle), ['atlas', 'nova']);
  assert.equal(p.settings.defaultSubagentModel, 'haiku');
  assert.equal(p.config.exists, true);

  // Adding an agent in the UI writes it back to crew.json.
  const orion = (await api('POST', `/projects/${p.id}/agents`, { handle: 'orion', role: 'backend', subagentModel: 'sonnet' })).body;
  await waitFor(() => JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8')).agents.some((a: { handle: string }) => a.handle === 'orion'));

  // Editing crew.json and reloading updates agents.
  const file = JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8'));
  file.agents.find((a: { handle: string }) => a.handle === 'orion').skills = ['notes'];
  writeFileSync(join(repo, 'crew.json'), JSON.stringify(file));
  const reloaded = (await api('POST', `/projects/${p.id}/config/reload`)).body;
  assert.deepEqual(reloaded.agents.find((a: { handle: string }) => a.handle === 'orion').skills, ['notes']);
  writeFileSync(join(repo, 'crew.json'), '{ broken');
  assert.match((await api('POST', `/projects/${p.id}/config/reload`)).body.config.error, /not valid JSON/);
  writeFileSync(join(repo, 'crew.json'), JSON.stringify(file));
  assert.equal((await api('POST', `/projects/${p.id}/config/reload`)).body.config.error, null);

  // Skills list shows project + user skills and who uses them.
  const skills = (await api('GET', `/projects/${p.id}/skills`)).body;
  assert.deepEqual(
    skills.map((s: { name: string; source: string; agents: string[] }) => `${s.source}:${s.name}:${s.agents.join('+')}`),
    ['project:deploy:nova', 'user:notes:orion'],
  );

  // Jira: connect project (admin) and agents (own accounts).
  assert.equal((await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'shop', email: 'lead@x.io', token: 'bad' })).status, 400);
  const s1 = fake.addIssue({ summary: 'Login page', description: 'Email + password form.', priority: 'High' });
  const s2 = fake.addIssue({ summary: 'Orders API' });
  const s3 = fake.addIssue({ summary: 'Billing page' });
  const conn = await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'shop', email: 'lead@x.io', token: 'tl' });
  assert.equal(conn.status, 200, JSON.stringify(conn.body));
  assert.equal(conn.body.jira.projectKey, 'SHOP');
  assert.equal(conn.body.connectedAs, 'Lead Bot');
  await waitFor(() => JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8')).jira?.projectKey === 'SHOP');
  assert.doesNotMatch(readFileSync(join(repo, 'crew.json'), 'utf8'), /"tl"|lead@x\.io/, 'no secrets or emails in crew.json');
  assert.equal((await api('GET', `/projects/${p.id}/tasks`)).body.tasks.length, 3);

  const nova = p.agents.find((a: { handle: string }) => a.handle === 'nova');
  const atlas = p.agents.find((a: { handle: string }) => a.handle === 'atlas');
  assert.equal((await api('PUT', `/agents/${nova.id}/jira`, { email: 'nova@x.io', token: 'tn' })).body.jira.accountId, 'acc-nova');
  assert.equal((await api('PUT', `/agents/${orion.id}/jira`, { email: 'nova@x.io', token: 'tn' })).status, 409, 'one Jira account per agent');
  await api('PUT', `/agents/${orion.id}/jira`, { email: 'orion@x.io', token: 'to' });

  // Start the lead (no setup marker yet: setup runs first).
  await api('POST', `/agents/${atlas.id}/start`, {});
  const la = await waitFor(() => launch('atlas'));
  assert.ok(existsSync(join(la.cwd, 'made-by-setup')), 'setup command ran in the worktree');
  assert.match(hub.agents.scrollback(atlas.id), /hello-from-setup/);
  assert.equal(la.args[la.args.indexOf('--model') + 1], 'opus');
  const tA = la.env.CREW_SESSION_TOKEN;

  await api('POST', `/agents/${nova.id}/start`, {});
  const ln = await waitFor(() => launch('nova'));
  const tN = ln.env.CREW_SESSION_TOKEN;
  const settings = JSON.parse(readFileSync(ln.args[ln.args.indexOf('--settings') + 1], 'utf8'));
  assert.ok(settings.permissions.allow.includes('Skill(deploy)'));
  assert.deepEqual(settings.skillOverrides, { notes: 'off' }, 'only selected skills');
  assert.ok(settings.permissions.ask.includes('Edit(~/.claude/skills/**)'));
  const prompt = ln.args[ln.args.indexOf('--append-system-prompt') + 1];
  assert.match(prompt, /`deploy`: Deploy the app/);
  assert.match(prompt, /jira_my_tasks/);
  // Subagent model comes from the project default (env is recorded by the fake claude only for CREW_ vars, so check settings path instead).
  for (const t of [tA, tN]) await hook(t, 'SessionStart', {});

  // Manifests decide which tools each agent sees.
  const manifest = (t: string) => fetch(`${base}/internal/manifest`, { headers: { 'x-crew-agent-token': t } }).then((r) => r.json());
  assert.deepEqual(await manifest(tA), { handle: 'atlas', isLead: true, jira: true, ownJira: false, pm: null });
  assert.deepEqual(await manifest(tN), { handle: 'nova', isLead: false, jira: true, ownJira: true, pm: 'atlas' }, 'nova asks the PM, not the human');

  // Lead browses and assigns.
  assert.match((await tool(tA, 'jira_backlog')).body.text, new RegExp(`${s1} \\[To Do\\] \\(High, Task\\) Login page \\(assignee: unassigned\\)`));
  assert.equal((await tool(tN, 'jira_backlog')).status, 403);
  assert.equal((await tool(tA, 'jira_assign', { key: s1, agent: 'atlas' })).status, 400, 'lead has no own Jira account');
  const assigned = await tool(tA, 'jira_assign', { key: s1, agent: 'nova', note: 'Use the design system.', acceptance: ['Uses the design system'], scope: ['src/ui'] });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.equal(fake.issues.get(s1)!.assignee, 'acc-nova');
  const inbox = hub.db.inbox(p.id, 'nova', { unreadOnly: true });
  assert.match(inbox.at(-1)!.body, new RegExp(`assigned you ${s1}[\\s\\S]*design system[\\s\\S]*jira_start`));

  // Acceptance criteria are required, stored with the task, and shown to the developer.
  const refused = await tool(tA, 'jira_assign', { key: s2, agent: 'nova' });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /no acceptance criteria/);
  assert.deepEqual(hub.db.getTaskMeta(p.id, s1), { acceptance: ['Uses the design system'], scope: ['src/ui'] });
  assert.match(inbox.at(-1)!.body, /Acceptance criteria:\n- Uses the design system[\s\S]*Scope: src\/ui/);

  // Worker sees its tasks; can't start someone else's; starts its own.
  assert.match((await tool(tN, 'jira_my_tasks')).body.text, new RegExp(`^${s1} \\[To Do\\]`));
  assert.equal((await tool(tN, 'jira_start', { key: s2 })).status, 403);
  assert.equal((await tool(tN, 'jira_start', { key: 'OTHER-1' })).status, 400);
  const started = await tool(tN, 'jira_start', { key: s1 });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.match(started.body.text, /End your turn now/);
  assert.equal(fake.issues.get(s1)!.status, 'In Progress');
  assert.match(String((fake.issues.get(s1)!.comments.at(-1)!.body as { content: { content: { text: string }[] }[] }).content[0]!.content[0]!.text), /crew\/nova\/SHOP-1/);

  // End of turn -> Crew restarts nova in the SHOP-1 worktree with the ticket as its first prompt.
  assert.equal((await hook(tN, 'Stop', {})).output, null);
  const switched = await waitFor(() => {
    const l = launch('nova');
    return l.env.CREW_SESSION_TOKEN !== tN && l;
  });
  assert.ok(switched.cwd.endsWith(`/nova/${s1}`), switched.cwd);
  assert.match(switched.args.at(-1), new RegExp(`working on ${s1}[\\s\\S]*${s1}: Login page[\\s\\S]*Email \\+ password form`));
  const tN2 = switched.env.CREW_SESSION_TOKEN;
  await hook(tN2, 'SessionStart', {});

  // Workers can't close issues, but can send them to review.
  assert.equal((await tool(tN2, 'jira_transition', { key: s1, to: 'Done' })).status, 403);
  const rv = await tool(tN2, 'jira_transition', { key: s1, to: 'in review', report: { summary: 'Implemented the change', verification: 'ran the tests', criteria: [{ criterion: 'Uses the design system', met: true, evidence: 'src/ui/Login.tsx' }] } });
  assert.match(rv.body.text ?? JSON.stringify(rv.body), /now "In Review"/);
  assert.equal((await tool(tA, 'jira_transition', { key: s1, to: 'Done' })).status, 200, 'the Lead can close');

  // The human assigns from the Board.
  assert.equal((await api('POST', `/projects/${p.id}/tasks/${s2}/assign`, { agentId: orion.id })).status, 200);
  assert.equal(fake.issues.get(s2)!.assignee, 'acc-orion');
  assert.match(hub.db.inbox(p.id, 'orion', { unreadOnly: true }).at(-1)!.body, new RegExp(`assigned you ${s2}`));

  // Someone assigns in Jira directly: the next sync tells the agent.
  await hub.jira.sync(p.id);
  fake.issues.get(s3)!.assignee = 'acc-orion';
  await hub.jira.sync(p.id);
  assert.match(hub.db.inbox(p.id, 'orion', { unreadOnly: true }).at(-1)!.body, new RegExp(`You were assigned ${s3} in Jira`));
  const tasks = (await api('GET', `/projects/${p.id}/tasks`)).body.tasks;
  assert.equal(tasks.find((t: { key: string }) => t.key === s3).agentId, orion.id);

  await api('POST', `/projects/${p.id}/stop-all`);
});
