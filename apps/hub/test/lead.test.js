// The project's main CLI: a Lead (@pm) is created with every project and
// started when the project is opened in the UI.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-lead-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

function makeRepo(name, crewJson) {
  const repo = join(tmp, name);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  if (crewJson) writeFileSync(join(repo, 'crew.json'), JSON.stringify(crewJson));
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return repo;
}

let cfg;
let hub;
let base;

before(async () => {
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  cfg.port = hub.server.address().port;
  base = `http://127.0.0.1:${cfg.port}/api`;
});
after(() => hub.close());

async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

const launchFile = (handle) => join(process.env.CREW_HOME, `fake-${handle}.json`);

test('a new project gets a Project Manager Lead, saved to crew.json', async () => {
  const repo = makeRepo('plain');
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.deepEqual(
    p.agents.map((a) => [a.handle, a.role, a.isLead]),
    [['project-manager', 'project-manager', true]],
  );
  await waitFor(() => JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8')).agents.some((a) => a.handle === 'project-manager' && a.lead));
});

test('opening the project starts the Lead once, as the main CLI', async () => {
  const p = (await api('POST', '/projects', { repoPath: makeRepo('open') })).body;
  const pm = p.agents[0];

  const first = await api('POST', `/projects/${p.id}/open`);
  assert.equal(first.status, 200);
  assert.equal(first.body.leadId, pm.id);
  assert.equal(first.body.leadStarted, true);
  const launch = await waitFor(() => existsSync(launchFile('project-manager')) && JSON.parse(readFileSync(launchFile('project-manager'), 'utf8')));
  assert.match(launch.args[launch.args.indexOf('--append-system-prompt') + 1], /You are the Project Manager/);
  assert.equal(launch.args.includes('-p'), false, 'starts idle: no prompt is sent to the model');

  const again = await api('POST', `/projects/${p.id}/open`);
  assert.equal(again.body.leadStarted, false, 'already running');
  assert.equal(hub.agents.isRunning(pm.id), true);
  await api('POST', `/projects/${p.id}/stop-all`);
});

test('autoStartLead=false keeps the Lead stopped; a Lead from crew.json is kept', async () => {
  const repo = makeRepo('custom', {
    version: 1,
    defaults: { autoStartLead: false },
    agents: [{ handle: 'atlas', role: 'planner', lead: true }],
  });
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.deepEqual(p.agents.map((a) => a.handle), ['atlas'], 'no extra Project Manager when crew.json names a Lead');
  assert.equal(p.settings.autoStartLead, false);

  const opened = await api('POST', `/projects/${p.id}/open`);
  assert.equal(opened.body.leadStarted, false);
  assert.equal(hub.agents.isRunning(p.agents[0].id), false);

  // Removing the Lead: opening the project brings a new one back.
  await api('DELETE', `/agents/${p.agents[0].id}`);
  const reopened = await api('POST', `/projects/${p.id}/open`);
  assert.equal(reopened.body.agents.find((a) => a.isLead).handle, 'project-manager');
});

test('any agent can be made the Project Manager; the old Lead becomes a developer', async () => {
  const p = (await api('POST', '/projects', { repoPath: makeRepo('handover') })).body;
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev1', role: 'frontend' })).body;
  const r = await api('PATCH', `/agents/${dev.id}`, { isLead: true });
  assert.equal(r.status, 200);
  const agents = (await api('GET', `/projects/${p.id}`)).body.agents;
  assert.deepEqual(
    agents.map((a) => [a.handle, a.isLead]),
    [['project-manager', false], ['dev1', true]],
  );
  assert.equal((await api('PATCH', `/agents/${dev.id}`, { isLead: false })).status, 400, 'pick a new Lead instead of removing one');
});
