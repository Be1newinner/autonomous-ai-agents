// Token budgets. After each turn the Hub adds up what a task (across agents) and the agent's current
// session have used; past the limit the agent is paused at the end of its turn and the human and the
// Project Manager are told. It acts once per multiple of the limit (limit, 2x, 3x…), so the human can
// restart the agent to let it finish, and is only asked again if it keeps going.
import type { CrewDb } from '@crew/db';
import type { Agent } from '@crew/shared/types';
import { SYSTEM, type Messaging } from './messaging.ts';

/** Fresh tokens: input, output and cache writes. Cache reads re-count the whole context every turn and would swamp the number. */
export const freshTokens = (u: { inputTokens: number; outputTokens: number; cacheCreationTokens: number }) => u.inputTokens + u.outputTokens + u.cacheCreationTokens;

/** The budget level reached (1 = at the limit, 2 = twice the limit…) that hasn't been acted on yet, or 0. */
export function newBudgetLevel(used: number, limit: number, handled: number): number {
  if (limit <= 0) return 0;
  const level = Math.floor(used / limit);
  return level > handled ? level : 0;
}

export interface BudgetBreach {
  scope: 'task' | 'session';
  /** Audit target, so each scope/subject remembers how many times it was acted on. */
  subject: string;
  label: string;
  used: number;
  limit: number;
  level: number;
}

export function budgetBreaches(db: CrewDb, agent: Agent): BudgetBreach[] {
  const settings = db.getProject(agent.projectId)!.settings;
  const out: BudgetBreach[] = [];
  const handled = (subject: string) => db.countAudit('budget.exceeded', subject);

  if (settings.taskTokenBudget > 0 && agent.taskKey) {
    const key = agent.taskKey;
    const used = db.listProjectSessions(agent.projectId, 5000).filter((s) => s.taskKey === key).reduce((n, s) => n + freshTokens(s), 0);
    const subject = `task:${agent.projectId}:${key}`;
    const level = newBudgetLevel(used, settings.taskTokenBudget, handled(subject));
    if (level) out.push({ scope: 'task', subject, label: key, used, limit: settings.taskTokenBudget, level });
  }
  if (settings.agentTokenBudget > 0) {
    const s = db.listSessions(agent.id).sort((x, y) => y.startedAt.localeCompare(x.startedAt))[0];
    if (s) {
      const used = freshTokens(s);
      const subject = `session:${agent.projectId}:${s.id}`;
      const level = newBudgetLevel(used, settings.agentTokenBudget, handled(subject));
      if (level) out.push({ scope: 'session', subject, label: `@${agent.handle}'s session`, used, limit: settings.agentTokenBudget, level });
    }
  }
  return out;
}

const k = (n: number) => `${Math.round(n / 1000).toLocaleString('en-US')}k`;

/**
 * Checks the agent's budgets after a turn. Returns the breaches it acted on (and calls `pause` for the agent).
 * `pause` is injected so the caller decides how to stop it (and tests don't need a real process).
 */
export function enforceBudgets(db: CrewDb, messaging: Messaging, agent: Agent, pause: (agent: Agent) => void): BudgetBreach[] {
  const breaches = budgetBreaches(db, agent);
  if (!breaches.length) return [];
  for (const b of breaches) {
    db.audit(SYSTEM, 'budget.exceeded', b.subject, { task: b.scope === 'task' ? b.label : undefined, level: b.level, used: b.used, limit: b.limit, agent: agent.handle });
  }
  const what = breaches.map((b) => `${b.label} used ${k(b.used)} tokens (budget ${k(b.limit)})`).join('; ');
  const body =
    `@${agent.handle} was paused at the end of its turn: ${what}. ` +
    `Look at what it's doing: restart it to let it continue (you'll be asked again at the next multiple of the budget), re-scope the task, or raise the budget in Settings.`;
  messaging.notifyHuman(agent.projectId, body);
  const lead = db.listAgents(agent.projectId).find((x) => x.isLead);
  if (lead && lead.id !== agent.id) messaging.send({ projectId: agent.projectId, from: SYSTEM, to: lead.handle, kind: 'system', body: `[crew] ${body}` });
  pause(agent);
  return breaches;
}
