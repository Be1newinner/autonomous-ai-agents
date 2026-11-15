// Developers ask the Project Manager, not the human; a developer left waiting gets the PM's attention.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-pmq-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { PM_ANSWER_WAIT_MS } = await import('../src/pmQuestions.ts');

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
const post = (token, path, body) =>
  fetch(`${base}/internal${path}`, {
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
const launchOf = (handle) => {
  const f = join(process.env.CREW_HOME, `fake-${handle}.json`);
  return existsSync(f) && JSON.parse(readFileSync(f, 'utf8'));
};

test('developer questions go to the Project Manager; a long wait gets the developer another task', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  assert.equal(p.settings.questionsViaPm, true, 'on by default');
  const pm = p.agents.find((a) => a.isLead);
  const nova = (await api('POST', `/projects/${p.id}/agents`, { handle: 'nova', role: 'frontend', baseBranch: 'main' })).body;
  await api('POST', `/agents/${nova.id}/start`, {});
  const launch = await waitFor(() => launchOf('nova'));
  const token = launch.env.CREW_SESSION_TOKEN;
  assert.match(launch.args[launch.args.indexOf('--append-system-prompt') + 1], /You don't contact the human/);

  // request_review: no Review for the human; the PM gets the decision as a question.
  const req = await post(token, '/mcp/request_review', {
    title: 'Session store: Redis or Postgres?',
    question: 'Login sessions need a store. Which one should we use?',
    options: [
      { label: 'Redis', pros: ['fast'], cons: ['new service'] },
      { label: 'Postgres', pros: ['no new infra'] },
    ],
    suggestion: 'Postgres',
  });
  assert.equal(req.status, 200, JSON.stringify(req.body));
  assert.match(req.body.text, new RegExp(`@${pm.handle}'s answer arrives as a message`));
  assert.equal((await api('GET', `/projects/${p.id}/reviews`)).body.length, 0, 'nothing in Reviews');
  const ask = hub.db.inbox(p.id, pm.handle, { unreadOnly: true }).find((m) => m.from === 'nova');
  assert.equal(ask.kind, 'ask');
  assert.match(ask.body, /Decision needed: Session store[\s\S]*1\. Redis \(pros: fast \| cons: new service\)[\s\S]*My suggestion: Postgres/);
  assert.equal(hub.agents.status(nova.id), 'waiting-on-agent');

  // notify_human and send_message to the human are relayed to the PM too.
  assert.match((await post(token, '/mcp/notify_human', { body: 'I need the Stripe test key.' })).body.text, /Sent to the Project Manager/);
  assert.match((await post(token, '/mcp/send_message', { to: 'human', body: 'Is staging down?' })).body.text, /Sent to the Project Manager/);
  assert.ok(!hub.db.projectMessages(p.id).some((m) => m.to === 'human' && m.from === 'nova'), 'nothing from nova reaches the human');

  // Claude's own question prompt is refused with a pointer to the PM.
  const hook = await post(token, '/hooks/PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which color?' }] } });
  assert.equal(hook.body.output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(hook.body.output.hookSpecificOutput.permissionDecisionReason, new RegExp(`ask\` @${pm.handle}`));

  // The manifest tells the MCP server who to point the developer at.
  const man = await fetch(`${base}/internal/manifest`, { headers: { 'x-crew-agent-token': token } }).then((r) => r.json());
  assert.equal(man.pm, pm.handle);

  // Not yet 15 minutes: no reminder. After: one reminder per unanswered question, only once.
  assert.equal(hub.pmQuestions.checkWaiting(Date.now()), 0);
  const later = Date.now() + PM_ANSWER_WAIT_MS + 1000;
  // The PM answered the Stripe question; the other two are still open.
  const stripe = hub.db.inbox(p.id, pm.handle, {}).find((m) => m.body.includes('Stripe'));
  hub.messaging.reply(p.id, pm.handle, stripe.id, 'Ask the human later, use the mock for now.');
  assert.equal(hub.pmQuestions.checkWaiting(later), 0, 'any message from the PM to nova counts as an answer');

  await api('POST', `/agents/${nova.id}/stop`);

  // A new question after the PM's last message, left unanswered.
  await api('POST', `/agents/${nova.id}/start`, {});
  const relaunch = await waitFor(() => {
    const l = launchOf('nova');
    return l && l.env.CREW_SESSION_TOKEN !== token && l;
  });
  await post(relaunch.env.CREW_SESSION_TOKEN, '/mcp/request_review', {
    title: 'Use CSS modules?',
    question: 'Should the cart use CSS modules or Tailwind?',
    options: [{ label: 'CSS modules' }, { label: 'Tailwind' }],
    suggestion: 'Tailwind',
  });
  const muchLater = Date.now() + PM_ANSWER_WAIT_MS + 1000;
  assert.equal(hub.pmQuestions.checkWaiting(muchLater), 1);
  assert.equal(hub.pmQuestions.checkWaiting(muchLater), 0, 'reminded once');
  const reminder = hub.db.inbox(p.id, pm.handle, {}).find((m) => m.from === 'crew' && /waiting \d+ minutes/.test(m.body));
  assert.match(reminder.body, /@nova has been waiting \d+ minutes for your answer to: "Decision needed: Use CSS modules\?/);
  assert.match(reminder.body, /give @nova another task now/);
  assert.equal(reminder.priority, 'urgent');

  // Switched off: developers reach the human directly again.
  await api('PATCH', `/projects/${p.id}`, { settings: { questionsViaPm: false } });
  const direct = await post(relaunch.env.CREW_SESSION_TOKEN, '/mcp/request_review', {
    title: 'Ship on Friday?',
    question: 'Is a Friday release fine?',
    options: [{ label: 'Yes' }, { label: 'No' }],
    suggestion: 'No, wait for Monday.',
  });
  assert.equal(direct.status, 200, JSON.stringify(direct.body));
  assert.match(direct.body.text, /is with the human/);
  await api('POST', `/projects/${p.id}/stop-all`);
});
