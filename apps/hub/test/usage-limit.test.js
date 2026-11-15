import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectUsageLimit, limitActive, parseResetTime } from '../src/usageLimit.ts';

const now = new Date(2026, 10, 15, 10, 0, 0); // 15 Nov 2026, 10:00 local

test('detects the 5-hour limit with a reset time, through ANSI codes', () => {
  const l = detectUsageLimit('\x1b[31m5-hour limit reached ∙ resets 3pm\x1b[0m\r\n', now);
  assert.ok(l);
  assert.equal(l.resetText, '3pm');
  assert.equal(new Date(l.resetAt).getHours(), 15);
  assert.equal(new Date(l.resetAt).getDate(), 15);
});

test('detects other wordings', () => {
  assert.ok(detectUsageLimit('Claude usage limit reached. Your limit will reset at 3am', now));
  assert.ok(detectUsageLimit("You've hit your limit · resets 11:30pm (Asia/Calcutta)", now));
  assert.equal(detectUsageLimit('Weekly limit reached ∙ resets Nov 20 at 9am', now).resetAt && new Date(detectUsageLimit('Weekly limit reached ∙ resets Nov 20 at 9am', now).resetAt).getDate(), 20);
});

test('ignores ordinary text and handles a missing reset time', () => {
  assert.equal(detectUsageLimit('We should add a rate limit to the API and handle 429s', now), null);
  const l = detectUsageLimit('Claude usage limit reached', now);
  assert.equal(l.resetAt, null);
  assert.ok(limitActive(l, now.getTime() + 3600_000));
  assert.ok(!limitActive(l, now.getTime() + 6 * 3600_000));
});

test('a reset time already past today means tomorrow', () => {
  const t = parseResetTime('9am', now);
  assert.equal(t.getDate(), 16);
});
