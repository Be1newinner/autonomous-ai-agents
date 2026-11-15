// Ordinary messages to one agent are batched into a single nudge; urgent ones and questions are not held.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-batch-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');
process.env.CREW_NUDGE_BATCH_MS = '250';

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

let hub;
before(() => {
  const cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
});
after(() => hub.close());

test('a burst of normal messages nudges once; an urgent one nudges immediately', async () => {
  const p = hub.db.createProject({ name: 'p', repoPath: repo, baseBranch: 'main' });
  const nova = hub.db.createAgent({ projectId: p.id, handle: 'nova', role: 'dev', permissionMode: 'manual', personaNotes: '' });
  hub.db.createAgent({ projectId: p.id, handle: 'atlas', role: 'dev', permissionMode: 'manual', personaNotes: '' });
  const nudged = [];
  hub.agents.nudge = (id) => nudged.push(id);

  for (let i = 0; i < 5; i++) hub.messaging.send({ projectId: p.id, from: 'atlas', to: 'nova', body: `fyi ${i}` });
  assert.equal(nudged.length, 0, 'held during the batch window');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(nudged, [nova.id], 'one nudge for the whole burst');

  hub.messaging.send({ projectId: p.id, from: 'atlas', to: 'nova', body: 'blocker', urgent: true });
  assert.equal(nudged.length, 2, 'urgent is immediate');
  // All five plus the urgent one are still delivered together.
  assert.equal(hub.messaging.takeUnread(nova).length, 6);
});
