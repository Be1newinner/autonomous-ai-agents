// Developers start from the Project Manager's branch unless a branch is picked
// for them; "reset" clears Crew's configuration for a project but never code.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-pmbranch-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g(repo, 'commit', '-q', '--allow-empty', '-m', 'init');

let cfg, hub, base;
before(async () => {
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  cfg.port = hub.server.address().port;
  base = `http://127.0.0.1:${cfg.port}`;
});
after(() => hub.close());

async function api(method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const launch = (h) => {
  const f = join(process.env.CREW_HOME, `fake-${h}.json`);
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

test("developers without a picked branch start from the Project Manager's branch", async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const pm = p.agents.find((a) => a.isLead);
  await api('POST', `/agents/${pm.id}/start`, {});
  const pmWt = (await waitFor(() => launch('project-manager'))).cwd;

  // The PM sets up an epic branch with a commit; developers should build on it.
  g(pmWt, 'switch', '-q', '-c', 'epic/checkout');
  writeFileSync(join(pmWt, 'PLAN.md'), 'plan\n');
  g(pmWt, 'add', 'PLAN.md');
  g(pmWt, 'commit', '-q', '-m', 'epic plan');
  const epicHead = g(pmWt, 'rev-parse', 'HEAD');
  assert.equal((await api('GET', `/projects/${p.id}/branches`)).body.leadBranch, 'epic/checkout');

  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev1', role: 'backend' })).body;
  assert.equal(dev.baseBranch, null, 'no branch needed to create or start');
  await api('POST', `/agents/${dev.id}/start`, {});
  const l = await waitFor(() => launch('dev1'));
  assert.equal(g(l.cwd, 'rev-parse', 'HEAD'), epicHead, "started from the PM's branch");
  assert.match(l.args[l.args.indexOf('--append-system-prompt') + 1], /created from `epic\/checkout`/);

  // An explicitly picked branch wins.
  const dev2 = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev2', role: 'qa', baseBranch: 'main' })).body;
  await api('POST', `/agents/${dev2.id}/start`, {});
  const l2 = await waitFor(() => launch('dev2'));
  assert.equal(g(l2.cwd, 'rev-parse', 'HEAD'), g(repo, 'rev-parse', 'main'));
  await api('POST', `/projects/${p.id}/stop-all`);

  // ---- reset --------------------------------------------------------------------
  await api('PATCH', `/projects/${p.id}`, { settings: { autoPickTasks: false, worktreeSetup: ['make deps'] } });
  await api('POST', `/projects/${p.id}/messages`, { to: 'dev1', body: 'hello' });
  assert.equal((await api('POST', `/projects/${p.id}/reset`, {})).status, 400, 'pick something to reset');

  const reset = (await api('POST', `/projects/${p.id}/reset`, { settings: true, agents: true, history: true })).body;
  assert.deepEqual(reset.agents.map((a) => [a.handle, a.isLead]), [['project-manager', true]], 'fresh Project Manager only');
  assert.notEqual(reset.agents[0].id, pm.id);
  assert.equal(reset.settings.autoPickTasks, true);
  assert.deepEqual(reset.settings.worktreeSetup, []);
  assert.equal((await api('GET', `/projects/${p.id}/messages`)).body.length, 0);
  const file = JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8'));
  assert.deepEqual(file.agents.map((a) => a.handle), ['project-manager'], 'crew.json rewritten');
  assert.ok(existsSync(l.cwd) && existsSync(pmWt), 'worktrees (code) are kept');
  assert.ok(g(repo, 'branch', '--list', 'epic/checkout'), 'branches are kept');
});
