import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
// Spots Claude Code's "usage limit reached" messages in an agent's terminal
// output, so the Project Manager can move the agent to another Claude account.
import type { UsageLimit } from '@crew/shared/types';

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]/g;

/** Wordings Claude Code uses. Kept strict on purpose: ordinary chat about "limits" must not match. */
const LIMIT_PATTERNS: RegExp[] = [
  /claude(?: ai)? usage limit reached/i,
  /\b(?:5-hour|five-hour|session|weekly|opus|sonnet|daily)\s+limit\s+reached/i,
  /you(?:'|’)ve hit your (?:\w+ )?(?:usage )?limit/i,
  /you(?:'|’)re out of (?:extra )?usage/i,
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const stripAnsi = (s: string) => s.replace(ANSI, '');

/**
 * Turns "3pm", "3:30pm", "Oct 9 at 3pm" or "Oct 9, 3pm" (local time; a trailing
 * "(Asia/Calcutta)" is ignored) into the next time that matches. null if unclear.
 */
export function parseResetTime(text: string, now = new Date()): Date | null {
  const t = text.replace(/\([^)]*\)/g, '').trim();
  const clock = t.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (!clock) return null;
  let hour = Number(clock[1]) % 12;
  if (/pm/i.test(clock[3]!)) hour += 12;
  const minute = Number(clock[2] ?? 0);
  const date = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i);
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (date) {
    at.setMonth(MONTHS.indexOf(date[1]!.toLowerCase()), Number(date[2]));
    if (at.getTime() < now.getTime() - 24 * 3600_000) at.setFullYear(at.getFullYear() + 1);
  } else if (at.getTime() <= now.getTime()) {
    at.setDate(at.getDate() + 1);
  }
  return at;
}

/** Returns the limit Claude reported in `text` (raw terminal output is fine), or null. */
export function detectUsageLimit(text: string, now = new Date()): UsageLimit | null {
  const clean = stripAnsi(text).replace(/\r/g, '\n');
  let hit: RegExpMatchArray | null = null;
  for (const p of LIMIT_PATTERNS) {
    const m = clean.match(p);
    if (m && (!hit || m.index! < hit.index!)) hit = m;
  }
  if (!hit) return null;
  const line = clean.slice(hit.index!).split('\n')[0]!.replace(/[│╭╮╰╯─]/g, '').trim().slice(0, 200);
  // The reset time is on the same line, or the next one ("Your limit will reset at 3pm").
  const near = clean.slice(hit.index!, hit.index! + 300);
  const reset = near.match(/\bresets?\s+(?:at\s+)?([^\n|∙·.]{0,40}?(?:\d\s*(?:am|pm)\b)[^\n|∙·.]{0,30})/i);
  const resetText = reset ? reset[1]!.trim() : null;
  const resetAt = resetText ? parseResetTime(resetText, now) : null;
  return { hitAt: now.toISOString(), message: line, resetText, resetAt: resetAt?.toISOString() ?? null };
}

/**
 * Which Claude account an agent uses: the config folder it really runs with
 * (after launchers are resolved). Every install without one shares ~/.claude.
 */
export const accountKey = (configDir: string | null) => resolve(configDir ?? join(homedir(), '.claude'));

/** Without a parseable reset time, assume the limit lifts after this long (the 5-hour window). */
export const FALLBACK_LIMIT_MS = 5 * 3600_000;

export function limitActive(l: UsageLimit, now = Date.now()) {
  const until = l.resetAt ? new Date(l.resetAt).getTime() : new Date(l.hitAt).getTime() + FALLBACK_LIMIT_MS;
  return now < until;
}
