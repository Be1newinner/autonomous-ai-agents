'use client';
import { useEffect, useState } from 'react';
import { api } from './hub';

export type AttentionKind = 'usage-limit' | 'escalated' | 'budget' | 'plan' | 'review' | 'waiting' | 'bouncing';

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  priority: number;
  title: string;
  detail: string;
  handle?: string;
  taskKey?: string;
  reviewId?: string;
  at?: string;
}

/** Everything in a project that waits on the human, refreshed every few seconds and whenever `refreshKey` changes. */
export function useAttention(projectId: string | null, refreshKey: string): AttentionItem[] {
  const [items, setItems] = useState<AttentionItem[]>([]);
  useEffect(() => {
    if (!projectId) return setItems([]);
    let stop = false;
    const tick = () =>
      api<AttentionItem[]>('GET', `/projects/${projectId}/attention`)
        .then((r) => !stop && setItems(r))
        .catch(() => undefined);
    tick();
    const id = setInterval(tick, 8_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [projectId, refreshKey]);
  return items;
}
