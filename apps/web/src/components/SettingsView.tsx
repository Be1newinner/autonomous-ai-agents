'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { MODELS, PERMISSION_MODES, PM_ANSWER_WAIT_MIN, type ProjectFull } from '@/lib/options';
import { Button, ErrorText, Field, inputCls } from './ui';
import { AgentAccountsCard } from './AgentAccountsCard';
import type { AgentView } from '@crew/shared/types';

const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Project settings. Everything except Jira credentials is saved to the repo's crew.json too. */
const SECTIONS = [
  { id: 'settings-agents', label: 'Agents' },
  { id: 'settings-project', label: 'Project' },
  { id: 'settings-jira', label: 'Jira' },
  { id: 'settings-config', label: 'crew.json' },
  { id: 'settings-reset', label: 'Reset' },
];

export function SettingsView({ project, agents, onChanged }: { project: ProjectFull; agents: AgentView[]; onChanged: () => void }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mx-auto max-w-4xl space-y-4">
        <nav className="flex gap-1">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="rounded-full bg-white/5 px-3 py-1 text-xs text-muted hover:text-fg">
              {s.label}
            </a>
          ))}
        </nav>
        <AgentAccountsCard project={project} agents={agents} />
        <GeneralCard project={project} onChanged={onChanged} />
        <JiraCard project={project} onChanged={onChanged} />
        <ConfigFileCard project={project} onChanged={onChanged} />
        <ResetCard project={project} onChanged={onChanged} />
      </div>
    </div>
  );
}

function Card({ id, title, subtitle, children }: { id?: string; title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 rounded-lg border border-line bg-panel">
      <header className="border-b border-line px-4 py-2.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {subtitle && <p className="text-[11px] text-muted">{subtitle}</p>}
      </header>
      <div className="space-y-3 p-4">{children}</div>
    </section>
  );
}

