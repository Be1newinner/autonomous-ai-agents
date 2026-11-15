// Finds a question an agent left for the human in its terminal: the agent's last message in the
// Claude Code transcript, if it ends by asking something and nobody has answered yet.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const TAIL_BYTES = 256 * 1024;

function tail(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Plain text of a transcript entry's message content. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: string }).text ?? '') : ''))
    .join('\n')
    .trim();
}

const isToolResult = (content: unknown) => Array.isArray(content) && content.some((b) => (b as { type?: string })?.type === 'tool_result');

/** Parses transcript JSONL (newest last) and returns the unanswered question, or null. */
export function questionFromTranscript(jsonl: string): { title: string; question: string } | null {
  const entries = jsonl
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as { type?: string; message?: { content?: unknown } }];
      } catch {
        return []; // the first line of a tail may be cut off
      }
    });
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.type === 'user' && !isToolResult(e.message?.content)) return null; // a human reply came after
    if (e.type !== 'assistant') continue;
    const text = textOf(e.message?.content);
    if (!text) continue;
    const end = text.slice(-1200);
    if (!end.includes('?')) return null;
    const sentence = end.split(/(?<=[.?!])\s+|\n+/).filter((s) => s.includes('?')).pop()!.trim();
    return { title: sentence.replace(/^[-*#>\s\d.)]+/, '').slice(0, 120), question: text.slice(-3000) };
  }
  return null;
}

export function questionFromTranscriptFile(path: string) {
  try {
    return questionFromTranscript(tail(path));
  } catch {
    return null;
  }
}
