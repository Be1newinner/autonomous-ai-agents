// Rhythm mode: the developers work in rounds. Each gets one task; whoever finishes first waits
// for the rest, while the Project Manager keeps reviewing and merging. When every running
// developer's task is merged (or Done), the PM is restarted in a fresh session with a short
// brief and assigns the next round. The PM's context would otherwise keep growing with every
// review, merge and message of every round, and each turn re-reads all of it.
//
// With Jira, Crew detects the end of a round itself. Without Jira it can't tell when a
// developer is done, so the PM ends the round with `end_round`.
import { existsSync, readFileSync } from 'node:fs';
import type { CrewDb } from '@crew/db';
import { branchFor, git } from '@crew/git-worktrees';
import type { Agent, AgentView } from '@crew/shared/types';
import { HttpError, type AgentManager } from './agents.ts';
import { lastAssistantText } from './handoff.ts';
import { chatFromTranscript } from './transcript.ts';

const HANDED_OVER = /review|qa|test/i;
const MAX_HUMAN_PROMPTS = 6;
const HUMAN_PROMPT_CHARS = 500;
/** How long after the human last typed into the PM's terminal before a round may end. */
const HUMAN_QUIET_MS = 125_000;

interface RoundState {
  round: number;
  /** Tasks merged by the PM in this round: `KEY` → developer handle. */
  merged: Map<string, string>;
}

export interface DevProgress {
  handle: string;
  taskKey: string | null;
  state: 'free' | 'working' | 'in-review' | 'merged';
}

/** What the human typed to the PM recently: user turns that aren't Crew's own messages or tool output. */
export function humanPrompts(jsonl: string, max = MAX_HUMAN_PROMPTS): string[] {
  return chatFromTranscript(jsonl)
    .filter((e) => e.role === 'user' && !e.text.startsWith('[crew]'))
    .slice(-max)
    .map((e) => (e.text.length > HUMAN_PROMPT_CHARS ? `${e.text.slice(0, HUMAN_PROMPT_CHARS)}…` : e.text));
}

