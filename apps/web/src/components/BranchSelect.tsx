'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/hub';
import { inputCls } from './ui';

interface Branches {
  branches: string[];
  suggested: string | null;
  /** The branch the Project Manager is on: where developers start by default. */
  leadBranch?: string;
  /** Where the Project Manager starts by default (the project's base branch, or main if that's gone). */
  defaultBranch?: string;
  /** Strict root branch: when set, every agent starts from it and nothing else can be picked. */
  rootBranch?: string | null;
}

const cache = new Map<string, Promise<Branches>>();
/** Branch list per project, shared by every picker on the page (refetched when a dialog opens). */
export function loadBranches(projectId: string, refresh = false) {
  if (refresh || !cache.has(projectId)) cache.set(projectId, api<Branches>('GET', `/projects/${projectId}/branches`));
  return cache.get(projectId)!;
}

/**
 * The branch an agent's work starts from. Optional: '' means developers start
 * from the Project Manager's branch, and the Project Manager from the project default.
 */
export function BranchSelect({
  projectId,
  value,
  onChange,
  projectDefault,
  isLead,
}: {
  projectId: string;
  value: string;
  onChange: (v: string) => void;
  projectDefault: string;
  isLead: boolean;
}) {
  const [data, setData] = useState<Branches | null>(null);
  useEffect(() => {
    loadBranches(projectId, true).then(setData, () => setData({ branches: [], suggested: null }));
  }, [projectId]);

  const fallback = isLead ? (data?.defaultBranch ?? projectDefault) : (data?.leadBranch ?? projectDefault);
  const defaultMissing = data !== null && !data.branches.includes(fallback);
  const valueMissing = data !== null && value !== '' && !data.branches.includes(value);

  if (data?.rootBranch) {
    return (
      <div className="space-y-1">
        <div className={`${inputCls} cursor-not-allowed opacity-70`}>⎇ {data.rootBranch}</div>
        <p className="text-[11px] text-muted">Locked: this project's root branch. Every agent's worktree is created from it. Change it in Settings → Project.</p>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">
          {isLead ? 'Project default' : "Project Manager's branch"} (⎇ {fallback}
          {defaultMissing ? ': no longer exists!' : ''})
        </option>
        {valueMissing && <option value={value}>{value} (no longer exists!)</option>}
        {(data?.branches ?? []).map((b) => (
          <option key={b} value={b}>
            {b}
            {b === data?.suggested ? ' (main branch)' : ''}
          </option>
        ))}
      </select>
      {(valueMissing || (value === '' && defaultMissing)) && (
        <p className="text-[11px] text-red-300">That branch doesn't exist any more, so this agent can't start. Pick another branch.</p>
      )}
    </div>
  );
}
