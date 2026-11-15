// Reviews: agents ask the human for a decision; the Project Manager's AI can
// check it in detail; the human's answer goes to the developer via Team comms.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-reviews-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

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
const tool = (token, name, body) =>
  fetch(`${base}/internal/mcp/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-crew-agent-token': token },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('an agent requests a review; PM AI checks it; the answer reaches the developer', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  // Developers asking the human directly (pm-questions.test.js covers routing through the PM).
  await api('PATCH', `/projects/${p.id}`, { settings: { questionsViaPm: false } });
  const pm = p.agents.find((a) => a.isLead);
  await api('PATCH', `/agents/${pm.id}`, { model: 'opus' });
  const nova = (await api('POST', `/projects/${p.id}/agents`, { handle: 'nova', role: 'frontend', baseBranch: 'main' })).body;
  await api('POST', `/agents/${nova.id}/start`, {});
  const launch = await waitFor(() => {
    const f = join(process.env.CREW_HOME, 'fake-nova.json');
    return existsSync(f) && JSON.parse(readFileSync(f, 'utf8'));
  });
  const token = launch.env.CREW_SESSION_TOKEN;

  const tooFew = await tool(token, 'request_review', { title: 'Pick a store', question: 'Which session store should we use?', options: [{ label: 'Redis' }], suggestion: 'Redis' });
  assert.equal(tooFew.status, 400, 'needs at least two options');

  const req = await tool(token, 'request_review', {
    title: 'Session store: Redis or Postgres?',
    question: 'Login sessions need a store. Which one should we use? Blocks the login endpoint.',
    details: 'See src/auth/session.ts. We already run Postgres; Redis would be new infra.',
    options: [
      { label: 'Redis', description: 'Add Redis for sessions', pros: ['fast', 'TTL built in'], cons: ['new service to run'] },
      { label: 'Postgres', description: 'A sessions table', pros: ['no new infra'], cons: ['needs cleanup job'] },
    ],
    suggestion: 'Postgres: no new infra and traffic is low.',
  });
  assert.equal(req.status, 200, JSON.stringify(req.body));
  assert.match(req.body.text, /Review #1 .*is with the human/);

  const [review] = (await api('GET', `/projects/${p.id}/reviews`)).body;
  assert.equal(review.seq, 1);
  assert.equal(review.handle, 'nova');
  assert.equal(review.branch, 'crew/nova/local-nova', 'the branch is attached automatically');
  assert.equal(review.status, 'open');
  assert.deepEqual(review.options[0].pros, ['fast', 'TTL built in']);
  assert.equal(hub.agents.status(nova.id), 'waiting-on-human');

  // Check in detail with the Project Manager's AI: plan mode, PM's model, in the developer's worktree.
  assert.equal((await api('POST', `/reviews/${review.id}/analyze`)).body.analysisStatus, 'running');
  const analyzed = await waitFor(async () => {
    const r = (await api('GET', `/projects/${p.id}/reviews`)).body[0];
    return r.analysisStatus === 'done' && r;
  });
  assert.match(analyzed.analysis, /Fake analysis \(mode plan, model opus, cwd .*\/nova\/local-nova\)/);
  assert.match(analyzed.analysis, /Review #1: Session store: Redis or Postgres\?/);

  // Answer: picks an option + a note; it goes to nova through Team comms.
  assert.equal((await api('POST', `/reviews/${review.id}/answer`, { option: 'MongoDB' })).status, 400);
  assert.equal((await api('POST', `/reviews/${review.id}/answer`, {})).status, 400);
  const answered = (await api('POST', `/reviews/${review.id}/answer`, { option: 'Postgres', message: 'Add a nightly cleanup job.' })).body;
  assert.equal(answered.status, 'answered');
  const msg = hub.db.inbox(p.id, 'nova', { unreadOnly: true }).at(-1);
  assert.equal(msg.from, 'human');
  assert.match(msg.body, /Re: review #1 "Session store: Redis or Postgres\?"[\s\S]*Decision: Postgres: A sessions table[\s\S]*nightly cleanup/);
  assert.ok(hub.db.projectMessages(p.id).some((m) => m.id === msg.id), 'visible in Team comms');

  // Second review, dismissed.
  await tool(token, 'request_review', { title: 'Rename module?', question: 'Should utils/ be renamed to lib/?', options: [{ label: 'Yes' }, { label: 'No' }], suggestion: 'No, not now.' });
  const second = (await api('GET', `/projects/${p.id}/reviews`)).body.find((r) => r.seq === 2);
  assert.equal((await api('POST', `/reviews/${second.id}/dismiss`, { note: 'Not needed.' })).body.status, 'dismissed');
  await api('POST', `/projects/${p.id}/stop-all`);
});
