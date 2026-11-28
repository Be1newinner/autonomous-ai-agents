// Plan approval: the PM proposes its task split; assigning stays locked until the human approves.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-plans-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { planApproved, requireApprovedPlan, formatPlan, planOverlaps } = await import('../src/plans.ts');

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


test('formatPlan and overlap detection', () => {
  const tasks = [
    { title: 'Cart API', assignee: '@nova', acceptance: ['adds items'], scope: ['src/cart'] },
    { title: 'Cart UI', summary: 'buttons', acceptance: [], scope: ['src/cart/ui', 'web/cart'] },
    { title: 'Docs', acceptance: [], scope: ['docs'] },
  ];
  assert.match(formatPlan(tasks), /1\. Cart API → @nova[\s\S]*Done when:\n   - adds items[\s\S]*Touches: src\/cart/);
  assert.deepEqual(planOverlaps(tasks), ['"Cart API" and "Cart UI" both touch src/cart']);
});

test('assigning stays locked until the latest plan is approved', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const lead = (await api('GET', `/projects/${p.id}`)).body.agents.find((a) => a.isLead);
  assert.equal(planApproved(hub.db, p.id), true, 'off by default');
  await api('PATCH', `/projects/${p.id}`, { settings: { approvePlans: true } });
  assert.equal(planApproved(hub.db, p.id), false);
  assert.throws(() => requireApprovedPlan(hub.db, p.id), /approve your plan/);

  await api('POST', `/agents/${lead.id}/start`, {});
  const l = await waitFor(() => {
    const f = join(process.env.CREW_HOME, `fake-${lead.handle}.json`);
    return existsSync(f) && JSON.parse(readFileSync(f, 'utf8'));
  });
  const token = l.env.CREW_SESSION_TOKEN;
  const plan = { goal: 'Build the cart', tasks: [{ title: 'Cart API', acceptance: ['adds items'], scope: ['src/cart'] }, { title: 'Cart UI', scope: ['src/cart/ui'] }] };

  const proposed = await tool(token, 'propose_plan', plan);
  assert.equal(proposed.status, 200, JSON.stringify(proposed.body));
  assert.match(proposed.body.text, /Plan #1 is with the human[\s\S]*both touch src\/cart/);
  const review = (await api('GET', `/projects/${p.id}/reviews`)).body[0];
  assert.equal(review.source, 'plan');
  assert.deepEqual(review.options.map((o) => o.label), ['Approve', 'Approve with changes', 'Reject']);
  assert.match(review.details, /1\. Cart API/);
  assert.equal(planApproved(hub.db, p.id), false, 'still waiting');

  // A rejection keeps it locked.
  await api('POST', `/reviews/${review.id}/answer`, { option: 'Reject', message: 'Split the UI differently' });
  assert.equal(planApproved(hub.db, p.id), false);

  // A new proposal, approved with changes: unlocked.
  await tool(token, 'propose_plan', plan);
  const second = (await api('GET', `/projects/${p.id}/reviews`)).body.find((r) => r.seq === 2);
  await api('POST', `/reviews/${second.id}/answer`, { option: 'Approve with changes', message: 'Rename Cart UI' });
  assert.equal(planApproved(hub.db, p.id), true);

  // A newer proposal locks it again until approved.
  await tool(token, 'propose_plan', plan);
  assert.equal(planApproved(hub.db, p.id), false);

  await api('POST', `/projects/${p.id}/stop-all`);
});
