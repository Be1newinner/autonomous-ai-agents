// Developers bring their questions to the Project Manager, not to the human (project setting
// `questionsViaPm`). Only the PM asks the human, so the human gets one voice instead of one per
// developer. If a developer waits too long for the PM's answer, the PM is told to give it other work.
import type { CrewDb } from '@crew/db';
import type { Agent, Message } from '@crew/shared/types';
import type { AgentManager } from './agents.ts';
import { SYSTEM, type Messaging } from './messaging.ts';

/** How long a developer may wait for the PM's answer before the PM is told to give it other work. */
export const PM_ANSWER_WAIT_MS = Number(process.env.CREW_PM_ANSWER_WAIT_MS ?? 15 * 60 * 1000);
/** Questions older than this are left alone (e.g. after the Hub was down for a day). */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CHECK_EVERY_MS = 60 * 1000;

export interface DecisionRequest {
  title: string;
  question: string;
  details?: string;
  options: { label: string; description?: string; pros?: string[]; cons?: string[] }[];
  suggestion: string;
}

export class PmQuestions {
  private db: CrewDb;
  private agents: AgentManager;
  private messaging: Messaging;
  /** Ask message ids the PM was already reminded about. */
  private reminded = new Set<string>();
  /** agent id -> last terminal question forwarded, so the same one isn't sent twice. */
  private lastForwarded = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(db: CrewDb, agents: AgentManager, messaging: Messaging) {
    this.db = db;
    this.agents = agents;
    this.messaging = messaging;
  }

  /** The Project Manager this agent must ask instead of the human, or null if it may ask the human. */
  pmFor(a: Agent): Agent | null {
    if (a.isLead) return null;
    const p = this.db.getProject(a.projectId);
    if (!p?.settings.questionsViaPm) return null;
    return this.db.listAgents(a.projectId).find((x) => x.isLead && x.id !== a.id) ?? null;
  }

  private send(a: Agent, pm: Agent, body: string): Message {
    const m = this.messaging.send({ projectId: a.projectId, from: a.handle, to: pm.handle, body, kind: 'ask', urgent: true });
    this.agents.setStatus(a.id, 'waiting-on-agent', `waiting for @${pm.handle}'s answer`);
    this.db.audit(a.handle, 'question.to-pm', m.id, { pm: pm.handle });
    return m;
  }

  /** A developer's request_review: goes to the PM as a question with the options. */
  decision(a: Agent, pm: Agent, r: DecisionRequest): string {
    const options = r.options
      .map((o, i) => {
        const pc = [o.pros?.length ? `pros: ${o.pros.join('; ')}` : '', o.cons?.length ? `cons: ${o.cons.join('; ')}` : ''].filter(Boolean).join(' | ');
        return `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}${pc ? ` (${pc})` : ''}`;
      })
      .join('\n');
    const view = this.agents.view(a);
    const body = [
      `Decision needed: ${r.title} (${[a.taskKey && !a.taskKey.startsWith('local-') ? `task ${a.taskKey}` : null, view.branch ? `branch ${view.branch}` : null].filter(Boolean).join(', ') || 'no task yet'})`,
      r.question,
      r.details ? `Details: ${r.details}` : null,
      `Options:\n${options}`,
      `My suggestion: ${r.suggestion}`,
      this.hint(a),
    ]
      .filter(Boolean)
      .join('\n\n');
    this.send(a, pm, body);
    return this.waitingText(pm);
  }

  /** A developer's notify_human (or send_message to the human): the PM gets it and decides whether the human needs it. */
  relay(a: Agent, pm: Agent, text: string): string {
    this.send(a, pm, `For the human, via you: ${text}\n\n${this.hint(a)}`);
    return (
      `Sent to the Project Manager (@${pm.handle}): in this project developers reach the human through them, and they pass it on if needed. ` +
      this.waitingText(pm)
    );
  }

  /** A question a developer left at its terminal prompt: forwarded to the PM. Returns false if it was already sent. */
  forwardTerminalQuestion(a: Agent, pm: Agent, q: { question: string }): boolean {
    const text = q.question.trim();
    if (!text || this.lastForwarded.get(a.id) === text) return false;
    this.lastForwarded.set(a.id, text);
    this.send(a, pm, `(asked at my terminal prompt)\n${text}\n\n${this.hint(a)}`);
    return true;
  }

  /** Why Claude's own question prompt is refused for a developer. */
  terminalPromptRefusal(pm: Agent) {
    return (
      `In this project developers don't ask the human directly. Ask the Project Manager instead: ` +
      `\`ask\` @${pm.handle} for a quick answer, or \`request_review\` for a decision with options (it goes to @${pm.handle}).`
    );
  }

  private hint(a: Agent) {
    return (
      `Answer with \`reply\`. Decide it yourself when you can; if only the human can decide, raise it with \`request_review\` and pass their decision on. ` +
      `If you can't answer within ${Math.round(PM_ANSWER_WAIT_MS / 60000)} minutes, give @${a.handle} another task meanwhile.`
    );
  }

  private waitingText(pm: Agent) {
    return (
      `@${pm.handle}'s answer arrives as a message. Meanwhile continue with work that doesn't depend on it, or end your turn. ` +
      `If @${pm.handle} gives you another task first, commit your work in progress, then start it; come back to this when the answer arrives.`
    );
  }

  /**
   * Questions to the PM that nobody has answered for PM_ANSWER_WAIT_MS: remind the PM (once per
   * question) to answer now or give the developer another task.
   */
  checkWaiting(now = Date.now()): number {
    let n = 0;
    for (const p of this.db.listProjects()) {
      if (!p.settings.questionsViaPm) continue;
      const pm = this.db.listAgents(p.id).find((x) => x.isLead);
      if (!pm) continue;
      const before = new Date(now - PM_ANSWER_WAIT_MS).toISOString();
      const after = new Date(now - MAX_AGE_MS).toISOString();
      for (const q of this.db.unansweredAsks(p.id, pm.handle, after, before)) {
        if (this.reminded.has(q.id)) continue;
        const dev = this.db.getAgentByHandle(p.id, q.from);
        if (!dev || dev.isLead) continue;
        this.reminded.add(q.id);
        const mins = Math.round((now - Date.parse(q.createdAt)) / 60000);
        const jiraOn = Boolean(p.jira && dev.jira);
        this.messaging.send({
          projectId: p.id,
          from: SYSTEM,
          to: pm.handle,
          kind: 'system',
          urgent: true,
          body:
            `@${dev.handle} has been waiting ${mins} minutes for your answer to: "${q.body.split('\n')[0]!.slice(0, 160)}" (message id ${q.id}). ` +
            `Don't leave them idle: give @${dev.handle} another task now that doesn't depend on that answer and doesn't overlap a teammate's files ` +
            `(${jiraOn ? '`jira_backlog`, then `jira_assign`' : '`send_message` with the task'}). ` +
            `Then answer the question with \`reply(message_id="${q.id}")\`, or raise it with \`request_review\` if only the human can decide. If there is no other task, reply saying so.`,
        });
        this.db.audit(SYSTEM, 'question.pm-reminded', q.id, { dev: dev.handle, minutes: mins });
        n++;
      }
    }
    return n;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.checkWaiting();
      } catch (err) {
        console.error('[crew] checking waiting questions failed:', (err as Error).message);
      }
    }, CHECK_EVERY_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
