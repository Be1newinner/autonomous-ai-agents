# Crew — a desktop workspace for a team of Claude Code agents

> Working name: **Crew**. One window per agent, each running its own Claude Code CLI. Agents have names, can message each other, drive their own browser, work in their own git worktree, and pull their tasks from Jira. A **Lead** agent with Jira admin rights decides which task goes to which agent.

## Status

**Working today (v0.2):**
- **Desktop app:** Electron with the Next.js UI inside it, and an Express Hub.
- **A Project Manager per project:** every project gets a **Project Manager** (`@project-manager`, the Lead), the project's main CLI. It's docked at the bottom of the agents view, starts when you open the project, manages tasks and delegates them to developers through Jira or by message.
- **Branches:** picking a branch per agent is optional. By default a developer's working branch is created from the **Project Manager's branch**. If the project's default branch disappears, Crew falls back to the repo's main branch. Agents can create their own branches (`git switch -c`), and the branch each agent is on is shown live next to its name.
- **Questions go through the Project Manager:** developers never ask you directly. Their `request_review`, `notify_human`, messages to "human" and questions at their prompt go to the Project Manager as questions; Claude's own question prompt is refused with a pointer to the PM. The PM answers, or asks you with its own `request_review`. If a developer waits 15 minutes (`CREW_PM_ANSWER_WAIT_MS`) without an answer, the PM is told to give it another task. Switch it off in Settings → *Developers ask the Project Manager, not you* (`team.questionsViaPm` in `crew.json`).
- **Reviews:** when the Project Manager (or, with the switch above off, any agent) needs your decision to continue, it calls `request_review` with a detailed question, options (pros/cons) and its suggestion. Crew adds the developer, branch and task. The right panel's **Reviews** tab lists them. **Check in detail** runs the Project Manager's AI (same Claude Code install, account and model) read-only in that developer's worktree. Your answer goes to the developer through **Team comms**.
- **Layout:** resize, reorder (drag a pane's header) and hide any agent pane. Panes sit edge to edge with a 1px divider. A pane's **⋯** menu arranges all of them: **Auto grid** (Crew picks the column count that gives each terminal the most readable space, and a lone last pane spans the row), **Side by side** (every pane a full-height column in one row) or **Stacked** (every pane a full-width row). Drag the borders between columns, or between stacked rows, to resize them; double-click a border to reset. When too many panes are side by side or stacked to stay readable, the area scrolls. The choice is remembered per project. Double-click a pane's header to maximize it; less used actions are in its **⋯** menu too. Resize the sidebar and the right panel. Fold the agent list with the button in its header; the agents then show as avatars in the 48px rail (ctrl or shift click to show several), and the list button brings it back. The system title bar is gone: minimize, maximize and close sit at the bottom of the rail, and the rail and page headers drag the window. Set `CREW_NATIVE_TITLEBAR=1` to get the system title bar back. Terminals follow the light and dark theme.
- **History:** every session, task by task, with **All / Pending / Done** tabs (done = closed in Jira or merged by the Project Manager). Each session shows its **chat** (prompts, the agent's replies and, optionally, its tool calls, read from Claude's transcript) or a replay of its terminal.
- **Permission mode once for everyone:** Settings → *Default permissions* with *Also switch the existing agents* applies a mode (e.g. **Auto**) to every agent. Crew pre-accepts Claude Code's one-time opt-in dialog for the mode an agent runs in (`skipAutoPermissionPrompt` in the agent's settings file), so agents don't stop at it on every launch. The layout is remembered per project.
- **Reset settings** (Settings → Reset): reset project settings, agents, the Jira connection, history and/or the window layout. Code, worktrees and branches are never touched.
- **Per-agent Claude Code:** each agent can run a different Claude Code **installation**. Crew finds them on your `PATH`, in the native installer's `versions/` folder, nvm, Homebrew and similar, or you give a path. Each agent can also have its own **Claude config folder** (`CLAUDE_CONFIG_DIR`), meaning a separate Claude login/account, settings and skills. These are stored only on this machine, never in `crew.json`.
- **Per-agent Jira accounts:** every agent, the Project Manager included, can have its own Jira account and API token (connect, change token, disconnect in its ⚙ settings). The Project Manager falls back to the project's admin account when it has none.
- **Jira work loop:** with Jira connected, each developer must have its **own Jira account** before it can start. It works only on issues assigned to that account and keeps their status up to date. It picks its next open issue on its own: when started, and right after moving one to review. The Project Manager is told when work reaches review and when a developer is free.
- **Agents:** named workers, each running a real interactive `claude` in its own git worktree. Each has a role (frontend, backend, full-stack, QA… or your own), a **main agent model** and a **subagents model**, and its own **Claude skills**.
- **Skills:** a list of every Claude skill available to the project (repo, `~/.claude`, synced from claude.ai, plugins). You can give an agent only its selected skills. Agents need your approval before editing skill files.
- **`crew.json` in each repo:** the team and project settings, two-way synced with the UI.
- **Jira:** the Lead uses an admin token; each worker has its own account. Includes a Board, assignment by the Lead or by you, `jira_start` switching an agent into the task's worktree with the ticket, and sync every 60 seconds.
- **Messaging and controls:** agent-to-agent messaging (`send_message`, `ask`/`reply`, `broadcast`, `read_inbox`, `notify_human`), status from Claude Code hooks, resume after restart, worktree setup commands, diffs, a conflict radar, a kill switch and a `crew` CLI.

