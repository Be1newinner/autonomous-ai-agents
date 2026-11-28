// Per-agent Claude Code installation / config folder, and per-agent Jira
// accounts for every agent including the Project Manager.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeJira } from '@crew/jira/testing';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-accounts-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { detectClaudeInstalls, checkClaudeBinary } = await import('../src/claudeInstalls.ts');

/** A tiny script that answers --version like Claude Code (or like something else). */
function fakeBinary(path, versionLine) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho "${versionLine}"\n`);
  chmodSync(path, 0o755);
}

test('detects Claude Code installs, de-duplicates symlinks, marks the default, skips impostors', async () => {
  const home = join(tmp, 'fakehome');
  fakeBinary(join(home, '.local/share/claude/versions/1.0.1'), '1.0.1 (Claude Code)');
  fakeBinary(join(home, '.local/share/claude/versions/1.0.2'), '1.0.2 (Claude Code)');
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  symlinkSync(join(home, '.local/share/claude/versions/1.0.2'), join(home, '.local/bin/claude'));
  fakeBinary(join(home, '.nvm/versions/node/v20.0.0/bin/claude'), 'some other tool 3.0');
  fakeBinary(join(home, 'opt/claude-old/claude'), '0.9.0 (Claude Code)');

  const found = await detectClaudeInstalls({ home, pathEnv: join(home, '.local/bin') });
  assert.deepEqual(
    found.map((i) => [i.path.replace(home, '~'), i.version, i.isDefault]),
    [
      ['~/.local/bin/claude', '1.0.2', true],
      ['~/.local/share/claude/versions/1.0.1', '1.0.1', false],
    ],
  );

  assert.equal((await checkClaudeBinary('claude')).ok, false, 'relative paths are rejected');
  assert.match((await checkClaudeBinary(join(home, '.nvm/versions/node/v20.0.0/bin/claude'))).error, /doesn't look like Claude Code/);
  assert.deepEqual(await checkClaudeBinary(join(home, 'opt/claude-old/claude')), { ok: true, version: '0.9.0', configDir: null });
});

test('finds self-contained setups like ~/.gsb (claude-* launchers), and searches folders typed in', async () => {
  const { launcherConfigDir } = await import('../src/claudeInstalls.ts');
  const home = join(tmp, 'gsbhome');
  const real = join(home, '.gsb/bin/claude-real');
  fakeBinary(real, '2.1.322 (Claude Code)');
  // A launcher like the user's: picks its own Claude account, then runs the real binary.
  const launcher = join(home, '.gsb/bin/claude-gsb');
  writeFileSync(launcher, `#!/usr/bin/env bash\nexport CLAUDE_CONFIG_DIR="$HOME/.gsb/config"\nexport DISABLE_AUTOUPDATER=1\nexec "${real}" "$@"\n`);
  chmodSync(launcher, 0o755);
  fakeBinary(join(home, '.tools/bin/claude-helper'), 'not claude 1.0');

  assert.equal(launcherConfigDir(launcher, home), join(home, '.gsb/config'));
  assert.equal(launcherConfigDir(real, home), null);

  const found = await detectClaudeInstalls({ home, pathEnv: '' });
  assert.deepEqual(
    found.map((i) => [i.path.replace(home, '~'), i.version, i.source, i.configDir?.replace(home, '~') ?? null]).sort(),
    // claude-real is hidden: it's what claude-gsb runs, and running it directly would skip the gsb account.
    [['~/.gsb/bin/claude-gsb', '2.1.322', '~/.gsb', '~/.gsb/config']],
  );

  // Typing the folder itself lists what's inside (the launcher, not the binary it wraps).
  const r = await checkClaudeBinary(join(home, '.gsb'));
  assert.equal(r.ok, false);
  assert.match(r.error, /is a folder/);
  assert.deepEqual(r.candidates.map((c) => c.path.replace(home, '~')), ['~/.gsb/bin/claude-gsb']);

  // Picking the wrapped binary points at its launcher instead, and resolves to the launcher's account.
  const { wrappingLauncher, resolveClaude } = await import('../src/claudeInstalls.ts');
  assert.equal(wrappingLauncher(real, home), launcher);
  assert.equal(wrappingLauncher(launcher, home), null);
  const wrapped = await checkClaudeBinary(real);
  assert.equal(wrapped.ok, true);
  assert.equal(wrapped.launcher, launcher);
  assert.deepEqual(resolveClaude(real, '/elsewhere', home), { bin: launcher, configDir: join(home, '.gsb/config') });
  assert.deepEqual(resolveClaude('claude', '/elsewhere', home), { bin: 'claude', configDir: '/elsewhere' });
  assert.match((await checkClaudeBinary(join(home, '.tools'))).error, /no Claude Code program was found/);
});

