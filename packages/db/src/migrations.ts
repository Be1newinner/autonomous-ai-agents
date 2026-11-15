// Each entry runs once, in order. The index + 1 is stored in PRAGMA user_version.
// Never edit a migration that has shipped; add a new one instead.
export const migrations: string[] = [
  /* 1: core tables */ `
  CREATE TABLE projects (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    repo_path    TEXT NOT NULL UNIQUE,
    base_branch  TEXT NOT NULL DEFAULT 'main',
    settings     TEXT NOT NULL DEFAULT '{}',
    created_at   TEXT NOT NULL
  );

  CREATE TABLE agents (
    id               TEXT PRIMARY KEY,
    project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    handle           TEXT NOT NULL,
    role             TEXT NOT NULL,
    is_lead          INTEGER NOT NULL DEFAULT 0,
    color            TEXT NOT NULL,
    model            TEXT,
    permission_mode  TEXT NOT NULL DEFAULT 'manual',
    persona_notes    TEXT NOT NULL DEFAULT '',
    port_base        INTEGER NOT NULL,
    task_key         TEXT,
    created_at       TEXT NOT NULL,
    UNIQUE (project_id, handle)
  );

  CREATE TABLE sessions (
    id                 TEXT PRIMARY KEY,
    agent_id           TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    claude_session_id  TEXT NOT NULL,
    worktree_path      TEXT NOT NULL,
    branch             TEXT NOT NULL,
    transcript_path    TEXT,
    started_at         TEXT NOT NULL,
    ended_at           TEXT,
    exit_code          INTEGER
  );
  CREATE INDEX sessions_agent ON sessions(agent_id, started_at);

  CREATE TABLE messages (
    id            TEXT PRIMARY KEY,
    project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    from_handle   TEXT NOT NULL,
    to_handle     TEXT NOT NULL,
    kind          TEXT NOT NULL,
    reply_to      TEXT,
    body          TEXT NOT NULL,
    priority      TEXT NOT NULL DEFAULT 'normal',
    created_at    TEXT NOT NULL,
    delivered_at  TEXT,
    read_at       TEXT
  );
  CREATE INDEX messages_inbox ON messages(project_id, to_handle, read_at);

  -- Broadcasts have one row; per-agent read state lives here.
  CREATE TABLE broadcast_reads (
    message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    handle      TEXT NOT NULL,
    read_at     TEXT NOT NULL,
    PRIMARY KEY (message_id, handle)
  );

  CREATE TABLE audit_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    actor    TEXT NOT NULL,
    action   TEXT NOT NULL,
    target   TEXT,
    payload  TEXT,
    ts       TEXT NOT NULL
  );
  `,
];
