import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import * as pty from '@lydell/node-pty';
import type { CrewDb } from '@crew/db';
import { branchExists, currentBranch, defaultBaseBranch, ensureWorktree } from '@crew/git-worktrees';
import { channels, paths } from '@crew/shared';
import type { Agent, AgentStatus, AgentView, Project, SkillInfo, UsageLimit } from '@crew/shared/types';
import type { Bus } from './bus.ts';
import type { HubConfig } from './config.ts';
import { writeAgentFiles } from './agentFiles.ts';
import { usageFromFile } from './usage.ts';
import { buildHandoff, shouldStartFresh } from './handoff.ts';
import { mainModel, subagentModel } from './models.ts';
import { resolveClaude } from './claudeInstalls.ts';
import { accountKey, detectUsageLimit, limitActive, stripAnsi } from './usageLimit.ts';

const HUMAN_ACTOR = 'human';
const SCROLLBACK_BYTES = 1024 * 1024;
const HUMAN_TYPING_GRACE_MS = 4000;
/** Claude Code fires SessionStart slightly before its input box accepts keystrokes. */
const INPUT_SETTLE_MS = 1500;
/** How long to wait for UserPromptSubmit after typing a nudge before pressing Enter again. */
const NUDGE_CONFIRM_MS = 5000;

interface Live {
  agentId: string;
  proc: pty.IPty;
  sessionRowId: string;
  transcriptPath?: string;
  claudeSessionId: string;
  worktreePath: string;
  branch: string;
  token: string;
  status: AgentStatus;
  statusDetail: string | null;
  scrollback: string[];
  scrollbackBytes: number;
  lastHumanInputAt: number;
  /** When the TUI is ready for typed input (0 = not yet). */
  readyAt: number;
  lastPromptAt: number;
  nudgeTimer: NodeJS.Timeout | null;
  pendingNudge: boolean;
  /** Initial prompt for a restart into another task's worktree, applied when the agent goes idle. */
  pendingSwitch: string | null;
  /** The pending switch starts a new conversation instead of resuming this worktree's last one. */
  pendingFresh?: boolean;
  stopping: boolean;
  /** Recent terminal text (ANSI stripped), for spotting messages split across chunks. */
  limitTail: string;
}

/** An agent whose worktree setup commands are still running. */
interface Preparing {
  child: ChildProcess | null;
  cancelled: boolean;
  detail: string;
  scrollback: string[];
}

export interface StartOptions {
  fresh?: boolean;
  cols?: number;
  rows?: number;
  /** First prompt for the session (passed to `claude` as its prompt argument). */
  initialPrompt?: string;
}

export class AgentManager {
  private live = new Map<string, Live>();
  /** agent id -> last terminal size the UI reported. */
  private sizes = new Map<string, { cols: number; rows: number }>();
  /** Set during Hub shutdown so delayed restarts don't run against a closed database. */
  private closing = false;
  private statusListeners: ((agentId: string, status: AgentStatus) => void)[] = [];

  /** Called after every status change (e.g. the round tracker in rhythm mode watches for an idle PM). */
  onStatus(fn: (agentId: string, status: AgentStatus) => void) {
    this.statusListeners.push(fn);
  }
  private preparing = new Map<string, Preparing>();
  private byToken = new Map<string, string>();
  /** Usage limits hit, per Claude account (an account is shared by every agent that runs on it). */
  private limits = new Map<string, UsageLimit>();
  /** Called once when an account first hits its limit. */
  onUsageLimit: ((agent: Agent, limit: UsageLimit) => void) | null = null;
  /** Called after a turn's token totals were stored (budget checks hang off this). */
  onUsageRecorded: ((agent: Agent) => void) | null = null;

  private db: CrewDb;
  private bus: Bus;
  private cfg: HubConfig;
  private skillsFor: (project: Project, claudeConfigDir: string | null) => SkillInfo[];