const fake = new FakeJira({
  users: [
    { email: 'admin@x.io', token: 'ta', accountId: 'acc-admin', displayName: 'Admin Bot', admin: true },
    { email: 'pm@x.io', token: 'tp', accountId: 'acc-pm', displayName: 'PM Bot' },
    { email: 'dev@x.io', token: 'td', accountId: 'acc-dev', displayName: 'Dev Bot' },
  ],
});
let cfg, hub, base;
before(async () => {
  await fake.start();
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  cfg.port = hub.server.address().port;
  base = `http://127.0.0.1:${cfg.port}`;
});
after(async () => {
  await hub.close();
  await fake.stop();
});

async function api(method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const tool = (token, name, body = {}) =>
  fetch(`${base}/internal/mcp/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-crew-agent-token': token },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const launch = (handle) => {
  const f = join(process.env.CREW_HOME, `fake-${handle}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}
function makeRepo(name) {
  const repo = join(tmp, name);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return repo;
}

test('an agent runs the Claude Code install and config folder chosen for it', async () => {
  const p = (await api('POST', '/projects', { repoPath: makeRepo('claude-pick') })).body;
  const pm = p.agents.find((a) => a.isLead);

  // A second "install" of the fake claude somewhere else.
  const alt = join(tmp, 'other-install/claude');
  mkdirSync(dirname(alt), { recursive: true });
  copyFileSync(join(here, 'fixtures/fake-claude.mjs'), alt);
  chmodSync(alt, 0o755);
  const notClaude = join(tmp, 'not-claude.sh');
  writeFileSync(notClaude, '#!/bin/sh\necho nope\n');
  chmodSync(notClaude, 0o755);

  assert.equal((await api('PATCH', `/agents/${pm.id}`, { claudeBin: notClaude })).status, 400);
  assert.equal((await api('PATCH', `/agents/${pm.id}`, { claudeBin: 'relative/claude' })).status, 400);

  const configDir = join(tmp, 'second-account');
  const patched = await api('PATCH', `/agents/${pm.id}`, { claudeBin: alt, claudeConfigDir: configDir });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.claudeBin, alt);

  const checked = (await api('POST', '/claude/check', { path: alt, configDir })).body;
  assert.deepEqual(checked.binary, { ok: true, version: '9.9.9', configDir: null });
  assert.equal(checked.configDir.loggedInBefore, false);

  await api('POST', `/agents/${pm.id}/start`, {});
  const l = await waitFor(() => launch('project-manager'));
  assert.equal(l.bin, alt, 'launched the chosen install');
  assert.equal(l.env.CLAUDE_CONFIG_DIR, configDir, 'separate Claude account/config');
  assert.ok(existsSync(configDir), 'config folder created');
  await api('POST', `/projects/${p.id}/stop-all`);

  // Machine-specific Claude settings never go into the shared crew.json.
  await new Promise((r) => setTimeout(r, 400));
  assert.doesNotMatch(readFileSync(join(tmp, 'claude-pick/crew.json'), 'utf8'), /other-install|second-account|claudeBin/);

  // Claude settings given at creation are saved too.
  const created = await api('POST', `/projects/${p.id}/agents`, { handle: 'dev', role: 'backend', claudeBin: alt, claudeConfigDir: configDir });
  assert.equal(created.body.claudeBin, alt);
  assert.equal(created.body.claudeConfigDir, configDir);

  // Choosing the raw binary behind a launcher (claude-real behind claude-acct) saves the launcher,
  // so the agent really runs on the launcher's account instead of the default ~/.claude login.
  const acctReal = join(tmp, 'acct/bin/claude-real');
  mkdirSync(dirname(acctReal), { recursive: true });
  copyFileSync(join(here, 'fixtures/fake-claude.mjs'), acctReal);
  chmodSync(acctReal, 0o755);
  const acctLauncher = join(tmp, 'acct/bin/claude-acct');
  writeFileSync(acctLauncher, `#!/usr/bin/env bash\nexport CLAUDE_CONFIG_DIR="${join(tmp, 'acct/config')}"\nexec "${acctReal}" "$@"\n`);
  chmodSync(acctLauncher, 0o755);
  const viaRaw = await api('PATCH', `/agents/${pm.id}`, { claudeBin: acctReal, claudeConfigDir: null });
  assert.equal(viaRaw.body.claudeBin, acctLauncher, 'saved as the launcher');
  rmSync(join(process.env.CREW_HOME, 'fake-project-manager.json'), { force: true });
  await api('POST', `/agents/${pm.id}/start`, {});
  const l2 = await waitFor(() => launch('project-manager'));
  assert.equal(l2.env.CLAUDE_CONFIG_DIR, join(tmp, 'acct/config'), "runs on the launcher's account");
  await api('POST', `/projects/${p.id}/stop-all`);

  // Back to the default.
  assert.equal((await api('PATCH', `/agents/${pm.id}`, { claudeBin: null, claudeConfigDir: null })).body.claudeBin, null);
});

