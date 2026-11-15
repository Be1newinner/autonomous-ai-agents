// merge_task: after merging, the project's checks run on the result; if they fail the merge is undone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-postmerge-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
// The developer's finished task branch.
for (const [key, file] of [['SHOP-1', 'broken.txt'], ['SHOP-2', 'fine.txt']]) {
  g(repo, 'checkout', '-q', '-b', `crew/dev1/${key}`, 'main');
  writeFileSync(join(repo, file), 'x\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', `add ${file}`);
}
g(repo, 'checkout', '-q', 'main');

let cfg, hub, base;
before(async () => {
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  cfg.port = hub.server.address().port;
  base = `http://127.0.0.1:${cfg.port}`;
});
after(() => hub.close());

const api = async (method, path, body) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await res.text();
  return { status: res.status, body: t ? JSON.parse(t) : null };
};
const tool = async (token, name, body) => {
  const res = await fetch(`${base}/internal/mcp/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-crew-agent-token': token }, body: JSON.stringify(body ?? {}) });
  return { status: res.status, body: await res.json() };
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


test('a merge that breaks the checks is rolled back; one that passes is kept', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const lead = (await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.isLead);
  hub.db.createAgent({ projectId: p.id, handle: 'dev1', role: 'backend', permissionMode: 'manual', personaNotes: '' });
  await api('PATCH', `/projects/${p.id}`, { settings: { reviewBeforeMerge: false, verifyCommands: ['test ! -f broken.txt'], maxAttempts: 2 } });
  await api('POST', `/agents/${lead.id}/start`, {});
  const l = await waitFor(() => {
    const f = join(process.env.CREW_HOME, `fake-${lead.handle}.json`);
    return existsSync(f) && JSON.parse(readFileSync(f, 'utf8'));
  });
  const token = l.env.CREW_SESSION_TOKEN;
  const headBefore = g(l.cwd, 'rev-parse', 'HEAD');

  const bad = await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-1' });
  assert.equal(bad.status, 200, JSON.stringify(bad.body));
  assert.match(bad.body.text, /^Merge rolled back[\s\S]*test ! -f broken\.txt/);
  assert.equal(existsSync(join(l.cwd, 'broken.txt')), false, 'merge undone');
  assert.equal(g(l.cwd, 'rev-parse', 'HEAD'), headBefore, 'branch is exactly where it was');
  assert.equal(g(l.cwd, 'status', '--porcelain'), '');
  const inbox = hub.db.inbox(p.id, 'dev1', { unreadOnly: true }).map((m) => m.body).join('\n');
  assert.match(inbox, /broke the checks once merged/);
  assert.ok(hub.db.taskTimeline('SHOP-1').some((e) => e.action === 'task.merge-reverted'));

  // A second bounce reaches the cap: the human is told.
  await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-1' });
  assert.equal(hub.db.getTaskState(p.id, 'SHOP-1').escalated, true);

  const good = await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-2' });
  assert.match(good.body.text, /^Checks passed on the merged branch\.\nMerged SHOP-2/);
  assert.equal(existsSync(join(l.cwd, 'fine.txt')), true);

  // Switched off: the broken task merges without a check.
  await api('PATCH', `/projects/${p.id}`, { settings: { postMergeChecks: false } });
  assert.match((await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-1' })).body.text, /^Merged SHOP-1/);
  await api('POST', `/projects/${p.id}/stop-all`);
});
