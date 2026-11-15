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

  /* 2: Jira settings and the task cache */ `
  ALTER TABLE projects ADD COLUMN jira_site TEXT;
  ALTER TABLE projects ADD COLUMN jira_project_key TEXT;
  ALTER TABLE projects ADD COLUMN jira_admin_email TEXT;
  ALTER TABLE projects ADD COLUMN jira_admin_account_id TEXT;
  ALTER TABLE projects ADD COLUMN jira_admin_name TEXT;

  ALTER TABLE agents ADD COLUMN jira_email TEXT;
  ALTER TABLE agents ADD COLUMN jira_account_id TEXT;
  ALTER TABLE agents ADD COLUMN jira_display_name TEXT;

  ALTER TABLE agents ADD COLUMN subagent_model TEXT;
  ALTER TABLE agents ADD COLUMN skills TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE agents ADD COLUMN only_selected_skills INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE tasks (
    project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key                  TEXT NOT NULL,
    summary              TEXT NOT NULL,
    status               TEXT NOT NULL,
    status_category      TEXT NOT NULL,
    assignee_account_id  TEXT,
    assignee_name        TEXT,
    priority             TEXT,
    issue_type           TEXT,
    labels               TEXT NOT NULL DEFAULT '[]',
    url                  TEXT NOT NULL,
    updated_at           TEXT NOT NULL,
    PRIMARY KEY (project_id, key)
  );
  `,

  /* 3: per-agent Claude Code installation and config folder (machine-specific; never in crew.json) */ `
  ALTER TABLE agents ADD COLUMN claude_bin TEXT;
  ALTER TABLE agents ADD COLUMN claude_config_dir TEXT;
  `,

  /* 4: per-agent starting branch (null = the project's base branch) */ `
  ALTER TABLE agents ADD COLUMN base_branch TEXT;
  `,

  /* 5: reviews: decisions agents need from the human to continue */ `
  CREATE TABLE reviews (
    id               TEXT PRIMARY KEY,
    project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    seq              INTEGER NOT NULL,
    agent_id         TEXT,
    handle           TEXT NOT NULL,
    branch           TEXT,
    task_key         TEXT,
    title            TEXT NOT NULL,
    question         TEXT NOT NULL,
    details          TEXT NOT NULL DEFAULT '',
    options          TEXT NOT NULL DEFAULT '[]',
    suggestion       TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL DEFAULT 'open',
    answer           TEXT,
    analysis         TEXT,
    analysis_status  TEXT NOT NULL DEFAULT 'none',
    created_at       TEXT NOT NULL,
    answered_at      TEXT
  );
  CREATE INDEX reviews_project ON reviews(project_id, status, created_at);
  `,

  /* 6: sessions remember their task and where their terminal output was saved (history) */ `
  ALTER TABLE sessions ADD COLUMN task_key TEXT;
  ALTER TABLE sessions ADD COLUMN log_path TEXT;
  `,

  /* 7: where a review came from: the request_review tool, or a question the agent asked in its terminal */ `
  ALTER TABLE reviews ADD COLUMN source TEXT NOT NULL DEFAULT 'tool';
  `,

  /* 8: token usage per session, read from the Claude Code transcript */ `
  ALTER TABLE sessions ADD COLUMN input_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN cache_creation_tokens INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN turns INTEGER NOT NULL DEFAULT 0;
  `,

  /* 9: what "done" means for a task and which files it may touch (kept apart from Jira-synced columns),
        and how big the session's context was on its last turn */ `
  CREATE TABLE task_meta (
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key         TEXT NOT NULL,
    acceptance  TEXT NOT NULL DEFAULT '[]',
    scope       TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (project_id, key)
  );
  ALTER TABLE sessions ADD COLUMN context_tokens INTEGER NOT NULL DEFAULT 0;
  `,

  /* 10: the developer's handover note (superseded by task_state.report in 11; the column is kept but unused) */ `
  ALTER TABLE task_meta ADD COLUMN handover TEXT;
  `,

  /* 11: per-task workflow state: the developer's completion report, and how many times the task
         bounced back from the quality gate or the pre-merge review (for escalation) */ `
  CREATE TABLE task_state (
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key         TEXT NOT NULL,
    report      TEXT,
    report_at   TEXT,
    attempts    INTEGER NOT NULL DEFAULT 0,
    escalated   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, key)
  );
  CREATE INDEX audit_target ON audit_log(target);
  `,
];