  constructor(
    db: CrewDb,
    bus: Bus,
    cfg: HubConfig,
    skillsFor: (project: Project, claudeConfigDir: string | null) => SkillInfo[] = () => [],
  ) {
    this.db = db;
    this.bus = bus;
    this.cfg = cfg;
    this.skillsFor = skillsFor;
    // Agents may create and switch branches themselves; keep the shown branch current.
    this.branchTimer = setInterval(() => {
      for (const id of this.live.keys()) void this.refreshBranch(id);
    }, 8000);
    this.branchTimer.unref();
  }

  private branchTimer: NodeJS.Timeout;

  /** Messages already delivered to the agent since it started this worktree's task, for a handoff note. */
  private handoffMessages(projectId: string, agent: Agent, worktreePath: string): { from: string; body: string }[] {
    const since = this.db.firstSessionStartInWorktree(agent.id, worktreePath);
    // Unread ones are delivered by the new session's SessionStart hook, so they'd only be repeated here.
    return this.db
      .inbox(projectId, agent.handle, { limit: 50 })
      .filter((m) => m.readAt && (!since || m.createdAt >= since))
      .map((m) => ({ from: m.from, body: m.body }));
  }

  /**
   * Where an agent's work starts from:
   *  1. the branch picked for this agent, if any;
   *  2. for developers: the branch the Project Manager is on (its live branch, or
   *     the one picked for it before it has started);
   *  3. the project's base branch.
   */
  async startBranchFor(agent: Agent): Promise<string> {
    const project = this.db.getProject(agent.projectId)!;
    // A root branch is strict: everyone starts from it, whatever was picked, with no fallback.
    const root = project.settings.rootBranch;
    if (root) {
      if (!(await branchExists(project.repoPath, root))) {
        throw new HttpError(
          409,
          `The project's root branch "${root}" doesn't exist (locally or on origin), so no worktree can be created. Create it, or change the root branch in Settings → Project.`,
        );
      }
      return root;
    }
    if (agent.baseBranch) return agent.baseBranch; // picked explicitly: never silently replaced
    if (!agent.isLead) {
      const fromLead = await this.leadBranch(agent.projectId);
      if (fromLead && (await branchExists(project.repoPath, fromLead))) return fromLead;
    }
    return this.projectDefaultBranch(project);
  }

  /**
   * The project's base branch, or, if it no longer exists (deleted or renamed),
   * the repo's main branch, so agents without a picked branch can still start.
   */
  async projectDefaultBranch(project: Project): Promise<string> {
    if (await branchExists(project.repoPath, project.baseBranch)) return project.baseBranch;
    return (await defaultBaseBranch(project.repoPath)) ?? project.baseBranch;
  }

  /** The Project Manager's current branch (a real local branch), else the branch picked for it. */
  async leadBranch(projectId: string): Promise<string | null> {
    const lead = this.db.listAgents(projectId).find((a) => a.isLead);
    if (!lead) return null;
    const wt = this.live.get(lead.id)?.worktreePath ?? this.db.lastSession(lead.id)?.worktreePath ?? null;
    if (wt && existsSync(wt)) {
      const b = await currentBranch(wt).catch(() => null);
      if (b && !b.startsWith('detached@')) return b;
    }
    return lead.baseBranch;
  }

  /** Re-reads the branch checked out in the agent's worktree and publishes it if it changed. */
  async refreshBranch(agentId: string) {
    const l = this.live.get(agentId);
    if (!l) return;
    const b = await currentBranch(l.worktreePath).catch(() => null);
    if (b && b !== l.branch && this.live.get(agentId) === l) {
      l.branch = b;
      this.publish(agentId);
    }
  }

  // ---- views ---------------------------------------------------------------

