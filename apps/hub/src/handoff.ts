// When a session's context has grown large, every further turn re-reads all of it. Instead of
// resuming such a session, Crew starts a fresh one and hands over a compact note: where the work
// stands (task, branch, recent commits, uncommitted files) and the agent's own last words.
import { readFileSync } from 'node:fs';
import { git } from '@crew/git-worktrees';
import { specText } from './taskSpec.ts';

/** Resume a session only while its context is below this many tokens. 0 turns the feature off. */
export const RESUME_MAX_CONTEXT = Number(process.env.CREW_RESUME_MAX_CONTEXT ?? 120_000);

export const shouldStartFresh = (contextTokens: number, limit = RESUME_MAX_CONTEXT) => limit > 0 && contextTokens > limit;

/** The text of the last assistant message in a transcript (JSONL), trimmed. */
export function lastAssistantText(transcript: string, maxChars = 1500): string {
  let last = '';
  for (const line of transcript.split('\n')) {
    if (!line.includes('"assistant"')) continue;
    try {
      const e = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
      if (e.type !== 'assistant') continue;
      const c = e.message?.content;
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : '')).join('\n') : '';
      if (text.trim()) last = text.trim();
    } catch {
      /* skip a damaged line */
    }
  }
  return last.length > maxChars ? '…' + last.slice(-maxChars) : last;
}

export interface HandoffInput {
  taskKey: string;
  branch: string;
  worktreePath: string;
  transcriptPath: string | null;
  contextTokens: number;
  /** Why the old session isn't resumed: it grew too large (default), or the agent now runs on another Claude account. */
  reason?: 'context' | 'account';
  spec?: { acceptance: readonly string[]; scope: readonly string[] };
}

export async function buildHandoff(i: HandoffInput): Promise<string> {
  const commits = await git(i.worktreePath, ['log', '--format=%h %s', '-8']).catch(() => '');
  const dirty = await git(i.worktreePath, ['status', '--short']).catch(() => '');
  let said = '';
  if (i.transcriptPath) {
    try {
      said = lastAssistantText(readFileSync(i.transcriptPath, 'utf8'));
    } catch {
      /* no transcript: skip */
    }
  }
  const parts = [
    i.reason === 'account'
      ? '[crew] Fresh session. You now run on a different Claude account, which can\'t open your previous conversation, so Crew started a clean one. Nothing is lost: the work is in your worktree.'
      : `[crew] Fresh session. Your previous one reached about ${Math.round(i.contextTokens / 1000)}k tokens of context, so Crew started a clean one to keep each turn cheap and focused. Nothing is lost: the work is in your worktree.`,
    `Task: ${i.taskKey.startsWith('local-') ? 'none assigned' : i.taskKey} · branch ${i.branch}`,
    commits ? `Recent commits:\n${commits}` : '',
    dirty ? `Uncommitted changes:\n${dirty.split('\n').slice(0, 15).join('\n')}` : 'No uncommitted changes.',
    said ? `Your last message before the restart:\n${said}` : '',
    i.spec ? specText(i.spec) : '',
    'Continue from here. Read the code you need rather than assuming what was done.',
  ];
  return parts.filter(Boolean).join('\n\n');
}