export function roundPrompt(o: {
  round: number;
  jira: boolean;
  merged: { key: string; handle: string }[];
  developers: { handle: string; role: string; status: string | null }[];
  human: string[];
  lastWords: string;
}): string {
  const devs = o.developers.length
    ? o.developers.map((d) => `- @${d.handle} (${d.role}): ${d.status ?? 'free'}`).join('\n')
    : '- none running';
  return [
    `[crew] Round ${o.round} starts. Rhythm mode: the developers work in rounds and you start each round in a fresh session, so your context stays small. Nothing is lost: ${o.jira ? 'Jira, ' : ''}the branches and your worktree hold the state.`,
    o.merged.length ? `Merged into your branch last round:\n${o.merged.map((m) => `- ${m.key} by @${m.handle}`).join('\n')}` : '',
    `Running developers:\n${devs}`,
    o.human.length ? `What the human asked you recently (oldest first):\n${o.human.map((h) => `- ${h.replace(/\n+/g, ' ')}`).join('\n')}` : '',
    o.lastWords ? `Your last message in the previous session:\n${o.lastWords}` : '',
    o.jira
      ? 'Now: check `jira_backlog` and `list_agents`, then give every free developer one task for this round with `jira_assign` (acceptance criteria and scope as usual; no two tasks on the same files). Then end your turn. Merge each task as it reaches review; when every developer\'s task is merged, Crew starts the next round.'
      : 'Now: check `list_agents`, then give every free developer one task for this round with `send_message` (goal, files, acceptance criteria). Then end your turn. Merge each task as it is handed over; when all are merged, call `end_round`.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export class Rhythm {
  private state = new Map<string, RoundState>();
  private checking = new Set<string>();
  private retry = new Map<string, NodeJS.Timeout>();

  private db: CrewDb;
  private agents: AgentManager;

  constructor(db: CrewDb, agents: AgentManager) {
    this.db = db;
    this.agents = agents;
    // The PM finishing a turn is when a round can end (it may have just merged the last task).
    agents.onStatus((agentId, status) => {
      if (status !== 'idle') return;
      const a = db.getAgent(agentId);
      if (a?.isLead) void this.check(a.projectId);
    });
  }

  private st(projectId: string): RoundState {
    let s = this.state.get(projectId);
    if (!s) this.state.set(projectId, (s = { round: 1, merged: new Map() }));
    return s;
  }

  enabled(projectId: string) {
    return Boolean(this.db.getProject(projectId)?.settings.rhythm);
  }

  round(projectId: string) {
    return this.st(projectId).round;
  }

  /** merge_task succeeded (or found the task already merged). */
  recordMerge(projectId: string, devHandle: string, taskKey: string) {
    if (!this.enabled(projectId)) return;
    this.st(projectId).merged.set(taskKey, devHandle);
    void this.check(projectId);
  }

  private lead(projectId: string): Agent | null {
    return this.db.listAgents(projectId).find((a) => a.isLead) ?? null;
  }

  private running(projectId: string): AgentView[] {
    return this.db
      .listAgents(projectId)
      .filter((a) => !a.isLead)
      .map((a) => this.agents.view(a))
      .filter((v) => v.status !== 'stopped');
  }

  /** True when the developer's task branch is already contained in the PM's branch. */
  private async mergedIntoLead(dev: Agent, taskKey: string, leadWorktree: string | null): Promise<boolean> {
    if (!leadWorktree || !existsSync(leadWorktree)) return false;
    const branch = this.db.listSessions(dev.id).find((s) => s.taskKey === taskKey)?.branch ?? branchFor(dev.handle, taskKey);
    return git(leadWorktree, ['merge-base', '--is-ancestor', branch, 'HEAD']).then(
      () => true,
      () => false,
    );
  }

  /** Where each running developer is in the current round (Jira projects). */
  async progress(projectId: string): Promise<DevProgress[]> {
    const p = this.db.getProject(projectId);
    const st = this.st(projectId);
    const lead = this.lead(projectId);
    const leadWt = lead ? this.agents.view(lead).worktreePath : null;
    const tasks = new Map(this.db.listTasks(projectId).map((t) => [t.key, t]));
    const out: DevProgress[] = [];
    for (const v of this.running(projectId)) {
      const key = v.taskKey && p?.jira && v.taskKey.startsWith(p.jira.projectKey + '-') ? v.taskKey : null;
      if (!key) {
        out.push({ handle: v.handle, taskKey: null, state: 'free' });
        continue;
      }
      const t = tasks.get(key);
      if (st.merged.has(key) || t?.statusCategory === 'done') out.push({ handle: v.handle, taskKey: key, state: 'merged' });
      else if (t && HANDED_OVER.test(t.status)) {
        // Merged before a Hub restart (so not in `merged`) still counts.
        out.push({ handle: v.handle, taskKey: key, state: (await this.mergedIntoLead(v, key, leadWt)) ? 'merged' : 'in-review' });
      } else out.push({ handle: v.handle, taskKey: key, state: 'working' });
    }
    return out;
  }

  /** One line for the PM when a developer hands over: who's done and who's still at it. */
  async progressLine(projectId: string): Promise<string> {
    const list = await this.progress(projectId);
    const done = list.filter((d) => d.state !== 'working');
    const working = list.filter((d) => d.state === 'working');
    return (
      `Round ${this.round(projectId)}: ${done.length} of ${list.length} developers have handed over.` +
      (working.length ? ` Still working: ${working.map((d) => `@${d.handle} (${d.taskKey})`).join(', ')}.` : ' Merge what is in review to finish the round.')
    );
  }

  /**
   * Ends the round when, in a Jira project: rhythm is on, the PM is idle (not mid-turn, not being
   * talked to by the human), at least one task was merged this round, and every running
   * developer is free or has its task merged. Returns true when the PM was restarted.
   */
  async check(projectId: string): Promise<boolean> {
    if (!this.enabled(projectId) || this.checking.has(projectId)) return false;
    const p = this.db.getProject(projectId)!;
    if (!p.jira) return false; // without Jira the PM calls end_round
    const st = this.st(projectId);
    if (!st.merged.size) return false; // nothing happened yet this round (e.g. developers still picking up their tasks)
    const lead = this.lead(projectId);
    if (!lead) return false;
    const lv = this.agents.view(lead);
    if (lv.status !== 'idle' || this.agents.hasPendingSwitch(lead.id)) return false;
    if (this.agents.humanTypedRecently(lead.id)) {
      // Don't wipe the PM's session while the human is talking to it; look again once they've stopped.
      if (!this.retry.has(projectId)) {
        const t = setTimeout(() => {
          this.retry.delete(projectId);
          void this.check(projectId);
        }, HUMAN_QUIET_MS);
        t.unref();
        this.retry.set(projectId, t);
      }
      return false;
    }
    this.checking.add(projectId);
    try {
      const list = await this.progress(projectId);
      if (list.some((d) => d.state === 'working' || d.state === 'in-review')) return false;
      await this.restartLead(projectId, lead);
      return true;
    } finally {
      this.checking.delete(projectId);
    }
  }

  /** PM tool: end the round now (without Jira, or when a task can't be finished this round). */
  async endRound(a: Agent): Promise<string> {
    if (!a.isLead) throw new HttpError(403, 'Only the Project Manager ends a round.');
    if (!this.enabled(a.projectId)) throw new HttpError(400, 'Rhythm mode is off for this project (Settings → Project).');
    const round = await this.restartLead(a.projectId, a);
    return `Round ${round - 1} is closed. When you end this turn, Crew restarts you in a fresh session for round ${round} with a short brief. End your turn now.`;
  }

  /** Restarts the PM in a fresh session with the next round's brief. Returns the new round number. */
  private async restartLead(projectId: string, lead: Agent): Promise<number> {
    const p = this.db.getProject(projectId)!;
    const st = this.st(projectId);
    let human: string[] = [];
    let lastWords = '';
    const tp = this.db.lastSession(lead.id)?.transcriptPath;
    if (tp && existsSync(tp)) {
      try {
        const jsonl = readFileSync(tp, 'utf8');
        human = humanPrompts(jsonl);
        lastWords = lastAssistantText(jsonl, 1200);
      } catch {
        /* unreadable transcript: start without it */
      }
    }
    const merged = [...st.merged].map(([key, handle]) => ({ key, handle }));
    const roles = new Map(this.running(projectId).map((v) => [v.handle, v.role]));
    const label: Record<DevProgress['state'], (k: string | null) => string | null> = {
      free: () => null,
      merged: () => null,
      working: (k) => `still working on ${k}`,
      'in-review': (k) => `${k} is in review, not merged yet`,
    };
    const developers = (await this.progress(projectId)).map((d) => ({ handle: d.handle, role: roles.get(d.handle) ?? '', status: label[d.state](d.taskKey) }));
    st.round += 1;
    st.merged = new Map();
    const prompt = roundPrompt({ round: st.round, jira: Boolean(p.jira), merged, developers, human, lastWords });
    this.db.audit('crew', 'rhythm.round', lead.id, { round: st.round, merged: merged.map((m) => m.key) });
    this.agents.scheduleSwitch(lead.id, prompt, { fresh: true });
    return st.round;
  }
}
