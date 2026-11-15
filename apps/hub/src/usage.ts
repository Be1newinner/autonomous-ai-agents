// Token accounting: sums the `usage` blocks Claude Code writes into a session's transcript
// (JSONL), so the team can see which agents and tasks cost what.
import { readFileSync } from 'node:fs';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  turns: number;
  /** Size of the context on the latest turn (input + cache reads + cache writes): what the next turn re-reads. */
  contextTokens: number;
}

export const emptyUsage = (): TokenUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, turns: 0, contextTokens: 0 });

/** Totals for a transcript's text. Each assistant message is counted once (streamed chunks repeat its id). */
export function usageFromTranscript(text: string): TokenUsage {
  const total = emptyUsage();
  const last = new Map<string, Record<string, unknown>>();
  let anon = 0;
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let e: { type?: string; message?: { id?: string; usage?: Record<string, unknown> } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const u = e.message?.usage;
    if (e.type !== 'assistant' || !u) continue;
    last.set(e.message?.id ?? `anon-${anon++}`, u);
  }
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  let latest: Record<string, unknown> | undefined;
  for (const u of last.values()) {
    latest = u;
    total.inputTokens += n(u.input_tokens);
    total.outputTokens += n(u.output_tokens);
    total.cacheReadTokens += n(u.cache_read_input_tokens);
    total.cacheCreationTokens += n(u.cache_creation_input_tokens);
    total.turns++;
  }
  if (latest) total.contextTokens = n(latest.input_tokens) + n(latest.cache_read_input_tokens) + n(latest.cache_creation_input_tokens);
  return total;
}

export function usageFromFile(path: string): TokenUsage | null {
  try {
    return usageFromTranscript(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
