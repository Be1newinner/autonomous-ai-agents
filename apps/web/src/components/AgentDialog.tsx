'use client';
import { useEffect, useState } from 'react';
import type { AgentView, SkillInfo } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { MODELS, PERMISSION_MODES, ROLES, modelLabel, type ProjectFull } from '@/lib/options';
import { SkillPicker } from './SkillPicker';
import { ClaudeSection, JiraSection } from './AgentAccounts';
import { BranchSelect } from './BranchSelect';
import { Button, ErrorText, Field, Modal, inputCls } from './ui';

/** Create a new agent, or edit an existing one (pass `agent`). */
export function AgentDialog({
  project,
  agents,
  agent,
  onClose,
}: {
  project: ProjectFull;
  agents: AgentView[];
  agent?: AgentView;
  onClose: () => void;
}) {
  const editing = Boolean(agent);
  const hasOtherLead = agents.some((a) => a.isLead && a.id !== agent?.id);
  const knownRole = (r: string) => ROLES.some((x) => x.value === r);

  const [handle, setHandle] = useState(agent?.handle ?? '');
  const [role, setRole] = useState(agent ? (knownRole(agent.role) ? agent.role : 'other') : 'frontend');
  const [customRole, setCustomRole] = useState(agent && !knownRole(agent.role) ? agent.role : '');
  // Becoming the Project Manager is always an explicit choice; new agents are developers by default.
  const [isLead, setIsLead] = useState(agent?.isLead ?? false);
  const currentLead = agents.find((a) => a.isLead && a.id !== agent?.id);
  const [model, setModel] = useState(agent?.model ?? '');
  const [subagentModel, setSubagentModel] = useState(agent?.subagentModel ?? '');
  const [permissionMode, setPermissionMode] = useState<string>(agent?.permissionMode ?? project.settings.defaultPermissionMode);
  const [skills, setSkills] = useState<string[]>(agent?.skills ?? []);
  const [onlySelected, setOnlySelected] = useState(agent?.onlySelectedSkills ?? false);
  const [notes, setNotes] = useState(agent?.personaNotes ?? '');
  const [available, setAvailable] = useState<SkillInfo[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Jira account: sent with a new agent; connected directly when editing.
  const [jiraEmail, setJiraEmail] = useState(agent?.jira?.email ?? '');
  const [jiraToken, setJiraToken] = useState('');
  // Claude Code install and config folder ('' = default).
  const [claudeBin, setClaudeBin] = useState(agent?.claudeBin ?? '');
  const [claudeConfigDir, setClaudeConfigDir] = useState(agent?.claudeConfigDir ?? '');
  // Branch this agent starts from ('' = project default; new agents must pick one).
  const [baseBranch, setBaseBranch] = useState(agent?.baseBranch ?? '');

  useEffect(() => {
    // Skills come from the agent's own Claude config folder when it has one.
    api<SkillInfo[]>('GET', `/projects/${project.id}/skills${agent ? `?agentId=${agent.id}` : ''}`)
      .then(setAvailable, (e: Error) => setError(e.message))
      .finally(() => setLoadingSkills(false));
  }, [project.id]);

  const inherit = (m: string | null) => (m ? `Project default (${modelLabel(m)})` : 'Claude Code default');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const finalRole = role === 'other' ? customRole.trim() : role;
    if (!finalRole) return setError('Enter a role.');
    setBusy(true);
    setError(null);
    const fields = {
      role: finalRole,
      model: model || null,
      subagentModel: subagentModel || null,
      permissionMode,
      skills,
      onlySelectedSkills: onlySelected,
      personaNotes: notes.trim(),
      claudeBin: claudeBin.trim() || null,
      claudeConfigDir: claudeConfigDir.trim() || null,
      baseBranch: baseBranch || null,
    };
    const creatingInJira = !editing && Boolean(project.jira);
    const jiraGiven = Boolean(jiraEmail.trim() && jiraToken.trim());
    if (creatingInJira && !isLead && !jiraGiven) {
      setBusy(false);
      return setError("This project uses Jira: enter the developer's Jira email and API token. A developer can't work without its own Jira account.");
    }
    const needsJira = creatingInJira && jiraGiven;
    try {
      if (agent) {
        const res = await api<{ restartRequired: boolean }>('PATCH', `/agents/${agent.id}`, {
          ...fields,
          ...(isLead && !agent.isLead ? { isLead: true } : {}),
        });
        if (res.restartRequired) return setNotice('Saved. Restart the agent for model, skill, permission and Claude Code changes to take effect.');
      } else {
        await api('POST', `/projects/${project.id}/agents`, {
          handle: handle.trim().toLowerCase(),
          isLead,
          ...fields,
          ...(needsJira ? { jira: { email: jiraEmail.trim(), token: jiraToken.trim() } } : {}),
        });
      }
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={editing ? `@${agent!.handle} settings` : 'New agent'} onClose={onClose} wide>
      <form onSubmit={submit} className="grid gap-5 md:grid-cols-2">
        <div className="space-y-3">
          {!editing && (
            <Field label="Name" hint="Teammates address this agent as @name. Lowercase letters, digits and dashes.">
              <div className="flex items-center">
                <span className="pr-1 text-muted">@</span>
                <input autoFocus required className={inputCls} placeholder="nova" value={handle} onChange={(e) => setHandle(e.target.value)} />
              </div>
            </Field>
          )}
          <Field label="Role">
            <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
              <option value="other">Other…</option>
            </select>
          </Field>
          <Field
            label="Branch"
            hint={
              (editing ? agent!.isLead : isLead)
                ? 'Optional. Developers start from the branch the Project Manager is on, unless you pick another for them.'
                : "Optional. By default the agent's working branch is created from the Project Manager's branch; the agent can create more branches as it works."
            }
          >
            <BranchSelect projectId={project.id} value={baseBranch} onChange={setBaseBranch} projectDefault={project.baseBranch} isLead={editing ? agent!.isLead : isLead} />
          </Field>
          {role === 'other' && (
            <input className={inputCls} placeholder="e.g. game-dev, embedded, i18n" value={customRole} onChange={(e) => setCustomRole(e.target.value)} />
          )}
          {!editing && (
            <label className={`flex items-center gap-2 text-sm ${hasOtherLead ? 'opacity-50' : ''}`}>
              <input type="checkbox" disabled={hasOtherLead} checked={isLead} onChange={(e) => setIsLead(e.target.checked)} />
              Project Manager: manages tasks and delegates to developers {hasOtherLead && '(this project already has one)'}
            </label>
          )}
          {editing && !agent!.isLead && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={isLead} onChange={(e) => setIsLead(e.target.checked)} />
              <span>
                Make @{agent!.handle} the Project Manager
                {currentLead && (
                  <span className="block text-[11px] text-muted">@{currentLead.handle} becomes a regular developer. Restart both for the change to take effect.</span>
                )}
              </span>
            </label>
          )}
          {editing && agent!.isLead && (
            <p className="rounded-md bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
              This is the project's Project Manager. To hand the role to someone else, open their settings and choose "Make … the Project Manager".
            </p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Main agent model">
              <select className={inputCls} value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">{inherit(project.settings.defaultModel)}</option>
                {MODELS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Subagents model" hint="Used for subagents this agent spawns.">
              <select className={inputCls} value={subagentModel} onChange={(e) => setSubagentModel(e.target.value)}>
                <option value="">{inherit(project.settings.defaultSubagentModel)}</option>
                {MODELS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Permissions">
            <select className={inputCls} value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)}>
              {PERMISSION_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Notes for this agent (optional)" hint="Added to its system prompt: focus areas, conventions, things to avoid.">
            <textarea className={`${inputCls} h-20 resize-y`} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>

          {project.jira && (
            <JiraSection
              agent={agent}
              isLead={editing ? agent!.isLead : isLead}
              adminName={project.jira.adminName}
              email={jiraEmail}
              token={jiraToken}
              onChange={(v) => {
                setJiraEmail(v.email);
                setJiraToken(v.token);
              }}
              onError={setError}
            />
          )}

          <ClaudeSection
            bin={claudeBin}
            configDir={claudeConfigDir}
            onChange={(v) => {
              setClaudeBin(v.bin);
              setClaudeConfigDir(v.configDir);
            }}
          />
        </div>

        <div className="space-y-2">
          <Field label="Skills" hint="Claude skills found in this project, your ~/.claude and installed plugins. Selected skills are pre-approved and listed in the agent's instructions.">
            <SkillPicker skills={available} value={skills} onChange={setSkills} loading={loadingSkills} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} />
            Only these skills (turn all other skills off for this agent)
          </label>
        </div>

        <div className="space-y-2 md:col-span-2">
          <ErrorText>{error}</ErrorText>
          {notice && <p className="rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{notice}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {notice ? 'Close' : 'Cancel'}
            </Button>
            {!notice && (
              <Button type="submit" variant="primary" disabled={busy || (!editing && !handle.trim())}>
                {editing ? 'Save' : 'Create agent'}
              </Button>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