  /** Keeps the session's terminal output on disk, so it can be read later from the agent's History. */
  private saveHistory(agentId: string, sessionRowId: string, scrollback: string[]) {
    if (!scrollback.length) return;
    try {
      const dir = join(paths.agentDir(agentId), 'history');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${sessionRowId}.log`);
      writeFileSync(file, scrollback.join(''));
      this.db.setSessionLog(sessionRowId, file);
    } catch (err) {
      console.warn('[agents] could not save session history', (err as Error).message);
    }
  }

  /** The Claude account (config folder / launcher) an agent runs on. */
  accountKeyOf(agent: Agent): string {
    return accountKey(resolveClaude(agent.claudeBin ?? this.cfg.claudeBin, agent.claudeConfigDir).configDir);
  }

  /** The usage limit this agent's account is currently at, or null (expired limits are dropped). */
  usageLimitFor(agent: Agent): UsageLimit | null {
    const key = this.accountKeyOf(agent);
    const lim = this.limits.get(key);
    if (lim && !limitActive(lim)) {
      this.limits.delete(key);
      return null;
    }
    return lim ?? null;
  }

  /** Remembers that the agent's account hit its limit; marks every agent on that account. */
  private recordLimit(agent: Agent, limit: UsageLimit) {
    this.limits.set(this.accountKeyOf(agent), limit);
    this.db.audit(agent.handle, 'agent.usage-limit', agent.id, { message: limit.message, resetAt: limit.resetAt });
    this.publishAccount(agent);
    this.onUsageLimit?.(agent, limit);
  }

  /** The human says the account can be used again. */
  clearLimit(agent: Agent) {
    this.limits.delete(this.accountKeyOf(agent));
    this.db.audit(HUMAN_ACTOR, 'agent.usage-limit-clear', agent.id, {});
    this.publishAccount(agent);
  }

  private publishAccount(agent: Agent) {
    const key = this.accountKeyOf(agent);
    for (const a of this.db.listAgents(agent.projectId)) if (this.accountKeyOf(a) === key) this.publish(a.id);
  }

  view(agent: Agent): AgentView {
    const l = this.live.get(agent.id);
    const prep = this.preparing.get(agent.id);
    const last = l ? null : this.db.lastSession(agent.id);
    const usageLimit = this.usageLimitFor(agent);
    // A running agent on a limited account can't do anything useful: show that instead of idle/working.
    const limited = usageLimit && l && (l.status === 'idle' || l.status === 'working' || l.status === 'starting');
    return {
      ...agent,
      usageLimit,
      status: limited ? 'rate-limited' : (l?.status ?? (prep ? 'starting' : 'stopped')),
      statusDetail: limited ? `usage limit${usageLimit.resetText ? `, resets ${usageLimit.resetText}` : ''}` : (l?.statusDetail ?? prep?.detail ?? null),
      branch: l?.branch ?? last?.branch ?? null,
      worktreePath: l?.worktreePath ?? last?.worktreePath ?? null,
      claudeSessionId: l?.claudeSessionId ?? last?.claudeSessionId ?? null,
      unread: this.db.unreadCount(agent.projectId, agent.handle),
    };
  }

  views(projectId: string): AgentView[] {
    return this.db.listAgents(projectId).map((a) => this.view(a));
  }

  /** Pushes the latest view of an agent to UI clients. */
  publish(agentId: string) {
    const a = this.db.getAgent(agentId);
    if (a) this.bus.publish(channels.project(a.projectId), { t: 'agent', agent: this.view(a) });
  }

  publishRemoved(projectId: string, agentId: string) {
    this.bus.publish(channels.project(projectId), { t: 'agent-removed', agentId });
  }

  isRunning(agentId: string) {
    return this.live.has(agentId) || this.preparing.has(agentId);
  }

  status(agentId: string): AgentStatus {
    return this.live.get(agentId)?.status ?? 'stopped';
  }

  agentForToken(token: string): Agent | null {
    const id = this.byToken.get(token);
    return id ? this.db.getAgent(id) : null;
  }

  scrollback(agentId: string): string {
    return (this.live.get(agentId)?.scrollback ?? this.preparing.get(agentId)?.scrollback ?? []).join('');
  }

  private emit(agentId: string, data: string, into?: string[]) {
    into?.push(data);
    this.bus.publish(channels.pty(agentId), { t: 'pty-out', agentId, data });
  }

  // ---- lifecycle -----------------------------------------------------------

  async start(agentId: string, opts: StartOptions = {}): Promise<AgentView> {
    if (this.closing) throw new HttpError(503, 'Crew is shutting down');
    if (this.isRunning(agentId)) throw new HttpError(409, 'Agent is already running');
    const agent = this.db.getAgent(agentId);
    if (!agent) throw new HttpError(404, 'Agent not found');
    const project = this.db.getProject(agent.projectId)!;

    const taskKey = agent.taskKey ?? `local-${agent.handle}`;
    const wt = await ensureWorktree({
      repo: project.repoPath,
      root: paths.worktreesRoot(project.id),
      handle: agent.handle,
      taskKey,
      // An explicitly chosen branch, else (developers) the Project Manager's branch, else the project default.
      baseBranch: await this.startBranchFor(agent),
      copyFiles: project.settings.worktreeCopy,
    });

    const setup = project.settings.worktreeSetup.filter((c) => c.trim());
    const marker = join(paths.agentDir(agent.id), 'setup-done', createHash('sha1').update(wt.path + '\0' + setup.join('\n')).digest('hex'));
    if (setup.length && !existsSync(marker)) {
      // Setup (e.g. `pnpm install`) can take minutes, so run it in the background and launch Claude afterwards.
      const prep: Preparing = { child: null, cancelled: false, detail: 'setting up worktree', scrollback: [] };
      this.preparing.set(agentId, prep);
      this.publish(agentId);
      void this.runSetup(agent, wt.path, setup, prep).then(async (ok) => {
        if (prep.cancelled) return;
        if (ok) {
          mkdirSync(join(paths.agentDir(agent.id), 'setup-done'), { recursive: true });
          writeFileSync(marker, new Date().toISOString());
        }
        this.preparing.delete(agentId);
        try {
          await this.launch(agent, project, wt, taskKey, opts, prep.scrollback);
        } catch (err) {
          this.emit(agentId, `\r\n\x1b[31m[crew] ${(err as Error).message}\x1b[0m\r\n`);
          this.publish(agentId);
        }
      });
      return this.view(agent);
    }
    return this.launch(agent, project, wt, taskKey, opts, []);
  }

  private agentProcessEnv(agent: Agent, project: Project, token: string | null): Record<string, string> {
    const env = agentEnv(process.env);
    Object.assign(env, {
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CREW_AGENT: agent.handle,
      CREW_AGENT_ID: agent.id,
      CREW_PROJECT_ID: project.id,
      CREW_HUB_URL: `http://${this.cfg.host}:${this.cfg.port}`,
      CREW_PORT_BASE: String(agent.portBase),
      PORT: String(agent.portBase),
    });
    if (token) env.CREW_SESSION_TOKEN = token;
    env.CLAUDE_CODE_SUBAGENT_MODEL = subagentModel(agent, project.settings);
    // A separate Claude config folder = a separate Claude login/account, settings and skills.
    if (agent.claudeConfigDir) {
      mkdirSync(agent.claudeConfigDir, { recursive: true, mode: 0o700 });
      env.CLAUDE_CONFIG_DIR = agent.claudeConfigDir;
    }
    return env;
  }

  /** Runs the project's worktree setup commands one by one, streaming output to the agent's terminal. */
  private async runSetup(agent: Agent, cwd: string, commands: string[], prep: Preparing): Promise<boolean> {
    const project = this.db.getProject(agent.projectId)!;
    const env = this.agentProcessEnv(agent, project, null);
    const shell = process.env.SHELL || '/bin/sh';
    for (const cmd of commands) {
      if (prep.cancelled) return false;
      prep.detail = `setup: ${cmd}`;
      this.publish(agent.id);
      this.emit(agent.id, `\x1b[36m[crew] $ ${cmd}\x1b[0m\r\n`, prep.scrollback);
      const code = await new Promise<number>((resolve) => {
        const child = spawn(shell, ['-lc', cmd], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        prep.child = child;
        const out = (b: Buffer) => this.emit(agent.id, b.toString().replace(/\r?\n/g, '\r\n'), prep.scrollback);
        child.stdout!.on('data', out);
        child.stderr!.on('data', out);
        child.on('error', (err) => {
          out(Buffer.from(String(err.message) + '\n'));
          resolve(127);
        });
        child.on('exit', (c) => resolve(c ?? 1));
      });
      prep.child = null;
      if (code !== 0) {
        this.emit(agent.id, `\x1b[31m[crew] setup command failed (exit ${code}). Starting Claude anyway; it can fix this, and setup runs again next start.\x1b[0m\r\n`, prep.scrollback);
        return false;
      }
    }
    this.emit(agent.id, `\x1b[32m[crew] worktree ready\x1b[0m\r\n`, prep.scrollback);
    return true;
  }

  private async launch(
    agent: Agent,
    project: Project,
    wt: { path: string; branch: string },
    taskKey: string,
    opts: StartOptions,
    initialScrollback: string[],
  ): Promise<AgentView> {
    const agentId = agent.id;
    // A launcher script that sets CLAUDE_CONFIG_DIR itself decides the account (and so the skills).
    // A raw binary that a launcher wraps (claude-real behind claude-tsd) runs through that launcher.
    const { bin: claudeBin, configDir: effectiveConfigDir } = resolveClaude(agent.claudeBin ?? this.cfg.claudeBin, agent.claudeConfigDir);
    const startedFrom = await this.startBranchFor(agent);
    const token = randomBytes(24).toString('base64url');
    const env = this.agentProcessEnv(agent, project, token);
    const files = writeAgentFiles(project, agent, { path: wt.path, branch: wt.branch, taskKey, startedFrom }, this.skillsFor(project, effectiveConfigDir), {
      CREW_AGENT: env.CREW_AGENT!,
      CREW_AGENT_ID: env.CREW_AGENT_ID!,
      CREW_PROJECT_ID: env.CREW_PROJECT_ID!,
      CREW_HUB_URL: env.CREW_HUB_URL!,
      CREW_SESSION_TOKEN: token,
    });

    // Resume this worktree's previous conversation if Claude actually saved it.
    const last = this.db.lastSessionInWorktree(agent.id, wt.path);
    const resumable = !opts.fresh && last && last.transcriptPath && existsSync(last.transcriptPath);
    // A session whose context has grown large is not resumed: every turn would re-read all of it.
    // Start clean with a compact handoff instead.
    const tooBig = Boolean(resumable && last && shouldStartFresh(last.contextTokens));
    // Saved under another Claude account (the agent's account was changed): that account's
    // conversation can't be resumed from this one, so hand off to a fresh session too.
    const otherAccount = Boolean(resumable && last && savedUnderOtherAccount(last.transcriptPath!, effectiveConfigDir));
    const canResume = resumable && !tooBig && !otherAccount;
    if ((tooBig || otherAccount) && last) {
      const handoff = await buildHandoff({
        taskKey,
        branch: wt.branch,
        worktreePath: wt.path,
        transcriptPath: last.transcriptPath,
        contextTokens: last.contextTokens,
        reason: otherAccount ? 'account' : 'context',
        spec: this.db.getTaskMeta(project.id, taskKey),
        messages: this.handoffMessages(project.id, agent, wt.path),
        jira: Boolean(project.jira),
      }).catch(() => null);
      if (handoff) opts = { ...opts, initialPrompt: opts.initialPrompt ? `${handoff}\n\n---\n\n${opts.initialPrompt}` : handoff };
      this.db.audit('crew', 'session.handoff', agentId, { contextTokens: last.contextTokens, accountChanged: otherAccount });
    }
    const claudeSessionId = canResume ? last!.claudeSessionId : randomUUID();
    const model = mainModel(agent, project.settings);

    const args = [
      ...(canResume ? ['--resume', claudeSessionId] : ['--session-id', claudeSessionId]),
      '--name',
      agent.handle,
      '--mcp-config',
      files.mcpConfig,
      '--settings',
      files.settings,
      '--append-system-prompt',
      files.systemPrompt,
      '--permission-mode',
      agent.permissionMode,
      ...(model ? ['--model', model] : []),
      ...(opts.initialPrompt ? [opts.initialPrompt] : []),
    ];

    let proc: pty.IPty;
    try {
      proc = pty.spawn(claudeBin, args, {
        name: 'xterm-256color',
        cols: opts.cols ?? this.sizes.get(agentId)?.cols ?? 120,
        rows: opts.rows ?? this.sizes.get(agentId)?.rows ?? 36,
        cwd: wt.path,
        env,
      });
    } catch (err) {
      throw new HttpError(500, `Could not start Claude Code at "${claudeBin}": ${(err as Error).message}`);
    }

    const sessionRowId = this.db.startSession({ agentId, claudeSessionId, worktreePath: wt.path, branch: wt.branch, taskKey });
    const l: Live = {
      agentId,
      proc,
      sessionRowId,
      claudeSessionId,
      worktreePath: wt.path,
      branch: wt.branch,
      token,
      status: 'starting',
      statusDetail: canResume ? 'resuming previous session' : null,
      scrollback: [...initialScrollback],
      scrollbackBytes: initialScrollback.reduce((n, c) => n + c.length, 0),
      lastHumanInputAt: 0,
      readyAt: 0,
      lastPromptAt: 0,
      nudgeTimer: null,
      pendingNudge: false,
      pendingSwitch: null,
      stopping: false,
      limitTail: '',
    };
    this.live.set(agentId, l);
    this.byToken.set(token, agentId);

    proc.onData((data) => {
      // Claude Code asks once per repository whether to trust the folder. Make that visible.
      if (l.status === 'starting' && /trust\s*this\s*folder/i.test(data.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ''))) {
        this.setStatus(agentId, 'waiting-on-human', 'Claude asks to trust this folder: choose "Yes, I trust this folder" in the terminal');
      }
      l.limitTail = (l.limitTail + stripAnsi(data)).slice(-1500);
      if (!this.usageLimitFor(agent)) {
        const limit = detectUsageLimit(l.limitTail);
        if (limit) {
          l.limitTail = '';
          this.recordLimit(agent, limit);
        }
      }
      l.scrollback.push(data);
      l.scrollbackBytes += data.length;
      while (l.scrollbackBytes > SCROLLBACK_BYTES && l.scrollback.length > 1) {
        l.scrollbackBytes -= l.scrollback.shift()!.length;
      }
      this.bus.publish(channels.pty(agentId), { t: 'pty-out', agentId, data });
    });

    proc.onExit(({ exitCode }) => {
      if (l.nudgeTimer) clearTimeout(l.nudgeTimer);
      this.db.endSession(sessionRowId, exitCode);
      this.saveHistory(agentId, sessionRowId, l.scrollback);
      this.byToken.delete(token);
      this.live.delete(agentId);
      this.db.audit(agent.handle, 'agent.exit', agentId, { exitCode });
      const note = `\r\n\x1b[2m[crew] claude exited with code ${exitCode}. Press Start to resume.\x1b[0m\r\n`;
      this.bus.publish(channels.pty(agentId), { t: 'pty-out', agentId, data: note });
      this.publish(agentId);
    });

    this.db.audit('human', 'agent.start', agentId, { worktree: wt.path, branch: wt.branch, resumed: !!canResume, model, claudeBin });
    this.publish(agentId);
    return this.view(agent);
  }

  stop(agentId: string): Promise<void> {
    const prep = this.preparing.get(agentId);
    if (prep) {
      prep.cancelled = true;
      prep.child?.kill('SIGTERM');
      this.preparing.delete(agentId);
      this.emit(agentId, '\r\n\x1b[2m[crew] setup cancelled\x1b[0m\r\n');
      this.publish(agentId);
    }
    const l = this.live.get(agentId);
    if (!l) return Promise.resolve();
    l.stopping = true;
    return new Promise((resolve) => {
      const done = setInterval(() => {
        if (!this.live.has(agentId)) {
          clearInterval(done);
          clearTimeout(hard);
          resolve();
        }
      }, 100);
      const hard = setTimeout(() => {
        try {
          l.proc.kill('SIGKILL');
        } catch {}
      }, 5000);
      try {
        l.proc.kill('SIGTERM');
      } catch {}
    });
  }

  /** Stops everything for good (Hub shutdown). */
  async shutdown() {
    this.closing = true;
    clearInterval(this.branchTimer);
    await this.stopAll();
  }

  async stopAll(projectId?: string) {
    const ids = [...new Set([...this.live.keys(), ...this.preparing.keys()])].filter((id) => !projectId || this.db.getAgent(id)?.projectId === projectId);
    await Promise.all(ids.map((id) => this.stop(id)));
    return ids.length;
  }

  // ---- terminal I/O --------------------------------------------------------

  /** Keystrokes from the human, via the UI. */
  writeFromHuman(agentId: string, data: string) {
    const l = this.live.get(agentId);
    if (!l) return;
    l.lastHumanInputAt = Date.now();
    l.proc.write(data);
  }

  /**
   * The UI's terminal size. Remembered even while no process runs, so every restart
   * (task switch, Restart, auto-start) launches Claude at the pane's real width. A PTY
   * wider than the pane makes Claude's redraws wrap, leaving repeated and garbled lines.
   */
  resize(agentId: string, cols: number, rows: number) {
    if (!(cols >= 10 && rows >= 4 && cols <= 500 && rows <= 300)) return;
    const size = { cols: Math.floor(cols), rows: Math.floor(rows) };
    this.sizes.set(agentId, size);
    const l = this.live.get(agentId);
    if (!l) return;
    try {
      l.proc.resize(size.cols, size.rows);
    } catch {}
  }

  // ---- status, driven by hooks ----------------------------------------------

  setStatus(agentId: string, status: AgentStatus, detail: string | null = null) {
    const l = this.live.get(agentId);
    if (!l || (l.status === status && l.statusDetail === detail)) return;
    l.status = status;
    l.statusDetail = detail;
    this.publish(agentId);
    if (status === 'idle' && l.pendingSwitch) return this.performSwitch(agentId);
    if (status === 'idle' && l.pendingNudge) this.nudge(agentId);
    for (const fn of this.statusListeners) {
      try {
        fn(agentId, status);
      } catch (err) {
        console.error('[agents] status listener failed', err);
      }
    }
  }

  /**
   * Restarts the agent in the worktree for its (new) current task, with
   * `prompt` as the first message. Runs when the agent next goes idle, so the
   * turn that requested it (e.g. jira_start) can finish cleanly.
   */
  scheduleSwitch(agentId: string, prompt: string, opts: { fresh?: boolean } = {}) {
    const l = this.live.get(agentId);
    if (!l) {
      void this.start(agentId, { initialPrompt: prompt, fresh: opts.fresh }).catch((err) => console.error('[agents] switch start failed', err));
      return;
    }
    l.pendingSwitch = prompt;
    l.pendingFresh = Boolean(opts.fresh);
    l.statusDetail = 'switching task after this turn';
    this.publish(agentId);
    if (l.status === 'idle') this.performSwitch(agentId);
  }

  hasPendingSwitch(agentId: string) {
    return Boolean(this.live.get(agentId)?.pendingSwitch);
  }

  private performSwitch(agentId: string) {
    const l = this.live.get(agentId);
    if (!l?.pendingSwitch) return;
    const prompt = l.pendingSwitch;
    const fresh = Boolean(l.pendingFresh);
    l.pendingSwitch = null;
    l.pendingFresh = false;
    l.statusDetail = 'switching task';
    this.publish(agentId);
    // Give Claude a moment to finish writing its transcript after the Stop hook.
    setTimeout(async () => {
      if (this.closing) return;
      await this.stop(agentId);
      try {
        await this.start(agentId, { initialPrompt: prompt, fresh });
      } catch (err) {
        this.emit(agentId, `\r\n\x1b[31m[crew] couldn't switch task: ${(err as Error).message}\x1b[0m\r\n`);
        this.publish(agentId);
      }
    }, 800);
  }

  /** True if the human typed into this agent's terminal in the last couple of minutes. */
  humanTypedRecently(agentId: string, ms = 120_000) {
    const l = this.live.get(agentId);
    return Boolean(l && Date.now() - l.lastHumanInputAt < ms);
  }

  /** SessionStart: the TUI will accept input shortly. */
  markReady(agentId: string) {
    const l = this.live.get(agentId);
    if (l) l.readyAt = Date.now() + INPUT_SETTLE_MS;
  }

  /** UserPromptSubmit: a prompt (typed by the human or by a nudge) went through. */
  markPrompted(agentId: string) {
    const l = this.live.get(agentId);
    if (!l) return;
    l.lastPromptAt = Date.now();
    if (l.nudgeTimer) clearTimeout(l.nudgeTimer);
    l.nudgeTimer = null;
  }

  recordTranscript(agentId: string, transcriptPath: string) {
    const l = this.live.get(agentId);
    if (l) {
      this.db.setTranscriptPath(l.sessionRowId, transcriptPath);
      l.transcriptPath = transcriptPath;
    }
  }

  /** Re-reads the session's transcript and stores its token totals (called when a turn ends). */
  recordUsage(agentId: string, transcriptPath?: string) {
    const l = this.live.get(agentId);
    const path = transcriptPath ?? l?.transcriptPath;
    if (!l || !path) return;
    const u = usageFromFile(path);
    if (!u) return;
    this.db.setSessionUsage(l.sessionRowId, u);
    const agent = this.db.getAgent(agentId);
    if (agent) this.onUsageRecorded?.(agent);
  }

  /**
   * Wakes an idle agent so it picks up new messages. Only types into the
   * terminal when Claude is idle and the human isn't typing; otherwise the
   * Stop / PostToolUse hooks deliver the messages instead.
   */
  nudge(agentId: string) {
    const l = this.live.get(agentId);
    if (!l) return;
    const now = Date.now();
    const humanTyping = now - l.lastHumanInputAt < HUMAN_TYPING_GRACE_MS;
    const notReady = l.readyAt === 0 || now < l.readyAt;
    if (l.status !== 'idle' || humanTyping || notReady || l.nudgeTimer) {
      l.pendingNudge = true;
      // Busy agents get their messages from the Stop hook. Otherwise retry once the reason has passed.
      if (l.status === 'idle' && !l.nudgeTimer) {
        const wait = humanTyping ? HUMAN_TYPING_GRACE_MS : Math.max(200, l.readyAt - now);
        setTimeout(() => this.live.get(agentId)?.pendingNudge && this.nudge(agentId), wait);
      }
      return;
    }
    l.pendingNudge = false;
    l.status = 'working';
    l.statusDetail = 'reading new messages';
    this.publish(agentId);
    const nudgedAt = now;
    // The UserPromptSubmit hook attaches the actual messages to this prompt.
    l.proc.write('[crew] You have new messages from your team.');
    setTimeout(() => this.live.get(agentId) === l && l.proc.write('\r'), 150);

    // Make sure the prompt was actually submitted; press Enter once more if not.
    let attempts = 0;
    const confirm = () => {
      if (this.live.get(agentId) !== l || l.lastPromptAt >= nudgedAt) return void (l.nudgeTimer = null);
      if (attempts++ === 0) {
        l.proc.write('\r');
        l.nudgeTimer = setTimeout(confirm, NUDGE_CONFIRM_MS);
      } else {
        l.nudgeTimer = null;
        this.setStatus(agentId, 'waiting-on-human', 'new messages waiting: press Enter in the terminal');
      }
    };
    l.nudgeTimer = setTimeout(confirm, NUDGE_CONFIRM_MS);
  }

  clearPendingNudge(agentId: string) {
    const l = this.live.get(agentId);
    if (l) l.pendingNudge = false;
  }
}

/**
 * Markers a running Claude Code session puts in its environment. If the Hub was
 * started from inside Claude Code, passing these on would make each agent act as
 * a child of that session (no transcript saving, so no resume) and would leak
 * that session's messaging token. Crew-scoped variables are set fresh per agent.
 */
const SESSION_MARKERS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(CHILD_SESSION|ENTRYPOINT|EXECPATH|MESSAGING_\w+|SESSION_\w+)|CREW_\w+)$/;

export function agentEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined && !SESSION_MARKERS.test(k)) env[k] = v;
  if (parent.CREW_HOME) env.CREW_HOME = parent.CREW_HOME;
  return env;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * True when a transcript (`<config dir>/projects/<project>/<session>.jsonl`)
 * belongs to a different Claude config folder than `configDir` (null = ~/.claude).
 */
export function savedUnderOtherAccount(transcriptPath: string, configDir: string | null): boolean {
  const i = transcriptPath.lastIndexOf('/projects/');
  if (i < 0) return false;
  const savedIn = resolve(transcriptPath.slice(0, i));
  return savedIn !== resolve(configDir ?? join(homedir(), '.claude'));
}
