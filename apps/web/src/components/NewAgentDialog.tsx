'use client';
import { useState } from 'react';
import { api } from '@/lib/hub';
import { Button, ErrorText, Field, Modal, inputCls } from './ui';

const ROLES = ['frontend', 'backend', 'fullstack', 'qa', 'reviewer', 'docs', 'devops', 'planner'];
const MODELS = [
  { value: '', label: 'Default (your Claude Code setting)' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
  { value: 'fable', label: 'Fable' },
];
const MODES = [
  { value: 'manual', label: 'Ask before edits and commands (safest)' },
  { value: 'acceptEdits', label: 'Auto-accept file edits' },
  { value: 'auto', label: 'Auto' },
  { value: 'plan', label: 'Plan only (read-only)' },
];

export function NewAgentDialog({ projectId, hasLead, onClose }: { projectId: string; hasLead: boolean; onClose: () => void }) {
  const [handle, setHandle] = useState('');
  const [role, setRole] = useState('frontend');
  const [isLead, setIsLead] = useState(!hasLead);
  const [model, setModel] = useState('');
  const [permissionMode, setPermissionMode] = useState('manual');
  const [personaNotes, setPersonaNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/projects/${projectId}/agents`, {
        handle: handle.trim().toLowerCase(),
        role: isLead && role === 'frontend' ? 'planner' : role,
        isLead,
        model: model || null,
        permissionMode,
        personaNotes: personaNotes.trim(),
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="New agent" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Name" hint="Teammates address this agent as @name. Lowercase letters, digits and dashes.">
          <div className="flex items-center">
            <span className="pr-1 text-muted">@</span>
            <input autoFocus required className={inputCls} placeholder="nova" value={handle} onChange={(e) => setHandle(e.target.value)} />
          </div>
        </Field>
        <Field label="Role">
          <input className={inputCls} list="crew-roles" value={role} onChange={(e) => setRole(e.target.value)} />
          <datalist id="crew-roles">
            {ROLES.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </Field>
        <label className={`flex items-center gap-2 text-sm ${hasLead ? 'opacity-50' : ''}`}>
          <input type="checkbox" disabled={hasLead} checked={isLead} onChange={(e) => setIsLead(e.target.checked)} />
          Lead: plans and hands out work {hasLead && '(this project already has one)'}
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Model">
            <select className={inputCls} value={model} onChange={(e) => setModel(e.target.value)}>
              {MODELS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Permissions">
            <select className={inputCls} value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)}>
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Notes for this agent (optional)" hint="Added to its system prompt: focus areas, conventions, things to avoid.">
          <textarea className={`${inputCls} h-20 resize-y`} value={personaNotes} onChange={(e) => setPersonaNotes(e.target.value)} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !handle.trim()}>
            Create agent
          </Button>
        </div>
      </form>
    </Modal>
  );
}
