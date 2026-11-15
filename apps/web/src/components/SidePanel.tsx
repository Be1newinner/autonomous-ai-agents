'use client';
import { useState } from 'react';
import type { AgentView, Message, Review } from '@crew/shared/types';
import { Comms } from './Comms';
import { Reviews } from './Reviews';

type Tab = 'comms' | 'reviews';

/** Right-hand panel: Team comms and Reviews, switchable at the top. */
export function SidePanel({
  projectId,
  agents,
  messages,
  reviews,
  pmModel,
}: {
  projectId: string;
  agents: AgentView[];
  messages: Message[];
  reviews: Review[];
  pmModel: string | null;
}) {
  const [tab, setTab] = useState<Tab>('comms');
  const openReviews = reviews.filter((r) => r.status === 'open').length;
  const unreadForYou = messages.filter((m) => m.to === 'human' && !m.readAt).length;

  const tabBtn = (t: Tab, label: string, badge: number, badgeCls: string) => (
    <button
      onClick={() => setTab(t)}
      className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold uppercase tracking-wide ${
        tab === t ? 'border-violet-500 text-fg' : 'border-transparent text-muted hover:text-fg'
      }`}
    >
      {label}
      {badge > 0 && <span className={`rounded-full px-1.5 text-[10px] font-semibold normal-case ${badgeCls}`}>{badge}</span>}
    </button>
  );

  return (
    <aside className="flex h-full min-h-0 flex-col border-l border-line bg-panel">
      <div className="flex border-b border-line">
        {tabBtn('comms', 'Team comms', unreadForYou, 'bg-violet-600 text-white')}
        {tabBtn('reviews', 'Reviews', openReviews, 'bg-amber-500 text-black')}
      </div>
      {tab === 'comms' ? (
        <Comms projectId={projectId} agents={agents} messages={messages} />
      ) : (
        <Reviews reviews={reviews} agents={agents} pmModel={pmModel} onOpenComms={() => setTab('comms')} />
      )}
    </aside>
  );
}
