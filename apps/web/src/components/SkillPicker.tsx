'use client';
import { useMemo, useState } from 'react';
import type { SkillInfo, SkillSource } from '@crew/shared/types';
import { inputCls } from './ui';

export const SOURCE_LABEL: Record<SkillSource, string> = {
  project: 'Project',
  user: 'Yours',
  synced: 'claude.ai',
  plugin: 'Plugin',
};

export const SOURCE_CLS: Record<SkillSource, string> = {
  project: 'bg-emerald-500/15 text-emerald-300',
  user: 'bg-sky-500/15 text-sky-300',
  synced: 'bg-violet-500/15 text-violet-300',
  plugin: 'bg-amber-500/15 text-amber-300',
};

/** Searchable checklist of the skills available in the project. */
export function SkillPicker({
  skills,
  value,
  onChange,
  loading,
}: {
  skills: SkillInfo[];
  value: string[];
  onChange: (v: string[]) => void;
  loading?: boolean;
}) {
  const [q, setQ] = useState('');
  const selected = new Set(value);
  const missing = value.filter((n) => !skills.some((s) => s.name === n));

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle ? skills.filter((s) => s.name.toLowerCase().includes(needle) || s.description.toLowerCase().includes(needle)) : skills;
    // Selected first, then project skills, then the rest alphabetically.
    const rank = (s: SkillInfo) => (selected.has(s.name) ? 0 : s.source === 'project' ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [skills, q, value]);

  const toggle = (name: string) => onChange(selected.has(name) ? value.filter((v) => v !== name) : [...value, name]);

  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((n) => (
            <button
              type="button"
              key={n}
              onClick={() => toggle(n)}
              className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${missing.includes(n) ? 'bg-red-500/15 text-red-300' : 'bg-violet-500/20 text-violet-200'}`}
              title={missing.includes(n) ? 'Not found on this machine. Click to remove.' : 'Click to remove'}
            >
              {n} ✕
            </button>
          ))}
        </div>
      )}
      <input className={inputCls} placeholder={`Search ${skills.length} skills…`} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-56 overflow-y-auto rounded-md border border-line">
        {loading && <p className="p-2 text-xs text-muted">Looking for skills…</p>}
        {!loading && shown.length === 0 && <p className="p-2 text-xs text-muted">No skills match.</p>}
        {shown.slice(0, 200).map((s) => (
          <label key={s.name} className="flex cursor-pointer items-start gap-2 border-b border-line/60 px-2 py-1.5 last:border-0 hover:bg-white/5">
            <input type="checkbox" className="mt-0.5" checked={selected.has(s.name)} onChange={() => toggle(s.name)} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate font-mono text-xs">{s.name}</span>
                <span className={`rounded px-1 text-[10px] ${SOURCE_CLS[s.source]}`}>{SOURCE_LABEL[s.source]}</span>
              </span>
              {s.description && <span className="line-clamp-2 block text-[11px] text-muted">{s.description}</span>}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
