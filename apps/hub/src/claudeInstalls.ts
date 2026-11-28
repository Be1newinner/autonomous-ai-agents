// Finds Claude Code installations on this machine, so each agent can use a
// specific one (e.g. a pinned older version, or a separate install).
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface ClaudeInstall {
  /** Path to run. */
  path: string;
  /** Where it really lives, after following symlinks. */
  realPath: string;
  version: string | null;
  /** Where we found it: PATH, native versions folder, nvm, etc. */
  source: string;
  /** The one `claude` resolves to by default (CREW_CLAUDE_BIN, else first on PATH). */
  isDefault: boolean;
  /** For launcher scripts that set CLAUDE_CONFIG_DIR themselves (a separate Claude account): that folder. */
  configDir: string | null;
}

/** Names that may be Claude Code: `claude`, `claude-gsb`, `claude-real`, `claude.exe`… (checked with --version later). */
const isClaudeName = (name: string) => /^claude([-_.][\w.-]+)?$/i.test(name);

/** Executables named claude* directly inside `dir`. */
function claudeFilesIn(dir: string): string[] {
  return listDirSafe(dir)
    .filter(isClaudeName)
    .map((n) => join(dir, n))
    .filter(isExecutableFile);
}

function listDirSafe(d: string) {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
}

/**
 * If `bin` is a small launcher script that sets CLAUDE_CONFIG_DIR (like
 * `export CLAUDE_CONFIG_DIR="$HOME/.gsb/config"`), returns that folder.
 */