This covers M0–M3 and most of M4 in the [roadmap](#12-roadmap).

**Not built yet:** per-agent browsers and PR creation.

## Accuracy and token controls

- **Root branch** (Settings → Project): when set, every worktree, the Project Manager's included, is created strictly from it. Per-agent branches are locked and there is no fallback.
- **Models:** with nothing chosen, main agents run on Sonnet and subagents on Haiku; pick Opus per agent when needed.
- **Quality gate:** a developer can only move a task to review when its work is committed and the project's checks (Settings → *Checks before a task can go to review*, e.g. `pnpm typecheck`, `pnpm test`) pass. Failures go back to the developer.
- **Acceptance criteria and scope:** `jira_assign` / `jira_create` require acceptance criteria (switchable) and take a file `scope`; Crew warns when two open tasks overlap.
- **Completion report:** a developer moving its task to review attaches a structured `report` (summary, how it was verified, and per acceptance criterion: met or not, with evidence). Crew rejects an incomplete one (switchable). The Project Manager gets it with the commits and changed files, so it doesn't have to ask for a summary or read the whole diff on its own (pricier) model. Developers are also told to ask the PM once about unclear criteria before coding, instead of guessing.
- **Rhythm mode** (Settings → *Developers work in rhythm*, `team.rhythm` in `crew.json`, off by default): developers work in rounds, one task each. Whoever hands over first waits (no next task, even after a restart) while the Project Manager keeps reviewing and merging. With Jira, once every running developer's task is merged (or Done) and the PM is idle, Crew restarts the PM in a **fresh session** with a short brief: what was merged, who is free, the human's recent requests and the PM's last message. The new session assigns the next round. This keeps the PM's context small instead of growing with every review and merge. Without Jira, or to close a round early, the PM calls `end_round`.
- **Pre-merge review:** `merge_task` first has a cheap model (Haiku, `CREW_REVIEW_MODEL`) check the diff against the criteria and the developer's completion report; a clear FAIL blocks the merge (`skip_review` overrides). Switchable.
- **Project brief:** every agent gets a compact brief (stack, commands, layout). Put your own in `.crew/brief.md` to replace the generated one.
- **Fewer wasted turns:** normal messages to one agent are batched into a single nudge (`CREW_NUDGE_BATCH_MS`, default 4000); only the Project Manager can `broadcast`; `jira_get` returns a brief view unless `full=true`.
- **Handoff sessions:** a session whose context passes `CREW_RESUME_MAX_CONTEXT` (default 120000 tokens) isn't resumed: a fresh one starts with a compact handoff note.
- **Usage:** token totals per agent and task at `GET /api/projects/:id/usage`.
- **Completion report:** moving a task to review needs a `report` (summary, how it was verified, and per acceptance criterion: met + evidence). It is shown to the Project Manager, stored with the task, and handed to the pre-merge reviewer, which treats every claim as unverified. Switchable (Settings → *completion report*).
- **Checkable criteria:** write an acceptance criterion as `run: <command>` and Crew executes it at hand-over and again after the merge.
- **Scope and tests rules:** the hand-over gate compares the diff with the task's declared `scope` and checks that changed source code comes with a changed test. Each is `off`, `warn` (default) or `block`. New source files that were never committed count as uncommitted work.
- **Post-merge checks:** after `merge_task` merges, the project's checks run on the Project Manager's branch; if they fail the merge is rolled back and the developer is told to merge the branch in, fix and resubmit. Two good tasks can't silently break each other.
- **Review model escalation:** the pre-merge review uses the cheap model, the stronger one (`CREW_REVIEW_STRONG_MODEL`, default `sonnet`) for large diffs and diffs that touch shared contracts (shared types, migrations, schemas, manifests), and as a second opinion when the cheap one can't decide or passes work while calling a criterion "not met" or "can't tell". The stronger verdict decides.
- **Leaner review input:** the reviewer gets the diff without lockfile and generated-file contents (they're still named in the summary), whole files only when the diff is too big (the ones left out are named, so it says "can't tell" instead of guessing), and no `run:` criteria to judge, since Crew runs those itself. Prompts too long for one command-line argument go in on stdin instead of failing the review.
- **Check failures that point at the cause:** when a check fails, the developer gets the first error lines (tsc's first error, a test's assertion) as well as the end of the output, without colour codes, so it doesn't have to run the whole suite again to find them.
- **Briefs keep the criteria:** `jira_get`'s brief view trims long descriptions but keeps the acceptance criteria section whole.
- **Handoffs keep decisions:** a handoff note also carries the last messages the agent received on the task (answers, decisions), so a fresh session doesn't redo what was already ruled out.
- **Escalation:** a task that fails the gate, the review or the post-merge checks `maxAttempts` times (default 3) is escalated once to the human and the Project Manager instead of looping.
- **Conflict watcher:** developers who edit the same files are told once, so they coordinate before merge time. Each developer is diffed against the branch it started from, and the Project Manager is left out.
- **Token budgets:** optional budgets per task and per session (fresh tokens: input, output, cache writes). Past the budget the agent is paused at the end of its turn and the human and the Project Manager are told; it is asked again only at 2×, 3×…
- **Plan approval:** with *approve plans* on, the Project Manager proposes its task split with `propose_plan`; it appears in Reviews as *plan for approval*, and `jira_assign` / `jira_create` stay locked until the latest plan is approved.
- **Needs me:** one prioritised list (usage limits, escalations, budget pauses, plans, reviews, prompts) with a badge on the rail. Each Jira task has a **Timeline** of what happened to it (assigned, started, refused, handed over, reviewed, merged, rolled back, escalated).

New `crew.json` keys under `quality`: `scopeMode`, `testsMode` (`off`/`warn`/`block`), `requireReport`, `postMergeChecks`, `maxAttempts`, `taskTokenBudget`, `agentTokenBudget`, `approvePlans`.

## Quick start

Requirements: Node.js 22.18 or newer (Crew runs its TypeScript directly with Node, so there's no build step), pnpm, git, and [Claude Code](https://claude.com/claude-code) on your `PATH` and logged in.

```bash
pnpm install
pnpm dev          # starts the Hub, the Next.js dev server and the Electron window
```

Then in the app:

1. **+ Add** a project and pick a folder that is a git repository with at least one commit. Crew creates `crew.json` in the repo (or adopts the one already there) and a Project Manager, `@project-manager`.
2. Selecting the project starts the Project Manager's CLI, docked at the bottom. Drag the divider above it to resize. The first time, Claude Code asks *"Do you trust this folder?"*: pick **Yes, I trust this folder** (the default is "No, exit"). It asks once per repository.
3. **+ Agent** to add workers. Choose a role, the main agent model and the subagents model, and pick skills from the list.
4. Tell the Project Manager what you want, in its terminal or in **Team comms**. It splits the work and delegates.
5. For Jira: in **Settings**, connect Jira with the Project Manager's admin account. Then give each developer the Jira account you've set up for it, either when you create it or in its ⚙ settings. A developer with no Jira account can't start. Assign issues (or let the Project Manager do it): developers pick them up on their own. To hand the Project Manager role to another agent, open that agent's ⚙ settings and choose *Make … the Project Manager*.

Other commands:

```bash
pnpm hub                     # run only the Hub (agents keep running while the window is closed)
pnpm crew status             # list projects and agents
pnpm crew send @nova "..."   # message an agent as the human
pnpm crew stop-all           # kill switch
pnpm crew url                # URL + token to open the UI in a normal browser (needs the web dev server)
pnpm test                    # unit + integration tests (uses a fake claude binary)
pnpm typecheck
```

| Setting (environment variable) | Default | Purpose |
|---|---|---|
| `CREW_HOME` | `~/.crew` | Database, token, agent files and worktrees |
| `CREW_HUB_PORT` | `34596` | Hub port (always bound to 127.0.0.1) |
| `CREW_WEB_PORT` | `34597` | Next.js dev server port (development only) |
| `CREW_CLAUDE_BIN` | `claude` | Claude Code executable |
| `CREW_EDITOR` | `code` | Editor used by the **Open** button |
| `CREW_WEB_URL` | `http://127.0.0.1:34597` | UI the Electron window loads in development (`static` loads `apps/web/out`) |
| `CREW_USER_DATA` | Electron's default | Separate Electron profile, to run a second Crew (other `CREW_HOME`/port) next to your main one |
| `CREW_SECRETS` | `keyring` | Where Jira tokens are kept: `keyring` (OS keychain), `file` (`~/.crew/secrets.json`, mode 600) or `memory` |

### `crew.json`

Each project's repo holds its Crew configuration, so you can commit it and share it with your team. Crew writes it when you change things in the UI. It reads it again when the file changes (an edit, `git pull`, a branch switch). Agents are never deleted just because they're missing from the file. Tokens and Jira emails are never written to it.

```json
{
  "version": 1,
  "name": "shop-web",
  "baseBranch": "main",
  "worktrees": { "copy": [".env.local"], "setup": ["pnpm install"] },
  "defaults": { "model": "sonnet", "subagentModel": "haiku", "permissionMode": "manual", "autoStartLead": true, "autoPickTasks": true },
  "jira": { "site": "https://acme.atlassian.net", "projectKey": "SHOP" },
  "agents": [
    { "handle": "project-manager", "role": "project-manager", "lead": true, "model": "opus" },
    { "handle": "nova", "role": "frontend", "skills": ["deploy", "design:accessibility-review"], "onlySelectedSkills": true },
    { "handle": "orion", "role": "backend", "subagentModel": "sonnet", "skills": ["engineering:debug"] }
  ]
}
```

- **Models:** `model` is the agent's main model (`claude --model`). `subagentModel` is used for subagents the agent spawns (`CLAUDE_CODE_SUBAGENT_MODEL`). Either can be left out to use the project defaults, or Claude Code's own default.
- **Skills:** names exactly as Claude Code uses them, e.g. `pdf`, `anthropic-skills:docx`, `engineering:debug`. Selected skills are pre-approved (`Skill(name)`) and listed in the agent's instructions. With `onlySelectedSkills`, every other skill is turned off for that agent (Claude Code's `skillOverrides`).
- **Skill edits need you:** each agent's settings put `Edit`/`Write` on `.claude/skills`, `~/.claude/skills` and `~/.claude/plugins` behind an approval prompt. The agent is also told to propose skill changes to you first.

### Tests

Tests use Node's built-in runner (`node --test`), with no compile step. **New tests are written in plain JavaScript** (`*.test.js`). They can import the TypeScript source directly, because Node strips the types. Test folders are excluded from `pnpm typecheck`.

**Linux note:** Electron's `chrome-sandbox` helper must be owned by root with the setuid bit. `pnpm dev` detects when it isn't, prints the one-time `sudo chown/chmod` fix, and meanwhile starts the window with `--no-sandbox`. The window only loads Crew's own UI.

---

## Table of contents

1. [Goals](#1-goals)
2. [Core concepts](#2-core-concepts)
3. [Architecture](#3-architecture)
4. [Components in detail](#4-components-in-detail)
   - 4.1 [Web UI and agent windows](#41-web-ui-and-agent-windows)
   - 4.2 [Agent runtime (how a Claude Code CLI is launched)](#42-agent-runtime)
   - 4.3 [Inter-agent messaging](#43-inter-agent-messaging)
   - 4.4 [Workspaces and git worktrees](#44-workspaces-and-git-worktrees)
   - 4.5 [Browser automation](#45-browser-automation)
   - 4.6 [Jira integration](#46-jira-integration)
   - 4.7 [The Lead agent (dispatcher)](#47-the-lead-agent-dispatcher)
   - 4.8 [Secrets and credentials](#48-secrets-and-credentials)
   - 4.9 [Hub API (Express)](#49-hub-api-express)
5. [Task lifecycle, end to end](#5-task-lifecycle-end-to-end)
6. [Data model](#6-data-model)
7. [Configuration](#7-configuration)
8. [More features](#8-more-features)
9. [Security model](#9-security-model)
10. [Tech stack](#10-tech-stack)
11. [Repository layout](#11-repository-layout)
12. [Roadmap](#12-roadmap)
13. [Open questions and risks](#13-open-questions-and-risks)

---

## 1. Goals

| # | Requirement | How Crew handles it |
|---|-------------|---------------------|
| G1 | Run several Claude Code CLIs side by side | Tabs or a tiled grid of real terminals (PTY + xterm.js), one `claude` process per agent |
| G2 | Agents are **named** | Every agent has a unique handle (`@atlas`, `@nova`) plus a role, color and avatar |
| G3 | Agents can **talk to each other** | A local message bus exposed to each agent as MCP tools (`send_message`, `ask`, `broadcast`, …) |
| G4 | Agents can **open and drive a browser** | A separate browser profile per agent through a Playwright or Chrome DevTools MCP server, with a live view in the UI |
| G5 | Optional **Jira** connection | Per-agent Jira account through an API token; the agent sees only its assigned issues |
| G6 | Pick the **folder** to work in | Each project points at a repo folder; agents work inside it |
| G7 | Each agent has its **own worktree** | `git worktree` per agent per task, on its own branch |
| G8 | A **Lead** agent with a Jira admin token assigns work | The Lead sees the whole backlog and assigns issues to agent accounts. Workers can't assign. |

**Non-goals for v1:** running agents on remote machines, non-git version control, and Jira Server/Data Center (Cloud first).

---

## 2. Core concepts

| Term | Meaning |
|------|---------|
| **Project** | A repo folder plus its settings (Jira project key, base branch, setup scripts). |
| **Agent** | A named, long-lived identity: role, system prompt, permission profile, Jira credential, browser profile. |
| **Session** | One running `claude` process for an agent. Sessions can be stopped and resumed (`claude --resume`). |
| **Lead** | The special agent that plans and dispatches. Holds the Jira admin token. Usually doesn't write code. |
| **Worker** | An agent that implements tasks. Holds a Jira token with limited permissions. |
| **Task** | A unit of work, usually a Jira issue (`PROJ-123`). It can also be a local ad-hoc task when Jira is off. |
| **Worktree** | An isolated checkout made for one agent and one task: `crew/<agent>/<TASK-KEY>`. |
| **Hub** | The background orchestrator process that owns all state, the message bus and the integrations. |

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph Desktop["Crew desktop app (Electron)"]
    EM["Electron main<br/>starts/reuses the Hub · folder picker · notifications"]
    UI["Next.js UI (renderer)<br/>agent grid · comms · board · browser live-view"]
  end

  subgraph Hub["Crew Hub (Node.js + Express, localhost)"]
    LM["Agent Lifecycle Manager<br/>(node-pty)"]
    BUS["Message Bus"]
    WT["Worktree Manager"]
    JS["Jira Service"]
    BR["Browser Manager"]
    SEC["Secret Vault<br/>(OS keychain)"]
    DB[("SQLite<br/>state + audit log")]
    MCP["crew-mcp server<br/>(per-agent scoped)"]
  end

  subgraph Agents["Agent processes"]
    L["claude (Lead @atlas)"]
    A1["claude (Worker @nova)"]
    A2["claude (Worker @orion)"]
  end

  EM -- "spawns (separate Node process)" --> Hub
  UI <-- "REST + WebSocket" --> Hub
  LM -- "spawn PTY" --> L & A1 & A2
  L & A1 & A2 -- "stdio MCP" --> MCP
  MCP --> BUS & JS & WT & BR
  JS -- "REST v3" --> JIRA[(Jira Cloud)]
  BR -- "CDP" --> CHR["Chromium profiles<br/>(one per agent)"]
  WT -- "git worktree" --> REPO[(Project repo)]
  SEC -.-> JS
```

**Key design decisions**

1. **The Hub owns everything, and agents only see tools.** Agents never get raw API tokens. They call MCP tools (`jira_my_tasks`, `send_message`), and the Hub runs those calls with the right credential. So a prompt-injected agent can't leak a token it never had.
2. **Every agent is a real, interactive Claude Code CLI.** You can click into any window and type to it, just like a normal terminal. Automation is added through Claude Code's own extension points (MCP servers, hooks, settings, system-prompt append). Crew never patches the CLI.
3. **The Hub is separate from the UI.** The Next.js app is UI only and holds no backend logic. Electron starts the Hub as its own Node process, so native modules never have to be rebuilt for Electron, and when you quit with agents running it asks whether to stop them or keep them working in the background. A CLI (`crew status`, `crew send @nova "…"`) can talk to the same Hub.
4. **Local-first.** State lives in SQLite under `~/.crew/`. No Crew cloud service is needed.

---

## 4. Components in detail

### 4.1 Desktop app (Electron + Next.js) and agent windows

- **Shell:** Electron. In development the window loads the Next.js dev server; in production it loads the static export (`apps/web/out`) through an `app://crew/` protocol. A sandboxed preload exposes only `window.crew`: the Hub token, a native folder picker, notifications and "open worktree in editor".
- **Layouts:** a tiled grid that adapts to the number of agents, with any pane maximizable. (Planned: tabs, popping an agent out into its own window, saved layouts.)
- **Each agent pane shows:**
  - a header with the name, role and colored status dot (`idle`, `working`, `waiting-on-human`, `waiting-on-agent`, `blocked`, `error`), the current task key, the branch, and token/cost used so far
  - the terminal (xterm.js on node-pty) running `claude`
  - side drawers for the agent's **inbox**, a **browser live view**, a **diff** of the worktree, and the **Jira issue**
- **Command palette** (`Ctrl+K`): "New agent", "Send message to…", "Assign PROJ-12 to @nova", "Pause all", "Open worktree in editor".
- **Global views:**
  - **Board:** Jira-style columns showing which agent holds which task
  - **Comms:** a timeline of all agent-to-agent messages, like a team chat
  - **Activity:** an audit log of tool calls, git events and Jira transitions

### 4.2 Agent runtime

The Lifecycle Manager starts each agent roughly like this:

```bash
claude \
  --session-id <uuid>                    # stable id so we can --resume later
  --mcp-config ~/.crew/agents/nova/mcp.json \
  --settings   ~/.crew/agents/nova/settings.json \
  --append-system-prompt "$(cat ~/.crew/agents/nova/persona.md)" \
  --permission-mode <per agent profile>
# cwd = the agent's current worktree
```

- **`mcp.json`** registers:
  - `crew`: the Hub's MCP server for this agent. It's a stdio shim that authenticates to the Hub with a per-agent session token, so the Hub knows which agent is calling.
  - `browser`: a Playwright or Chrome DevTools MCP server pinned to the agent's own browser profile and CDP port.
  - any project-specific MCP servers the user adds.
- **`settings.json`** holds the permission allow/deny lists and the **hooks** that tie the CLI to the Hub (see 4.3).
- **`persona.md`** gives the agent its name, role, teammates, rules of engagement ("check your inbox when told", "never push to main", "move Jira issues only through crew tools"), and the definition of done.
- **Identity env vars:** `CREW_AGENT=nova`, `CREW_HUB_URL`, `CREW_SESSION_TOKEN`. There are no third-party secrets in the env.
- **Status detection:** status is worked out from hook events (prompt submitted, tool used, stopped, notification) and PTY activity. This is more reliable than scraping terminal output.
- **Resume:** when the app restarts, each agent's last session comes back with `claude --resume <session-id>` in its last worktree.
- **Watchdog:** it flags an agent that has no activity for N minutes while marked `working`, or that hits repeated tool errors, rate limits or a crash. It can auto-restart the agent or notify the human.

### 4.3 Inter-agent messaging

**Tools exposed to every agent through `crew-mcp`:**

| Tool | Purpose |
|------|---------|
| `list_agents()` | Names, roles, status and current task of every teammate |
| `send_message(to, body, priority?)` | Send a direct message. Non-blocking. |
| `ask(to, question, timeout_s?)` | Ask a question and **block** until the teammate replies or the timeout hits (for "what's the API contract for X?") |
| `reply(message_id, body)` | Answer a message or an `ask` |
| `broadcast(body, channel?)` | Post to everyone or to a channel (`#backend`, `#release`) |
| `read_inbox(unread_only?)` | Pull pending messages |
| `handoff(to, task_key, notes)` | Transfer a task. This reassigns it in Jira through the Lead, or directly if the policy allows. |
| `request_review(to, branch)` | Ask a reviewer agent to look at a branch or PR |
| `notify_human(body, urgency)` | Escalate to the person running Crew. Shows a browser notification. |

**Delivery: getting a message into a busy or idle CLI.** An agent can't "hear" a message unless something puts it into its context. Crew uses three layers:

1. **While the agent is working:** a `PostToolUse` hook calls `crew hook inbox --agent nova` after each tool call. If there are unread *high-priority* messages, the hook returns them as extra context, and the agent sees them on its next step.
2. **When the agent finishes a turn:** a `Stop` hook checks the inbox. If messages are waiting, it blocks the stop and hands them over as the reason, so the agent handles its mail before going idle.
3. **When the agent is fully idle:** the Hub types a short line into the agent's PTY, for example `📨 New message from @atlas: run read_inbox`, then presses Enter. This is the only place Crew injects keystrokes, and it only does so when the session is idle. That way the human's typing is never mixed up with injected text.

**Guardrails:**
- Per-pair rate limits and loop detection, so two agents can't ping-pong forever. If they exceed N exchanges without a tool call that changes code or Jira, the human is notified.
- `ask` has a mandatory timeout. Deadlock detection catches cycles where A waits on B and B waits on A.
- Every message is persisted, searchable and shown in the **Comms** view. You can reply as `@human`.

### 4.4 Workspaces and git worktrees

- **Project folder:** the user picks a repo folder (or clones one from a URL). Crew checks that it's a git repo, then records the base branch (`main`) and remote.
- **Worktree layout** (kept outside the repo so it doesn't show up in `git status`):
  ```
  ~/.crew/worktrees/<project>/<agent>/<TASK-KEY>/   ← branch: crew/<agent>/<TASK-KEY>
  ```
- **Creating one:** `git fetch`, then `git worktree add -b crew/nova/PROJ-123 <path> origin/main`.
- **Setup hooks per project:** copy files that git doesn't track (`.env.local` and similar), run the install command (`pnpm i`, `uv sync`), and run a warm-up build.
- **Port allocation:** each worktree gets a block of ports (e.g. 41000–41009 for nova) passed as `PORT`, `CREW_PORT_BASE`. That lets two agents run dev servers without colliding.
- **Teardown:** after merge or abandon, Crew archives the branch, runs `git worktree remove`, and prunes. Dirty worktrees are never deleted without confirmation.
- **Conflict radar:** the Hub watches which files each worktree changes. If two agents touch the same file, both get a heads-up message and the Board shows a warning. Optionally, a **file claims** tool (`claim_paths(["src/api/**"])`) adds advisory locks.
- **Without Jira:** an agent can still get a worktree for an ad-hoc task named `local-<slug>`.

### 4.5 Browser automation

- **One browser profile per agent** (`~/.crew/browsers/<agent>/`) on a dedicated CDP port. Agents never share cookies or tabs, and they never touch the human's own Chrome by default.
- Each agent's `browser` MCP server (Playwright MCP or Chrome DevTools MCP) is attached to that profile. It provides navigate, click, type, screenshot, read DOM, console and network logs.
- **Live view:** the Hub subscribes to the CDP screencast and streams frames into the agent's browser drawer. The human can watch and take over with mouse and keyboard.
- **Headed or headless:** this is a per-agent toggle. Headless is the default for workers and headed is used for debugging.
- **Use with the user's own Chrome (optional):** one chosen agent can be bound to the human's real Chrome through the Claude in Chrome extension. Only one agent can hold it at a time, because sharing one browser between agents leads to clashes.
- **Domain allowlist per agent**, plus a "never type into password fields" policy unless a site is explicitly approved.
- **Recordings:** an optional GIF or video of browser sessions is attached to the Jira issue as evidence, such as a QA run.

### 4.6 Jira integration

**Auth (Jira Cloud):** email plus API token over HTTPS basic auth against REST API v3 (`https://<site>.atlassian.net/rest/api/3/...`). OAuth 2.0 (3LO) can come later.

**Accounts:**

| Who | Credential | Jira permissions |
|-----|-----------|------------------|
| Lead | Admin token (or a project-admin user) | Browse, assign, create, transition, edit and comment across the project |
| Each worker | Its own Jira user plus API token | Browse, transition *own* issues, comment, log work. It **cannot** assign. |

> Each agent account is a real Jira user and uses a licensed seat. The cheaper option is described in [§13](#13-open-questions-and-risks): one shared "bot" account with a `crew-agent:<name>` label or custom field marking ownership.

**Worker tools (`crew-mcp`, scoped to the agent's own token):**

| Tool | Jira call |
|------|-----------|
| `jira_my_tasks(status?)` | JQL `assignee = currentUser() AND project = X AND statusCategory != Done ORDER BY priority DESC, rank` |
| `jira_get(key)` | Issue, description, acceptance criteria, attachments, links, comments |
| `jira_start(key)` | Transition to *In Progress*, create the worktree and branch, record the start time |
| `jira_comment(key, body)` | Progress notes, questions and the PR link |
| `jira_transition(key, to)` | Limited to allowed moves (e.g. In Progress → In Review) |
| `jira_log_work(key, minutes)` | Optional time tracking |

**Lead tools (scoped to the admin token):**

| Tool | Purpose |
|------|---------|
| `jira_backlog(jql?)` | Unassigned or ready issues |
| `jira_assign(key, agent)` | Maps the agent name to the Jira `accountId`, assigns the issue, and tells the agent |
| `jira_create(...)` / `jira_split(key, subtasks[])` | Break epics or stories into agent-sized tasks |
| `jira_reprioritize(...)` | Rank and priority changes |

**Sync:** Crew polls every 60s with `updated >= -2m` JQL. Jira webhooks can be added where the user can expose an endpoint. All results are cached in SQLite so the UI Board works offline.

**Mapping:** you can configure how Jira statuses map to Crew states, since every workflow has different status names.

### 4.7 The Lead agent (dispatcher)

The Lead is a Claude Code CLI with a planner persona and the admin-scoped tools. Its loop:

1. **Survey:** `jira_backlog()`, `list_agents()`, and each agent's load, skills and recent history.
2. **Decide:** match tasks to agents by role or skills (`frontend`, `backend`, `qa`), current load, file areas that would conflict (keep two agents out of the same module), and dependencies (`blocks`/`is blocked by` links).
3. **Assign:** `jira_assign(key, agent)`, which also sends a message: *"@nova, you have PROJ-123. Context: … Talk to @orion about the API shape."*
4. **Coordinate:** answer questions, unblock agents, rebalance stalled work, and request reviews.
5. **Report:** post a daily or periodic summary to the human (and optionally Slack). It covers what's done, in progress and blocked, plus cost.

**Dispatch modes** (a project setting):
- `manual`: the Lead *proposes* assignments and the human approves each one in the UI.
- `assisted`: the Lead auto-assigns low-risk tasks (labels such as `crew-auto`) and asks about the rest.
- `autonomous`: the Lead assigns everything within budget and WIP limits.

**WIP limit:** one active task per worker by default. A worker that finishes asks the Lead for more (`request_work()`), or picks up the next issue already assigned to it.

### 4.8 Secrets and credentials

- Stored in the **OS keychain** (libsecret, macOS Keychain or Windows Credential Manager) through `@napi-rs/keyring`. SQLite keeps only references.
- Never written into prompts, persona files, `mcp.json` or agent env vars. Only the Hub process reads them.
- The Anthropic auth for each `claude` process uses the user's normal Claude Code login, or an `ANTHROPIC_API_KEY` set per agent so that cost can be split.
- Rotate or revoke from the Settings screen. Revoking takes effect at once because all calls go through the Hub.

### 4.9 Hub API (Express)

The Hub runs on `127.0.0.1:34596` and the Next.js UI runs on `127.0.0.1:34597` in development. These uncommon ports avoid clashing with your own dev servers. Crew checks that the program on its port really is Crew (`/health` answers `"app": "crew-hub"`), and stops with a clear message if another program holds it. In production the Hub can serve the UI's static build itself. Every request carries the per-install token from `~/.crew/token`.

**REST** (implemented; all need `Authorization: Bearer <token>`):

```text
GET    /api/health
GET    /api/projects                         POST   /api/projects             { repoPath, name?, baseBranch? }
GET    /api/projects/:id                     DELETE /api/projects/:id
POST   /api/projects/:id/stop-all            (kill switch)
GET    /api/projects/:id/conflicts           (files changed by more than one agent)
POST   /api/projects/:id/agents              { handle, role, isLead?, model?, subagentModel?, permissionMode?, skills?, jira?: { email, token } }
PATCH  /api/agents/:id                       { role?, isLead?: true, model?, subagentModel?, permissionMode?, skills?, personaNotes?, taskKey?,
                                               claudeBin?, claudeConfigDir? }   (Claude settings: local only, validated)
DELETE /api/agents/:id
POST   /api/agents/:id/start                 { fresh? }   409 if a developer in a Jira project has no Jira account; with
                                                          autoPickTasks it starts the developer's next assigned issue
POST   /api/agents/:id/stop                  POST   /api/agents/:id/restart
GET    /api/agents/:id/diff
GET    /api/projects/:id/messages            POST   /api/projects/:id/messages  { to, body, urgent? }  (as the human)
GET    /api/audit
POST   /api/projects/:id/open                ensure the Lead exists and start it (called when you select a project)
GET    /api/claude/installations             Claude Code installs found on this machine (?refresh=1 to rescan)
GET    /api/projects/:id/branches            branches, suggested main branch, the Project Manager's branch
POST   /api/projects/:id/reset               { settings?, agents?, jira?, history? }  (code is never touched)
GET    /api/projects/:id/reviews             POST /api/reviews/:id/answer { option?, message? }
POST   /api/reviews/:id/analyze              POST /api/reviews/:id/dismiss { note? }
POST   /api/claude/check                     { path?, configDir? }  validate a Claude Code path / config folder
PATCH  /api/projects/:id                     { name?, baseBranch?, settings? }   (written to crew.json)
POST   /api/projects/:id/config/reload       re-read crew.json
GET    /api/projects/:id/skills              Claude skills available in the project + which agents use them
PUT    /api/projects/:id/jira                { site, projectKey, email, token? }  connect Jira (Lead's admin account)
DELETE /api/projects/:id/jira
GET    /api/projects/:id/tasks               cached Jira issues     POST /api/projects/:id/tasks/sync
POST   /api/projects/:id/tasks/:key/assign   { agentId | null }    (as the human)
PUT    /api/agents/:id/jira                  { email, token }      connect an agent's own Jira account
DELETE /api/agents/:id/jira
```

**Internal** (agent processes only; `x-crew-agent-token`, browsers rejected):

```text
GET    /internal/manifest         which tools this agent gets (lead / Jira)
POST   /internal/mcp/:tool        list_agents · send_message · ask · reply · broadcast · read_inbox · request_review · notify_human
                                  developers: jira_next_task · jira_my_tasks · jira_start · jira_get · jira_comment · jira_transition
                                  Project Manager: jira_backlog · jira_assign · jira_create · jira_get · jira_comment · jira_transition
POST   /internal/hooks/:event     SessionStart · UserPromptSubmit · PostToolUse · Notification · Stop · SessionEnd
```

**WebSocket `/ws`**, which multiplexes these channels:

| Channel | Direction | Payload |
|---------|-----------|---------|
| `pty:<handle>` | both | terminal output to the UI, keystrokes back to the Hub, resize events |
| `status` | Hub → UI | agent status, current task, token and cost counters |
| `messages` | Hub → UI | new agent-to-agent messages for the Comms view |
| `browser:<handle>` | both | screencast frames to the UI, mouse and keyboard input when the human takes over |
| `approvals` | Hub → UI | new approval requests |
| `tasks` | Hub → UI | Jira sync updates for the Board |

---

## 5. Task lifecycle, end to end

```mermaid
sequenceDiagram
  participant H as Human
  participant L as Lead @atlas
  participant Hub
  participant J as Jira
  participant W as Worker @nova
  participant R as Reviewer @vega

  L->>Hub: jira_backlog()
  Hub->>J: JQL (admin token)
  L->>Hub: jira_assign(PROJ-123, nova)
  Hub->>J: PUT assignee = nova.accountId
  Hub-->>W: 📨 "You've got PROJ-123"
  W->>Hub: jira_start(PROJ-123)
  Hub->>J: transition → In Progress (nova's token)
  Hub->>Hub: git worktree add crew/nova/PROJ-123
  Note over W: restarts in new worktree, implements, runs tests,<br/>uses browser to verify UI
  W->>Hub: ask(@orion, "API response shape?")
  W->>Hub: open_pr(PROJ-123)
  Hub->>J: comment PR link, transition → In Review
  W->>Hub: request_review(@vega, branch)
  R-->>W: review comments
  H->>H: approves / merges (gate)
  Hub->>J: transition → Done
  Hub->>Hub: remove worktree, archive branch
```

**Gates where the human must approve (configurable):** merging to the base branch, force push, deleting branches, running commands outside the worktree, any production or deploy command, creating Jira issues in `autonomous` mode above N per hour, and spending past the budget.

---

## 6. Data model

SQLite at `~/.crew/crew.db`:

```text
projects        (id, name, repo_path, base_branch, jira_site, jira_project_key, settings_json)
agents          (id, project_id, handle, role, persona_path, color, jira_account_id,
                 jira_secret_ref, browser_profile, permission_profile, is_lead, model)
sessions        (id, agent_id, claude_session_id, worktree_id, pid, status, started_at, ended_at)
tasks           (id, project_id, key, source[jira|local], title, status, assignee_agent_id,
                 priority, jira_updated_at, raw_json)
worktrees       (id, agent_id, task_id, path, branch, port_base, state, created_at, removed_at)
messages        (id, project_id, from_agent, to_agent|channel, kind[dm|ask|reply|broadcast|system],
                 reply_to, body, priority, created_at, delivered_at, read_at)
file_claims     (id, agent_id, glob, task_id, created_at, released_at)
usage           (id, session_id, input_tokens, output_tokens, cost_usd, ts)
audit_log       (id, actor, action, target, payload_json, ts)
```

---

## 7. Configuration

Each project gets a `crew.yaml` (it can live in the repo or under `~/.crew/projects/`):

```yaml
project: shop-web
repo: ~/code/shop-web
base_branch: main

worktrees:
  root: ~/.crew/worktrees/shop-web
  copy: [".env.local"]
  setup: ["pnpm install --frozen-lockfile"]
  ports_per_agent: 10

jira:
  site: acme.atlassian.net
  project: SHOP
  dispatch_mode: assisted        # manual | assisted | autonomous
  status_map:
    todo: ["To Do", "Ready"]
    in_progress: ["In Progress"]
    review: ["In Review", "Code Review"]
    done: ["Done"]

agents:
  - handle: atlas
    role: lead
    lead: true
    jira_credential: jira-admin   # keychain reference
    model: claude-opus-5-5
  - handle: nova
    role: frontend
    skills: [react, css, playwright]
    jira_credential: jira-nova
    browser: { headless: false, allow_domains: ["localhost", "*.acme.dev"] }
  - handle: orion
    role: backend
    skills: [node, postgres]
    jira_credential: jira-orion
  - handle: vega
    role: reviewer
    jira: false

budgets:
  per_agent_daily_usd: 20
  project_daily_usd: 80

gates:
  merge_to_base: human
  force_push: deny
  outside_worktree_commands: ask
```

---

## 8. More features

Beyond the core requirements, these features will be needed or would add a lot of value. They are grouped and ranked by priority (P0 means v1 needs it).

### Safety and control
- **P0 Kill switch:** "Pause all agents" and per-agent stop, from the UI or a global hotkey.
- **P0 Permission profiles:** for example "read-only explorer", "worker (worktree only)" and "lead (no code edits)", mapped to Claude Code allow/deny rules.
- **P0 Human approval gates** for risky actions (see §5), shown as a queue in the UI with browser notifications.
- **P0 Budgets:** token and cost caps per agent, per day and per project. An agent that hits its cap pauses.
- **P1 Sandboxing:** optionally run each agent in a container or devcontainer for stronger isolation than worktrees.
- **P1 Audit log** that can be exported, covering every tool call, message, Jira change and git push.

### Code workflow
- **P0 PR creation:** `open_pr` through `gh` or `glab`, with the PR body generated from the Jira issue and the diff. CI status is shown in the pane.
- **P0 Diff viewer** per worktree, with "open in VS Code / Cursor" buttons.
- **P1 Reviewer agent role:** reviews PRs from other agents before the human sees them, using a review checklist.
- **P1 CI feedback loop:** when CI fails on an agent's PR, the logs go back to that agent automatically.
- **P1 Merge-conflict assistant:** when the base branch moves, the owning agent rebases its own worktree.
- **P2 Stacked tasks:** one agent builds on another agent's unmerged branch when there are dependencies.

### Coordination
- **P0 Shared project notes ("team memory"):** a markdown knowledge board (decisions, API contracts, conventions) that all agents can read and append to through `notes_read` and `notes_append`.
- **P1 Channels** (`#backend`, `#qa`) and @mentions in the Comms view.
- **P1 Templates and roles:** saved personas (Frontend, Backend, QA, Docs, Security reviewer) that you can spin up with one click.
- **P1 Skill-based routing:** the Lead uses each agent's skills, past success on similar tickets and file ownership (CODEOWNERS).
- **P2 Standups:** each agent writes an end-of-day summary, which the Lead compiles and posts to Jira or Slack.

### Observability
- **P0 Status and cost header** on each pane, plus a project-wide dashboard (throughput, tokens, cost per task, blocked time).
- **P1 Session replay:** scrub through an agent's terminal history and browser recording.
- **P1 Stuck detection** with a suggested action (nudge, restart, reassign).

### Integrations
- **P1 GitHub or GitLab Issues and Linear** as other task sources, behind the same `TaskSource` interface as Jira.
- **P1 Slack or Teams:** notifications, plus messaging an agent from Slack (`/crew @nova status`).
- **P2 Calendar-aware scheduling:** "run the agents overnight" with a morning report.

### Platform
- **P1 `crew` CLI** that talks to the same Hub, for headless servers and scripting.
- **P2 Remote agents:** Hub-to-Hub over SSH or WebSocket, so agents can run on a beefier machine or in the cloud.
- **P2 Multi-repo projects:** one task touching a frontend repo and a backend repo, with paired worktrees.
- **P2 Plugin system** for custom tools, task sources and gates.

---

## 9. Security model

| Threat | Mitigation |
|--------|-----------|
| An agent leaks a Jira or API token (for example after prompt injection from a web page or ticket) | Tokens live only in the Hub. Agents get scoped MCP tools, not credentials. |
| A worker assigns itself or others arbitrary issues | Worker tokens lack the assign permission. `jira_assign` exists only on the Lead's MCP server. |
| An agent damages the main checkout | Agents run in worktrees. Permission profile denies writes outside the worktree. Base-branch push is gated. |
| A malicious web page drives the agent | Per-agent domain allowlist, isolated browser profiles, no saved passwords, and a gate on form submissions to unknown domains. |
| Agents loop or burn money | Budgets, message rate limits, loop and deadlock detection, kill switch. |
| An agent tampers with another agent | Each agent's MCP session token is bound to its identity. Agents can only message others, not control them. |
| Local attacker reads state | Secrets are in the OS keychain. The Hub binds only to `127.0.0.1`. |
| An agent reads Crew's own token (`~/.crew/token`) and calls the API as the human | **Known gap in v0.1.** Agent settings deny `Read`/`Edit` on Crew's state, but that's advisory: a Bash command can still read the file. Real isolation needs agents in a sandbox or container (see §8). |
| A web page you visit calls the Hub on localhost (CSRF, DNS rebinding) | Every REST and WebSocket request needs a random per-install token. The Hub checks the `Host` and `Origin` headers and rejects anything that isn't the Crew UI. |

---

## 10. Tech stack

| Layer | Choice | Why |
|-------|--------|-----|
| Desktop shell | **Electron** (main process in plain JS, sandboxed preload) | Native window, folder picker, notifications. Starts the Hub as a separate Node process. |
| UI | **Next.js** (App Router, React, Tailwind) running inside Electron | Team already knows it. **UI only**: static export, no API routes. |
| Backend (Hub) | **Node.js + Express 5** | Team already knows it. REST for CRUD, with the `ws` package on the same HTTP server for streaming. |
| Everything else | **Plain Node.js** modules and scripts, no framework | Worktree manager, hook script, MCP server, CLI |
| Language | TypeScript, run directly by Node (type stripping), no build step for backend code | Types shared with the UI through `packages/shared` |
| Terminals | **xterm.js** (UI) + **@lydell/node-pty** (Hub) | Prebuilt node-pty, so no C++ compiler is needed |
| Agent ↔ Hub | **MCP** (`@modelcontextprotocol/sdk`, stdio server that forwards to the Hub over HTTP) + Claude Code **hooks** | Supported extension points only; verified against Claude Code 2.1 |
| UI ↔ Hub | Express REST (`/api/...`) + WebSocket (`/ws`) with typed frames from `packages/shared` | The `crew` CLI uses the same API |
| Storage | **SQLite** via Node's built-in `node:sqlite` | No native module; numbered migrations |
| Git | `git` CLI through `execFile` | Worktree support is best in the real CLI |
| Validation | zod | Express handlers and MCP tool inputs |
| Monorepo | pnpm workspaces | |
| Tests | `node:test`, new tests in plain JS; a fake `claude` binary and a fake Jira server for integration tests | |
| Browser *(planned)* | **Playwright MCP** / **Chrome DevTools MCP** + CDP screencast | Isolated profiles, live view |
| Jira | REST v3 (`/search/jql`) with a thin client built on `fetch` | No heavy SDK needed |
| Secrets | `@napi-rs/keyring` (OS keychain), file fallback | Only the Hub reads tokens |

---

## 11. Repository layout

```text
autonomous-ai-agents/
├── apps/
│   ├── desktop/            # Electron main (main.mjs) + preload bridge (preload.cjs)
│   ├── web/                # Next.js UI rendered in the Electron window. No API routes.
│   ├── hub/                # Express server: REST + WebSocket, agent lifecycle, messaging
│   └── cli/                # `crew` command-line client (plain Node)
├── packages/               # plain Node.js modules, no framework
│   ├── mcp-server/         # crew MCP tools, run by each agent's claude over stdio
│   ├── hooks/              # script that Claude Code hooks call (status + message delivery)
│   ├── git-worktrees/      # worktree manager, diffs, changed files for the conflict radar
│   ├── db/                 # node:sqlite schema + migrations
│   ├── shared/             # types, WebSocket protocol, paths, Hub client
│   ├── jira/               # Jira Cloud REST v3 client, ADF↔text, and a fake Jira server for tests
│   ├── skills/             # finds Claude skills: repo, ~/.claude, claude.ai-synced, plugins
│   └── browser/            # (planned) per-agent browser profiles, CDP screencast
├── personas/               # system-prompt templates: worker.md, lead.md
├── scripts/dev.ts          # `pnpm dev`: Hub + Next.js + Electron
└── docs/
```

---

## 12. Roadmap

| Milestone | Scope | Exit criteria |
|-----------|-------|---------------|
| ✅ **M0: Spikes** | Prove the risky bits: (a) deliver a message into a running `claude` through hooks and PTY, (b) per-agent MCP identity, (c) a CDP screencast into a canvas | (a) and (b) verified with real Claude Code; (c) moves to M5 |
| ✅ **M1: Multi-terminal and worktrees** | Next.js UI + Express Hub, project folder picker, create or rename agents, N `claude` panes, worktree per agent, resume on restart | 3 named agents run side by side in separate worktrees |
| ✅ **M2: Messaging** | `crew-mcp` with `list_agents`, `send_message`, `ask`, `reply`, `broadcast`, inbox hooks, Comms view, loop guard | Two agents agree on an API contract over messages without a human relaying |
| ✅ **M3: Jira** | Keychain secrets, per-agent Jira creds, worker tools, sync, Board view | A worker picks its assigned issue, moves it to In Progress, and comments a PR link |
| 🟡 **M4: Lead and dispatch** (Lead, tools, auto-start done; approval modes and WIP limits to do) | Lead persona, admin tools, dispatch modes, WIP limits, approval queue | The Lead distributes 5 backlog tickets across 3 workers in `assisted` mode |
| **M5: Browser** | Per-agent profiles, browser MCP wiring, live view, takeover, allowlists | A frontend agent verifies its change in a browser, and the human watches live |
| **M6: Hardening** | Budgets, kill switch, watchdog, audit log, PR creation, CI feedback, one-command install (`npx crew` starts the Hub and opens the UI) | Dogfood: Crew agents ship Crew features for one week |
| **Later** | Reviewer agent, Slack, Linear or GitHub Issues, containers, remote agents | |

---

## 13. Open questions and risks

1. **Jira seats:** one Jira user per agent costs one licence each. *Alternative:* a single bot account, with ownership tracked by a custom field or label (`crew-agent: nova`). The Hub then enforces "workers only see their own issues". This is cheaper but loses the native Jira assignee. **Decision needed.** Today each worker needs its own Jira account to use the Jira tools. Workers without one get their tasks from the Lead by message.
2. **Message injection reliability:** verified against Claude Code 2.1: `SessionStart`/`UserPromptSubmit`/`PostToolUse` extra context and `Stop` blocking all work, and an idle agent woken by a typed nudge answers through the crew tools. Remaining edge cases: (a) the nudge is typed into the input box, so a half-written human draft left there would be sent with it; (b) if the nudge isn't submitted, the Hub presses Enter once more, then marks the agent "Needs you".
   **Agents started from inside Claude Code** inherit session markers (`CLAUDE_CODE_CHILD_SESSION`, messaging tokens…). The Hub strips them; without that, transcripts aren't saved and resume breaks.
   **Folder trust:** Claude Code asks once per repository; the human answers it in the agent's terminal.
3. **Overlap with Claude Code's own multi-agent features:** Claude Code keeps gaining native subagent and team features. Before building the message bus, check what the current version provides, and reuse or interoperate with it rather than duplicate it.
4. **Rate limits:** several agents on one Claude subscription share its usage limits. Support per-agent API keys and show limit hits clearly.
5. **Lead quality:** dispatch decisions are only as good as the ticket descriptions. Consider a "ticket readiness" check the Lead runs before assigning, which asks the human to clarify vague tickets.
6. **Windows support:** node-pty and worktrees work on Windows, but paths and port handling need testing. Linux and macOS come first.
7. **Name:** "Crew" is a working name. Check for conflicts before publishing.

---

*Status: v0.1. M0–M1 done, M2 built. Next: a real two-agent trial, then Jira (M3).
