import { EventEmitter } from 'node:events';
import type { CrewDb } from '@crew/db';
import { channels } from '@crew/shared';
import type { Agent, Message, MessageKind } from '@crew/shared/types';
import type { Bus } from './bus.ts';
import { HttpError, type AgentManager } from './agents.ts';

/** Messages between one pair of agents in this window before the loop guard trips. */
export const LOOP_WINDOW_MS = 10 * 60 * 1000;
export const LOOP_LIMIT = 12;

/**
 * Normal messages to the same agent are held this long so a burst wakes it once
 * (one model turn) instead of once per message. Urgent messages and questions go straight away.
 */
export const NUDGE_BATCH_MS = Number(process.env.CREW_NUDGE_BATCH_MS ?? 4000);

export const HUMAN = 'human';
export const SYSTEM = 'crew';

export interface SendInput {
  projectId: string;
  from: string;
  to: string;
  body: string;
  kind?: MessageKind;
  urgent?: boolean;
  replyTo?: string | null;
}

export class Messaging {
  private db: CrewDb;
  private bus: Bus;
  private agents: AgentManager;
  private replies = new EventEmitter();
  /** asker handle -> handle it's waiting on, per project. Used for deadlock detection. */
  private waiting = new Map<string, string>();
  /** agent id -> pending batched nudge. */
  private nudges = new Map<string, NodeJS.Timeout>();

  constructor(db: CrewDb, bus: Bus, agents: AgentManager) {
    this.db = db;
    this.bus = bus;
    this.agents = agents;
    this.replies.setMaxListeners(0);
  }

  private key(projectId: string, handle: string) {
    return `${projectId}:${handle}`;
  }

  private requireRecipient(projectId: string, to: string): Agent | null {
    if (to === HUMAN || to === '*') return null;
    const target = this.db.getAgentByHandle(projectId, to.replace(/^@/, ''));
    if (!target) {
      const known = this.db.listAgents(projectId).map((a) => '@' + a.handle).join(', ');
      throw new HttpError(404, `No teammate called "${to}". Teammates: ${known || 'none'}, or "human".`);
    }
    return target;
  }

  send(input: SendInput): Message {
    const to = input.to.replace(/^@/, '');
    if (to === input.from) throw new HttpError(400, "You can't message yourself.");
    const target = this.requireRecipient(input.projectId, to);

    if (input.from !== HUMAN && input.from !== SYSTEM && to !== HUMAN && to !== '*') {
      const since = new Date(Date.now() - LOOP_WINDOW_MS).toISOString();
      const n = this.db.countPairMessagesSince(input.projectId, input.from, to, since);
      if (n >= LOOP_LIMIT) {
        this.notifyHuman(
          input.projectId,
          `Loop guard: @${input.from} and @${to} exchanged ${n} messages in 10 minutes. Further messages between them are paused for now.`,
        );
        throw new HttpError(
          429,
          `You and @${to} have exchanged ${n} messages in 10 minutes. Stop messaging, continue on your own, or use notify_human if you're stuck.`,
        );
      }
    }

    const msg = this.db.addMessage({
      projectId: input.projectId,
      from: input.from,
      to,
      kind: input.kind ?? (to === '*' ? 'broadcast' : 'dm'),
      body: input.body.trim(),
      replyTo: input.replyTo ?? null,
      priority: input.urgent ? 'urgent' : 'normal',
    });
    this.db.audit(input.from, 'message.send', to, { id: msg.id, kind: msg.kind });
    this.bus.publish(channels.project(input.projectId), { t: 'message', message: msg });

    if (msg.kind === 'reply' && msg.replyTo) this.replies.emit(msg.replyTo, msg);

    const immediate = msg.priority === 'urgent' || msg.kind === 'ask' || msg.kind === 'reply' || input.from === HUMAN;
    if (target) {
      this.wake(target.id, immediate);
    } else if (to === '*') {
      for (const a of this.db.listAgents(input.projectId)) {
        if (a.handle === input.from) continue;
        this.wake(a.id, immediate);
      }
    }
    return msg;
  }

  /** Nudges the agent now, or (for ordinary messages) once the batch window closes. */
  private wake(agentId: string, immediate: boolean) {
    this.agents.publish(agentId);
    const pending = this.nudges.get(agentId);
    if (immediate || NUDGE_BATCH_MS <= 0) {
      if (pending) clearTimeout(pending);
      this.nudges.delete(agentId);
      this.agents.nudge(agentId);
      return;
    }
    if (pending) return; // already scheduled: this message rides along
    this.nudges.set(
      agentId,
      setTimeout(() => {
        this.nudges.delete(agentId);
        this.agents.nudge(agentId);
      }, NUDGE_BATCH_MS),
    );
  }

