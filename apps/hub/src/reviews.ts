// Reviews: decisions an agent needs from the human before it can continue.
// The agent describes the question, the options and its suggestion; Crew adds
// who asked, on which branch and task. The human can have the Project
// Manager's AI check it in detail, then answers through Team comms.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import type { CrewDb } from '@crew/db';
import { channels } from '@crew/shared';
import type { Agent, Review, ReviewOption } from '@crew/shared/types';
import { agentEnv, HttpError, type AgentManager } from './agents.ts';
import type { Bus } from './bus.ts';
import type { HubConfig } from './config.ts';
import { launcherConfigDir, wrappingLauncher } from './claudeInstalls.ts';
import { mainModel } from './models.ts';
import { HUMAN, type Messaging } from './messaging.ts';

const ANALYSIS_TIMEOUT_MS = 6 * 60 * 1000;

export interface ReviewRequest {
  title: string;
  question: string;
  details?: string;
  options: { label: string; description?: string; pros?: string[]; cons?: string[] }[];
  suggestion: string;
  source?: 'tool' | 'plan';
}

export class ReviewService {
  private db: CrewDb;
  private bus: Bus;
  private agents: AgentManager;
  private messaging: Messaging;
  private cfg: HubConfig;
  private running = new Map<string, ChildProcess>();

  constructor(db: CrewDb, bus: Bus, agents: AgentManager, messaging: Messaging, cfg: HubConfig) {
    this.db = db;
    this.bus = bus;
    this.agents = agents;
    this.messaging = messaging;
    this.cfg = cfg;
  }

  private publish(r: Review) {
    this.bus.publish(channels.project(r.projectId), { t: 'review', review: r });
  }

  list(projectId: string) {
    return this.db.listReviews(projectId);
  }

  get(id: string) {
    const r = this.db.getReview(id);
    if (!r) throw new HttpError(404, 'Review not found');
    return r;
  }

  /** An agent asks the human for a decision. */
  create(agent: Agent, req: ReviewRequest): Review {
    const view = this.agents.view(agent);
    const options: ReviewOption[] = req.options.map((o) => ({
      label: o.label.trim(),
      description: (o.description ?? '').trim(),
      pros: o.pros ?? [],
      cons: o.cons ?? [],
    }));
    const review = this.db.addReview({
      projectId: agent.projectId,
      agentId: agent.id,
      handle: agent.handle,
      branch: view.branch,
      taskKey: agent.taskKey,
      title: req.title.trim(),
      question: req.question.trim(),
      details: (req.details ?? '').trim(),
      options,
      suggestion: req.suggestion.trim(),
      source: req.source ?? 'tool',
    });
    this.db.audit(agent.handle, 'review.create', review.id, { seq: review.seq, title: review.title, source: req.source ?? 'tool' });
    this.publish(review);
    return review;
  }

