import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SkillInfo, SkillSource } from '@crew/shared/types';

/** Reads `name` and `description` from a SKILL.md YAML frontmatter block. */
export function parseFrontmatter(md: string): { name?: string; description?: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i]!.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let [, key, value] = kv as unknown as [string, string, string];
    // Folded / literal block scalars: collect the indented lines that follow.
    if (/^[>|][-+]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) parts.push(lines[++i]!.trim());
      value = parts.join(' ');
    }
    out[key] = value.trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
  }
  return { name: out.name, description: out.description };
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const subdirs = (p: string) => (isDir(p) ? readdirSync(p).filter((d) => !d.startsWith('.') && isDir(join(p, d))) : []);

function readSkill(dir: string, source: SkillSource, prefix: string | null, plugin: string | null): SkillInfo | null {
  const file = join(dir, 'SKILL.md');
  if (!existsSync(file)) return null;
  let fm: { name?: string; description?: string } = {};
  try {
    fm = parseFrontmatter(readFileSync(file, 'utf8'));
  } catch {}
  const base = fm.name?.trim() || dir.split(/[\\/]/).pop()!;
  return {
    name: prefix ? `${prefix}:${base}` : base,
    description: (fm.description ?? '').slice(0, 500),
    source,
    plugin,
    path: file,
  };
}

/** Skills in `<root>/<skill>/SKILL.md`. */
function scanSkillsDir(root: string, source: SkillSource, prefix: string | null, plugin: string | null): SkillInfo[] {
  return subdirs(root)
    .map((d) => readSkill(join(root, d), source, prefix, plugin))
    .filter((s): s is SkillInfo => s !== null);
}

/** A plugin folder: `<plugin>/skills/<skill>/SKILL.md`, named `<plugin>:<skill>`. */
function scanPlugin(pluginDir: string): SkillInfo[] {
  const name = pluginDir.split(/[\\/]/).pop()!;
  let pluginName = name;
  for (const manifest of [join(pluginDir, '.claude-plugin', 'plugin.json'), join(pluginDir, 'plugin.json')]) {
    try {
      pluginName = JSON.parse(readFileSync(manifest, 'utf8')).name || pluginName;
      break;
    } catch {}
  }
  return scanSkillsDir(join(pluginDir, 'skills'), 'plugin', pluginName, pluginName);
}

export interface DiscoverOptions {
  /** Project repo (or worktree) root. */
  projectDir?: string;
  /** Claude config dir; defaults to $CLAUDE_CONFIG_DIR or ~/.claude. */
  claudeDir?: string;
}

/**
 * Lists the skills Claude Code would offer in `projectDir`:
 *  - project:  <repo>/.claude/skills/<name>
 *  - user:     ~/.claude/skills/<name>
 *  - synced:   ~/.claude/skills/synced/<id>/<name>        (from claude.ai, named anthropic-skills:<name>)
 *  - plugin:   ~/.claude/plugins/synced/<id>/<plugin>/skills/<name>, and plugins listed in installed_plugins.json
 * Earlier sources win when names collide, matching "project overrides user".
 */
export function discoverSkills(o: DiscoverOptions = {}): SkillInfo[] {
  const claudeDir = o.claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  const found: SkillInfo[] = [];

  if (o.projectDir) found.push(...scanSkillsDir(join(o.projectDir, '.claude', 'skills'), 'project', null, null));

  const userSkills = join(claudeDir, 'skills');
  found.push(...scanSkillsDir(userSkills, 'user', null, null).filter((s) => !s.path.includes(`${join(userSkills, 'synced')}`)));
  for (const bundle of subdirs(join(userSkills, 'synced'))) {
    found.push(...scanSkillsDir(join(userSkills, 'synced', bundle), 'synced', 'anthropic-skills', null));
  }

  for (const bundle of subdirs(join(claudeDir, 'plugins', 'synced'))) {
    for (const plugin of subdirs(join(claudeDir, 'plugins', 'synced', bundle))) found.push(...scanPlugin(join(claudeDir, 'plugins', 'synced', bundle, plugin)));
  }
  try {
    const installed = JSON.parse(readFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8'));
    const entries = Object.values(installed.plugins ?? installed) as unknown[];
    for (const e of entries.flat()) {
      const p = (e as { installPath?: string })?.installPath;
      if (p && isDir(p)) found.push(...scanPlugin(p));
    }
  } catch {}

  const seen = new Set<string>();
  return found
    .filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Folders that hold skill definitions. Agents need the human's approval to edit these. */
export function skillDirs(projectDir: string, claudeDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')) {
  return { project: join(projectDir, '.claude', 'skills'), user: join(claudeDir, 'skills'), plugins: join(claudeDir, 'plugins') };
}
