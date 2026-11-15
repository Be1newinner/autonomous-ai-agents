import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { buildBrief } = await import('../src/brief.ts');

const mk = () => mkdtempSync(join(tmpdir(), 'crew-brief-'));

test('generated brief covers package manager, scripts and layout', () => {
  const d = mk();
  writeFileSync(join(d, 'README.md'), '# Shop\n\nA small storefront with a cart and checkout for local bakeries.\n');
  writeFileSync(join(d, 'pnpm-lock.yaml'), '');
  writeFileSync(join(d, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', build: 'tsc', secret: 'x' } }));
  mkdirSync(join(d, 'src'));
  mkdirSync(join(d, 'node_modules'));
  writeFileSync(join(d, 'CLAUDE.md'), 'rules');
  const b = buildBrief(d, 'Shop');
  assert.match(b, /A small storefront/);
  assert.match(b, /Package manager: pnpm/);
  assert.match(b, /`pnpm test` \(node --test\)/);
  assert.match(b, /`pnpm build` \(tsc\)/);
  assert.doesNotMatch(b, /secret/);
  assert.match(b, /Top-level folders: src\./);
  assert.match(b, /Read CLAUDE\.md/);
});

test('a hand-written .crew/brief.md replaces the generated brief', () => {
  const d = mk();
  writeFileSync(join(d, 'package.json'), '{}');
  mkdirSync(join(d, '.crew'));
  writeFileSync(join(d, '.crew', 'brief.md'), 'Use bun. Tests need docker.');
  assert.equal(buildBrief(d, 'X'), 'Use bun. Tests need docker.');
});

test('an empty repo gives an empty brief, and the brief is capped', () => {
  assert.equal(buildBrief(mk(), 'X'), '');
  const d = mk();
  writeFileSync(join(d, 'README.md'), 'x'.repeat(5000));
  assert.ok(buildBrief(d, 'X').length <= 2400);
});
