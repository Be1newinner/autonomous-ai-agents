'use client';
import { useCallback, useEffect, useState } from 'react';
import type { AgentView, Message, Project } from '@crew/shared/types';
import { api, socket } from './hub';
import { notify } from './bridge';

export interface ProjectState {
  project: Project | null;
  agents: AgentView[];
  messages: Message[];
  error: string | null;
  reload: () => void;
}

/** Live view of one project: agents and messages, kept current over the WebSocket. */
export function useProject(projectId: string | null): ProjectState {
  const [project, setProject] = useState<Project | null>(null);
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setError(null);
    Promise.all([
      api<Project & { agents: AgentView[] }>('GET', `/projects/${projectId}`),
      api<Message[]>('GET', `/projects/${projectId}/messages`),
    ])
      .then(([p, msgs]) => {
        if (cancelled) return;
        setProject(p);
        setAgents(p.agents);
        setMessages(msgs);
      })
      .catch((e: Error) => !cancelled && setError(e.message));

    const off = socket.onFrame((f) => {
      if (f.t === 'agent' && f.agent.projectId === projectId) {
        setAgents((prev) => {
          const i = prev.findIndex((a) => a.id === f.agent.id);
          if (i === -1) return [...prev, f.agent];
          const next = prev.slice();
          next[i] = f.agent;
          return next;
        });
      } else if (f.t === 'agent-removed') {
        setAgents((prev) => prev.filter((a) => a.id !== f.agentId));
      } else if (f.t === 'message' && f.message.projectId === projectId) {
        setMessages((prev) => (prev.some((m) => m.id === f.message.id) ? prev : [...prev, f.message]));
        if (f.message.to === 'human') notify(`@${f.message.from}`, f.message.body.slice(0, 200));
      }
    });
    const unsub = socket.subscribe(`project:${projectId}`);
    return () => {
      cancelled = true;
      off();
      unsub();
    };
  }, [projectId, nonce]);

  return { project, agents, messages, error, reload };
}
