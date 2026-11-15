'use client';
import { useEffect, useState } from 'react';
import type { AgentView } from '@crew/shared/types';
import { api } from '@/lib/hub';
import { ErrorText, Modal } from './ui';

function lineCls(l: string) {
  if (l.startsWith('+++') || l.startsWith('---')) return 'text-muted';
  if (l.startsWith('+')) return 'text-emerald-300 bg-emerald-500/5';
  if (l.startsWith('-')) return 'text-red-300 bg-red-500/5';
  if (l.startsWith('@@')) return 'text-cyan-300';
  if (l.startsWith('diff ')) return 'text-violet-300 font-semibold pt-3';
  return 'text-fg/80';
}

export function DiffDialog({ agent, onClose }: { agent: AgentView; onClose: () => void }) {
  const [diff, setDiff] = useState<{ stat: string; patch: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ stat: string; patch: string }>('GET', `/agents/${agent.id}/diff`).then(setDiff, (e: Error) => setError(e.message));
  }, [agent.id]);

  return (
    <Modal title={`Changes by @${agent.handle} on ${agent.branch ?? 'its branch'}`} onClose={onClose} wide>
      <ErrorText>{error}</ErrorText>
      {!diff && !error && <p className="text-sm text-muted">Loading…</p>}
      {diff && !diff.stat && !diff.patch && <p className="text-sm text-muted">No changes yet.</p>}
      {diff && (diff.stat || diff.patch) && (
        <div className="space-y-3 font-mono text-xs">
          <pre className="whitespace-pre-wrap rounded-md bg-bg p-3 text-muted">{diff.stat}</pre>
          <pre className="overflow-x-auto rounded-md bg-bg p-3">
            {diff.patch.split('\n').map((l, i) => (
              <div key={i} className={lineCls(l)}>
                {l || ' '}
              </div>
            ))}
          </pre>
        </div>
      )}
    </Modal>
  );
}
