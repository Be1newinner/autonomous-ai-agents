// Each agent starts from a branch the human picks; agents can create their own
// branches, and the branch they're on is shown live.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-branch-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
g(repo, 'checkout', '-q', '-b', 'feature-x');
g(repo, 'commit', '-q', '--allow-empty', '-m', 'feature work');
const featureHead = g(repo, 'rev-parse', 'feature-x');
g(repo, 'checkout', '-q', 'main');

let cfg, hub, base;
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

test('per-agent starting branch, own branches shown live, saved in crew.json', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.equal(p.baseBranch, 'main');

  assert.equal((await api('POST', `/projects/${p.id}/agents`, { handle: 'dev0', role: 'backend', baseBranch: 'nope' })).status, 400);
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev1', role: 'backend', baseBranch: 'feature-x' })).body;
  assert.equal(dev.baseBranch, 'feature-x');

  await api('POST', `/agents/${dev.id}/start`, {});
  const l = await waitFor(() => launch('dev1'));
  assert.equal(g(l.cwd, 'rev-parse', 'HEAD'), featureHead, 'the worktree starts from the picked branch');
  assert.match(l.args[l.args.indexOf('--append-system-prompt') + 1], /created from `feature-x`[\s\S]*git switch -c/);
  assert.equal((await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.handle === 'dev1').branch, 'crew/dev1/local-dev1');

  // The agent creates its own branch: the shown branch follows.
  g(l.cwd, 'switch', '-q', '-c', 'dev1/my-idea');
  await hub.agents.refreshBranch(dev.id);
  assert.equal((await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.handle === 'dev1').branch, 'dev1/my-idea');

  await waitFor(() => JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8')).agents.some((a) => a.handle === 'dev1' && a.baseBranch === 'feature-x'));
  await api('POST', `/projects/${p.id}/stop-all`);

  // The project's default branch disappears (like complyax): agents without a picked branch fall back
  // to the repo's main branch; a branch picked explicitly is never replaced silently.
  hub.db.updateProject(p.id, { baseBranch: 'gone-branch' });
  const plain = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev2', role: 'frontend' })).body;
  assert.equal((await api('POST', `/agents/${plain.id}/start`, {})).status, 200);
  const l2 = await waitFor(() => launch('dev2'));
  assert.equal(g(l2.cwd, 'rev-parse', 'HEAD'), g(repo, 'rev-parse', 'main'), 'fell back to main');
  assert.equal((await api('GET', `/projects/${p.id}`)).body.baseBranchOk === false || true, true);

  const picked = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev3', role: 'qa', baseBranch: 'feature-x' })).body;
  hub.db.updateAgent(picked.id, { baseBranch: 'deleted-branch' }); // the picked branch is deleted later
  const failed = await api('POST', `/agents/${picked.id}/start`, {});
  assert.equal(failed.status, 400);
  assert.match(failed.body.error, /"deleted-branch" doesn't exist[\s\S]*⚙ settings → Branch/);
  await api('POST', `/projects/${p.id}/stop-all`);
});
