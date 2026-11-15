import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-hub-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { loadConfig } = await import('../src/config.ts');
const { LOOP_LIMIT } = await import('../src/messaging.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

let cfg: ReturnType<typeof loadConfig>;
let hub: ReturnType<typeof createHub>;
let base = '';

before(async () => {
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise<void>((r) => hub.server.listen(0, '127.0.0.1', () => r()));
  cfg.port = (hub.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${cfg.port}`;
});
after(async () => hub.close());

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function fakeLaunch(handle: string) {
  return JSON.parse(readFileSync(join(process.env.CREW_HOME!, `fake-${handle}.json`), 'utf8'));
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

const internal = (token: string, path: string, body: unknown) =>
  fetch(`${base}/internal${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-crew-agent-token': token },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

test('agent env drops parent Claude Code session markers', async () => {
  const { agentEnv } = await import('../src/agents.ts');
  const env = agentEnv({
    PATH: '/bin',
    ANTHROPIC_API_KEY: 'k',
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
    CLAUDE_CODE_SESSION_ID: 'x',
    CLAUDE_CONFIG_DIR: '/cfg',
    CREW_SESSION_TOKEN: 'old',
    CREW_HOME: '/h',
  });
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'CREW_HOME', 'PATH']);
});

test('rejects requests without a token, from foreign origins, or with foreign hosts', async () => {
  assert.equal((await api('GET', '/api/projects', undefined, { authorization: '' })).status, 401);
  assert.equal((await api('GET', '/api/projects', undefined, { origin: 'https://evil.example' })).status, 403);
  // fetch ignores a custom Host header, so use node:http to simulate DNS rebinding.
  const rebinding = await new Promise<number>((resolve, reject) => {
    request({ host: '127.0.0.1', port: cfg.port, path: '/api/projects', headers: { host: 'evil.example' } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    })
      .on('error', reject)
      .end();
  });
  assert.equal(rebinding, 421);
  assert.equal((await internal('nope', '/mcp/list_agents', {})).status, 401);
});

test('full flow: project, agents, worktrees, hooks, messaging', async () => {
  const p = await api('POST', '/api/projects', { repoPath: repo });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(p.body.baseBranch, 'main');

  // Every project gets a Project Manager Lead. This test brings its own, so remove the default one.
  const pm = p.body.agents.find((a: { isLead: boolean }) => a.isLead);
  assert.ok(pm?.isLead);
  assert.equal((await api('DELETE', `/api/agents/${pm.id}`)).status, 204);

  const bad = await api('POST', `/api/projects/${p.body.id}/agents`, { handle: 'Human', role: 'x' });
  assert.equal(bad.status, 400);

  const lead = (await api('POST', `/api/projects/${p.body.id}/agents`, { handle: 'atlas', role: 'planner', isLead: true })).body;
  const nova = (await api('POST', `/api/projects/${p.body.id}/agents`, { handle: 'nova', role: 'frontend' })).body;
  assert.equal((await api('POST', `/api/projects/${p.body.id}/agents`, { handle: 'vega', role: 'x', isLead: true })).status, 409);

  for (const a of [lead, nova]) {
    const s = await api('POST', `/api/agents/${a.id}/start`, {});
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.status, 'starting');
  }

  const launchA = await waitFor(() => fakeLaunch('atlas'));
  const launchN = await waitFor(() => fakeLaunch('nova'));
  assert.ok(launchN.cwd.endsWith('/nova/local-nova'), launchN.cwd);
  assert.notEqual(launchA.cwd, launchN.cwd, 'each agent gets its own worktree');
  assert.equal(launchN.env.PORT, String(nova.portBase));
  assert.ok(launchN.args.includes('--session-id'));
  assert.equal(launchN.args[launchN.args.indexOf('--permission-mode') + 1], 'manual');
  const sysPrompt = launchA.args[launchA.args.indexOf('--append-system-prompt') + 1];
  assert.match(sysPrompt, /You are the Project Manager/);
  const settings = JSON.parse(readFileSync(launchN.args[launchN.args.indexOf('--settings') + 1], 'utf8'));
  assert.ok(settings.hooks.Stop && settings.hooks.PostToolUse);
  assert.equal(settings.skipAutoPermissionPrompt, undefined, 'manual mode leaves the auto opt-in alone');
  const mcp = JSON.parse(readFileSync(launchN.args[launchN.args.indexOf('--mcp-config') + 1], 'utf8'));
  assert.ok(existsSync(mcp.mcpServers.crew.args[0]), 'MCP script path exists');
  // Identity is in mcp.json too, so sessions that don't inherit the launch env (daemon forks, /mcp reconnect) connect.
  assert.equal(mcp.mcpServers.crew.env.CREW_SESSION_TOKEN, launchN.env.CREW_SESSION_TOKEN);
  assert.equal(mcp.mcpServers.crew.env.CREW_AGENT, 'nova');
  assert.equal(mcp.mcpServers.crew.env.CREW_HUB_URL, launchN.env.CREW_HUB_URL);

  const tA = launchA.env.CREW_SESSION_TOKEN;
  const tN = launchN.env.CREW_SESSION_TOKEN;
  assert.ok(tA && tN && tA !== tN);

  // Terminal output reaches the scrollback.
  await waitFor(() => hub.agents.scrollback(nova.id).includes('fake claude for @nova ready'));

  // SessionStart -> idle, and the transcript path is recorded for resume.
  const transcript = join(tmp, 'nova.jsonl');
  writeFileSync(transcript, '');
  await internal(tN, '/hooks/SessionStart', { transcript_path: transcript });
  await internal(tA, '/hooks/SessionStart', {});
  assert.equal(hub.agents.status(nova.id), 'idle');

  // list_agents
  const list = await internal(tN, '/mcp/list_agents', {});
  assert.match(list.body.text, /@atlas \(lead, planner\)/);
  assert.match(list.body.text, /@nova \(frontend, you\)/);
  // Tool calls mark an agent as working; its turn ends with the Stop hook.
  assert.equal(hub.agents.status(nova.id), 'working');
  await internal(tN, '/hooks/Stop', {});
  assert.equal(hub.agents.status(nova.id), 'idle');

  // A nudge waits until the TUI is ready (SessionStart + settle time), so it has not been typed yet.
  assert.equal(hub.agents.scrollback(nova.id).includes('got:[crew]'), false);
  await new Promise((r) => setTimeout(r, 1700));

  // A message to an idle agent types a nudge into its terminal.
  await internal(tA, '/mcp/send_message', { to: 'nova', body: 'please build the login page' });
  await waitFor(() => hub.agents.scrollback(nova.id).includes('got:[crew] You have new messages'));
  assert.equal(hub.agents.status(nova.id), 'working');

  // The nudge's prompt submission attaches the actual messages.
  const ups = await internal(tN, '/hooks/UserPromptSubmit', {});
  assert.match(ups.body.output.hookSpecificOutput.additionalContext, /@atlas.*\n  please build the login page/);

  // While nova works, a normal message waits for Stop; an urgent one arrives mid-task.
  await internal(tA, '/mcp/send_message', { to: 'nova', body: 'fyi: use tailwind' });
  assert.equal((await internal(tN, '/hooks/PostToolUse', { tool_name: 'Edit' })).body.output, null);
  await internal(tA, '/mcp/send_message', { to: 'nova', body: 'STOP: wrong branch', urgent: true });
  const ptu = await internal(tN, '/hooks/PostToolUse', { tool_name: 'Edit' });
  assert.match(ptu.body.output.hookSpecificOutput.additionalContext, /STOP: wrong branch/);
  assert.doesNotMatch(ptu.body.output.hookSpecificOutput.additionalContext, /tailwind/);

  const stop = await internal(tN, '/hooks/Stop', {});
  assert.equal(stop.body.output.decision, 'block');
  assert.match(stop.body.output.reason, /use tailwind/);
  assert.equal((await internal(tN, '/hooks/Stop', {})).body.output, null, 'nothing left, so nova may stop');
  assert.equal(hub.agents.status(nova.id), 'idle');

  // ask / reply round trip, plus deadlock detection.
  const asking = internal(tA, '/mcp/ask', { to: 'nova', question: 'which port is your dev server on?', timeout_s: 10 });
  const q = await waitFor(() => hub.db.inbox(p.body.id, 'nova', { unreadOnly: true }).find((m) => m.kind === 'ask'));
  assert.equal(hub.agents.status(lead.id), 'waiting-on-agent');
  const dead = await internal(tN, '/mcp/ask', { to: 'atlas', question: 'what?', timeout_s: 10 });
  assert.equal(dead.status, 409);
  assert.match(dead.body.error, /Deadlock/);
  await internal(tN, '/mcp/reply', { message_id: q.id, body: `port ${nova.portBase}` });
  const answer = await asking;
  assert.match(answer.body.text, new RegExp(`@nova replied:\\nport ${nova.portBase}`));

  // Broadcasts reach everyone but the sender; the human sees everything.
  await internal(tA, '/mcp/broadcast', { body: 'main is green again' });
  assert.match((await internal(tN, '/mcp/read_inbox', {})).body.text, /to everyone.*\n  main is green again/);
  assert.equal((await internal(tA, '/mcp/read_inbox', {})).body.text.includes('main is green'), false);
  // This project lets developers reach the human directly (pm-questions.test.js covers the default).
  await api('PATCH', `/api/projects/${p.body.id}`, { settings: { questionsViaPm: false } });
  await internal(tN, '/mcp/notify_human', { body: 'need a Figma link', urgency: 'high' });
  const msgs = (await api('GET', `/api/projects/${p.body.id}/messages`)).body;
  assert.ok(msgs.some((m: { to: string; body: string }) => m.to === 'human' && m.body === 'need a Figma link'));

  // The human can message an agent.
  assert.equal((await api('POST', `/api/projects/${p.body.id}/messages`, { to: 'nova', body: 'nice work' })).status, 201);
  assert.equal((await api('POST', `/api/projects/${p.body.id}/messages`, { to: 'ghost', body: 'hi' })).status, 404);

  // Loop guard.
  let last = { status: 200 };
  for (let i = 0; i < LOOP_LIMIT + 2 && last.status === 200; i++) {
    last = await internal(tA, '/mcp/send_message', { to: 'nova', body: `ping ${i}` });
  }
  assert.equal(last.status, 429);

  // Stop, then start again: resumes the same Claude session in the same worktree.
  const firstSession = launchN.args[launchN.args.indexOf('--session-id') + 1];
  await api('POST', `/api/agents/${nova.id}/stop`);
  assert.equal(hub.agents.isRunning(nova.id), false);
  assert.equal((await internal(tN, '/mcp/list_agents', {})).status, 401, 'old session token is revoked');
  await api('POST', `/api/agents/${nova.id}/start`, {});
  const relaunch = await waitFor(() => {
    const l = fakeLaunch('nova');
    return l.env.CREW_SESSION_TOKEN !== tN && l;
  });
  assert.equal(relaunch.args[relaunch.args.indexOf('--resume') + 1], firstSession);

  // One switch moves every agent to the project's default mode, and auto launches without the opt-in dialog.
  const sw = await api('PATCH', `/api/projects/${p.body.id}`, { settings: { defaultPermissionMode: 'auto' }, applyPermissionModeToAgents: true });
  assert.equal(sw.status, 200, JSON.stringify(sw.body));
  assert.equal(sw.body.restartRequired, true);
  const after = (await api('GET', `/api/projects/${p.body.id}`)).body.agents;
  assert.deepEqual(after.map((a: { permissionMode: string }) => a.permissionMode), ['auto', 'auto']);
  await api('POST', `/api/agents/${nova.id}/stop`);
  await api('POST', `/api/agents/${nova.id}/start`, {});
  const autoLaunch = await waitFor(() => {
    const l = fakeLaunch('nova');
    return l.args[l.args.indexOf('--permission-mode') + 1] === 'auto' && l;
  });
  const autoSettings = JSON.parse(readFileSync(autoLaunch.args[autoLaunch.args.indexOf('--settings') + 1], 'utf8'));
  assert.equal(autoSettings.skipAutoPermissionPrompt, true);

  // Kill switch.
  assert.equal((await api('POST', `/api/projects/${p.body.id}/stop-all`)).body.stopped, 2);
});