function ConfigFileCard({ project, onChanged }: { project: ProjectFull; onChanged: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const c = project.config;
  return (
    <Card id="settings-config" title="crew.json" subtitle="This project's Crew configuration, kept in the repository so you can commit and share it.">
      <div className="flex items-center gap-2 text-xs">
        <code className="truncate rounded bg-bg px-2 py-1">{c.path}</code>
        <span className={`whitespace-nowrap ${c.error ? 'text-red-300' : 'text-emerald-300'}`}>{c.error ? 'invalid' : c.exists ? 'in sync' : 'not created yet'}</span>
        <div className="ml-auto flex gap-1">
          {bridge() && c.exists && (
            <Button variant="ghost" onClick={() => bridge()!.openInEditor(c.path)}>
              Open
            </Button>
          )}
          <Button
            onClick={() =>
              api('POST', `/projects/${project.id}/config/reload`).then(
                () => {
                  setMsg('Reloaded.');
                  onChanged();
                },
                (e: Error) => setMsg(e.message),
              )
            }
          >
            Reload from file
          </Button>
        </div>
      </div>
      <ErrorText>{c.error}</ErrorText>
      <p className="text-[11px] text-muted">
        Changes you make here and in agent settings are written to crew.json. Edits to the file (by hand, git pull, branch switch) are picked up
        automatically. API tokens and Jira emails are never written to it.
      </p>
      {msg && <p className="text-xs text-muted">{msg}</p>}
    </Card>
  );
}

function GeneralCard({ project, onChanged }: { project: ProjectFull; onChanged: () => void }) {
  const s = project.settings;
  const [name, setName] = useState(project.name);
  const [baseBranch, setBaseBranch] = useState(project.baseBranch);
  const [rootBranch, setRootBranch] = useState(s.rootBranch ?? '');
  const [defaultModel, setDefaultModel] = useState(s.defaultModel ?? '');
  const [defaultSubagentModel, setDefaultSubagentModel] = useState(s.defaultSubagentModel ?? '');
  const [defaultPermissionMode, setDefaultPermissionMode] = useState<string>(s.defaultPermissionMode);
  const [applyToAgents, setApplyToAgents] = useState(false);
  const [restartNote, setRestartNote] = useState(false);
  const agentsOnOtherModes = project.agents.filter((a) => a.permissionMode !== defaultPermissionMode).length;
  const [autoStartLead, setAutoStartLead] = useState(s.autoStartLead);
  const [autoPickTasks, setAutoPickTasks] = useState(s.autoPickTasks);
  const [copy, setCopy] = useState(s.worktreeCopy.join('\n'));
  const [setup, setSetup] = useState(s.worktreeSetup.join('\n'));
  const [verify, setVerify] = useState((s.verifyCommands ?? []).join('\n'));
  const [requireAcceptance, setRequireAcceptance] = useState(s.requireAcceptance ?? true);
  const [reviewBeforeMerge, setReviewBeforeMerge] = useState(s.reviewBeforeMerge ?? true);
  const [questionsViaPm, setQuestionsViaPm] = useState(s.questionsViaPm ?? true);
  const [rhythm, setRhythm] = useState(s.rhythm ?? false);
  const [scopeMode, setScopeMode] = useState<string>(s.scopeMode ?? 'warn');
  const [testsMode, setTestsMode] = useState<string>(s.testsMode ?? 'warn');
  const [requireReport, setRequireReport] = useState(s.requireReport ?? true);
  const [postMergeChecks, setPostMergeChecks] = useState(s.postMergeChecks ?? true);
  const [maxAttempts, setMaxAttempts] = useState(String(s.maxAttempts ?? 3));
  const [taskTokenBudget, setTaskTokenBudget] = useState(String(s.taskTokenBudget ?? 0));
  const [agentTokenBudget, setAgentTokenBudget] = useState(String(s.agentTokenBudget ?? 0));
  const [approvePlans, setApprovePlans] = useState(s.approvePlans ?? false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [branches, setBranches] = useState<{ branches: string[]; suggested: string | null } | null>(null);

  useEffect(() => {
    api<{ branches: string[]; suggested: string | null }>('GET', `/projects/${project.id}/branches`).then(setBranches, () => setBranches(null));
  }, [project.id]);
  const baseMissing = branches !== null && !branches.branches.includes(baseBranch);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    setRestartNote(false);
    try {
      const res = await api<{ restartRequired?: boolean }>('PATCH', `/projects/${project.id}`, {
        applyPermissionModeToAgents: applyToAgents,
        name: name.trim(),
        baseBranch: baseBranch.trim(),
        settings: {
          defaultModel: defaultModel || null,
          defaultSubagentModel: defaultSubagentModel || null,
          defaultPermissionMode,
          autoStartLead,
          autoPickTasks,
          rootBranch: rootBranch.trim() || null,
          worktreeCopy: lines(copy),
          worktreeSetup: lines(setup),
          verifyCommands: lines(verify),
          requireAcceptance,
          reviewBeforeMerge,
          questionsViaPm,
          rhythm,
          scopeMode,
          testsMode,
          requireReport,
          postMergeChecks,
          maxAttempts: Math.max(0, Math.floor(Number(maxAttempts) || 0)),
          taskTokenBudget: Math.max(0, Math.floor(Number(taskTokenBudget) || 0)),
          agentTokenBudget: Math.max(0, Math.floor(Number(agentTokenBudget) || 0)),
          approvePlans,
        },
      });
      setSaved(true);
      setRestartNote(Boolean(res.restartRequired));
      setApplyToAgents(false);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card id="settings-project" title="Project" subtitle="Defaults for agents that don't set their own, and how new worktrees are prepared.">
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Base branch" hint="Every agent's branch starts from here. Usually your main branch.">
            {branches ? (
              <select className={inputCls} value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)}>
                {baseMissing && <option value={baseBranch}>{baseBranch} (no longer exists!)</option>}
                {branches.branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                    {b === branches.suggested ? ' (suggested)' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input className={inputCls} value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
            )}
            {baseMissing && <span className="mt-1 block text-[11px] text-red-300">This branch doesn't exist any more, so agents can't start. Pick another and Save.</span>}
          </Field>
          <Field
            label="Root branch"
            hint="Strict: every agent's worktree, the Project Manager's included, is created from this branch only. Agents can't pick another. Leave empty for the flexible behaviour. Applies to worktrees created from now on."
          >
            <select className={inputCls} value={rootBranch} onChange={(e) => setRootBranch(e.target.value)}>
              <option value="">None (flexible)</option>
              {rootBranch && branches && !branches.branches.includes(rootBranch) && <option value={rootBranch}>{rootBranch} (no longer exists!)</option>}
              {(branches?.branches ?? []).map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Default main agent model">
            <select className={inputCls} value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)}>
              <option value="">Claude Code default</option>
              {MODELS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Default subagents model">
            <select className={inputCls} value={defaultSubagentModel} onChange={(e) => setDefaultSubagentModel(e.target.value)}>
              <option value="">Claude Code default</option>
              {MODELS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Default permissions for new agents">
            <select className={inputCls} value={defaultPermissionMode} onChange={(e) => setDefaultPermissionMode(e.target.value)}>
              {PERMISSION_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {agentsOnOtherModes > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={applyToAgents} onChange={(e) => setApplyToAgents(e.target.checked)} />
            Also switch the {agentsOnOtherModes} existing agent{agentsOnOtherModes === 1 ? '' : 's'} on another permission mode to this one
          </label>
        )}
        {restartNote && <p className="text-xs text-amber-300">Saved. Restart the running agents for the new permissions to take effect.</p>}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={autoStartLead} onChange={(e) => setAutoStartLead(e.target.checked)} />
          Start the Project Manager (main CLI) as soon as this project is opened
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={autoPickTasks} onChange={(e) => setAutoPickTasks(e.target.checked)} />
          With Jira: developers pick their next assigned issue on their own (when started, and after finishing one)
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Files to copy into new worktrees" hint="One path per line, relative to the repo. For untracked files like .env.local.">
            <textarea className={`${inputCls} h-20 font-mono text-xs`} value={copy} onChange={(e) => setCopy(e.target.value)} placeholder=".env.local" />
          </Field>
          <Field label="Setup commands for new worktrees" hint="Run in order before Claude starts, e.g. installing dependencies.">
            <textarea className={`${inputCls} h-20 font-mono text-xs`} value={setup} onChange={(e) => setSetup(e.target.value)} placeholder="pnpm install" />
          </Field>
        </div>
        <Field
          label="Checks before a task can go to review"
          hint="One shell command per line (e.g. pnpm typecheck, pnpm test). They run in the developer's worktree; a failure sends the output back to the developer. The work must also be committed."
        >
          <textarea className={`${inputCls} h-16 font-mono text-xs`} value={verify} onChange={(e) => setVerify(e.target.value)} placeholder="pnpm typecheck&#10;pnpm test" />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={requireAcceptance} onChange={(e) => setRequireAcceptance(e.target.checked)} />
          Every task needs acceptance criteria before it can be assigned
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={reviewBeforeMerge} onChange={(e) => setReviewBeforeMerge(e.target.checked)} />
          A cheap model checks the diff against the acceptance criteria before the Project Manager merges
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={questionsViaPm} onChange={(e) => setQuestionsViaPm(e.target.checked)} />
          <span>
            Developers ask the Project Manager, not you
            <span className="block text-xs text-muted">
              Only the Project Manager brings questions to you. A developer left waiting {PM_ANSWER_WAIT_MIN} minutes for an answer gets another task from the Project Manager.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={rhythm} onChange={(e) => setRhythm(e.target.checked)} />
          <span>
            Developers work in rhythm (rounds)
            <span className="block text-xs text-muted">
              Every developer gets one task per round. Whoever finishes first waits for the others; the Project Manager keeps reviewing and merging. When
              every developer's task is merged, the Project Manager restarts in a fresh session to save tokens and assigns the next round. With Jira, Crew
              detects the end of a round on its own; without Jira, the Project Manager ends it with <code>end_round</code>.
            </span>
          </span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={requireReport} onChange={(e) => setRequireReport(e.target.checked)} />
          Developers attach a completion report (evidence per acceptance criterion) when moving a task to review
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={postMergeChecks} onChange={(e) => setPostMergeChecks(e.target.checked)} />
          Re-run the checks after each merge, and undo the merge if they fail
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={approvePlans} onChange={(e) => setApprovePlans(e.target.checked)} />
          The Project Manager must get your approval of its task split before assigning work
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Files outside the task's scope" hint="What happens when a developer's diff leaves the declared scope.">
            <select className={inputCls} value={scopeMode} onChange={(e) => setScopeMode(e.target.value)}>
              <option value="off">Ignore</option>
              <option value="warn">Warn</option>
              <option value="block">Block hand-over</option>
            </select>
          </Field>
          <Field label="Code changed without a test" hint="What happens when source files change but no test does.">
            <select className={inputCls} value={testsMode} onChange={(e) => setTestsMode(e.target.value)}>
              <option value="off">Ignore</option>
              <option value="warn">Warn</option>
              <option value="block">Block hand-over</option>
            </select>
          </Field>
          <Field label="Escalate after N failed attempts" hint="Failed hand-overs or reviews on one task before the human is told. 0 = never.">
            <input className={inputCls} type="number" min={0} value={maxAttempts} onChange={(e) => setMaxAttempts(e.target.value)} />
          </Field>
          <span />
          <Field label="Token budget per task" hint="Fresh tokens (input, output, cache writes) one task may use across all agents before its agent is paused. 0 = no budget.">
            <input className={inputCls} type="number" min={0} step={100000} value={taskTokenBudget} onChange={(e) => setTaskTokenBudget(e.target.value)} />
          </Field>
          <Field label="Token budget per session" hint="Fresh tokens one agent session may use before it is paused. 0 = no budget.">
            <input className={inputCls} type="number" min={0} step={100000} value={agentTokenBudget} onChange={(e) => setAgentTokenBudget(e.target.value)} />
          </Field>
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="flex items-center justify-end gap-2">
          {saved && <span className="text-xs text-emerald-300">Saved to crew.json</span>}
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

function JiraCard({ project, onChanged }: { project: ProjectFull; onChanged: () => void }) {
  const j = project.jira;
  const hint = project.config.jiraHint;
  const [site, setSite] = useState(j?.site ?? hint?.site ?? '');
  const [projectKey, setProjectKey] = useState(j?.projectKey ?? hint?.projectKey ?? '');
  const [email, setEmail] = useState(j?.adminEmail ?? '');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api<{ connectedAs: string; jiraProjectName: string }>('PUT', `/projects/${project.id}/jira`, {
        site: site.trim(),
        projectKey: projectKey.trim(),
        email: email.trim(),
        token: token.trim() || null,
      });
      setResult(`Connected to "${r.jiraProjectName}" as ${r.connectedAs}.`);
      setToken('');
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    await api('DELETE', `/projects/${project.id}/jira`).then(onChanged, (e: Error) => setError(e.message));
  }

  return (
    <Card
      id="settings-jira"
      title="Jira"
      subtitle="The Lead uses this admin account to read the backlog and assign issues. Each worker connects its own Jira account in its agent settings."
    >
      {j && (
        <p className="rounded-md bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          Connected: project <b>{j.projectKey}</b> on {j.site.replace(/^https?:\/\//, '')} as <b>{j.adminName}</b>.
        </p>
      )}
      {!j && hint && <p className="text-xs text-muted">Site and project key were filled in from crew.json. Add the admin account to connect.</p>}
      <form onSubmit={connect} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jira site">
            <input className={inputCls} placeholder="acme.atlassian.net" value={site} onChange={(e) => setSite(e.target.value)} />
          </Field>
          <Field label="Project key">
            <input className={inputCls} placeholder="SHOP" value={projectKey} onChange={(e) => setProjectKey(e.target.value)} />
          </Field>
          <Field label="Admin account email">
            <input className={inputCls} placeholder="lead-bot@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Admin API token" hint={j ? 'Leave empty to keep the saved token.' : 'Stored in your OS keychain, never in crew.json.'}>
            <input className={inputCls} type="password" value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
        </div>
        <ErrorText>{error}</ErrorText>
        {result && <p className="text-xs text-emerald-300">{result}</p>}
        <div className="flex justify-end gap-2">
          {j && (
            <Button type="button" variant="danger" onClick={disconnect}>
              Disconnect
            </Button>
          )}
          <Button type="submit" variant="primary" disabled={busy || !site || !projectKey || !email || (!j && !token)}>
            {busy ? 'Checking…' : j ? 'Update' : 'Connect'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Resets Crew's configuration for this project. Never touches code: worktrees and branches stay. */
function ResetCard({ project, onChanged }: { project: ProjectFull; onChanged: () => void }) {
  const [what, setWhat] = useState({ settings: true, agents: false, jira: false, history: false, layout: true });
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const any = what.settings || what.agents || what.jira || what.history || what.layout;

  const box = (k: keyof typeof what, label: string, hint: string) => (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={what[k]} onChange={(e) => setWhat((w) => ({ ...w, [k]: e.target.checked }))} />
      <span>
        {label}
        <span className="block text-[11px] text-muted">{hint}</span>
      </span>
    </label>
  );

  async function reset() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const { layout, ...server } = what;
      if (server.settings || server.agents || server.jira || server.history) await api('POST', `/projects/${project.id}/reset`, server);
      if (layout) {
        try {
          localStorage.removeItem(`crew.layout.${project.id}`);
          localStorage.removeItem('crew.pmHeightPct');
        } catch {}
      }
      setConfirm('');
      setDone(layout ? 'Reset done. Reloading the window layout…' : 'Reset done.');
      onChanged();
      if (layout) setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card id="settings-reset" title="Reset settings" subtitle="Start this project's Crew configuration over. Your code is never touched: agent worktrees and git branches stay on disk.">
      <div className="space-y-2">
        {box('settings', 'Project settings', 'Default models, permissions, auto-start, auto-pick, worktree files and setup commands. Base branch is detected again.')}
        {box('agents', 'Agents', 'Stops and removes every agent (their Claude Code, Jira and branch choices too), then creates a fresh Project Manager.')}
        {box('jira', 'Jira connection', "Disconnects Jira for the project and every agent's Jira account. Tokens are deleted from the keychain.")}
        {box('history', 'History', 'Team comms messages, reviews and the cached Jira board.')}
        {box('layout', 'Window layout', 'Pane order, sizes and hidden panes in this window.')}
      </div>
      <p className="text-[11px] text-muted">crew.json in the repo is rewritten to match.</p>
      <Field label={`Type the project name (${project.name}) to confirm`}>
        <input className={inputCls} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={project.name} />
      </Field>
      <ErrorText>{error}</ErrorText>
      {done && <p className="text-xs text-emerald-300">{done}</p>}
      <div className="flex justify-end">
        <Button variant="danger" disabled={busy || !any || confirm.trim() !== project.name} onClick={reset}>
          {busy ? 'Resetting…' : 'Reset selected'}
        </Button>
      </div>
    </Card>
  );
}
