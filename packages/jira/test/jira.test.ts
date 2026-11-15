import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JiraClient, JiraError, adfToText, normalizeSite, textToAdf, issueText } from '../src/index.ts';
import { FakeJira } from '../src/testing/fakeJira.ts';

test('normalizeSite', () => {
  assert.equal(normalizeSite('acme'), 'https://acme.atlassian.net');
  assert.equal(normalizeSite('acme.atlassian.net/'), 'https://acme.atlassian.net');
  assert.equal(normalizeSite('http://127.0.0.1:9999'), 'http://127.0.0.1:9999');
  assert.throws(() => normalizeSite('http://acme.atlassian.net'), /https/);
});

test('ADF round trip and rich ADF to text', () => {
  assert.equal(adfToText(textToAdf('Hello\nworld\n\nSecond para')), 'Hello\nworld\n\nSecond para');
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'works' }] }] }] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'x()' }] },
    ],
  };
  assert.equal(adfToText(doc), '## Acceptance\n\n- works\n\n```ts\nx()\n```');
});

test('client against fake Jira: search, assign, transition, comment, permissions', async () => {
  const fake = await new FakeJira({
    users: [
      { email: 'lead@x', token: 't1', accountId: 'acc-lead', displayName: 'Lead Bot', admin: true },
      { email: 'nova@x', token: 't2', accountId: 'acc-nova', displayName: 'Nova Bot' },
    ],
  }).start();
  try {
    const admin = new JiraClient({ site: fake.url, email: 'lead@x', token: 't1' });
    const nova = new JiraClient({ site: fake.url, email: 'nova@x', token: 't2' });
    await assert.rejects(new JiraClient({ site: fake.url, email: 'nova@x', token: 'bad' }).myself(), (e: JiraError) => e.status === 401);
    assert.equal((await nova.myself()).accountId, 'acc-nova');

    const k = fake.addIssue({ summary: 'Login page', description: 'Build it.\n\nWith tests.' });
    await assert.rejects(nova.assign(k, 'acc-nova'), (e: JiraError) => e.status === 403);
    await admin.assign(k, 'acc-nova');
    const mine = await nova.search('project = SHOP AND assignee = currentUser() AND statusCategory != Done');
    assert.deepEqual(mine.map((i) => i.key), [k]);
    assert.equal(mine[0]!.assigneeName, 'Nova Bot');

    assert.equal(await nova.transitionTo(k, 'in progress'), 'In Progress');
    await assert.rejects(nova.transitionTo(k, 'Shipped'), /Available: "To Do", "In Review", "Done"/);
    await nova.comment(k, 'Started');
    const detail = await nova.getIssue(k);
    assert.equal(detail.status, 'In Progress');
    assert.match(issueText(detail), /Description:\nBuild it\.\n\nWith tests\.[\s\S]*Nova Bot.*Started/);

    const created = await admin.createIssue({ projectKey: 'SHOP', summary: 'New one' });
    assert.ok(created.startsWith('SHOP-'));
    await assert.rejects(nova.createIssue({ projectKey: 'SHOP', summary: 'nope' }), (e: JiraError) => e.status === 403);
  } finally {
    await fake.stop();
  }
});
