// A compact project brief given to every agent once, in its system prompt: how to install, run
// and test, and how the repo is laid out. Saves each agent from re-exploring the repo on every
// session (tokens) and from guessing the wrong commands (accuracy).
//
// A hand-written `.crew/brief.md` in the repo replaces the generated one entirely.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BRIEF_CHARS = 2400;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'target', 'vendor', '__pycache__', 'venv']);
const SCRIPT_KEYS = ['dev', 'start', 'build', 'test', 'typecheck', 'lint', 'format'];

const read = (p: string): string | null => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

function packageManager(root: string): { name: string; run: string } | null {
  const has = (f: string) => existsSync(join(root, f));
  if (has('pnpm-lock.yaml')) return { name: 'pnpm', run: 'pnpm' };
  if (has('yarn.lock')) return { name: 'yarn', run: 'yarn' };
  if (has('bun.lockb') || has('bun.lock')) return { name: 'bun', run: 'bun run' };
  if (has('package-lock.json') || has('package.json')) return { name: 'npm', run: 'npm run' };
  return null;
}

function topLevelDirs(root: string): string[] {
  try {
    return readdirSync(root)
      .filter((n) => !n.startsWith('.') && !SKIP_DIRS.has(n) && statSync(join(root, n)).isDirectory())
      .sort()
      .slice(0, 14);
  } catch {
    return [];
  }
}

function readmeLead(root: string): string | null {
  const t = read(join(root, 'README.md'));
  if (!t) return null;
  const para = t
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^#+\s.*$/gm, '').replace(/[`>*_]|!?\[[^\]]*\]\([^)]*\)/g, '').trim())
    .find((p) => p.length > 30 && !p.startsWith('|') && !p.startsWith('<'));
  return para ? para.replace(/\s+/g, ' ').slice(0, 320) : null;
}

export function buildBrief(repoPath: string, projectName: string): string {
  const custom = read(join(repoPath, '.crew', 'brief.md'))?.trim();
  if (custom) return custom.slice(0, MAX_BRIEF_CHARS * 2);

  const lines: string[] = [];
  const lead = readmeLead(repoPath);
  if (lead) lines.push(lead);

  const pkgText = read(join(repoPath, 'package.json'));
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as { scripts?: Record<string, string>; workspaces?: unknown };
      const pm = packageManager(repoPath);
      lines.push(`Package manager: ${pm?.name ?? 'npm'}${pkg.workspaces || existsSync(join(repoPath, 'pnpm-workspace.yaml')) ? ' (workspace/monorepo)' : ''}. Install: \`${pm?.name ?? 'npm'} install\`.`);
      const scripts = SCRIPT_KEYS.filter((k) => pkg.scripts?.[k]).map((k) => `\`${pm?.run ?? 'npm run'} ${k}\` (${String(pkg.scripts![k]).slice(0, 60)})`);
      if (scripts.length) lines.push(`Scripts: ${scripts.join('; ')}.`);
    } catch {
      /* unreadable package.json: skip */
    }
  }
  if (existsSync(join(repoPath, 'pyproject.toml'))) lines.push('Python project (pyproject.toml). Check it for the test and lint commands.');
  if (existsSync(join(repoPath, 'Cargo.toml'))) lines.push('Rust project: `cargo build`, `cargo test`.');
  if (existsSync(join(repoPath, 'go.mod'))) lines.push('Go project: `go build ./...`, `go test ./...`.');
  if (existsSync(join(repoPath, 'Makefile'))) lines.push('Has a Makefile: `make help` or read it for targets.');
  if (existsSync(join(repoPath, 'tsconfig.json')) || existsSync(join(repoPath, 'tsconfig.base.json'))) lines.push('TypeScript: keep it type-clean.');

  const dirs = topLevelDirs(repoPath);
  if (dirs.length) lines.push(`Top-level folders: ${dirs.join(', ')}.`);
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md']) {
    if (existsSync(join(repoPath, f))) lines.push(`Read ${f} for the project's conventions.`);
  }

  if (!lines.length) return '';
  const out = lines.map((l) => `- ${l}`).join('\n');
  return `${projectName}:\n${out}`.slice(0, MAX_BRIEF_CHARS);
}
