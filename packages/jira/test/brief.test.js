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
