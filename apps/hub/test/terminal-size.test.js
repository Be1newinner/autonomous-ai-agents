// A restart (task switch, Restart, auto-start) launches Claude at the pane's last size,
// not the 120x36 default: a PTY wider than the pane leaves repeated, garbled lines.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-size-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

let hub;
before(() => {
  hub = createHub({ ...loadConfig(), port: 0 }, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
});
after(() => hub.close());

const launchFile = (h) => join(process.env.CREW_HOME, `fake-${h}.json`);
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}
const launched = (h) => waitFor(() => existsSync(launchFile(h)) && JSON.parse(readFileSync(launchFile(h), 'utf8')));

test("a restarted agent's PTY keeps the size the UI last reported", async () => {
  const p = hub.db.createProject({ name: 'p', repoPath: repo, baseBranch: 'main' });
  const dev = hub.db.createAgent({ projectId: p.id, handle: 'dev1', role: 'dev', permissionMode: 'manual', personaNotes: '' });

  await hub.agents.start(dev.id);
  const first = await launched('dev1');
  assert.deepEqual([first.cols, first.rows], [120, 36], 'default before the UI reports a size');

  hub.agents.resize(dev.id, 57, 30);
  hub.agents.resize(dev.id, 3, 2); // ignored: out of range
  await hub.agents.stop(dev.id);
  rmSync(launchFile('dev1'));

  await hub.agents.start(dev.id);
  const second = await launched('dev1');
  assert.deepEqual([second.cols, second.rows], [57, 30]);
  await hub.agents.stop(dev.id);
});
