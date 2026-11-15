import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverSkills, parseFrontmatter } from '../src/index.ts';

function skill(dir: string, name: string, desc: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: >\n  ${desc}\n  continued\n---\n# body\n`);
}

test('parseFrontmatter handles quotes and folded text', () => {
  assert.deepEqual(parseFrontmatter('---\nname: "pdf"\ndescription: Read PDFs\n---\nx'), { name: 'pdf', description: 'Read PDFs' });
  assert.deepEqual(parseFrontmatter('no frontmatter'), {});
});

test('discovers project, user, synced and plugin skills with Claude Code names', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-skills-'));
  const repo = join(root, 'repo');
  const claude = join(root, 'claude');
  skill(join(repo, '.claude/skills/deploy'), 'deploy', 'Ship it');
  skill(join(claude, 'skills/deploy'), 'deploy', 'User version, shadowed by project');
  skill(join(claude, 'skills/notes'), 'notes', 'Take notes');
  skill(join(claude, 'skills/synced/abc/pdf'), 'pdf', 'PDF tools');
  skill(join(claude, 'plugins/synced/abc/engineering/skills/debug'), 'debug', 'Debugging');
  mkdirSync(join(claude, 'plugins/synced/abc/engineering/.claude-plugin'), { recursive: true });
  writeFileSync(join(claude, 'plugins/synced/abc/engineering/.claude-plugin/plugin.json'), '{"name":"engineering"}');

  const found = discoverSkills({ projectDir: repo, claudeDir: claude });
  assert.deepEqual(
    found.map((s) => `${s.source}:${s.name}`),
    ['synced:anthropic-skills:pdf', 'project:deploy', 'plugin:engineering:debug', 'user:notes'],
  );
  assert.equal(found.find((s) => s.name === 'deploy')!.description, 'Ship it continued');
});
