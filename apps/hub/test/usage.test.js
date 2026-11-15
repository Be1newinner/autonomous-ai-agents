import { test } from 'node:test';
import assert from 'node:assert/strict';

const { usageFromTranscript } = await import('../src/usage.ts');

const line = (o) => JSON.stringify(o);

test('sums usage once per assistant message, ignoring repeats and non-assistant lines', () => {
  const text = [
    line({ type: 'user', message: { content: 'hi' } }),
    line({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 } } }),
    // the same message streamed again with its final output count
    line({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 } } }),
    line({ type: 'assistant', message: { id: 'm2', usage: { input_tokens: 3, output_tokens: 4 } } }),
    'not json "usage"',
  ].join('\n');
  assert.deepEqual(usageFromTranscript(text), {
    inputTokens: 13,
    outputTokens: 24,
    cacheReadTokens: 100,
    cacheCreationTokens: 5,
    turns: 2,
    contextTokens: 3, // the latest message: input 3, no cache
  });
});

test('an empty transcript is zero', () => {
  assert.equal(usageFromTranscript('').turns, 0);
});
