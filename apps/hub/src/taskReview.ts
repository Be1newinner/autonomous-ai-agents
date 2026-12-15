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
import { criterionCommands, judgedCriteria } from './quality.ts';

export const REVIEW_MODEL = process.env.CREW_REVIEW_MODEL ?? 'haiku';
/** Used instead of the cheap model for big or risky diffs, and as a second opinion when the cheap one can't decide. */
export const REVIEW_STRONG_MODEL = process.env.CREW_REVIEW_STRONG_MODEL ?? 'sonnet';
const BIG_DIFF_CHARS = 20_000;
const BIG_DIFF_FILES = 15;
/** Paths other code depends on: shared types, schemas, migrations, manifests. A mistake here spreads. */
const CONTRACT_PATH = /(^|\/)(shared|contracts?|schemas?|migrations?)(\/|\.|$)|(^|\/)(types|schema)\.[a-z]+$|(^|\/)package\.json$/i;

/** Picks the reviewer model: the cheap one by default, the stronger one when the diff is large or touches shared contracts. */
export function pickReviewModel(stat: string, diffChars: number): { model: string; reason: string | null } {
  const files = stat.split('\n').map((l) => l.split('|')[0]!.trim()).filter((f) => f && !/files? changed/.test(f));
  if (diffChars > BIG_DIFF_CHARS || files.length > BIG_DIFF_FILES) return { model: REVIEW_STRONG_MODEL, reason: 'large diff' };
  const hit = files.find((f) => CONTRACT_PATH.test(f));
  if (hit) return { model: REVIEW_STRONG_MODEL, reason: `touches a shared contract (${hit})` };
  return { model: REVIEW_MODEL, reason: null };
}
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

export function reviewPrompt(o: {
  project: string;
  taskKey: string;
  summary: string;
  criteria: string[];
  stat: string;
  diff: string;
  truncated: boolean;
  report?: string;
  /** Files whose changes are left out because they're lockfiles or generated output. */
  skipped?: string[];
  /** Files whose changes didn't fit in the review. */
  omitted?: string[];
}): string {
  // `run: <command>` criteria are decided by their exit code: Crew runs them at hand-over and again
  // after the merge. The reviewer can't see them run, so asking it only produces "can't tell" lines.
  const judged = judgedCriteria(o.criteria);
  const commands = criterionCommands(o.criteria);
  const criteria = judged.length
    ? judged.map((c, i) => `${i + 1}. ${c}`).join('\n')
    : commands.length
      ? `(every criterion is a command Crew runs itself; judge the work against the task title: "${o.summary}", and look for real bugs)`
      : `(none were written down; judge the work against the task title: "${o.summary}")`;
  const ran = commands.length
    ? `\nCrew runs these criteria as commands itself, at hand-over and again after the merge, so don't judge them: ${commands.map((c) => '`' + c + '`').join(', ')}.\n`
    : '';
  const skipped = o.skipped?.length
    ? `Lockfiles and generated files also changed; their contents are left out and you don't need to judge them: ${o.skipped.join(', ')}.\n`
    : '';
  const omitted = o.omitted?.length
    ? `These files changed but their diff didn't fit, so it isn't shown. Say "can't tell from the diff" for anything that depends on them: ${o.omitted.join(', ')}.\n`
    : '';
  return `You are reviewing finished work on task ${o.taskKey} ("${o.summary}") in the "${o.project}" project, before it is merged.
Check the diff below against the acceptance criteria. Don't change anything. Don't comment on style or naming.

Acceptance criteria:
${criteria}
${ran}
${o.report ? `The developer's completion report. Treat every claim as unverified: check each against the diff and say which ones the diff doesn't support.\n${o.report}\n\n` : ''}Diff summary:
${o.stat}

${skipped}${omitted}Diff${o.truncated ? ' (truncated; judge only what you can see and say so)' : ''}:
${o.diff}

Reply in this exact shape:
VERDICT: PASS or VERDICT: FAIL
Then one line per criterion: "met", "not met" or "can't tell from the diff", with a short reason.
Then, if the completion report claims something the diff doesn't show, say which claim.
Then, only if something is wrong, list concrete problems (missing behaviour, obvious bugs, missing tests for new logic) with file paths.
FAIL only when a criterion is clearly not met or there is a real bug. Be brief.`;
}

/** Lockfiles and generated output: large, machine-written, and nothing a reviewer can judge line by line. */
const GENERATED = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|Gemfile\.lock|poetry\.lock|composer\.lock|uv\.lock)$|\.min\.(js|css)$|\.(js|css)\.map$|\.tsbuildinfo$/;
export const isGeneratedFile = (f: string) => GENERATED.test(f);

/** The changed file a `diff --git a/x b/y` section is about. */
function sectionFile(section: string): string {
  const m = /^diff --git (?:"?a\/.*?"?) "?b\/(.*?)"?$/m.exec(section);
  return m?.[1] ?? section.split('\n')[0]!.slice(0, 120);
}

/**
 * Fits a diff into `max` characters a whole file at a time, so the reviewer never sees a file cut in half,
 * and says which files were left out. Only when not even the first file fits is it cut mid-file.
 */
export function fitDiff(full: string, max: number): { diff: string; truncated: boolean; omitted: string[] } {
  if (full.length <= max) return { diff: full, truncated: false, omitted: [] };
  const sections = full.split(/(?=^diff --git )/m).filter((x) => x.trim());
  const kept: string[] = [];
  const omitted: string[] = [];
  let used = 0;
  for (const sec of sections) {
    if (used + sec.length <= max) {
      kept.push(sec);
      used += sec.length;
    } else omitted.push(sectionFile(sec));
  }
  if (!kept.length) return { diff: full.slice(0, max), truncated: true, omitted: omitted.slice(1) };
  return { diff: kept.join(''), truncated: true, omitted };
}

