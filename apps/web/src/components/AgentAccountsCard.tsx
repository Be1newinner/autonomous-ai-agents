'use client';
import { useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import type { ProjectFull } from '@/lib/options';
import { ClaudeSection, JiraSection } from './AgentAccounts';
import { BranchSelect } from './BranchSelect';
import { Button, ErrorText, StatusDot } from './ui';

/**
 * Settings → Agents: every agent's Claude Code installation / account and
 * Jira account in one place. (The same options are in each agent's ⚙ dialog.)
 */
export function AgentAccountsCard({ project, agents }: { project: ProjectFull; agents: AgentView[] }) {
  // Project Manager first, then developers.
  const ordered = [...agents].sort((a, b) => Number(b.isLead) - Number(a.isLead));
  return (
    <section id="settings-agents" className="rounded-lg border border-line bg-panel">
      <header className="border-b border-line px-4 py-2.5">
        <h2 className="text-sm font-semibold">Agents: Claude Code and Jira accounts</h2>
        <p className="text-[11px] text-muted">
          Choose which Claude Code each agent runs (and optionally a separate Claude account), and give each agent its own Jira account and API
          token. Developers need a Jira account to work when the project uses Jira; for the Project Manager it's optional.
        </p>
      </header>
      {!project.jira && (
        <p className="mx-4 mt-3 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Jira isn't connected for this project yet. Connect it in the <a href="#settings-jira" className="underline">Jira</a> section below, then
          add each agent's Jira account here.
        </p>
      )}
      {ordered.length === 0 && <p className="p-4 text-sm text-muted">No agents yet.</p>}
      <div className="divide-y divide-line">
        {ordered.map((a) => (
          <AgentAccountRow key={a.id} project={project} agent={a} />
        ))}
      </div>
    </section>
  );
}

function AgentAccountRow({ project, agent }: { project: ProjectFull; agent: AgentView }) {
  const [bin, setBin] = useState(agent.claudeBin ?? '');
  const [configDir, setConfigDir] = useState(agent.claudeConfigDir ?? '');
  const [jiraEmail, setJiraEmail] = useState(agent.jira?.email ?? '');
  const [jiraToken, setJiraToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [branch, setBranch] = useState(agent.baseBranch ?? '');
  const [branchSaved, setBranchSaved] = useState<string | null>(null);
  const branchChanged = branch !== (agent.baseBranch ?? '');
  const claudeChanged = bin.trim() !== (agent.claudeBin ?? '') || configDir.trim() !== (agent.claudeConfigDir ?? '');
  const running = agent.status !== 'stopped';

  async function saveClaude() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const r = await api<{ restartRequired: boolean }>('PATCH', `/agents/${agent.id}`, {
        claudeBin: bin.trim() || null,
        claudeConfigDir: configDir.trim() || null,
      });
      setSaved(r.restartRequired ? 'Saved. Restart the agent to use it.' : 'Saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveBranch() {
    setError(null);
    setBranchSaved(null);
    try {
      await api('PATCH', `/agents/${agent.id}`, { baseBranch: branch || null });
      setBranchSaved('Saved. Used for the agent\'s next new worktree.');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-3 px-4 py-4">
      <div className="flex items-center gap-2">
        <span className="h-6 w-6 shrink-0 rounded-full text-center text-xs font-bold leading-6 text-white" style={{ background: agent.color }}>
          {agent.handle[0]!.toUpperCase()}
        </span>
        <span className="text-sm font-semibold">{agent.isLead ? 'Project Manager' : `@${agent.handle}`}</span>
        <span className="text-xs text-muted">{agent.isLead ? `@${agent.handle}` : agent.role}</span>
        <span className="ml-2 flex items-center gap-1 text-[11px] text-muted">
          <StatusDot status={agent.status} />
          {agent.status}
        </span>
        <span className="ml-auto text-[11px]">
          {project.jira ? (
            agent.jira ? (
              <span className="text-emerald-300">Jira: {agent.jira.displayName}</span>
            ) : agent.isLead ? (
              <span className="text-muted">Jira: project admin account</span>
            ) : (
              <span className="text-amber-300">Jira account needed</span>
            )
          ) : null}
        </span>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-md border border-line p-3">
        <div className="min-w-[16rem] flex-1">
          <div className="mb-1 text-xs font-semibold">
            Branch <span className="font-normal text-muted">(optional: where the agent's work starts; it can create more branches itself)</span>
          </div>
          <BranchSelect
            projectId={project.id}
            value={branch}
            onChange={(v) => (setBranch(v), setBranchSaved(null))}
            projectDefault={project.baseBranch}
            isLead={agent.isLead}
          />
        </div>
        <Button variant="primary" disabled={!branchChanged} onClick={saveBranch}>
          Save branch
        </Button>
        {branchSaved && <span className="w-full text-[11px] text-emerald-300">{branchSaved}</span>}
        {agent.branch && <span className="w-full text-[11px] text-muted">Currently on ⎇ {agent.branch}</span>}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {project.jira ? (
          <JiraSection
            agent={agent}
            isLead={agent.isLead}
            adminName={project.jira.adminName}
            email={jiraEmail}
            token={jiraToken}
            onChange={(v) => {
              setJiraEmail(v.email);
              setJiraToken(v.token);
            }}
            onError={setError}
          />
        ) : (
          <div className="rounded-md border border-dashed border-line p-3 text-[11px] text-muted">Jira account: connect Jira for the project first.</div>
        )}

        <div className="space-y-2">
          <ClaudeSection
            bin={bin}
            configDir={configDir}
            onChange={(v) => {
              setBin(v.bin);
              setConfigDir(v.configDir);
              setSaved(null);
            }}
          />
          <div className="flex items-center justify-end gap-2">
            {saved && <span className="text-[11px] text-emerald-300">{saved}</span>}
            <Button variant="primary" disabled={busy || !claudeChanged} onClick={saveClaude} title={running ? 'Takes effect after a restart' : undefined}>
              Save Claude Code settings
            </Button>
          </div>
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
