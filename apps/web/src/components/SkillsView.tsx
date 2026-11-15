'use client';
import { useEffect, useMemo, useState } from 'react';
import type { AgentView, SkillInfo, SkillSource } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { bridge } from '@/lib/bridge';
import { SOURCE_CLS, SOURCE_LABEL } from './SkillPicker';
import { Button, ErrorText, inputCls } from './ui';

type Skill = SkillInfo & { agents: string[] };

/** Every Claude skill available in the project, with which agents use each. */
export function SkillsView({ projectId, agents }: { projectId: string; agents: AgentView[] }) {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [source, setSource] = useState<SkillSource | 'all' | 'used'>('all');

  const load = (refresh = false) => {
    setError(null);
    api<Skill[]>('GET', `/projects/${projectId}/skills${refresh ? '?refresh=1' : ''}`).then(setSkills, (e: Error) => setError(e.message));
  };
  useEffect(() => load(), [projectId, agents.map((a) => a.skills.join()).join('|')]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: skills?.length ?? 0, used: 0 };
    for (const s of skills ?? []) {
      c[s.source] = (c[s.source] ?? 0) + 1;
      if (s.agents.length) c.used!++;
    }
    return c;
  }, [skills]);

  const shown = (skills ?? []).filter((s) => {
    if (source === 'used' ? !s.agents.length : source !== 'all' && s.source !== source) return false;
    const n = q.trim().toLowerCase();
    return !n || s.name.toLowerCase().includes(n) || s.description.toLowerCase().includes(n);
  });
  const color = (h: string) => agents.find((a) => a.handle === h)?.color ?? '#8b93a7';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex items-center gap-2">
          <input className={`${inputCls} max-w-sm`} placeholder="Search skills…" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button variant="ghost" onClick={() => load(true)} title="Scan the folders again">
            ↻ Rescan
          </Button>
          <span className="ml-auto text-[11px] text-muted">Assign skills to an agent from its ⚙ settings.</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {(['all', 'used', 'project', 'user', 'synced', 'plugin'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setSource(k)}
              className={`rounded-full px-2.5 py-0.5 text-xs ${source === k ? 'bg-violet-600 text-white' : 'bg-white/5 text-muted hover:text-fg'}`}
            >
              {k === 'all' ? 'All' : k === 'used' ? 'Used by agents' : SOURCE_LABEL[k]} <span className="opacity-70">{counts[k] ?? 0}</span>
            </button>
          ))}
        </div>
        <p className="text-[11px] text-muted">
          Agents won't change skill files on their own: editing anything in <code>.claude/skills</code>, <code>~/.claude/skills</code> or plugins
          needs your approval.
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <ErrorText>{error}</ErrorText>
        {!skills && !error && <p className="text-sm text-muted">Looking for skills…</p>}
        {skills && shown.length === 0 && <p className="text-sm text-muted">No skills match.</p>}
        <div className="grid gap-2 lg:grid-cols-2 2xl:grid-cols-3">
          {shown.map((s) => (
            <div key={s.name} className="rounded-lg border border-line bg-panel p-3">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-mono text-sm">{s.name}</span>
                <span className={`rounded px-1 text-[10px] ${SOURCE_CLS[s.source]}`}>{SOURCE_LABEL[s.source]}</span>
                {bridge() && (
                  <button className="ml-auto text-[11px] text-muted hover:text-fg" onClick={() => bridge()!.openInEditor(s.path)} title={s.path}>
                    View
                  </button>
                )}
              </div>
              <p className="mt-1 line-clamp-3 text-xs text-muted">{s.description || 'No description.'}</p>
              {s.agents.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {s.agents.map((h) => (
                    <span key={h} className="rounded bg-white/5 px-1.5 text-[11px]" style={{ color: color(h) }}>
                      @{h}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
