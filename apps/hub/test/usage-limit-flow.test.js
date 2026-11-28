// A Claude account hits its usage limit: the agent is flagged, the PM is told, and the human switches it to another account.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-limit-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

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
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('limit is detected, shared by the account, and switched manually', async () => {
  const repo = join(tmp, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const dev1 = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev1', role: 'backend', claudeConfigDir: join(tmp, 'acct1') })).body;
  const dev2 = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev2', role: 'backend', claudeConfigDir: join(tmp, 'acct2') })).body;

  process.env.FAKE_CLAUDE_LIMIT = '5-hour limit reached ∙ resets 3pm';
  await api('POST', `/agents/${dev1.id}/start`, {});
  const limited = await waitFor(async () => (await api('GET', `/projects/${p.id}`)).body?.agents?.find?.((a) => a.id === dev1.id && a.usageLimit));
  assert.equal(limited.usageLimit.resetText, '3pm');
  assert.equal(limited.status, 'rate-limited');

  const accounts = (await api('GET', `/projects/${p.id}/claude-accounts`)).body;
  const a1 = accounts.find((a) => a.claudeConfigDir === join(tmp, 'acct1'));
  const a2 = accounts.find((a) => a.claudeConfigDir === join(tmp, 'acct2'));
  assert.ok(a1.usageLimit && !a2.usageLimit);
  // One entry per account: main ~/.claude plus the two config folders, each with its agents.
  // (Launchers installed on this machine may add their accounts too; each still appears once.)
  assert.equal(accounts[0].label, 'Main account (~/.claude)');
  assert.equal(new Set(accounts.map((a) => a.key)).size, accounts.length, JSON.stringify(accounts));
  assert.equal(accounts.filter((a) => a.claudeConfigDir?.startsWith(tmp)).length, 2);
  assert.deepEqual(a1.agents, ['dev1']);

  // The PM is told.
  const msgs = (await api('GET', `/projects/${p.id}/messages`)).body;
  assert.ok(JSON.stringify(msgs).includes('usage limit'));

  // Can't switch onto the same account; can switch onto the free one.
  assert.equal((await api('POST', `/agents/${dev1.id}/switch-account`, { claudeConfigDir: join(tmp, 'acct1') })).status, 400);
  delete process.env.FAKE_CLAUDE_LIMIT;
  const sw = await api('POST', `/agents/${dev1.id}/switch-account`, { claudeConfigDir: join(tmp, 'acct2') });
  assert.equal(sw.status, 200);
  assert.equal(sw.body.claudeConfigDir, join(tmp, 'acct2'));
  assert.equal(sw.body.usageLimit, null);

  // Mark available clears the account's flag.
  await api('POST', `/agents/${dev2.id}/clear-limit`, {});
  await api('POST', `/projects/${p.id}/stop-all`);
});

test('a stopped session keeps its terminal output and task in the agent history', async () => {
  const repo = join(tmp, 'repo2');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'hist', role: 'backend' })).body;
  await api('PATCH', `/agents/${dev.id}`, { taskKey: 'KAN-1' });
  await api('POST', `/agents/${dev.id}/start`, {});
  await waitFor(async () => (await api('GET', `/agents/${dev.id}/history`)).body.length);
  await new Promise((r) => setTimeout(r, 500));
  await api('POST', `/agents/${dev.id}/stop`);
  const h = await waitFor(async () => (await api('GET', `/agents/${dev.id}/history`)).body.find((s) => s.hasLog));
  assert.equal(h.taskKey, 'KAN-1');
  const log = (await api('GET', `/sessions/${h.id}/log`)).body.data;
  assert.match(log, /fake claude for @hist ready/);
});

test('a question asked in the terminal shows up in Reviews, and closes when answered there', async () => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const repo = join(tmp, 'repo3');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  // Developers asking the human directly (pm-questions.test.js covers routing through the PM).
  await api('PATCH', `/projects/${p.id}`, { settings: { questionsViaPm: false } });
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'asker', role: 'frontend' })).body;
  await api('POST', `/agents/${dev.id}/start`, {});
  const launch = await waitFor(() => {
    try {
      return JSON.parse(readFileSync(join(process.env.CREW_HOME, 'fake-asker.json'), 'utf8'));
    } catch {}
  });
  const hook = (event, body) =>
    fetch(`${base}/internal/hooks/${event}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-crew-agent-token': launch.env.CREW_SESSION_TOKEN },
      body: JSON.stringify(body),
    });

  // 1. Claude's AskUserQuestion prompt.
  await hook('PreToolUse', {
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ header: 'Storage', question: 'Redis or Postgres?', options: [{ label: 'Redis', description: 'fast' }, { label: 'Postgres', description: 'simple' }] }] },
  });
  let reviews = (await api('GET', `/projects/${p.id}/reviews`)).body;
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].source, 'terminal');
  assert.deepEqual(reviews[0].options.map((o) => o.label), ['Redis', 'Postgres']);
  await hook('PostToolUse', { tool_name: 'AskUserQuestion' });
  reviews = (await api('GET', `/projects/${p.id}/reviews`)).body;
  assert.equal(reviews[0].status, 'answered');

  // 2. A plain question left at the prompt (found in the transcript when Claude goes idle).
  const transcript = join(tmp, 'transcript.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Should I also migrate the old users?' }] } }) + '\n');
  await hook('Notification', { message: 'Claude is waiting for your input', transcript_path: transcript });
  await hook('Notification', { message: 'Claude is waiting for your input', transcript_path: transcript }); // no duplicate
  reviews = (await api('GET', `/projects/${p.id}/reviews`)).body;
  assert.equal(reviews.filter((r) => r.status === 'open').length, 1);
  assert.equal(reviews.find((r) => r.status === 'open').title, 'Should I also migrate the old users?');
  await api('POST', `/projects/${p.id}/stop-all`);
});
