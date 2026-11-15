// Rhythm mode: developers work in rounds. A developer that finishes waits for the others
// (no next task), the PM keeps merging, and once every developer's task is merged the PM is
// restarted in a fresh session with a brief for the next round.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeJira } from '@crew/jira/testing';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-rhythm-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { roundPrompt, humanPrompts } = await import('../src/rhythm.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

const fake = new FakeJira({
  users: [
    { email: 'pm@x.io', token: 'tp', accountId: 'acc-pm', displayName: 'PM Bot', admin: true },
    { email: 'orion@x.io', token: 'to', accountId: 'acc-orion', displayName: 'Orion Bot' },
    { email: 'vega@x.io', token: 'tv', accountId: 'acc-vega', displayName: 'Vega Bot' },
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
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}
const report = (what) => ({ summary: `${what}: implemented`, verification: 'ran its test', criteria: [] });

test('the round brief carries what the next PM session needs', () => {
  const p = roundPrompt({
    round: 3,
    jira: true,
    merged: [{ key: 'SHOP-1', handle: 'orion' }],
    developers: [
      { handle: 'orion', role: 'backend', status: null },
      { handle: 'vega', role: 'frontend', status: 'SHOP-2 is in review, not merged yet' },
    ],
    human: ['Build the checkout flow'],
    lastWords: 'All merged.',
  });
  assert.match(p, /Round 3 starts/);
  assert.match(p, /- SHOP-1 by @orion/);
  assert.match(p, /@orion \(backend\): free/);
  assert.match(p, /@vega \(frontend\): SHOP-2 is in review/);
  assert.match(p, /- Build the checkout flow/);
  assert.match(p, /jira_assign/);
  assert.match(roundPrompt({ round: 2, jira: false, merged: [], developers: [], human: [], lastWords: '' }), /end_round/);

  const jsonl = [
    { type: 'user', message: { content: 'Build the checkout flow' } },
    { type: 'user', message: { content: '[crew] @orion moved SHOP-1 to review' } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'On it.' }] } },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n');
  assert.deepEqual(humanPrompts(jsonl), ['Build the checkout flow']);
});

test('developers wait for each other; the PM restarts fresh once every task is merged', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.equal((await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'SHOP', email: 'pm@x.io', token: 'tp' })).status, 200);
  const pm = p.agents.find((a) => a.isLead);

  // end_round needs rhythm mode.
  await api('POST', `/agents/${pm.id}/start`, {});
  const pl0 = await waitFor(() => launch(pm.handle));
  assert.equal((await internal(pl0.env.CREW_SESSION_TOKEN, '/mcp/end_round')).status, 400);

  assert.equal((await api('PATCH', `/projects/${p.id}`, { settings: { rhythm: true, reviewBeforeMerge: false } })).status, 200);
  await waitFor(() => JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8')).team?.rhythm === true);

  const orion = (await api('POST', `/projects/${p.id}/agents`, { handle: 'orion', role: 'backend', jira: { email: 'orion@x.io', token: 'to' } })).body;
  const vega = (await api('POST', `/projects/${p.id}/agents`, { handle: 'vega', role: 'frontend', jira: { email: 'vega@x.io', token: 'tv' } })).body;
  const o1 = fake.addIssue({ summary: 'Orders API', priority: 'High', assignee: 'acc-orion' });
  const o2 = fake.addIssue({ summary: 'Orders export', priority: 'Low', assignee: 'acc-orion' });
  const v1 = fake.addIssue({ summary: 'Orders page', priority: 'High', assignee: 'acc-vega' });

  // The PM restarts so its system prompt includes rhythm mode.
  await api('POST', `/agents/${pm.id}/stop`);
  await api('POST', `/agents/${pm.id}/start`, {});
  const pl = await waitFor(() => {
    const l = launch(pm.handle);
    return l && l.env.CREW_SESSION_TOKEN !== pl0.env.CREW_SESSION_TOKEN && l;
  });
  const tPm = pl.env.CREW_SESSION_TOKEN;
  await internal(tPm, '/hooks/SessionStart');
  assert.match(pl.args[pl.args.indexOf('--append-system-prompt') + 1], /## Rhythm mode[\s\S]*fresh session/);

  // Everyone starts together.
  assert.equal((await api('POST', `/agents/${orion.id}/start`, {})).body.pickedTask, o1);
  assert.equal((await api('POST', `/agents/${vega.id}/start`, {})).body.pickedTask, v1);
  const tO = (await waitFor(() => launch('orion'))).env.CREW_SESSION_TOKEN;
  const tV = (await waitFor(() => launch('vega'))).env.CREW_SESSION_TOKEN;
  await internal(tO, '/hooks/SessionStart');
  await internal(tV, '/hooks/SessionStart');

  // Orion finishes first: no next task, it waits; the PM hears where the round stands.
  const done = await internal(tO, '/mcp/jira_transition', { key: o1, to: 'In Review', report: report('Orders API') });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.match(done.body.text, /Rhythm mode[\s\S]*end your turn now and wait/);
  assert.equal(fake.issues.get(o2).status, 'To Do');
  const pmInbox = () => hub.db.inbox(p.id, pm.handle, { unreadOnly: true }).map((m) => m.body).join('\n');
  assert.match(pmInbox(), new RegExp(`Round 1: 1 of 2 developers have handed over\\. Still working: @vega \\(${v1}\\)`));

  // A waiting developer that restarts doesn't grab more work either.
  await internal(tO, '/hooks/Stop');
  const restarted = await api('POST', `/agents/${orion.id}/start`, {});
  assert.equal(restarted.body.pickedTask, undefined);

  // The PM merges Orion's task: Vega is still working, so the round goes on.
  assert.match((await internal(tPm, '/mcp/merge_task', { agent: 'orion', task_key: o1 })).body.text, /merged/i);
  await internal(tPm, '/hooks/Stop');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(launch(pm.handle).env.CREW_SESSION_TOKEN, tPm, 'PM not restarted while a developer is working');

  // Vega finishes, the PM merges it and ends its turn: round 2 starts in a fresh PM session.
  assert.equal((await internal(tV, '/mcp/jira_transition', { key: v1, to: 'In Review', report: report('Orders page') })).status, 200);
  await internal(tPm, '/hooks/UserPromptSubmit', { prompt: 'review' });
  assert.match((await internal(tPm, '/mcp/merge_task', { agent: 'vega', task_key: v1 })).body.text, /merged/i);
  await internal(tPm, '/hooks/Stop');
  const next = await waitFor(() => {
    const l = launch(pm.handle);
    return l && l.env.CREW_SESSION_TOKEN !== tPm && l;
  });
  assert.ok(next.args.includes('--session-id') && !next.args.includes('--resume'), 'a fresh conversation, not a resume');
  const brief = next.args.at(-1);
  assert.match(brief, /Round 2 starts/);
  assert.match(brief, new RegExp(`- ${o1} by @orion[\\s\\S]*- ${v1} by @vega`));
  assert.match(brief, /@orion \(backend\): free/);
  assert.match(brief, /give every free developer one task/);

  // The PM can also close a round by hand.
  const tPm2 = next.env.CREW_SESSION_TOKEN;
  await internal(tPm2, '/hooks/SessionStart');
  assert.match((await internal(tPm2, '/mcp/end_round')).body.text, /Round 2 is closed[\s\S]*round 3/);

  await api('POST', `/projects/${p.id}/stop-all`);
});
