import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CrewDb } from '../src/index.ts';

test('projects, agents and port blocks', () => {
  const db = new CrewDb(':memory:');
  const p = db.createProject({ name: 'demo', repoPath: '/tmp/demo', baseBranch: 'main' });
  const a = db.createAgent({ projectId: p.id, handle: 'atlas', role: 'lead', isLead: true });
  const b = db.createAgent({ projectId: p.id, handle: 'nova', role: 'frontend' });
  assert.equal(a.isLead, true);
  assert.equal(b.portBase - a.portBase, 10);
  assert.throws(() => db.createAgent({ projectId: p.id, handle: 'nova', role: 'backend' }));
  assert.equal(db.getAgentByHandle(p.id, 'nova')?.id, b.id);
});

test('inbox: direct messages, broadcasts and per-reader read state', () => {
  const db = new CrewDb(':memory:');
  const p = db.createProject({ name: 'demo', repoPath: '/tmp/demo2', baseBranch: 'main' });
  for (const h of ['atlas', 'nova', 'orion']) db.createAgent({ projectId: p.id, handle: h, role: 'x' });

  const dm = db.addMessage({ projectId: p.id, from: 'atlas', to: 'nova', kind: 'dm', body: 'hi nova' });
  const bc = db.addMessage({ projectId: p.id, from: 'atlas', to: '*', kind: 'broadcast', body: 'standup' });

  assert.deepEqual(db.inbox(p.id, 'nova', { unreadOnly: true }).map((m) => m.id), [dm.id, bc.id]);
  assert.deepEqual(db.inbox(p.id, 'orion', { unreadOnly: true }).map((m) => m.id), [bc.id]);
  assert.equal(db.inbox(p.id, 'atlas', { unreadOnly: true }).length, 0, 'sender does not get own broadcast');

  db.markRead('nova', [dm.id, bc.id]);
  assert.equal(db.unreadCount(p.id, 'nova'), 0);
  assert.equal(db.unreadCount(p.id, 'orion'), 1, 'broadcast still unread for orion');

  const reply = db.addMessage({ projectId: p.id, from: 'nova', to: 'atlas', kind: 'reply', replyTo: dm.id, body: 'hey' });
  assert.equal(db.findReply(dm.id)?.id, reply.id);
  assert.equal(db.countPairMessagesSince(p.id, 'atlas', 'nova', '1970-01-01'), 2);
});
