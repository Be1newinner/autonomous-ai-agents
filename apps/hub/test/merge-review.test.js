// merge_task: a cheap model reviews the diff against the acceptance criteria first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-mergereview-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { parseVerdict, reviewPrompt } = await import('../src/taskReview.ts');

const repo = join(tmp, 'repo');
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@e.st', '-c', 'user.name=t', ...a], { cwd }).toString().trim();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
// The developer's finished task branch.
g(repo, 'checkout', '-q', '-b', 'crew/dev1/SHOP-1');
writeFileSync(join(repo, 'feature.txt'), 'new feature\n');
g(repo, 'add', '.');
g(repo, 'commit', '-q', '-m', 'add feature');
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

test('verdict parsing and prompt', () => {
  assert.equal(parseVerdict('VERDICT: PASS\n1. met'), 'pass');
  assert.equal(parseVerdict('**VERDICT: FAIL**\nbad'), 'fail');
  assert.equal(parseVerdict('Sure! Here is my review.'), null);
  const p = reviewPrompt({ project: 'Shop', taskKey: 'SHOP-1', summary: 'Cart', criteria: ['adds items'], stat: 's', diff: 'd', truncated: true });
  assert.match(p, /1\. adds items/);
  assert.match(p, /truncated/);
  assert.match(p, /VERDICT: PASS or VERDICT: FAIL/);
  assert.doesNotMatch(p, /handover note \(/);
  const withNote = reviewPrompt({ project: 'Shop', taskKey: 'SHOP-1', summary: 'Cart', criteria: ['adds items'], handover: 'adds items: cart.ts addItem()', stat: 's', diff: 'd', truncated: false });
  assert.match(withNote, /handover note \(their claims; verify them against the diff[^\n]*\nadds items: cart\.ts addItem\(\)/);
});

test('merge_task is blocked by a failing review and can be overridden', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const lead = (await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.isLead);
  hub.db.createAgent({ projectId: p.id, handle: 'dev1', role: 'backend', permissionMode: 'manual', personaNotes: '' });
  hub.db.setTaskMeta(p.id, 'SHOP-1', { acceptance: ['Adds the feature file'] });

  await api('POST', `/agents/${lead.id}/start`, {});
  const l = await waitFor(() => {
    const f = join(process.env.CREW_HOME, `fake-${lead.handle}.json`);
    return existsSync(f) && JSON.parse(readFileSync(f, 'utf8'));
  });
  const token = l.env.CREW_SESSION_TOKEN;

  process.env.FAKE_REVIEW_VERDICT = 'FAIL';
  const blocked = await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-1' });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.match(blocked.body.text, /^Not merged: the pre-merge review found problems[\s\S]*VERDICT: FAIL[\s\S]*skip_review/);
  assert.equal(existsSync(join(l.cwd, 'feature.txt')), false, 'nothing was merged');

  // Same branch head: the verdict is cached, so a changed reviewer answer doesn't matter.
  process.env.FAKE_REVIEW_VERDICT = 'PASS';
  assert.match((await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-1' })).body.text, /^Not merged/);

  // The Project Manager can override a review it disagrees with.
  const forced = await tool(token, 'merge_task', { agent: 'dev1', task_key: 'SHOP-1', skip_review: true });
  assert.match(forced.body.text, /^Merged SHOP-1/);
  assert.equal(existsSync(join(l.cwd, 'feature.txt')), true);
  await api('POST', `/projects/${p.id}/stop-all`);
  delete process.env.FAKE_REVIEW_VERDICT;
});

test('with the review switched off, merge goes straight through', async () => {
  // A second task branch.
  g(repo, 'checkout', '-q', '-b', 'crew/dev1/SHOP-2', 'main');
  writeFileSync(join(repo, 'second.txt'), '2\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'second');
  g(repo, 'checkout', '-q', 'main');
  const p = hub.db.listProjects()[0];
  hub.db.updateProject(p.id, { settings: { reviewBeforeMerge: false } });
  const lead = hub.db.listAgents(p.id).find((a) => a.isLead);
  const f = join(process.env.CREW_HOME, `fake-${lead.handle}.json`);
  rmSync(f, { force: true }); // the previous session's launch record
  await api('POST', `/agents/${lead.id}/start`, {});
  const l = await waitFor(() => existsSync(f) && JSON.parse(readFileSync(f, 'utf8')));
  process.env.FAKE_REVIEW_VERDICT = 'FAIL';
  const r = await tool(l.env.CREW_SESSION_TOKEN, 'merge_task', { agent: 'dev1', task_key: 'SHOP-2' });
  assert.match(r.body.text, /^Merged SHOP-2/);
  await api('POST', `/projects/${p.id}/stop-all`);
  delete process.env.FAKE_REVIEW_VERDICT;
});

test('a handover note is stored next to the criteria without replacing them', async () => {
  const p = (await api('GET', '/projects')).body[0] ?? (await api('POST', '/projects', { repoPath: repo })).body;
  hub.db.setTaskMeta(p.id, 'SHOP-9', { acceptance: ['a'], scope: ['src'] });
  hub.db.setTaskMeta(p.id, 'SHOP-9', { handover: 'a: done in src/a.ts' });
  assert.deepEqual(hub.db.getTaskMeta(p.id, 'SHOP-9'), { acceptance: ['a'], scope: ['src'], handover: 'a: done in src/a.ts' });
  hub.db.setTaskMeta(p.id, 'SHOP-9', { acceptance: ['a', 'b'] });
  assert.equal(hub.db.getTaskMeta(p.id, 'SHOP-9').handover, 'a: done in src/a.ts');
  assert.equal(hub.db.getTaskMeta(p.id, 'SHOP-10').handover, undefined);
});
