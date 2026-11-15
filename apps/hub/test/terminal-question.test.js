import assert from 'node:assert/strict';
import { test } from 'node:test';
import { questionFromTranscript } from '../src/terminalQuestion.ts';

const line = (type, content) => JSON.stringify({ type, message: { content } });

test('an agent that ended its turn with a question becomes a review', () => {
  const t = [
    line('user', 'do the thing'),
    line('assistant', [{ type: 'text', text: 'I found two ways to store this.\n\nShould I use Redis or Postgres for the session store?' }]),
  ].join('\n');
  const q = questionFromTranscript(t);
  assert.equal(q.title, 'Should I use Redis or Postgres for the session store?');
  assert.match(q.question, /two ways/);
});

test('no question, or already answered, gives nothing', () => {
  assert.equal(questionFromTranscript([line('assistant', [{ type: 'text', text: 'Done. All tests pass.' }])].join('\n')), null);
  assert.equal(
    questionFromTranscript([line('assistant', [{ type: 'text', text: 'Redis or Postgres?' }]), line('user', 'Postgres')].join('\n')),
    null,
  );
  // A tool result is not a human answer.
  assert.ok(
    questionFromTranscript([line('assistant', [{ type: 'text', text: 'Redis or Postgres?' }]), line('user', [{ type: 'tool_result', content: 'x' }])].join('\n')),
  );
});

test('a cut-off first line is ignored', () => {
  const t = ['{"type":"assistant","mess', line('assistant', [{ type: 'text', text: 'Ship it now?' }])].join('\n');
  assert.equal(questionFromTranscript(t).title, 'Ship it now?');
});
