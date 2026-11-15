// The conversation of a past session, read from Claude Code's transcript (JSONL), for the History page.
// The saved terminal output of a full-screen TUI replays poorly (often only the final
// "claude --resume <id>" line survives), so History shows this instead.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

export interface ChatEntry {
  role: 'user' | 'assistant' | 'tool';
  text: string;
  at: string | null;
}

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const TOOL_TEXT = 600;

function readTail(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, MAX_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

type Block = { type?: string; text?: string; name?: string; input?: unknown; content?: unknown };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** One line describing a tool call, e.g. `Bash: pnpm test` or `Edit: src/a.ts`. */
function toolLine(b: Block): string {
  const i = (b.input ?? {}) as Record<string, unknown>;
  const arg = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.to ?? i.key;
  const name = String(b.name ?? 'tool').replace(/^mcp__crew__/, 'crew.');
  if (typeof arg === 'string') return `${name}: ${clip(arg, 300)}`;
  const body = typeof i.body === 'string' ? i.body : typeof i.question === 'string' ? i.question : '';
  return body ? `${name}: ${clip(body, TOOL_TEXT)}` : name;
}

const resultText = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && typeof (x as Block).text === 'string' ? (x as Block).text : '')).join('\n') : '';

/** Parses transcript JSONL into chat entries, oldest first. Optionally keeps only entries in [from, to]. */
export function chatFromTranscript(jsonl: string, range?: { from?: string | null; to?: string | null }): ChatEntry[] {
  const out: ChatEntry[] = [];
  for (const line of jsonl.split('\n')) {
    if (!line) continue;
    let e: { type?: string; isMeta?: boolean; isSidechain?: boolean; timestamp?: string; message?: { content?: unknown } };
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the first line of a tail may be cut off
    }
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isMeta || e.isSidechain) continue;
    const at = typeof e.timestamp === 'string' ? e.timestamp : null;
    if (range && at && ((range.from && at < range.from) || (range.to && at > range.to))) continue;
    const c = e.message?.content;
    if (typeof c === 'string') {
      if (c.trim() && !c.startsWith('<')) out.push({ role: e.type, text: c.trim(), at });
      continue;
    }
    if (!Array.isArray(c)) continue;
    for (const b of c as Block[]) {
      if (b.type === 'text' && b.text?.trim()) {
        // Hook context and command wrappers start with a tag; they aren't something anyone typed.
        if (e.type === 'user' && b.text.trimStart().startsWith('<')) continue;
        out.push({ role: e.type, text: b.text.trim(), at });
      } else if (b.type === 'tool_use') {
        out.push({ role: 'tool', text: toolLine(b), at });
      } else if (b.type === 'tool_result') {
        const t = resultText(b.content).trim();
        if (t) out.push({ role: 'tool', text: `→ ${clip(t, TOOL_TEXT)}`, at });
      }
    }
  }
  return out.slice(-MAX_ENTRIES);
}

export function chatFromTranscriptFile(path: string, range?: { from?: string | null; to?: string | null }): ChatEntry[] {
  const text = readTail(path);
  const inRange = range ? chatFromTranscript(text, range) : [];
  // A resumed session shares its transcript with the earlier ones. If timestamps don't line up, show it all.
  return inRange.length ? inRange : chatFromTranscript(text);
}
