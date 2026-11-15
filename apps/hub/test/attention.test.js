// "Needs me" ordering, and the timeline/attention endpoints.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-attention-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { buildAttention } = await import('../src/attention.ts');

const agent = (handle, extra = {}) => ({ id: handle, handle, status: 'idle', statusDetail: null, usageLimit: null, ...extra });
const review = (seq, extra = {}) => ({ id: `r${seq}`, seq, handle: 'nova', taskKey: null, title: 'Pick a DB', source: 'tool', status: 'open', createdAt: `2026-01-0${seq}T00:00:00Z`, ...extra });

test('buildAttention: urgent things first, reviews by recency, no duplicates for a waiting agent', () => {
  const items = buildAttention({
    reviews: [review(1), review(2), review(3, { source: 'plan', title: 'Plan: cart' }), review(4, { status: 'answered' })],
    agents: [
      agent('nova', { status: 'waiting-on-human' }), // has a review open: not listed twice
      agent('orion', { status: 'waiting-on-human', statusDetail: 'needs permission to run rm' }),
      agent('vega', { usageLimit: { hitAt: '2026-01-05T00:00:00Z', resetText: '3pm' } }),
      agent('zed', { status: 'stopped' }),
    ],
    problemTasks: [
      { key: 'K-1', attempts: 3, escalated: true },
      { key: 'K-2', attempts: 1, escalated: false },
    ],
    budgetPauses: [
      { handle: 'zed', detail: 'K-9 used 2000 tokens (budget 1000).', at: '2026-01-06T00:00:00Z' },
      { handle: 'nova', detail: 'already restarted', at: '2026-01-06T00:00:00Z' },
    ],
  });
  assert.deepEqual(
    items.map((i) => i.kind),
    ['usage-limit', 'escalated', 'budget', 'plan', 'review', 'review', 'waiting', 'bouncing'],
  );
  assert.deepEqual(items.filter((i) => i.kind === 'review').map((i) => i.reviewId), ['r2', 'r1'], 'newest first');
  assert.equal(items.filter((i) => i.handle === 'nova' && i.kind === 'waiting').length, 0);
  assert.match(items.find((i) => i.kind === 'waiting').detail, /permission/);
  assert.match(items.find((i) => i.kind === 'usage-limit').detail, /Resets 3pm/);
  assert.equal(items.find((i) => i.kind === 'budget').handle, 'zed', 'restarted agents drop off');
  assert.deepEqual(buildAttention({ reviews: [], agents: [], problemTasks: [], budgetPauses: [] }), []);
});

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

test('endpoints: attention lists open reviews and escalations; timeline tells the story of a task', async () => {
  const repo = join(tmp, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const lead = hub.db.listAgents(p.id).find((a) => a.isLead);
  hub.reviews.create(lead, { title: 'Pick a database', question: 'Which database should we use?', options: [{ label: 'SQLite' }, { label: 'Postgres' }], suggestion: 'SQLite' });
  hub.db.audit('pm', 'jira.assign', 'K-1', { to: 'nova' });
  hub.db.audit('nova', 'jira.transition', 'K-1', { task: 'K-1', to: 'In Review', handover: true });
  hub.db.audit('crew', 'task.merge', 'agent-id', { task: 'K-1', into: 'pm-branch', status: 'merged' });
  hub.db.audit('pm', 'jira.assign', 'K-10', { to: 'orion' }); // a different task with a similar key
  hub.db.bumpTaskAttempts(p.id, 'K-1');
  hub.db.markTaskEscalated(p.id, 'K-1');

  const att = (await api('GET', `/projects/${p.id}/attention`)).body;
  assert.deepEqual(att.map((i) => i.kind), ['escalated', 'review']);
  assert.equal(att[0].taskKey, 'K-1');

  const tl = (await api('GET', `/projects/${p.id}/tasks/k-1/timeline`)).body;
  assert.deepEqual(tl.events.map((e) => e.action), ['jira.assign', 'jira.transition', 'task.merge']);
  assert.equal(tl.state.escalated, true);
  assert.equal(tl.state.attempts, 1);
});
