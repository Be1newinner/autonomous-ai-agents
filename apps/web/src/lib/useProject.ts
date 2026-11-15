'use client';
import { useCallback, useEffect, useState } from 'react';
import type { AgentView, Message, Review, Task } from '@crew/shared/types';
import { api, socket } from './hub';
import { notify } from './bridge';
import type { ProjectFull } from './options';

export interface TasksState {
  tasks: Task[];
  syncedAt: string;
  error: string | null;
}

export interface ProjectState {
  project: ProjectFull | null;
  agents: AgentView[];
  messages: Message[];
  tasks: TasksState;
  reviews: Review[];
  error: string | null;
  reload: () => void;
}

/** Live view of one project: agents, messages and Jira tasks, kept current over the WebSocket. */
export function useProject(projectId: string | null): ProjectState {
  const [project, setProject] = useState<ProjectFull | null>(null);
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [tasks, setTasks] = useState<TasksState>({ tasks: [], syncedAt: '', error: null });
  const [reviews, setReviews] = useState<Review[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setError(null);
    Promise.all([
      api<ProjectFull>('GET', `/projects/${projectId}`),
      api<Message[]>('GET', `/projects/${projectId}/messages`),
      api<TasksState>('GET', `/projects/${projectId}/tasks`),
      api<Review[]>('GET', `/projects/${projectId}/reviews`),
    ])
      .then(([p, msgs, t, revs]) => {
        if (cancelled) return;
        setProject(p);
        setAgents(p.agents);
        setMessages(msgs);
        setTasks(t);
        setReviews(revs);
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
      } else if (f.t === 'review' && f.review.projectId === projectId) {
        setReviews((prev) => {
          const i = prev.findIndex((r) => r.id === f.review.id);
          if (i === -1) {
            if (f.review.status === 'open') notify(`Review #${f.review.seq} from @${f.review.handle}`, f.review.title);
            return [f.review, ...prev];
          }
          const next = prev.slice();
          next[i] = f.review;
          return next;
        });
      } else if (f.t === 'tasks' && f.projectId === projectId) {
        setTasks({ tasks: f.tasks, syncedAt: f.syncedAt, error: f.error });
      }
    });
    const unsub = socket.subscribe(`project:${projectId}`);
    return () => {
      cancelled = true;
      off();
      unsub();
    };
  }, [projectId, nonce]);

  return { project, agents, messages, tasks, reviews, error, reload };
}
