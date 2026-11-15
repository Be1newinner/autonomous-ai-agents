import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Agent, Message, MessageKind, MessagePriority, PermissionMode, Project } from '@crew/shared/types';
import { migrations } from './migrations.ts';

type Row = Record<string, unknown>;

const now = () => new Date().toISOString();

function toProject(r: Row): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    repoPath: String(r.repo_path),
    baseBranch: String(r.base_branch),
    createdAt: String(r.created_at),
  };
}

function toAgent(r: Row): Agent {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    handle: String(r.handle),
    role: String(r.role),
    isLead: Number(r.is_lead) === 1,
    color: String(r.color),
    model: r.model == null ? null : String(r.model),
    permissionMode: String(r.permission_mode) as PermissionMode,
    personaNotes: String(r.persona_notes),
    portBase: Number(r.port_base),
    taskKey: r.task_key == null ? null : String(r.task_key),
    createdAt: String(r.created_at),
  };
}

function toMessage(r: Row): Message {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    from: String(r.from_handle),
    to: String(r.to_handle),
    kind: String(r.kind) as MessageKind,
    replyTo: r.reply_to == null ? null : String(r.reply_to),
    body: String(r.body),
    priority: String(r.priority) as MessagePriority,
    createdAt: String(r.created_at),
    deliveredAt: r.delivered_at == null ? null : String(r.delivered_at),
    readAt: r.read_at == null ? null : String(r.read_at),
  };
}

const AGENT_COLORS = ['#7c3aed', '#0891b2', '#16a34a', '#ea580c', '#db2777', '#2563eb', '#ca8a04', '#dc2626'];
const PORT_START = 41000;
const PORTS_PER_AGENT = 10;

export interface NewAgent {
  projectId: string;
  handle: string;
  role: string;
  isLead?: boolean;
  model?: string | null;
  permissionMode?: PermissionMode;
  personaNotes?: string;
}

export interface NewMessage {
  projectId: string;
  from: string;
  to: string;
  kind: MessageKind;
  body: string;
  replyTo?: string | null;
  priority?: MessagePriority;
}

