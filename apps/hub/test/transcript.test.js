import { test } from 'node:test';
import assert from 'node:assert/strict';

const { chatFromTranscript } = await import('../src/transcript.ts');

const line = (o) => JSON.stringify(o);
const jsonl = [
  '{"cut off line',
  line({ type: 'summary', summary: 'x' }),
  line({ type: 'user', timestamp: '2026-11-01T10:00:00Z', message: { content: 'Build the cart page' } }),
  line({ type: 'user', isMeta: true, timestamp: '2026-11-01T10:00:01Z', message: { content: 'meta' } }),
  line({ type: 'user', timestamp: '2026-11-01T10:00:02Z', message: { content: [{ type: 'text', text: '<system-reminder>hook context</system-reminder>' }] } }),
  line({
    type: 'assistant',
    timestamp: '2026-11-01T10:00:05Z',
    message: {
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Starting with the layout.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'pnpm test' } },
        { type: 'tool_use', name: 'mcp__crew__send_message', input: { to: 'pm', body: 'Which API?' } },
      ],
    },
  }),
  line({ type: 'user', timestamp: '2026-11-01T10:00:09Z', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'ok 12 passed' }] }] } }),
  line({ type: 'assistant', isSidechain: true, timestamp: '2026-11-01T10:00:10Z', message: { content: [{ type: 'text', text: 'subagent' }] } }),
  line({ type: 'assistant', timestamp: '2026-11-02T09:00:00Z', message: { content: [{ type: 'text', text: 'Next day.' }] } }),
].join('\n');

test('transcript becomes a readable chat: prompts, replies and one line per tool call', () => {
  const chat = chatFromTranscript(jsonl);
  assert.deepEqual(
    chat.map((e) => [e.role, e.text]),
    [
      ['user', 'Build the cart page'],
      ['assistant', 'Starting with the layout.'],
      ['tool', 'Bash: pnpm test'],
      ['tool', 'crew.send_message: pm'],
      ['tool', '→ ok 12 passed'],
      ['assistant', 'Next day.'],
    ],
  );
});

test("a session's time range keeps only its own part of a shared (resumed) transcript", () => {
  const chat = chatFromTranscript(jsonl, { from: '2026-11-02T00:00:00Z', to: null });
  assert.deepEqual(chat.map((e) => e.text), ['Next day.']);
});
