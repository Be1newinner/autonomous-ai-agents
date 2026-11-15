// Types shared by the Hub, the MCP server, the hooks, the CLI and the Next.js UI.
// Keep this file free of runtime imports so the UI can import it with `import type`.

export type AgentStatus =
  | 'stopped'
  | 'starting'
  | 'idle'
  | 'working'
  | 'waiting-on-human'
  | 'waiting-on-agent'
  | 'error';

export type AgentRole = 'lead' | 'frontend' | 'backend' | 'fullstack' | 'qa' | 'reviewer' | 'docs' | string;

/** Claude Code `--permission-mode` choices. */
export type PermissionMode = 'manual' | 'acceptEdits' | 'auto' | 'plan' | 'dontAsk' | 'bypassPermissions';

export interface Project {
  id: string;
  name: string;
  repoPath: string;
  baseBranch: string;
  createdAt: string;
}

export interface Agent {
  id: string;
  projectId: string;
  handle: string;
  role: AgentRole;
  isLead: boolean;
  color: string;
  model: string | null;
  permissionMode: PermissionMode;
  personaNotes: string;
  portBase: number;
  /** Current task key, e.g. PROJ-123, or `local-<handle>` when there's no Jira task. */
  taskKey: string | null;
  createdAt: string;
}

/** Runtime view of an agent: the stored agent plus live session state. */
export interface AgentView extends Agent {
  status: AgentStatus;
  statusDetail: string | null;
  branch: string | null;
  worktreePath: string | null;
  claudeSessionId: string | null;
  unread: number;
}

export type MessageKind = 'dm' | 'ask' | 'reply' | 'broadcast' | 'system';
export type MessagePriority = 'normal' | 'urgent';

export interface Message {
  id: string;
  projectId: string;
  /** Agent handle, or `human`, or `crew` for system messages. */
  from: string;
  /** Agent handle, or `*` for a broadcast. */
  to: string;
  kind: MessageKind;
  replyTo: string | null;
  body: string;
  priority: MessagePriority;
  createdAt: string;
  deliveredAt: string | null;
  readAt: string | null;
}

export interface Worktree {
  path: string;
  branch: string;
  head: string | null;
}

// ---- WebSocket protocol (UI <-> Hub) --------------------------------------

export type ClientFrame =
  | { t: 'sub'; ch: string }
  | { t: 'unsub'; ch: string }
  | { t: 'pty-in'; agentId: string; data: string }
  | { t: 'pty-resize'; agentId: string; cols: number; rows: number };

export type ServerFrame =
  | { t: 'hello'; version: string }
  | { t: 'pty-out'; agentId: string; data: string }
  | { t: 'pty-replay'; agentId: string; data: string }
  | { t: 'agent'; agent: AgentView }
  | { t: 'agent-removed'; agentId: string }
  | { t: 'message'; message: Message }
  | { t: 'error'; error: string };

/** Channel names used with `sub` frames. */
export const channels = {
  project: (projectId: string) => `project:${projectId}`,
  pty: (agentId: string) => `pty:${agentId}`,
};

export const HUB_DEFAULT_PORT = 4317;
export const WEB_DEFAULT_PORT = 3000;