/** The task's diff against the Project Manager's branch (what a merge would bring in), without lockfiles and generated files. */
export async function diffFor(
  cwd: string,
  branch: string,
  max = MAX_DIFF_CHARS,
): Promise<{ stat: string; diff: string; truncated: boolean; chars: number; skipped: string[]; omitted: string[] }> {
  const range = `HEAD...${branch}`;
  const stat = await git(cwd, ['diff', '--stat', range]);
  const names = (await git(cwd, ['-c', 'core.quotePath=false', 'diff', '--name-only', range])).split('\n').filter(Boolean);
  const skipped = names.filter(isGeneratedFile);
  // Left out by exclusion (not by listing the rest), so renames are still detected as renames.
  const exclude = skipped.map((f) => `:(exclude,literal)${f}`);
  const full = names.length > skipped.length ? await git(cwd, ['diff', '--unified=2', range, ...(exclude.length ? ['--', '.', ...exclude] : [])]) : '';
  const fit = fitDiff(full, max);
  return { stat, ...fit, chars: full.length, skipped };
}

/** Linux refuses a single command-line argument over 128 KiB; longer prompts go in on stdin. */
const MAX_ARG_BYTES = 100_000;

/** Claude Code `-p` arguments for a prompt: inline while it's small, read from stdin when it's too big for argv. */
export function printArgs(prompt: string, rest: string[]): { args: string[]; stdin: string | null } {
  if (Buffer.byteLength(prompt, 'utf8') <= MAX_ARG_BYTES) return { args: ['-p', prompt, ...rest], stdin: null };
  return { args: ['-p', ...rest], stdin: prompt };
}

/**
 * A PASS whose own lines say a criterion is "not met" or "can't tell": the cheap model passed something
 * it wasn't sure of. Worth a second opinion before the merge goes ahead.
 */
export function doubtfulPass(out: string): boolean {
  if (parseVerdict(out) !== 'pass') return false;
  const body = out.replace(/^[\s\S]*?VERDICT[^\n]*\n?/i, '');
  return /\bnot met\b|\bcan'?t tell\b|\bcannot tell\b|\bunable to (?:tell|verify|confirm)\b/i.test(body);
}

export function run(bin: string, args: string[], cwd: string, env: Record<string, string>, stdin: string | null = null, timeoutMs = REVIEW_TIMEOUT_MS): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(bin, args, { cwd, env, stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, out: '', err: (e as Error).message });
    }
    if (stdin !== null) {
      child.stdin!.on('error', () => {}); // the process may exit before reading it all; 'exit' reports that
      child.stdin!.end(stdin);
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout!.on('data', (b: Buffer) => (out += b.toString()));
    child.stderr!.on('data', (b: Buffer) => (err = (err + b.toString()).slice(-2000)));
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
  info: { taskKey: string; summary: string; criteria: string[]; branch: string; report?: string },
): Promise<TaskReviewResult> {
  const d = await diffFor(cwd, info.branch).catch(() => null);
  if (!d) return { verdict: 'inconclusive', text: 'There is no diff to review.' };
  if (!d.diff.trim()) {
    return { verdict: 'inconclusive', text: d.skipped.length ? `Only lockfiles or generated files changed (${d.skipped.join(', ')}); there is no code to review.` : 'There is no diff to review.' };
  }

  const bin = wrappingLauncher(lead.claudeBin ?? cfg.claudeBin) ?? lead.claudeBin ?? cfg.claudeBin;
  const env = agentEnv(process.env);
  if (lead.claudeConfigDir && !(bin.startsWith('/') && launcherConfigDir(bin))) {
    mkdirSync(lead.claudeConfigDir, { recursive: true });
    env.CLAUDE_CONFIG_DIR = lead.claudeConfigDir;
  }
  const prompt = reviewPrompt({ project: project.name, taskKey: info.taskKey, summary: info.summary, criteria: info.criteria, report: info.report, ...d });
  const pick = pickReviewModel(d.stat, d.chars);
  const attempt = async (model: string): Promise<TaskReviewResult> => {
    const p = printArgs(prompt, ['--permission-mode', 'plan', '--output-format', 'text', '--model', model]);
    const r = await run(bin, p.args, cwd, env, p.stdin);
    if (!r.ok || !r.out.trim()) return { verdict: 'inconclusive', text: `The reviewer couldn't run${r.err ? `: ${r.err.trim().slice(-300)}` : ''}.` };
    const v = parseVerdict(r.out);
    return { verdict: v ?? 'inconclusive', text: r.out.trim() };
  };
  let res = await attempt(pick.model);
  // The cheap model couldn't decide, or passed work while saying a criterion isn't met or can't be told:
  // ask the stronger one before the merge goes ahead. Its verdict decides.
  const doubtful = res.verdict === 'pass' && doubtfulPass(res.text);
  if ((res.verdict === 'inconclusive' || doubtful) && pick.model !== REVIEW_STRONG_MODEL) {
    const second = await attempt(REVIEW_STRONG_MODEL);
    const why = doubtful ? 'passed it but doubted a criterion' : 'could not decide';
    if (second.verdict !== 'inconclusive') res = { ...second, text: `${second.text}\n\n(second opinion from ${REVIEW_STRONG_MODEL}; ${pick.model} ${why})` };
    else if (doubtful) res = { ...res, text: `${res.text}\n\n(${REVIEW_STRONG_MODEL} was asked for a second opinion because of the doubts above but gave no verdict)` };
  } else if (pick.reason && res.verdict !== 'inconclusive') {
    res = { ...res, text: `${res.text}\n\n(reviewed with ${pick.model}: ${pick.reason})` };
  }
  return res;
}