export function launcherConfigDir(bin: string, home = homedir()): string | null {
  try {
    if (statSync(bin).size > 16 * 1024) return null; // a real binary, not a script
    const text = readFileSync(bin, 'utf8');
    if (!text.startsWith('#!')) return null;
    const m = text.match(/CLAUDE_CONFIG_DIR=(["']?)([^"'\s;]+)\1/);
    if (!m) return null;
    const v = m[2]!.replace(/^\$\{?HOME\}?/, home).replace(/^~(?=\/|$)/, home);
    return isAbsolute(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * If `bin` is the real binary behind a launcher script in the same folder
 * (e.g. `claude-tsd` sets CLAUDE_CONFIG_DIR, then runs `claude-real`), that
 * launcher. Running the binary directly would skip the launcher's account and
 * silently use the default ~/.claude login instead.
 */
export function wrappingLauncher(bin: string, home = homedir()): string | null {
  if (!isAbsolute(bin) || launcherConfigDir(bin, home)) return null;
  const name = basename(bin).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const runsBin = new RegExp(`(^|[/"'\\s])${name}(["'\\s]|$)`, 'm');
  for (const f of claudeFilesIn(dirname(bin))) {
    if (f === bin || !launcherConfigDir(f, home)) continue;
    try {
      if (runsBin.test(readFileSync(f, 'utf8'))) return f;
    } catch {
      /* unreadable: not ours */
    }
  }
  return null;
}

/**
 * The program and Claude account an agent really runs with: a wrapped binary
 * is swapped for its launcher, and a launcher's own CLAUDE_CONFIG_DIR wins
 * over the agent's config folder setting.
 */
export function resolveClaude(bin: string, configDir: string | null, home = homedir()): { bin: string; configDir: string | null } {
  const b = wrappingLauncher(bin, home) ?? bin;
  return { bin: b, configDir: (isAbsolute(b) ? launcherConfigDir(b, home) : null) ?? configDir };
}

function isExecutableFile(p: string) {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const listDir = (d: string) => {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
};

export interface DetectOptions {
  pathEnv?: string;
  home?: string;
  /** CREW_CLAUDE_BIN or another explicit default. */
  defaultBin?: string;
}

/** Candidate paths in priority order (duplicates removed later by real path). */
export function candidatePaths(o: DetectOptions = {}): { path: string; source: string }[] {
  const home = o.home ?? homedir();
  const out: { path: string; source: string }[] = [];
  const add = (path: string, source: string) => out.push({ path, source });

  if (o.defaultBin && isAbsolute(o.defaultBin)) add(o.defaultBin, 'CREW_CLAUDE_BIN');
  const pathDirs = (o.pathEnv ?? process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of pathDirs) add(join(dir, 'claude'), 'PATH');
  // Other claude-* launchers on PATH (e.g. claude-work, claude-gsb).
  for (const dir of pathDirs) for (const f of claudeFilesIn(dir)) if (basename(f) !== 'claude') add(f, 'PATH');
  add(join(home, '.local/bin/claude'), 'native installer');
  add(join(home, '.claude/local/claude'), 'local install (~/.claude/local)');
  add(join(home, '.claude/local/node_modules/.bin/claude'), 'local install (~/.claude/local)');
  for (const p of ['/usr/local/bin/claude', '/usr/bin/claude', '/opt/homebrew/bin/claude']) add(p, 'system');
  add(join(home, '.npm-global/bin/claude'), 'npm global');
  add(join(home, '.bun/bin/claude'), 'bun');
  add(join(home, '.volta/bin/claude'), 'volta');
  for (const v of listDir(join(home, '.nvm/versions/node'))) add(join(home, '.nvm/versions/node', v, 'bin/claude'), `nvm (node ${v})`);
  // Self-contained setups in hidden folders, e.g. ~/.gsb/bin/claude-gsb.
  for (const d of listDirSafe(home).filter((n) => n.startsWith('.') && n !== '.' && n !== '..')) {
    for (const f of claudeFilesIn(join(home, d, 'bin'))) add(f, `~/${d}`);
  }
  for (const f of claudeFilesIn(join(home, 'bin'))) add(f, '~/bin');
  // The native installer keeps every downloaded version side by side.
  const versionsDir = join(home, '.local/share/claude/versions');
  for (const v of listDir(versionsDir).sort().reverse()) add(join(versionsDir, v), `installed version ${v}`);
  return out;
}

/** Runs `<bin> --version`; returns the version if it's Claude Code, else null. */
export async function claudeVersion(bin: string): Promise<string | null> {
  try {
    const { stdout } = await run(bin, ['--version'], { timeout: 8000, env: { ...process.env, CLAUDECODE: '' } });
    const line = stdout.trim().split('\n')[0] ?? '';
    if (!/claude code/i.test(line)) return null;
    return line.match(/\d+\.\d+\.\d+[^\s]*/)?.[0] ?? line;
  } catch {
    return null;
  }
}

/** Every distinct Claude Code installation found, default first. */
export async function detectClaudeInstalls(o: DetectOptions = {}): Promise<ClaudeInstall[]> {
  const seen = new Map<string, { path: string; source: string }>();
  for (const c of candidatePaths(o)) {
    if (!isExecutableFile(c.path)) continue;
    let real: string;
    try {
      real = realpathSync(c.path);
    } catch {
      continue;
    }
    if (!seen.has(real)) seen.set(real, c);
  }

  // What plain `claude` would run: an explicit default, else the first match on PATH.
  const firstOnPath = candidatePaths({ ...o, defaultBin: undefined }).find((c) => c.source === 'PATH' && isExecutableFile(c.path));
  const defaultPath = o.defaultBin && isAbsolute(o.defaultBin) ? o.defaultBin : firstOnPath?.path;
  const defaultReal = defaultPath && existsSync(defaultPath) ? realpathSync(defaultPath) : null;

  const installs = await Promise.all(
    [...seen].map(async ([realPath, c]) => ({
      path: c.path,
      realPath,
      source: c.source,
      version: await claudeVersion(c.path),
      isDefault: realPath === defaultReal,
      configDir: launcherConfigDir(c.path, o.home),
    })),
  );
  return installs
    .filter((i) => i.version !== null && !wrappingLauncher(i.path, o.home))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

export type BinaryCheck =
  /** `launcher`: `p` is the binary behind this launcher, which should be run instead (and is described here). */
  | { ok: true; version: string; configDir: string | null; launcher?: string }
  | { ok: false; error: string; candidates?: ClaudeInstall[] };

/** Claude Code programs inside a folder the human pointed at (the folder, bin/, local/, node_modules/.bin, versions/*). */
export async function findInFolder(dir: string): Promise<ClaudeInstall[]> {
  const files = [
    ...claudeFilesIn(dir),
    ...claudeFilesIn(join(dir, 'bin')),
    ...claudeFilesIn(join(dir, 'local')),
    ...claudeFilesIn(join(dir, 'node_modules/.bin')),
    ...listDirSafe(join(dir, 'versions'))
      .map((v) => join(dir, 'versions', v))
      .filter(isExecutableFile),
  ];
  const seen = new Set<string>();
  const out: ClaudeInstall[] = [];
  for (const f of files) {
    if (seen.has(f) || wrappingLauncher(f)) continue;
    seen.add(f);
    const version = await claudeVersion(f);
    if (!version) continue;
    out.push({ path: f, realPath: realpathSync(f), source: dirname(f), version, isDefault: false, configDir: launcherConfigDir(f) });
  }
  // Launchers that pick their own account first: they're usually the intended entry point.
  return out.sort((a, b) => Number(Boolean(b.configDir)) - Number(Boolean(a.configDir)));
}

/** Checks a path the human typed in: absolute, executable, and really Claude Code. Folders are searched. */
export async function checkClaudeBinary(p: string): Promise<BinaryCheck> {
  if (!isAbsolute(p)) return { ok: false, error: 'Use the full path, e.g. /home/you/.local/bin/claude' };
  if (!existsSync(p)) return { ok: false, error: `Nothing at ${p}` };
  if (statSync(p).isDirectory()) {
    const candidates = await findInFolder(p);
    return candidates.length
      ? { ok: false, error: `${p} is a folder. Pick the Claude Code program inside it:`, candidates }
      : { ok: false, error: `${p} is a folder, and no Claude Code program was found in it (or in its bin/ folder).` };
  }
  if (!isExecutableFile(p)) return { ok: false, error: `${p} is not an executable file` };
  const version = await claudeVersion(p);
  if (!version) return { ok: false, error: `${p} doesn't look like Claude Code (\`--version\` didn't say so)` };
  const launcher = wrappingLauncher(p);
  if (launcher) return { ok: true, version, configDir: launcherConfigDir(launcher), launcher };
  return { ok: true, version, configDir: launcherConfigDir(p) };
}