test("a session saved under another Claude account isn't resumed", async () => {
  const { savedUnderOtherAccount } = await import('../src/agents.ts');
  const { homedir } = await import('node:os');
  const t = (dir) => join(dir, 'projects/-repo/abc.jsonl');
  assert.equal(savedUnderOtherAccount(t('/a/config'), '/a/config'), false);
  assert.equal(savedUnderOtherAccount(t('/a/config'), '/a/config/'), false);
  assert.equal(savedUnderOtherAccount(t('/a/config'), '/b/config'), true);
  assert.equal(savedUnderOtherAccount(t(join(homedir(), '.claude')), null), false, 'null = ~/.claude');
  assert.equal(savedUnderOtherAccount(t(join(homedir(), '.claude')), '/b/config'), true);
  assert.equal(savedUnderOtherAccount('/somewhere/odd.jsonl', '/b/config'), false, 'unknown layout: leave resume alone');
});

test('the Project Manager can use its own Jira account, or fall back to the admin account', async () => {
  const p = (await api('POST', '/projects', { repoPath: makeRepo('pm-jira') })).body;
  await api('PUT', `/projects/${p.id}/jira`, { site: fake.url, projectKey: 'SHOP', email: 'admin@x.io', token: 'ta' });
  const pm = p.agents.find((a) => a.isLead);
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev', role: 'backend', jira: { email: 'dev@x.io', token: 'td' } })).body;

  // Give the PM its own (non-admin) Jira account.
  const connected = await api('PUT', `/agents/${pm.id}/jira`, { email: 'pm@x.io', token: 'tp' });
  assert.equal(connected.body.jira.displayName, 'PM Bot');
  await api('POST', `/agents/${pm.id}/start`, {});
  const l = await waitFor(() => {
    const x = launch('project-manager');
    return x && x.env.CREW_PROJECT_ID === p.id && x;
  });
  const token = l.env.CREW_SESSION_TOKEN;
  assert.match(l.args[l.args.indexOf('--append-system-prompt') + 1], /you act as PM Bot/);

  const key = fake.addIssue({ summary: 'Billing page' });
  fake.requests.length = 0;
  const denied = await tool(token, 'jira_assign', { key, agent: 'dev', acceptance: ['it works'] });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /Your Jira account \(PM Bot\) isn't allowed to assign issues/);
  assert.ok(fake.requests.some((r) => r.user === 'pm@x.io'), 'the PM used its own account');

  // Disconnect: the PM falls back to the project's admin account.
  await api('DELETE', `/agents/${pm.id}/jira`);
  const ok = await tool(token, 'jira_assign', { key, agent: 'dev', acceptance: ['it works'] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(fake.issues.get(key).assignee, 'acc-dev');
  await api('POST', `/projects/${p.id}/stop-all`);
  assert.ok(dev.jira);
});