  /**
   * A question the agent asked in its terminal instead of through request_review: it shows up
   * in Reviews too, so the human doesn't miss it. Skips a question that's already open.
   */
  createFromTerminal(agent: Agent, q: { title: string; question: string; options?: { label: string; description?: string }[] }): Review | null {
    const open = this.db.openTerminalReviews(agent.id);
    if (open.some((r) => r.question === q.question.trim())) return null;
    const view = this.agents.view(agent);
    const review = this.db.addReview({
      projectId: agent.projectId,
      agentId: agent.id,
      handle: agent.handle,
      branch: view.branch,
      taskKey: agent.taskKey,
      title: q.title.trim() || 'Question from the agent',
      question: q.question.trim(),
      details: `Asked in @${agent.handle}'s terminal. Answer here, or type the answer in the terminal.`,
      options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description ?? '', pros: [], cons: [] })),
      suggestion: '',
      source: 'terminal',
    });
    this.db.audit(agent.handle, 'review.create', review.id, { seq: review.seq, title: review.title, source: 'terminal' });
    this.publish(review);
    return review;
  }

  /** The agent got its answer (typed in the terminal): close what it had open from there. */
  closeTerminalReviews(agentId: string, note = 'Answered in the terminal.') {
    for (const r of this.db.openTerminalReviews(agentId)) {
      this.publish(this.db.updateReview(r.id, { status: 'answered', answer: note })!);
    }
  }

  /** The human decides: the answer goes to the developer through Team comms. */
  answer(id: string, a: { option?: string | null; message?: string | null }): Review {
    const r = this.get(id);
    const option = a.option?.trim() ? r.options.find((o) => o.label === a.option!.trim()) : undefined;
    if (a.option && !option) throw new HttpError(400, `Review #${r.seq} has no option "${a.option}".`);
    const note = a.message?.trim() ?? '';
    if (!option && !note) throw new HttpError(400, 'Pick an option or write a message.');

    const body = [
      `Re: review #${r.seq} "${r.title}"`,
      option ? `Decision: ${option.label}${option.description ? `: ${option.description}` : ''}` : null,
      note || null,
      'Continue with this.',
    ]
      .filter(Boolean)
      .join('\n\n');
    const project = this.db.getProject(r.projectId)!;
    if (this.db.getAgentByHandle(project.id, r.handle)) {
      this.messaging.send({ projectId: project.id, from: HUMAN, to: r.handle, body, urgent: true });
    }
    const updated = this.db.updateReview(id, { status: 'answered', answer: body })!;
    this.db.audit(HUMAN, 'review.answer', id, { option: option?.label ?? null });
    this.publish(updated);
    return updated;
  }

  dismiss(id: string, note?: string | null): Review {
    const r = this.get(id);
    if (note?.trim() && this.db.getAgentByHandle(r.projectId, r.handle)) {
      this.messaging.send({ projectId: r.projectId, from: HUMAN, to: r.handle, body: `Re: review #${r.seq} "${r.title}": ${note.trim()}` });
    }
    const updated = this.db.updateReview(id, { status: 'dismissed', answer: note?.trim() || null })!;
    this.publish(updated);
    return updated;
  }

  /**
   * Checks the review in detail with the Project Manager's AI: the same Claude
   * Code install, account and model as the Project Manager, run once in
   * read-only plan mode inside the developer's worktree so it can read the code.
   */
  analyze(id: string): Review {
    const r = this.get(id);
    if (this.running.has(id)) return r;
    const project = this.db.getProject(r.projectId)!;
    const lead = this.db.listAgents(project.id).find((a) => a.isLead) ?? null;
    const dev = r.agentId ? this.db.getAgent(r.agentId) : null;
    const cwd = (dev && this.agents.view(dev).worktreePath) || project.repoPath;

    const bin = wrappingLauncher(lead?.claudeBin ?? this.cfg.claudeBin) ?? lead?.claudeBin ?? this.cfg.claudeBin;
    const model = lead ? mainModel(lead, project.settings) : project.settings.defaultModel;
    const env = agentEnv(process.env);
    if (lead?.claudeConfigDir && !(bin.startsWith('/') && launcherConfigDir(bin))) {
      mkdirSync(lead.claudeConfigDir, { recursive: true });
      env.CLAUDE_CONFIG_DIR = lead.claudeConfigDir;
    }

    const args = ['-p', analysisPrompt(project.name, r), '--permission-mode', 'plan', '--output-format', 'text', ...(model ? ['--model', model] : [])];
    let out = '';
    let err = '';
    let child: ChildProcess;
    try {
      child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      throw new HttpError(500, `Couldn't start the Project Manager's Claude Code (${bin}): ${(e as Error).message}`);
    }
    this.running.set(id, child);
    let started = this.db.updateReview(id, { analysis: '', analysisStatus: 'running' })!;
    this.publish(started);

    // Stream partial text to the UI, at most once a second.
    let lastPush = 0;
    const push = () => {
      if (Date.now() - lastPush < 1000) return;
      lastPush = Date.now();
      started = { ...started, analysis: out };
      this.publish(started);
    };
    child.stdout!.on('data', (b: Buffer) => {
      out += b.toString();
      push();
    });
    child.stderr!.on('data', (b: Buffer) => (err += b.toString()).length > 8000 && (err = err.slice(-8000)));
    const timer = setTimeout(() => child.kill('SIGTERM'), ANALYSIS_TIMEOUT_MS);
    const finish = (ok: boolean, text: string) => {
      clearTimeout(timer);
      this.running.delete(id);
      if (!this.db.getReview(id)) return;
      const done = this.db.updateReview(id, { analysis: text, analysisStatus: ok ? 'done' : 'error' })!;
      this.db.audit(HUMAN, 'review.analyze', id, { ok, model });
      this.publish(done);
    };
    child.on('error', (e) => finish(false, `Couldn't run the Project Manager's Claude Code (${bin}): ${e.message}`));
    child.on('exit', (code, signal) => {
      if (code === 0 && out.trim()) finish(true, out.trim());
      else finish(false, `The analysis stopped (${signal ?? `exit ${code}`}).${err.trim() ? `\n\n${err.trim().slice(-1500)}` : ''}${out.trim() ? `\n\nPartial output:\n${out.trim()}` : ''}`);
    });
    return started;
  }

  stopAll() {
    for (const c of this.running.values()) c.kill('SIGTERM');
    this.running.clear();
  }
}

function analysisPrompt(projectName: string, r: Review): string {
  const opts = r.options
    .map((o, i) => {
      const lines = [`${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}`];
      if (o.pros.length) lines.push(`   Pros: ${o.pros.join('; ')}`);
      if (o.cons.length) lines.push(`   Cons: ${o.cons.join('; ')}`);
      return lines.join('\n');
    })
    .join('\n');
  return `You are the Project Manager of the "${projectName}" project, checking a decision request from developer @${r.handle} before the human decides.
You are in that developer's worktree${r.branch ? ` (branch ${r.branch})` : ''}${r.taskKey ? `, working on ${r.taskKey}` : ''}. Read the relevant code to check the facts. Don't change anything.

Review #${r.seq}: ${r.title}

Question:
${r.question}
${r.details ? `\nDetails:\n${r.details}\n` : ''}
Options:
${opts}

The developer suggests:
${r.suggestion}

Reply in Markdown with:
1. **Summary**: the decision in one or two sentences.
2. **Options**: for each option, what it really means in this codebase, its risks and its cost.
3. **Recommendation**: which option you'd pick and why, and whether you agree with the developer's suggestion.
4. **Missed**: anything important the developer didn't mention.
Be concrete (file paths, functions) and concise.`;
}
