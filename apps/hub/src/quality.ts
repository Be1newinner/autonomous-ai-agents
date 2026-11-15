// Quality rules around handing a task over for review:
//  - scope:   the diff stays inside the files the task declared
//  - tests:   changed source code comes with a changed test
//  - report:  the developer attaches a per-criterion completion report
//  - checks:  acceptance criteria written as `run: <command>` are executed
//  - bounces: repeated failures escalate to the human instead of looping
// The helpers at the top are pure; `gateTask` and `recordBounce` use git, the shell and the DB.
import type { CompletionReport, CrewDb } from '@crew/db';
import { git } from '@crew/git-worktrees';
import type { EnforceMode, ProjectSettings } from '@crew/shared/types';
import { SYSTEM, type Messaging } from './messaging.ts';
import { verifyWork } from './verify.ts';

// ---- pure helpers ---------------------------------------------------------------

/** Files that never count as "outside the scope" or as source code (lockfiles, generated output). */
const NOISE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|\.next|dist|out|coverage|node_modules)(\/|$)|\.tsbuildinfo$/;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec|e2e)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|swift|c|cc|cpp|h|hpp|vue|svelte)$/;

export const isTestFile = (f: string) => TEST_FILE.test(f);

/** An untracked file that is real work: source code, or anything inside the task's declared scope (not copied files). */
export function isWorkFile(f: string, scope: readonly string[], copied: readonly string[] = []): boolean {
  if (NOISE.test(f) || copied.some((c) => f === c.replace(/^\.\//, '') || f.startsWith(c.replace(/^\.\//, '').replace(/\/+$/, '') + '/'))) return false;
  return SOURCE_FILE.test(f) || scope.some((s) => f === s || f.startsWith(s + '/'));
}

/** Changed files that fall outside every scope path. An empty scope means "not declared": nothing is outside it. */
export function outOfScope(files: readonly string[], scope: readonly string[]): string[] {
  if (!scope.length) return [];
  return files.filter((f) => !NOISE.test(f) && !isTestFile(f) && !scope.some((s) => f === s || f.startsWith(s + '/')));
}

/** True when source code changed but no test file did. Docs, config and tests-only changes never need tests. */
export function missingTests(files: readonly string[]): boolean {
  const real = files.filter((f) => !NOISE.test(f));
  const source = real.filter((f) => SOURCE_FILE.test(f) && !isTestFile(f));
  return source.length > 0 && !real.some(isTestFile);
}

/** Acceptance criteria written as "run: <command>" are checks Crew executes itself. */
export function criterionCommands(criteria: readonly string[]): string[] {
  return criteria.map((c) => /^\s*run\s*:\s*(.+)$/i.exec(c)?.[1]?.trim() ?? '').filter(Boolean);
}

/** The criteria a person (or the reviewer) has to judge; `run:` ones are decided by their exit code. */
export const judgedCriteria = (criteria: readonly string[]) => criteria.filter((c) => !/^\s*run\s*:/i.test(c));

/** Checks a completion report against the task's criteria. Returns what's wrong, or [] when it's complete. */
export function reportProblems(report: CompletionReport | null | undefined, criteria: readonly string[]): string[] {
  if (!report) return ['No completion report was attached.'];
  const out: string[] = [];
  if (report.summary.trim().length < 10) out.push('The report needs a summary of what changed.');
  if (report.verification.trim().length < 5) out.push('The report needs to say how you verified the work (commands run, what you checked).');
  const judged = judgedCriteria(criteria);
  if (judged.length) {
    if (report.criteria.length < judged.length) {
      out.push(`The task has ${judged.length} acceptance criteria but the report covers ${report.criteria.length}. Report on every one.`);
    }
    for (const c of report.criteria) {
      if (!c.met) out.push(`Criterion not met: "${c.criterion}". Finish it, or ask the Project Manager to change the criteria.`);
      else if (c.evidence.trim().length < 3) out.push(`Criterion "${c.criterion}" has no evidence. Say where (file, test, command) it is satisfied.`);
    }
  }
  return out;
}

export function formatReport(r: CompletionReport): string {
  const lines = [`Summary: ${r.summary}`, `Verification: ${r.verification}`];
  r.criteria.forEach((c, i) => lines.push(`${i + 1}. [${c.met ? 'met' : 'NOT MET'}] ${c.criterion} — ${c.evidence}`));
  return lines.join('\n');
}

// ---- the gate --------------------------------------------------------------------

export interface GateResult {
  ok: boolean;
  /** Tell the developer: why the hand-over was refused. */
  report: string;
  /** Things worth saying but not blocking (settings in "warn" mode). */
  warnings: string[];
}

const mode = (m: EnforceMode | undefined, fallback: EnforceMode = 'warn') => m ?? fallback;

/** Files this branch changed relative to where it started (committed changes only). */
export async function changedSince(cwd: string, base: string | null): Promise<string[]> {
  const ref = base ?? 'HEAD~1';
  const out = await git(cwd, ['diff', '--name-only', `${ref}...HEAD`]).catch(() => '');
  return out.split('\n').filter(Boolean);
}

/**
 * Everything a task must satisfy before it goes to review: committed work, the project's checks,
 * the acceptance criteria written as commands, the scope and the tests rule.
 */
export async function gateTask(
  cwd: string,
  o: { base: string | null; settings: ProjectSettings; scope: string[]; criteria: string[]; timeoutMs?: number },
): Promise<GateResult> {
  const commands = [...o.settings.verifyCommands, ...criterionCommands(o.criteria)];
  const checks = await verifyWork(cwd, commands, o.timeoutMs, { untrackedCounts: (f) => isWorkFile(f, o.scope, o.settings.worktreeCopy) });
  if (!checks.ok) return { ok: false, report: checks.report, warnings: [] };

  const files = await changedSince(cwd, o.base);
  const problems: string[] = [];
  const warnings: string[] = [];
  const add = (m: EnforceMode | undefined, text: string) => {
    if (mode(m) === 'block') problems.push(text);
    else if (mode(m) === 'warn') warnings.push(text);
  };
  const stray = outOfScope(files, o.scope);
  if (stray.length) {
    add(
      o.settings.scopeMode,
      `These files are outside the task's declared scope (${o.scope.join(', ')}): ${stray.slice(0, 8).join(', ')}${stray.length > 8 ? ', …' : ''}. ` +
        `Revert them, or ask the Project Manager to widen the scope first (a teammate may be working there).`,
    );
  }
  if (missingTests(files)) {
    add(o.settings.testsMode, 'Source code changed but no test file did. Add or update a test that covers the new behaviour.');
  }
  if (problems.length) {
    return { ok: false, report: `${problems.join('\n')}\nFix it, commit, and move the task to review again.`, warnings };
  }
  return { ok: true, report: '', warnings };
}

// ---- bounces and escalation -----------------------------------------------------------

/**
 * Counts a failed hand-over or failed pre-merge review. After `maxAttempts` the task is escalated once:
 * the human and the Project Manager are told, and the developer is told to stop looping.
 * Returns text to append to what the developer or Project Manager sees ('' while under the cap).
 */
export function recordBounce(
  db: CrewDb,
  messaging: Messaging,
  o: { projectId: string; taskKey: string; handle: string; kind: 'gate' | 'review'; reason: string },
): string {
  const settings = db.getProject(o.projectId)!.settings;
  const attempts = db.bumpTaskAttempts(o.projectId, o.taskKey);
  db.audit(o.handle, o.kind === 'gate' ? 'task.verify-failed' : 'task.review-failed', o.taskKey, { task: o.taskKey, attempts, reason: o.reason.slice(0, 300) });
  const cap = settings.maxAttempts;
  if (!cap || attempts < cap || db.getTaskState(o.projectId, o.taskKey).escalated) return '';

  db.markTaskEscalated(o.projectId, o.taskKey);
  db.audit(SYSTEM, 'task.escalated', o.taskKey, { task: o.taskKey, attempts });
  const body =
    `${o.taskKey} (@${o.handle}) has bounced ${attempts} times (${o.kind === 'gate' ? 'checks/gate' : 'pre-merge review'}). Last problem: ${o.reason.slice(0, 400)}\n` +
    `It probably needs a human decision: a clearer task, a smaller scope, or a stronger model for @${o.handle}.`;
  messaging.notifyHuman(o.projectId, body);
  const lead = db.listAgents(o.projectId).find((a) => a.isLead);
  if (lead) messaging.send({ projectId: o.projectId, from: SYSTEM, to: lead.handle, kind: 'system', body: `[crew] Escalation: ${body}` });
  return (
    `\n\nThis task has now failed ${attempts} times, so Crew escalated it to the human and the Project Manager. ` +
    `Don't keep retrying the same approach: use request_review to explain what is blocking you (with options), or ask the Project Manager to re-scope it.`
  );
}
