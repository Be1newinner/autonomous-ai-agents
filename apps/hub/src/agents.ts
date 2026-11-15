import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as pty from '@lydell/node-pty';
import type { CrewDb } from '@crew/db';
import { ensureWorktree } from '@crew/git-worktrees';
import { channels, paths } from '@crew/shared';
import type { Agent, AgentStatus, AgentView } from '@crew/shared/types';
import type { Bus } from './bus.ts';
import type { HubConfig } from './config.ts';
import { writeAgentFiles } from './agentFiles.ts';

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
  stopping: boolean;
}

export class AgentManager {
  private live = new Map<string, Live>();
  private byToken = new Map<string, string>();

  private db: CrewDb;
  private bus: Bus;
  private cfg: HubConfig;

  constructor(db: CrewDb, bus: Bus, cfg: HubConfig) {
    this.db = db;
    this.bus = bus;
    this.cfg = cfg;
  }

  // ---- views ---------------------------------------------------------------

  view(agent: Agent): AgentView {
    const l = this.live.get(agent.id);
    const last = l ? null : this.db.lastSession(agent.id);
    return {
      ...agent,
      status: l?.status ?? 'stopped',
      statusDetail: l?.statusDetail ?? null,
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
    return this.live.has(agentId);
  }

  status(agentId: string): AgentStatus {
    return this.live.get(agentId)?.status ?? 'stopped';
  }

  agentForToken(token: string): Agent | null {
    const id = this.byToken.get(token);
    return id ? this.db.getAgent(id) : null;
  }

  scrollback(agentId: string): string {
    return this.live.get(agentId)?.scrollback.join('') ?? '';
  }

  // ---- lifecycle -----------------------------------------------------------

  async start(agentId: string, opts: { fresh?: boolean; cols?: number; rows?: number } = {}): Promise<AgentView> {
    if (this.live.has(agentId)) throw new HttpError(409, 'Agent is already running');
    const agent = this.db.getAgent(agentId);
    if (!agent) throw new HttpError(404, 'Agent not found');
    const project = this.db.getProject(agent.projectId)!;

    const taskKey = agent.taskKey ?? `local-${agent.handle}`;
    const wt = await ensureWorktree({
      repo: project.repoPath,
      root: paths.worktreesRoot(project.id),
      handle: agent.handle,
      taskKey,
      baseBranch: project.baseBranch,
    });
    const files = writeAgentFiles(project, agent, { path: wt.path, branch: wt.branch, taskKey });

    // Resume the previous conversation if it was in this same worktree and Claude actually saved it.
    const last = this.db.lastSession(agent.id);
    const canResume =
      !opts.fresh && last && last.worktreePath === wt.path && last.transcriptPath && existsSync(last.transcriptPath);
    const claudeSessionId = canResume ? last!.claudeSessionId : randomUUID();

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
      ...(agent.model ? ['--model', agent.model] : []),
    ];

    const token = randomBytes(24).toString('base64url');
    const env = agentEnv(process.env);
    Object.assign(env, {
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CREW_AGENT: agent.handle,
      CREW_AGENT_ID: agent.id,
      CREW_PROJECT_ID: project.id,
      CREW_HUB_URL: `http://${this.cfg.host}:${this.cfg.port}`,
      CREW_SESSION_TOKEN: token,
      CREW_PORT_BASE: String(agent.portBase),
      PORT: String(agent.portBase),
    });

    let proc: pty.IPty;
    try {
      proc = pty.spawn(this.cfg.claudeBin, args, {
        name: 'xterm-256color',
        cols: opts.cols ?? 120,
        rows: opts.rows ?? 36,
        cwd: wt.path,
        env,
      });
    } catch (err) {
      throw new HttpError(500, `Could not start "${this.cfg.claudeBin}": ${(err as Error).message}`);
    }

    const sessionRowId = this.db.startSession({ agentId, claudeSessionId, worktreePath: wt.path, branch: wt.branch });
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
      scrollback: [],
      scrollbackBytes: 0,
      lastHumanInputAt: 0,
      readyAt: 0,
      lastPromptAt: 0,
      nudgeTimer: null,
      pendingNudge: false,
      stopping: false,
    };
    this.live.set(agentId, l);
    this.byToken.set(token, agentId);

    proc.onData((data) => {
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
      this.byToken.delete(token);
      this.live.delete(agentId);
      this.db.audit(agent.handle, 'agent.exit', agentId, { exitCode });
      const note = `\r\n\x1b[2m[crew] claude exited with code ${exitCode}. Press Start to resume.\x1b[0m\r\n`;
      this.bus.publish(channels.pty(agentId), { t: 'pty-out', agentId, data: note });
      this.publish(agentId);
    });

    this.db.audit('human', 'agent.start', agentId, { worktree: wt.path, branch: wt.branch, resumed: !!canResume });
    this.publish(agentId);
    return this.view(agent);
  }

  stop(agentId: string): Promise<void> {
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

  async stopAll(projectId?: string) {
    const ids = [...this.live.keys()].filter((id) => !projectId || this.db.getAgent(id)?.projectId === projectId);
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

  resize(agentId: string, cols: number, rows: number) {
    const l = this.live.get(agentId);
    if (!l || cols < 10 || rows < 4 || cols > 500 || rows > 300) return;
    try {
      l.proc.resize(Math.floor(cols), Math.floor(rows));
    } catch {}
  }

  // ---- status, driven by hooks ----------------------------------------------

  setStatus(agentId: string, status: AgentStatus, detail: string | null = null) {
    const l = this.live.get(agentId);
    if (!l || (l.status === status && l.statusDetail === detail)) return;
    l.status = status;
    l.statusDetail = detail;
    this.publish(agentId);
    if (status === 'idle' && l.pendingNudge) this.nudge(agentId);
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
    if (l) this.db.setTranscriptPath(l.sessionRowId, transcriptPath);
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
