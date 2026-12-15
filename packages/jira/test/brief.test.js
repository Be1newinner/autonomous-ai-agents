import { test } from 'node:test';
import assert from 'node:assert/strict';

const { issueBrief, issueText } = await import('../src/client.ts');

const issue = (description) => ({
  key: 'SHOP-1',
  summary: 'Add cart',
  status: 'To Do',
  statusCategory: 'new',
  assigneeAccountId: 'a',
  assigneeName: 'Nova',
  priority: 'High',
  issueType: 'Task',
  labels: ['x'],
  updated: '2026-01-01',
  url: 'http://j/SHOP-1',
  description,
  parent: 'SHOP-0',
  links: ['blocks SHOP-2'],
  comments: [{ author: 'a', created: '2026-01-01T00:00:00Z', body: 'a long discussion' }],
});

test('brief leaves out links, comments and URL, and trims long descriptions', () => {
  const short = issueBrief(issue('Do it'));
  assert.match(short, /SHOP-1: Add cart\nTo Do · High · Nova\n\nDo it/);
  assert.doesNotMatch(short, /discussion|blocks|http/);

  const long = issueBrief(issue('x'.repeat(5000)), 100);
  assert.match(long, /4900 more characters; call jira_get with full=true/);
  assert.ok(long.length < issueText(issue('x'.repeat(5000))).length);
});

test('a trimmed brief keeps the acceptance criteria at the end of a long description', () => {
  const desc = `${'Background. '.repeat(300)}\n\nAcceptance criteria:\n- adds an item to the cart\n- run: pnpm test -- cart`;
  const b = issueBrief(issue(desc), 200);
  assert.match(b, /Acceptance criteria:\n- adds an item to the cart\n- run: pnpm test -- cart$/);
  assert.match(b, /more characters; call jira_get with full=true/);
  assert.ok(b.length < 600, `brief stays short (${b.length})`);

  // Criteria near the top: the cut keeps them and nothing is repeated.
  const top = issueBrief(issue(`Acceptance criteria:\n- one\n\n${'Notes. '.repeat(400)}`), 200);
  assert.equal(top.match(/Acceptance criteria/g).length, 1);
  assert.match(top, /- one/);
  assert.ok(top.length < 400);

  // Criteria in the middle: kept, and the notes after them are not mistaken for criteria.
  const mid = issueBrief(issue(`${'Intro. '.repeat(100)}\n\nAcceptance criteria:\n1. first\n2. second\n\nNotes:\n${'Later. '.repeat(300)}`), 200);
  assert.match(mid, /Acceptance criteria:\n1\. first\n2\. second$/);
  assert.doesNotMatch(mid, /Later\./);

  // Very long criteria are capped too.
  const huge = issueBrief(issue(`intro\n\nDefinition of done:\n${'- check\n'.repeat(1000)}`), 100);
  assert.ok(huge.length < 2300);
  assert.match(huge, /criteria continue; call jira_get with full=true/);
});
