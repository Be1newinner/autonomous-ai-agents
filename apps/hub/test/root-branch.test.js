// A project's root branch is strict: every agent's worktree (the Project Manager's too)
// is created from it, whatever else was picked, and nothing else can be picked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-root-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
g(repo, 'checkout', '-q', '-b', 'hl-book-keeper');
g(repo, 'commit', '-q', '--allow-empty', '-m', 'root work');
const rootHead = g(repo, 'rev-parse', 'hl-book-keeper');
g(repo, 'checkout', '-q', '-b', 'other');
g(repo, 'commit', '-q', '--allow-empty', '-m', 'other work');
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

test('root branch: validated, strict for every agent, locks per-agent branches, synced to crew.json', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;

  // Must be a legal branch name that exists.
  const spaced = await api('PATCH', `/projects/${p.id}`, { settings: { rootBranch: 'HL BOOK KEEPER' } });
  assert.equal(spaced.status, 400);
  assert.match(spaced.body.error, /isn't a valid git branch name[\s\S]*hl-book-keeper/);
  assert.equal((await api('PATCH', `/projects/${p.id}`, { settings: { rootBranch: 'nope' } })).status, 400);

  const set = await api('PATCH', `/projects/${p.id}`, { settings: { rootBranch: 'hl-book-keeper' } });
  assert.equal(set.status, 200);
  assert.equal(set.body.settings.rootBranch, 'hl-book-keeper');
  assert.equal((await api('GET', `/projects/${p.id}/branches`)).body.rootBranch, 'hl-book-keeper');

  // Another starting branch can't be picked any more.
  const refused = await api('POST', `/projects/${p.id}/agents`, { handle: 'dev0', role: 'backend', baseBranch: 'other' });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /root branch/);

  // A developer starts from the root, even though the Project Manager is on another branch.
  const lead = (await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.isLead);
  await api('POST', `/agents/${lead.id}/start`, {});
  const ll = await waitFor(() => launch(lead.handle));
  assert.equal(g(ll.cwd, 'rev-parse', 'HEAD'), rootHead, 'the Project Manager starts from the root branch');
  g(ll.cwd, 'switch', '-q', '-c', 'pm-detour');
  await hub.agents.refreshBranch(lead.id);

  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev1', role: 'backend' })).body;
  await api('POST', `/agents/${dev.id}/start`, {});
  const dl = await waitFor(() => launch('dev1'));
  assert.equal(g(dl.cwd, 'rev-parse', 'HEAD'), rootHead, 'developers start from the root, not the PM branch');
  assert.match(dl.args[dl.args.indexOf('--append-system-prompt') + 1], /root branch, `hl-book-keeper`/);

  await waitFor(() => JSON.parse(readFileSync(join(repo, 'crew.json'), 'utf8')).rootBranch === 'hl-book-keeper');
  await api('POST', `/projects/${p.id}/stop-all`);

  // The root branch disappears: no silent fallback.
  hub.db.updateProject(p.id, { settings: { rootBranch: 'deleted-root' } });
  const dev2 = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev2', role: 'qa' })).body;
  const failed = await api('POST', `/agents/${dev2.id}/start`, {});
  assert.equal(failed.status, 409);
  assert.match(failed.body.error, /root branch "deleted-root" doesn't exist/);

  // Clearing it restores the flexible behaviour.
  assert.equal((await api('PATCH', `/projects/${p.id}`, { settings: { rootBranch: null } })).body.settings.rootBranch, null);
});