export class CrewDb {
  readonly sql: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    this.migrate();
  }

  private migrate() {
    const { user_version } = this.sql.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = user_version; v < migrations.length; v++) {
      this.sql.exec('BEGIN');
      try {
        this.sql.exec(migrations[v]!);
        this.sql.exec(`PRAGMA user_version = ${v + 1}`);
        this.sql.exec('COMMIT');
      } catch (err) {
        this.sql.exec('ROLLBACK');
        throw err;
      }
    }
  }

  close() {
    this.sql.close();
  }

  // ---- projects ------------------------------------------------------------

  createProject(p: { name: string; repoPath: string; baseBranch: string }): Project {
    const id = randomUUID();
    this.sql
      .prepare('INSERT INTO projects (id, name, repo_path, base_branch, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, p.name, p.repoPath, p.baseBranch, now());
    return this.getProject(id)!;
  }

  getProject(id: string): Project | null {
    const r = this.sql.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? toProject(r) : null;
  }

  listProjects(): Project[] {
    return (this.sql.prepare('SELECT * FROM projects ORDER BY created_at').all() as Row[]).map(toProject);
  }

  deleteProject(id: string) {
    this.sql.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  // ---- agents --------------------------------------------------------------

  createAgent(a: NewAgent): Agent {
    const id = randomUUID();
    const existing = this.listAgents(a.projectId);
    const color = AGENT_COLORS[existing.length % AGENT_COLORS.length]!;
    // Give each agent a block of ports that doesn't overlap any other agent in any project.
    const maxPort = this.sql.prepare('SELECT MAX(port_base) AS m FROM agents').get() as { m: number | null };
    const portBase = maxPort.m == null ? PORT_START : maxPort.m + PORTS_PER_AGENT;
    this.sql
      .prepare(
        `INSERT INTO agents (id, project_id, handle, role, is_lead, color, model, permission_mode, persona_notes, port_base, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        a.projectId,
        a.handle,
        a.role,
        a.isLead ? 1 : 0,
        color,
        a.model ?? null,
        a.permissionMode ?? 'manual',
        a.personaNotes ?? '',
        portBase,
        now(),
      );
    return this.getAgent(id)!;
  }

  getAgent(id: string): Agent | null {
    const r = this.sql.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    return r ? toAgent(r) : null;
  }

  getAgentByHandle(projectId: string, handle: string): Agent | null {
    const r = this.sql.prepare('SELECT * FROM agents WHERE project_id = ? AND handle = ?').get(projectId, handle) as
      | Row
      | undefined;
    return r ? toAgent(r) : null;
  }

  listAgents(projectId: string): Agent[] {
    return (this.sql.prepare('SELECT * FROM agents WHERE project_id = ? ORDER BY created_at').all(projectId) as Row[]).map(
      toAgent,
    );
  }

  updateAgent(id: string, patch: Partial<Pick<Agent, 'role' | 'model' | 'permissionMode' | 'personaNotes' | 'taskKey'>>) {
    const cols: Record<string, string> = {
      role: 'role',
      model: 'model',
      permissionMode: 'permission_mode',
      personaNotes: 'persona_notes',
      taskKey: 'task_key',
    };
    const sets: string[] = [];
    const vals: (string | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in cols) || v === undefined) continue;
      sets.push(`${cols[k]} = ?`);
      vals.push(v as string | null);
    }
    if (sets.length) this.sql.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getAgent(id);
  }

  deleteAgent(id: string) {
    this.sql.prepare('DELETE FROM agents WHERE id = ?').run(id);
  }

  // ---- sessions ------------------------------------------------------------

  startSession(s: { agentId: string; claudeSessionId: string; worktreePath: string; branch: string }) {
    const id = randomUUID();
    this.sql
      .prepare(
        'INSERT INTO sessions (id, agent_id, claude_session_id, worktree_path, branch, started_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, s.agentId, s.claudeSessionId, s.worktreePath, s.branch, now());
    return id;
  }

  setTranscriptPath(sessionRowId: string, transcriptPath: string) {
    this.sql.prepare('UPDATE sessions SET transcript_path = ? WHERE id = ?').run(transcriptPath, sessionRowId);
  }

  endSession(id: string, exitCode: number | null) {
    this.sql.prepare('UPDATE sessions SET ended_at = ?, exit_code = ? WHERE id = ?').run(now(), exitCode, id);
  }

  lastSession(agentId: string) {
    const r = this.sql
      .prepare('SELECT * FROM sessions WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(agentId) as Row | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      claudeSessionId: String(r.claude_session_id),
      worktreePath: String(r.worktree_path),
      branch: String(r.branch),
      transcriptPath: r.transcript_path == null ? null : String(r.transcript_path),
      startedAt: String(r.started_at),
      endedAt: r.ended_at == null ? null : String(r.ended_at),
    };
  }

  // ---- messages ------------------------------------------------------------

  addMessage(m: NewMessage): Message {
    const id = randomUUID();
    this.sql
      .prepare(
        `INSERT INTO messages (id, project_id, from_handle, to_handle, kind, reply_to, body, priority, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, m.projectId, m.from, m.to, m.kind, m.replyTo ?? null, m.body, m.priority ?? 'normal', now());
    return this.getMessage(id)!;
  }

  getMessage(id: string): Message | null {
    const r = this.sql.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return r ? toMessage(r) : null;
  }

  /** Direct messages to `handle` plus broadcasts from others, oldest first. */
  inbox(projectId: string, handle: string, opts: { unreadOnly?: boolean; limit?: number } = {}): Message[] {
    const limit = opts.limit ?? 50;
    const rows = this.sql
      .prepare(
        `SELECT m.*, CASE WHEN m.to_handle = '*' THEN br.read_at ELSE m.read_at END AS eff_read_at
         FROM messages m
         LEFT JOIN broadcast_reads br ON br.message_id = m.id AND br.handle = ?
         WHERE m.project_id = ?
           AND (m.to_handle = ? OR (m.to_handle = '*' AND m.from_handle != ?))
           ${opts.unreadOnly ? "AND (CASE WHEN m.to_handle = '*' THEN br.read_at ELSE m.read_at END) IS NULL" : ''}
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(handle, projectId, handle, handle, limit) as Row[];
    return rows.reverse().map((r) => toMessage({ ...r, read_at: r.eff_read_at }));
  }

  unreadCount(projectId: string, handle: string): number {
    return this.inbox(projectId, handle, { unreadOnly: true, limit: 1000 }).length;
  }

  /** Marks messages as read for `handle`. Broadcasts are tracked per reader. */
  markRead(handle: string, messageIds: string[]) {
    const ts = now();
    const getTo = this.sql.prepare('SELECT to_handle FROM messages WHERE id = ?');
    const dm = this.sql.prepare('UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND to_handle = ?');
    const bc = this.sql.prepare('INSERT OR IGNORE INTO broadcast_reads (message_id, handle, read_at) VALUES (?, ?, ?)');
    for (const id of messageIds) {
      const r = getTo.get(id) as { to_handle: string } | undefined;
      if (!r) continue;
      if (r.to_handle === '*') bc.run(id, handle, ts);
      else dm.run(ts, ts, id, handle);
    }
  }

  /** Recent project-wide messages for the Comms view. */
  projectMessages(projectId: string, limit = 200): Message[] {
    const rows = this.sql
      .prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as Row[];
    return rows.reverse().map(toMessage);
  }

  /** Messages between two handles (either direction) since `sinceIso`. Used by the loop guard. */
  countPairMessagesSince(projectId: string, a: string, b: string, sinceIso: string): number {
    const r = this.sql
      .prepare(
        `SELECT COUNT(*) AS n FROM messages WHERE project_id = ? AND created_at >= ?
         AND ((from_handle = ? AND to_handle = ?) OR (from_handle = ? AND to_handle = ?))`,
      )
      .get(projectId, sinceIso, a, b, b, a) as { n: number };
    return Number(r.n);
  }

  findReply(askId: string): Message | null {
    const r = this.sql.prepare("SELECT * FROM messages WHERE reply_to = ? AND kind = 'reply' ORDER BY created_at LIMIT 1").get(askId) as
      | Row
      | undefined;
    return r ? toMessage(r) : null;
  }

  // ---- audit ---------------------------------------------------------------

  audit(actor: string, action: string, target?: string | null, payload?: unknown) {
    this.sql
      .prepare('INSERT INTO audit_log (actor, action, target, payload, ts) VALUES (?, ?, ?, ?, ?)')
      .run(actor, action, target ?? null, payload === undefined ? null : JSON.stringify(payload), now());
  }

  recentAudit(limit = 100) {
    return this.sql.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  }
}
