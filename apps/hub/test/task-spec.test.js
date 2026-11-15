import { test } from 'node:test';
import assert from 'node:assert/strict';

const { normalizeScope, scopeOverlaps, pathsOverlap, normalizeCriteria, descriptionHasCriteria, specText } = await import('../src/taskSpec.ts');

test('scope paths are normalised', () => {
  assert.deepEqual(normalizeScope(['./src/ui/', '/src/ui/**', 'src\\api\\users.ts', '  ', 'src/ui']), ['src/ui', 'src/api/users.ts']);
});

test('overlap is on path boundaries, not string prefixes', () => {
  assert.equal(pathsOverlap('src/ui', 'src/ui/button.tsx'), true);
  assert.equal(pathsOverlap('src/ui', 'src/ui'), true);
  assert.equal(pathsOverlap('src/ui', 'src/uikit'), false);
  assert.deepEqual(scopeOverlaps(['src/ui', 'api'], ['src/ui/button.tsx', 'docs']), ['src/ui']);
  assert.deepEqual(scopeOverlaps(['a'], ['b']), []);
});

test('criteria are cleaned and detected in descriptions', () => {
  assert.deepEqual(normalizeCriteria(['- logs in ', '* ', 'shows errors']), ['logs in', 'shows errors']);
  assert.equal(descriptionHasCriteria('Build it.\n\nAcceptance Criteria:\n- x'), true);
  assert.equal(descriptionHasCriteria('Build it.'), false);
});

test('the developer sees criteria and scope', () => {
  const t = specText({ acceptance: ['a', 'b'], scope: ['src/ui'] });
  assert.match(t, /definition of done\):\n- a\n- b/);
  assert.match(t, /only: src\/ui/);
  assert.equal(specText({ acceptance: [], scope: [] }), '');
});
