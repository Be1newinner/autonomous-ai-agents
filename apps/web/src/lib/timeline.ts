// Turns the Hub's audit events for a task into a readable timeline.

export interface TimelineEvent {
  ts: string;
  actor: string;
  action: string;
  detail: Record<string, unknown> | null;
}

export interface TimelineRow {
  ts: string;
  text: string;
  tone: 'neutral' | 'good' | 'bad' | 'warn';
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

export function describeEvent(e: TimelineEvent): TimelineRow | null {
  const d = e.detail ?? {};
  const row = (text: string, tone: TimelineRow['tone'] = 'neutral'): TimelineRow => ({ ts: e.ts, text, tone });
  switch (e.action) {
    case 'jira.assign':
      return row(`Assigned to @${str(d.to)} by @${e.actor}`);
    case 'jira.create':
      return row(`Created by @${e.actor}`);
    case 'jira.start':
      return row(`@${e.actor} started work`);
    case 'jira.transition':
      return d.handover ? row(`@${e.actor} handed it over → ${str(d.to)}${d.warnings ? ' (with warnings)' : ''}`, d.warnings ? 'warn' : 'good') : row(`Moved to ${str(d.to)} by @${e.actor}`);
    case 'task.verify-failed':
      return row(`Hand-over refused (attempt ${str(d.attempts)}): ${str(d.reason).split('\n')[0]!.slice(0, 160)}`, 'bad');
    case 'task.review':
      return row(`Pre-merge review: ${str(d.verdict)}`, d.verdict === 'pass' ? 'good' : d.verdict === 'fail' ? 'bad' : 'warn');
    case 'task.review-failed':
      return row(`Pre-merge review failed (attempt ${str(d.attempts)})`, 'bad');
    case 'task.merge':
      return d.status === 'conflict' ? row(`Merge into ${str(d.into)} hit conflicts`, 'warn') : row(`Merged into ${str(d.into)}`, 'good');
    case 'task.merge-reverted':
      return row(`Merge rolled back: checks failed once merged into ${str(d.into)}`, 'bad');
    case 'task.escalated':
      return row(`Escalated to the human after ${str(d.attempts)} failed attempts`, 'bad');
    case 'budget.exceeded':
      return row(`Paused: over its token budget (${str(d.used)} of ${str(d.limit)})`, 'warn');
    default:
      return null;
  }
}

export const timelineRows = (events: readonly TimelineEvent[]): TimelineRow[] => events.map(describeEvent).filter((r): r is TimelineRow => r !== null);
