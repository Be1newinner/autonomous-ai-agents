// Oversized sessions aren't resumed: a fresh one starts with a compact handoff note.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'crew-handoff-'));
process.env.CREW_HOME = join(tmp, 'home');
process.env.CREW_CLAUDE_BIN = join(here, 'fixtures/fake-claude.mjs');

const { createHub } = await import('../src/app.ts');
const { loadConfig } = await import('../src/config.ts');
const { MemoryStore } = await import('../src/secrets.ts');
const { lastAssistantText, shouldStartFresh, messagesText } = await import('../src/handoff.ts');
const { usageFromTranscript } = await import('../src/usage.ts');

const repo = join(tmp, 'repo');
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@e.st', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

const line = (o) => JSON.stringify(o);

test('pure helpers: last assistant text, context size, threshold', () => {
  const transcript = [
    line({ type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'first' }], usage: { input_tokens: 5, cache_read_input_tokens: 1000 } } }),
    line({ type: 'user', message: { content: 'ok' } }),
    line({ type: 'assistant', message: { id: 'b', content: [{ type: 'tool_use' }, { type: 'text', text: 'Login page done; tests next.' }], usage: { input_tokens: 10, cache_read_input_tokens: 5000, cache_creation_input_tokens: 200 } } }),
  ].join('\n');
  assert.equal(lastAssistantText(transcript), 'Login page done; tests next.');
  assert.equal(usageFromTranscript(transcript).contextTokens, 5210);
  assert.equal(shouldStartFresh(130_000, 120_000), true);
  assert.equal(shouldStartFresh(100_000, 120_000), false);
  assert.equal(shouldStartFresh(999_999, 0), false, 'a limit of 0 disables it');
});

let cfg, hub, base;
before(async () => {
  cfg = { ...loadConfig(), port: 0 };
  hub = createHub(cfg, ':memory:', { secrets: new MemoryStore(), background: false, claudeDir: join(tmp, 'claude') });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  cfg.port = hub.server.address().port;
  base = `http://127.0.0.1:${cfg.port}/api`;
});
after(() => hub.close());

const api = async (method, path, body) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await res.text();
  return { status: res.status, body: t ? JSON.parse(t) : null };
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

test('a small session resumes; a big one starts fresh with a handoff', async () => {
  const p = (await api('POST', '/projects', { repoPath: repo })).body;
  const dev = (await api('POST', `/projects/${p.id}/agents`, { handle: 'dev1', role: 'backend' })).body;
  const f = join(process.env.CREW_HOME, 'fake-dev1.json');
  const launched = async () => waitFor(() => existsSync(f) && JSON.parse(readFileSync(f, 'utf8')));

  await api('POST', `/agents/${dev.id}/start`, {});
  const first = await launched();
  assert.ok(first.args.includes('--session-id'));

  // The session saved a transcript, and finished a turn.
  const transcript = join(tmp, 'transcript.jsonl');
  writeFileSync(transcript, line({ type: 'assistant', message: { id: 'z', content: [{ type: 'text', text: 'Half way: the API is done, UI left.' }], usage: { input_tokens: 10 } } }) + '\n');
  const sessionId = hub.db.lastSession(dev.id).id;
  hub.db.setTranscriptPath(sessionId, transcript);
  hub.db.setSessionUsage(sessionId, { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheCreationTokens: 1, turns: 1, contextTokens: 30_000 });
  await api('POST', `/agents/${dev.id}/stop`);

  rmSync(f);
  await api('POST', `/agents/${dev.id}/start`, {});
  const resumed = await launched();
  assert.ok(resumed.args.includes('--resume'), 'a small session is resumed');
  await api('POST', `/agents/${dev.id}/stop`);

  // During the task the PM settled a question (read), and something new is still unread.
  const decision = hub.db.addMessage({ projectId: p.id, from: 'human', to: 'dev1', kind: 'message', body: 'Use the v2 endpoint,\nnot v1.' });
  hub.db.markRead('dev1', [decision.id]);
  hub.db.addMessage({ projectId: p.id, from: 'human', to: 'dev1', kind: 'message', body: 'still unread' });

  // Now it has grown big.
  const sid2 = hub.db.lastSession(dev.id).id;
  hub.db.setTranscriptPath(sid2, transcript);
  hub.db.setSessionUsage(sid2, { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheCreationTokens: 1, turns: 1, contextTokens: 250_000 });
  rmSync(f);
  await api('POST', `/agents/${dev.id}/start`, {});
  const fresh = await launched();
  assert.ok(fresh.args.includes('--session-id') && !fresh.args.includes('--resume'), 'a big session is not resumed');
  const prompt = fresh.args.at(-1);
  assert.match(prompt, /Fresh session[\s\S]*250k tokens/);
  assert.match(prompt, /Recent commits:[\s\S]*init/);
  assert.match(prompt, /Half way: the API is done, UI left\./);
  assert.match(prompt, /Messages you received on this task\. They still apply:\n- the human: Use the v2 endpoint, not v1\./, 'decisions survive the handoff');
  assert.doesNotMatch(prompt, /still unread/, 'unread messages come through the inbox, not twice');
  await api('POST', `/projects/${p.id}/stop-all`);
});

test('handoff messages are capped and trimmed', () => {
  const msgs = Array.from({ length: 12 }, (_, i) => ({ from: i % 2 ? 'lead' : 'crew', body: `m${i} ` + 'x'.repeat(i === 11 ? 900 : 5) }));
  const t = messagesText(msgs);
  assert.match(t, /latest 8; 4 older not shown, read_inbox with include_read=true has them/);
  assert.doesNotMatch(t, /m3 /);
  assert.match(t, /- Crew: m4 /);
  assert.match(t, /- @lead: m11 x+…$/);
  assert.ok(t.length < 8 * 520 + 200);
  assert.equal(messagesText([]), '');
});
