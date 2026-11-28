// A quick check before the Project Manager merges a task: a cheap model reads the task's diff
// and the acceptance criteria and says whether the work meets them. It runs read-only (plan
// mode), once per branch head, and only blocks a merge on a clear FAIL: if the reviewer can't
// run or doesn't give a verdict, the merge goes ahead with a note.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { git } from '@crew/git-worktrees';
import type { Agent, Project } from '@crew/shared/types';
import { agentEnv } from './agents.ts';
import { launcherConfigDir, wrappingLauncher } from './claudeInstalls.ts';
import type { HubConfig } from './config.ts';

export const REVIEW_MODEL = process.env.CREW_REVIEW_MODEL ?? 'haiku';
const REVIEW_TIMEOUT_MS = 4 * 60 * 1000;
const MAX_DIFF_CHARS = 60_000;

export interface TaskReviewResult {
  verdict: 'pass' | 'fail' | 'inconclusive';
  /** The reviewer's findings (or why it couldn't give a verdict). */
  text: string;
}

/** The verdict line the reviewer was asked to start with. */
export function parseVerdict(out: string): 'pass' | 'fail' | null {
  const m = /^\s*\**VERDICT:?\**\s*:?\s*\**(PASS|FAIL)\b/im.exec(out);
  return m ? (m[1]!.toUpperCase() === 'PASS' ? 'pass' : 'fail') : null;
}

export function reviewPrompt(o: { project: string; taskKey: string; summary: string; criteria: string[]; handover?: string; stat: string; diff: string; truncated: boolean }): string {
  const criteria = o.criteria.length
    ? o.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')
    : `(none were written down; judge the work against the task title: "${o.summary}")`;
  return `You are reviewing finished work on task ${o.taskKey} ("${o.summary}") in the "${o.project}" project, before it is merged.
Check the diff below against the acceptance criteria. Don't change anything. Don't comment on style or naming.

Acceptance criteria:
${criteria}
${o.handover ? `\nThe developer's handover note (their claims; verify them against the diff, don't take them on trust):\n${o.handover.slice(0, 4000)}\n` : ''}
Diff summary:
${o.stat}

Diff${o.truncated ? ' (truncated; judge only what you can see and say so)' : ''}:
${o.diff}

Reply in this exact shape:
VERDICT: PASS or VERDICT: FAIL
Then one line per criterion: "met", "not met" or "can't tell from the diff", with a short reason.
Then, if the handover note claims something the diff doesn't show, say which claim.
Then, only if something is wrong, list concrete problems (missing behaviour, obvious bugs, missing tests for new logic) with file paths.
FAIL only when a criterion is clearly not met or there is a real bug. Be brief.`;
}

/** The task's diff against the Project Manager's branch (what a merge would bring in). */
export async function diffFor(cwd: string, branch: string): Promise<{ stat: string; diff: string; truncated: boolean }> {
  const stat = await git(cwd, ['diff', '--stat', `HEAD...${branch}`]);
  const full = await git(cwd, ['diff', '--unified=2', `HEAD...${branch}`]);
  const truncated = full.length > MAX_DIFF_CHARS;
  return { stat, diff: truncated ? full.slice(0, MAX_DIFF_CHARS) : full, truncated };
}

function run(bin: string, args: string[], cwd: string, env: Record<string, string>): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, out: '', err: (e as Error).message });
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), REVIEW_TIMEOUT_MS);
    child.stdout.on('data', (b: Buffer) => (out += b.toString()));
    child.stderr.on('data', (b: Buffer) => (err = (err + b.toString()).slice(-2000)));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, out, err: e.message });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, out, err });
    });
  });
}

/** Runs the review with the Project Manager's Claude Code install and account, on the cheap model. */
export async function reviewTask(
  cfg: HubConfig,
  lead: Agent,
  project: Project,
  cwd: string,
  info: { taskKey: string; summary: string; criteria: string[]; handover?: string; branch: string },
): Promise<TaskReviewResult> {
  const d = await diffFor(cwd, info.branch).catch(() => null);
  if (!d || !d.diff.trim()) return { verdict: 'inconclusive', text: 'There is no diff to review.' };

  const bin = wrappingLauncher(lead.claudeBin ?? cfg.claudeBin) ?? lead.claudeBin ?? cfg.claudeBin;
  const env = agentEnv(process.env);
  if (lead.claudeConfigDir && !(bin.startsWith('/') && launcherConfigDir(bin))) {
    mkdirSync(lead.claudeConfigDir, { recursive: true });
    env.CLAUDE_CONFIG_DIR = lead.claudeConfigDir;
  }
  const prompt = reviewPrompt({ project: project.name, taskKey: info.taskKey, summary: info.summary, criteria: info.criteria, handover: info.handover, ...d });
  const r = await run(bin, ['-p', prompt, '--permission-mode', 'plan', '--output-format', 'text', '--model', REVIEW_MODEL], cwd, env);
  if (!r.ok || !r.out.trim()) return { verdict: 'inconclusive', text: `The reviewer couldn't run${r.err ? `: ${r.err.trim().slice(-300)}` : ''}.` };
  const v = parseVerdict(r.out);
  return { verdict: v ?? 'inconclusive', text: r.out.trim() };
}
