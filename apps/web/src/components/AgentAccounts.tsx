'use client';
import { useEffect, useState } from 'react';
import type { AgentJira, AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { Button, Field, inputCls } from './ui';

interface ClaudeInstall {
  path: string;
  realPath: string;
  version: string | null;
  source: string;
  isDefault: boolean;
  /** Set when this is a launcher script that picks its own Claude account (CLAUDE_CONFIG_DIR). */
  configDir: string | null;
}

const CUSTOM = '__custom__';

/** Shortens /home/<you>/… to ~/… for display. */
const tilde = (p: string) => p.replace(/^\/home\/[^/]+|^\/Users\/[^/]+/, '~');

function installLabel(i: ClaudeInstall) {
  return `${i.version}: ${tilde(i.path)}${i.configDir ? ` (own account: ${tilde(i.configDir)})` : ` (${i.source})`}`;
}

/**
 * Which Claude Code this agent runs, and (optionally) which Claude config
 * folder, i.e. which Claude login/account, settings and skills it uses.
 */
export function ClaudeSection({
  bin,
  configDir,
  onChange,
}: {
  bin: string;
  configDir: string;
  onChange: (v: { bin: string; configDir: string }) => void;
}) {
  const [installs, setInstalls] = useState<ClaudeInstall[] | null>(null);
  const [binCheck, setBinCheck] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ClaudeInstall[]>([]);
  const [dirCheck, setDirCheck] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(Boolean(configDir));

  const load = (refresh = false) =>
    api<ClaudeInstall[]>('GET', `/claude/installations${refresh ? '?refresh=1' : ''}`).then(setInstalls, () => setInstalls([]));
  useEffect(() => {
    load();
  }, []);

  const def = installs?.find((i) => i.isDefault);
  const others = (installs ?? []).filter((i) => !i.isDefault);
  const [custom, setCustom] = useState(false);
  // Once installs are known, a saved path that isn't one of them is a custom path.
  useEffect(() => {
    if (installs && bin && !installs.some((i) => i.path === bin)) {
      setCustom(true);
      check(bin); // also catches a saved raw binary that should run through its launcher
    }
  }, [installs]);
  const selectValue = custom ? CUSTOM : bin && def?.path === bin ? '' : bin;

  async function check(path: string) {
    setBinCheck(null);
    setCandidates([]);
    if (!path.trim()) return;
    type Check = {
      binary: { ok: boolean; version?: string; error?: string; configDir?: string | null; launcher?: string; candidates?: ClaudeInstall[] };
    };
    const r: Check = await api<Check>('POST', '/claude/check', { path }).catch((e: Error) => ({ binary: { ok: false, error: e.message } }));
    if (r.binary.ok && r.binary.launcher) {
      // The raw binary behind a launcher: running it directly would skip the launcher's account.
      const launcher = r.binary.launcher;
      setCustom(!installs?.some((x) => x.path === launcher));
      onChange({ bin: launcher, configDir });
      setBinCheck(
        `✓ Switched to ${tilde(launcher)}: ${tilde(path)} is the program it runs, and running that directly would use your default Claude account instead of ${r.binary.configDir ? tilde(r.binary.configDir) : 'the launcher\'s'}. Save to apply.`,
      );
    } else if (r.binary.ok) {
      setBinCheck(`✓ Claude Code ${r.binary.version}${r.binary.configDir ? `, uses its own account: ${tilde(r.binary.configDir)}` : ''}`);
    } else {
      // A folder (like ~/.gsb): offer the Claude Code programs found inside it.
      setBinCheck(`${r.binary.candidates?.length ? '' : '✗ '}${r.binary.error}`);
      setCandidates(r.binary.candidates ?? []);
    }
  }

  function pick(i: ClaudeInstall) {
    setCandidates([]);
    setBinCheck(`✓ Claude Code ${i.version}${i.configDir ? `, uses its own account: ${tilde(i.configDir)}` : ''}`);
    const listed = installs?.some((x) => x.path === i.path);
    setCustom(!listed);
    onChange({ bin: i.path, configDir });
  }

  const selected = installs?.find((i) => i.path === bin) ?? candidates.find((i) => i.path === bin);
  const launcherAccount = selected?.configDir ?? null;

  async function checkDir(dir: string) {
    setDirCheck(null);
    if (!dir.trim()) return;
    const r = await api<{ configDir: { exists: boolean; loggedInBefore: boolean } }>('POST', '/claude/check', { configDir: dir }).catch(
      (e: Error) => (setDirCheck(`✗ ${e.message}`), null),
    );
    if (!r) return;
    setDirCheck(
      r.configDir.loggedInBefore
        ? '✓ Existing Claude config: this agent uses that login, settings and skills.'
        : "New config folder: on first start, Claude asks you to log in, in this agent's terminal. Use the account you want for this agent.",
    );
  }

  return (
    <div className="space-y-2 rounded-md border border-line p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold">Claude Code</span>
        <button type="button" className="text-[11px] text-muted hover:text-fg" onClick={() => load(true)} title="Look for installations again">
          ↻ Rescan
        </button>
      </div>
      <Field label="Installation" hint="Use a different install or pinned version for this agent if you have several.">
        <select
          className={inputCls}
          value={selectValue}
          onChange={(e) => {
            const v = e.target.value;
            setBinCheck(null);
            if (v === CUSTOM) {
              setCustom(true);
              onChange({ bin: '', configDir });
            } else {
              setCustom(false);
              onChange({ bin: v, configDir });
            }
          }}
        >
          <option value="">
            Default: `claude` on your PATH{def ? ` (${def.version})` : installs ? ' (not found!)' : ''}
          </option>
          {others.map((i) => (
            <option key={i.path} value={i.path}>
              {installLabel(i)}
            </option>
          ))}
          <option value={CUSTOM}>Custom path…</option>
        </select>
      </Field>
      {custom && (
        <div className="flex gap-2">
          <input
            className={`${inputCls} font-mono text-xs`}
            placeholder="/full/path/to/claude, or a folder like ~/.gsb"
            value={bin}
            onChange={(e) => onChange({ bin: e.target.value, configDir })}
            onBlur={() => check(bin)}
          />
          <Button type="button" onClick={() => check(bin)}>
            Check
          </Button>
        </div>
      )}
      {binCheck && (
        <p className={`text-[11px] ${binCheck.startsWith('✓') ? 'text-emerald-300' : binCheck.startsWith('✗') ? 'text-red-300' : 'text-muted'}`}>{binCheck}</p>
      )}
      {candidates.length > 0 && (
        <div className="space-y-1">
          {candidates.map((c) => (
            <button
              type="button"
              key={c.path}
              onClick={() => pick(c)}
              className="block w-full rounded-md border border-line px-2 py-1.5 text-left font-mono text-[11px] hover:border-violet-500 hover:bg-white/5"
            >
              {installLabel(c)}
            </button>
          ))}
        </div>
      )}
      {launcherAccount && (
        <p className="rounded-md bg-sky-500/10 px-2 py-1.5 text-[11px] text-sky-200">
          This launcher picks its own Claude account ({tilde(launcherAccount)}), so the agent uses that login, settings and skills.
          {configDir.trim() && ' Your config folder below is ignored: the launcher sets its own.'}
        </p>
      )}

      {!showAdvanced ? (
        <button type="button" className="text-[11px] text-violet-300 hover:underline" onClick={() => setShowAdvanced(true)}>
          Use a different Claude account for this agent…
        </button>
      ) : (
        <Field
          label="Claude config folder (optional)"
          hint="Sets CLAUDE_CONFIG_DIR: a separate Claude login/account, settings and skills for this agent. Leave empty to use your normal ~/.claude."
        >
          <input
            className={`${inputCls} font-mono text-xs`}
            placeholder="~/.claude-agents/nova"
            value={configDir}
            onChange={(e) => onChange({ bin, configDir: e.target.value })}
            onBlur={() => checkDir(configDir)}
          />
        </Field>
      )}
      {dirCheck && <p className={`text-[11px] ${dirCheck.startsWith('✗') ? 'text-red-300' : 'text-muted'}`}>{dirCheck}</p>}
      <p className="text-[11px] text-muted/80">These settings stay on this machine. They're not written to crew.json.</p>
    </div>
  );
}

/**
 * The agent's own Jira account. Required for developers in a Jira project;
 * optional for the Project Manager, which otherwise uses the project's admin account.
 * In create mode, the parent sends the values with the new agent.
 */
export function JiraSection({
  agent,
  isLead,
  adminName,
  email,
  token,
  onChange,
  onError,
}: {
  agent?: AgentView;
  isLead: boolean;
  adminName: string;
  email: string;
  token: string;
  onChange: (v: { email: string; token: string }) => void;
  onError: (msg: string | null) => void;
}) {
  const [state, setState] = useState<AgentJira | null>(agent?.jira ?? null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const creating = !agent;

  async function connect() {
    if (!agent) return;
    setBusy(true);
    onError(null);
    try {
      const v = await api<AgentView>('PUT', `/agents/${agent.id}/jira`, { email: email.trim(), token: token.trim() });
      setState(v.jira);
      setChanging(false);
      onChange({ email: v.jira?.email ?? email, token: '' });
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!agent) return;
    const v = await api<AgentView>('DELETE', `/agents/${agent.id}/jira`).catch((e: Error) => (onError(e.message), null));
    if (v) setState(null);
  }

  const required = !isLead;
  return (
    <div className={`space-y-2 rounded-md border p-3 ${required && !state ? 'border-violet-500/40' : 'border-line'}`}>
      <div className="text-xs font-semibold">Jira account {required ? '(required)' : '(optional)'}</div>
      <p className="text-[11px] text-muted">
        {isLead
          ? `The Project Manager's own Jira user, used to read the backlog, assign, create and comment. Without one it uses the project's admin account (${adminName}). If you set one, give it permission to assign issues.`
          : "The Jira user you've set up for this developer. It works only on issues assigned to this account, keeps their status up to date, and picks its next open issue. Without it, the developer can't start."}{' '}
        Create an API token at id.atlassian.com → Security → API tokens.
      </p>

      {state && !changing ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="mr-auto">
            Connected as <b>{state.displayName}</b> <span className="text-muted">({state.email})</span>
          </span>
          <Button type="button" onClick={() => (setChanging(true), onChange({ email: state.email, token: '' }))}>
            Change token
          </Button>
          <Button type="button" variant="danger" onClick={disconnect}>
            Disconnect
          </Button>
        </div>
      ) : (
        <>
          <input className={inputCls} placeholder="jira-user@company.com" value={email} onChange={(e) => onChange({ email: e.target.value, token })} />
          <input className={inputCls} type="password" placeholder="Jira API token" value={token} onChange={(e) => onChange({ email, token: e.target.value })} />
          {!creating && (
            <div className="flex gap-2">
              <Button type="button" variant="primary" disabled={busy || !email || !token} onClick={connect}>
                {busy ? 'Checking…' : state ? 'Save new token' : 'Connect'}
              </Button>
              {changing && (
                <Button type="button" variant="ghost" onClick={() => setChanging(false)}>
                  Cancel
                </Button>
              )}
            </div>
          )}
          {creating && <p className="text-[11px] text-muted">Checked with Jira when you create the agent.</p>}
        </>
      )}
    </div>
  );
}