  /** Drops pending batched nudges (shutdown). */
  stop() {
    for (const t of this.nudges.values()) clearTimeout(t);
    this.nudges.clear();
  }

  notifyHuman(projectId: string, body: string, from = SYSTEM, urgent = true) {
    return this.send({ projectId, from, to: HUMAN, body, kind: from === SYSTEM ? 'system' : 'dm', urgent });
  }

  /** Sends a question and waits for the reply. Resolves with null on timeout. */
  async ask(projectId: string, from: string, to: string, question: string, timeoutMs: number): Promise<Message | null> {
    to = to.replace(/^@/, '');
    if (to === HUMAN) throw new HttpError(400, 'Use notify_human or send_message to reach the human; they reply in the Crew app.');
    if (this.waiting.get(this.key(projectId, to)) === from) {
      throw new HttpError(
        409,
        `Deadlock: @${to} is already waiting for an answer from you. Check read_inbox and reply to them first.`,
      );
    }
    const msg = this.send({ projectId, from, to, body: question, kind: 'ask', urgent: true });
    const asker = this.db.getAgentByHandle(projectId, from);
    const k = this.key(projectId, from);
    this.waiting.set(k, to);
    if (asker) this.agents.setStatus(asker.id, 'waiting-on-agent', `waiting for @${to}`);

    try {
      const existing = this.db.findReply(msg.id);
      if (existing) return existing;
      return await new Promise<Message | null>((resolve) => {
        const onReply = (m: Message) => {
          clearTimeout(timer);
          resolve(m);
        };
        const timer = setTimeout(() => {
          this.replies.off(msg.id, onReply);
          resolve(null);
        }, timeoutMs);
        this.replies.once(msg.id, onReply);
      });
    } finally {
      this.waiting.delete(k);
      if (asker && this.agents.status(asker.id) === 'waiting-on-agent') this.agents.setStatus(asker.id, 'working');
    }
  }

  reply(projectId: string, from: string, messageId: string, body: string): Message {
    const original = this.db.getMessage(messageId);
    if (!original || original.projectId !== projectId) throw new HttpError(404, `No message with id ${messageId}.`);
    if (original.to !== from && original.to !== '*') throw new HttpError(403, 'That message was not sent to you.');
    if (original.from === SYSTEM) throw new HttpError(400, 'System messages cannot be replied to.');
    this.db.markRead(from, [original.id]);
    return this.send({ projectId, from, to: original.from, body, kind: 'reply', replyTo: original.id });
  }

  /** Returns unread messages for an agent and marks them read. */
  takeUnread(agent: Agent, filter?: (m: Message) => boolean): Message[] {
    let msgs = this.db.inbox(agent.projectId, agent.handle, { unreadOnly: true });
    if (filter) msgs = msgs.filter(filter);
    if (msgs.length) {
      this.db.markRead(agent.handle, msgs.map((m) => m.id));
      this.agents.publish(agent.id);
    }
    if (!this.db.unreadCount(agent.projectId, agent.handle)) this.agents.clearPendingNudge(agent.id);
    return msgs;
  }
}

/** Mid-task delivery is limited to messages that shouldn't wait for the end of the turn. */
export const isInterrupting = (m: Message) => m.priority === 'urgent' || m.kind === 'ask';

export function formatForAgent(msgs: Message[]): string {
  const lines = msgs.map((m) => {
    const who = m.from === HUMAN ? 'the human' : m.from === SYSTEM ? 'Crew' : `@${m.from}`;
    const tag =
      m.kind === 'ask'
        ? ` asks (answer with reply(message_id="${m.id}"))`
        : m.kind === 'reply'
          ? ' replied'
          : m.kind === 'broadcast'
            ? ' to everyone'
            : '';
    const id = m.kind === 'ask' ? '' : ` [id ${m.id}]`;
    return `- ${who}${tag}${id}:\n  ${m.body.replace(/\n/g, '\n  ')}`;
  });
  return `[crew] ${msgs.length} new message${msgs.length === 1 ? '' : 's'} from your team:\n${lines.join('\n')}`;
}
