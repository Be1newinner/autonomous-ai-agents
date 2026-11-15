// Conflict watcher: developers editing the same files are told once, and told again only for new overlaps.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { newConflicts, conflictMessages, ConflictWatcher } = await import('../src/conflicts.ts');

const c = (file, ...handles) => ({ file, handles });

test('newConflicts: only unannounced overlaps are fresh; resolved ones are forgotten', () => {
  const first = newConflicts(new Set(), [c('a.ts', 'nova', 'orion')]);
  assert.equal(first.fresh.length, 1);
  const again = newConflicts(first.keep, [c('a.ts', 'nova', 'orion')]);
  assert.equal(again.fresh.length, 0);
  const resolved = newConflicts(again.keep, []);
  assert.equal(resolved.keep.size, 0);
  assert.equal(newConflicts(resolved.keep, [c('a.ts', 'nova', 'orion')]).fresh.length, 1, 'a resolved overlap that returns is news again');
  assert.equal(newConflicts(first.keep, [c('a.ts', 'nova', 'orion', 'vega')]).fresh.length, 1, 'a third developer joining is news');
});

test('conflictMessages: one message per developer, naming the others', () => {
  const m = conflictMessages([c('a.ts', 'nova', 'orion'), c('b.ts', 'nova', 'vega')]);
  assert.deepEqual([...m.keys()].sort(), ['nova', 'orion', 'vega']);
  assert.match(m.get('nova'), /a\.ts \(also changed by @orion\)[\s\S]*b\.ts \(also changed by @vega\)/);
  assert.match(m.get('orion'), /a\.ts \(also changed by @nova\)/);
  assert.doesNotMatch(m.get('orion'), /b\.ts/);
});

test('the watcher notifies once per overlap and not again until it changes', async () => {
  let current = [c('a.ts', 'nova', 'orion')];
  const sent = [];
  const w = new ConflictWatcher(
    async () => current,
    (projectId, to, body) => sent.push({ projectId, to, body }),
    () => ['p1'],
  );
  await w.tick();
  assert.deepEqual(sent.map((s) => s.to).sort(), ['nova', 'orion']);
  await w.tick();
  assert.equal(sent.length, 2, 'no repeat');
  current = [];
  await w.tick();
  current = [c('a.ts', 'nova', 'orion')];
  await w.tick();
  assert.equal(sent.length, 4, 'came back after being resolved');
});

test('a failing lookup is skipped and keeps what was announced', async () => {
  let fail = false;
  const sent = [];
  const w = new ConflictWatcher(
    async () => {
      if (fail) throw new Error('git broke');
      return [c('a.ts', 'nova', 'orion')];
    },
    (_p, to) => sent.push(to),
    () => ['p1'],
  );
  await w.tick();
  fail = true;
  await w.tick();
  fail = false;
  await w.tick();
  assert.equal(sent.length, 2);
});
