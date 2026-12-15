import { test } from 'node:test';
import assert from 'node:assert/strict';

const { parseClientFrame } = await import('../src/frames.ts');

const id = '0b8a4f2e-6a51-4c1d-9a0e-2f1c3d4e5f60';

test('well-formed frames pass through', () => {
  assert.deepEqual(parseClientFrame(JSON.stringify({ t: 'sub', ch: `project:${id}` })), { frame: { t: 'sub', ch: `project:${id}` } });
  assert.deepEqual(parseClientFrame(JSON.stringify({ t: 'unsub', ch: `pty:${id}` })), { frame: { t: 'unsub', ch: `pty:${id}` } });
  assert.deepEqual(parseClientFrame(JSON.stringify({ t: 'pty-in', agentId: id, data: 'ls\r' })), { frame: { t: 'pty-in', agentId: id, data: 'ls\r' } });
  assert.deepEqual(parseClientFrame(JSON.stringify({ t: 'pty-resize', agentId: id, cols: 120, rows: '40' })), {
    frame: { t: 'pty-resize', agentId: id, cols: 120, rows: 40 },
  });
});

test('JSON that is not an object is refused instead of throwing', () => {
  // `null.t` used to throw inside the socket's message handler, which crashes the Hub process.
  for (const raw of ['null', '5', '"sub"', '[]', 'true']) {
    assert.ok('error' in parseClientFrame(raw), raw);
  }
  assert.deepEqual(parseClientFrame('{oops'), { error: 'Invalid JSON' });
});

test('ids and channels must have the expected shape', () => {
  // An object as agentId would reach the SQLite lookup and throw there.
  assert.ok('error' in parseClientFrame(JSON.stringify({ t: 'pty-in', agentId: {}, data: 'x' })));
  assert.ok('error' in parseClientFrame(JSON.stringify({ t: 'pty-in', agentId: id, data: 42 })));
  assert.ok('error' in parseClientFrame(JSON.stringify({ t: 'pty-resize', agentId: 'not-an-id', cols: 80, rows: 24 })));
  assert.ok('error' in parseClientFrame(JSON.stringify({ t: 'pty-resize', agentId: id, cols: 'wide', rows: 24 })));
  assert.ok('error' in parseClientFrame(JSON.stringify({ t: 'sub', ch: 'project:../../etc' })));
  assert.ok('error' in parseClientFrame(JSON.stringify({ t: 'sub' })));
  assert.deepEqual(parseClientFrame(JSON.stringify({ t: 'shutdown' })), { error: 'Unknown frame' });
});
