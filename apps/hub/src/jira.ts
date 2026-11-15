import type { CrewDb, TaskInput } from '@crew/db';
import { JiraClient, JiraError } from '@crew/jira';
import { channels } from '@crew/shared';
import type { Agent, Project } from '@crew/shared/types';
import { HttpError, type AgentManager } from './agents.ts';
import type { Bus } from './bus.ts';
import { SYSTEM, type Messaging } from './messaging.ts';
import { secretRefs, type SecretStore } from './secrets.ts';

const SYNC_EVERY_MS = 60_000;

interface SyncState {
  syncedAt: string;
  error: string | null;
}

/** Owns Jira credentials and the task cache. Agents reach it only through tools. */
export class JiraService {
  private db: CrewDb;
  private bus: Bus;
  private secrets: SecretStore;
  private agents: AgentManager;
  private messaging: Messaging;
  private state = new Map<string, SyncState>();
  private timer: NodeJS.Timeout | null = null;
  private syncing = new Map<string, Promise<void>>();

  constructor(db: CrewDb, bus: Bus, secrets: SecretStore, agents: AgentManager, messaging: Messaging) {
    this.db = db;
    this.bus = bus;
    this.secrets = secrets;
    this.agents = agents;
    this.messaging = messaging;
  }

  // ---- clients ----------------------------------------------------------------

  adminClient(project: Project): JiraClient {
    if (!project.jira) throw new HttpError(400, 'Jira is not connected for this project.');
    const token = this.secrets.get(secretRefs.projectAdmin(project.id));
    if (!token) throw new HttpError(400, "The Lead's Jira API token is missing. Reconnect Jira in project settings.");
    return new JiraClient({ site: project.jira.site, email: project.jira.adminEmail, token });
  }

  agentClient(agent: Agent): JiraClient {
    const project = this.db.getProject(agent.projectId)!;
    if (!project.jira) throw new HttpError(400, 'Jira is not connected for this project.');
    if (!agent.jira) {
      throw new HttpError(400, `@${agent.handle} has no Jira account connected. Ask the human to connect one in your agent settings.`);
    }
    const token = this.secrets.get(secretRefs.agentJira(agent.id));
    if (!token) throw new HttpError(400, `@${agent.handle}'s Jira API token is missing. Ask the human to reconnect it.`);
    return new JiraClient({ site: project.jira.site, email: agent.jira.email, token });
  }

  /**
   * Every agent acts with its own Jira account when it has one. The Project
   * Manager (Lead) falls back to the project's admin account; developers can't.
   */
  clientFor(agent: Agent): JiraClient {
    if (agent.jira) return this.agentClient(agent);
    if (agent.isLead) return this.adminClient(this.db.getProject(agent.projectId)!);
    return this.agentClient(agent); // throws a clear "no Jira account" error
  }

  // ---- configuration ------------------------------------------------------------

  async configureProject(projectId: string, c: { site: string; projectKey: string; email: string; token?: string | null }) {
    const project = this.db.getProject(projectId);
    if (!project) throw new HttpError(404, 'Project not found');
    const ref = secretRefs.projectAdmin(projectId);
    const token = c.token?.trim() || this.secrets.get(ref);
    if (!token) throw new HttpError(400, 'An API token is required.');
    const client = new JiraClient({ site: c.site, email: c.email.trim(), token });
    const me = await client.myself();
    const jp = await client.getProject(c.projectKey.trim().toUpperCase());
    this.secrets.set(ref, token);
    const updated = this.db.setProjectJira(projectId, {
      site: client.site,
      projectKey: jp.key,
      adminEmail: c.email.trim(),
      adminAccountId: me.accountId,
      adminName: me.displayName,
    })!;
    this.db.audit('human', 'jira.project.connect', projectId, { site: client.site, projectKey: jp.key });
    await this.sync(projectId).catch(() => undefined);
    return { project: updated, jiraProjectName: jp.name, connectedAs: me.displayName };
  }

  disconnectProject(projectId: string) {
    this.secrets.delete(secretRefs.projectAdmin(projectId));
    for (const a of this.db.listAgents(projectId)) this.disconnectAgent(a.id);
    this.state.delete(projectId);
    this.db.audit('human', 'jira.project.disconnect', projectId);
    return this.db.setProjectJira(projectId, null);
  }

  async connectAgent(agentId: string, c: { email: string; token: string }) {
    const agent = this.db.getAgent(agentId);
    if (!agent) throw new HttpError(404, 'Agent not found');
    const project = this.db.getProject(agent.projectId)!;
    if (!project.jira) throw new HttpError(400, 'Connect Jira for the project first.');
    const client = new JiraClient({ site: project.jira.site, email: c.email.trim(), token: c.token.trim() });
    const me = await client.myself();
    const other = this.db.agentByJiraAccount(project.id, me.accountId);
    if (other && other.id !== agentId) throw new HttpError(409, `That Jira account is already used by @${other.handle}.`);
    this.secrets.set(secretRefs.agentJira(agentId), c.token.trim());
    const updated = this.db.setAgentJira(agentId, { email: c.email.trim(), accountId: me.accountId, displayName: me.displayName })!;
    this.db.audit('human', 'jira.agent.connect', agentId, { accountId: me.accountId });
    this.agents.publish(agentId);
    this.publishTasks(project.id);
    return updated;
  }

  disconnectAgent(agentId: string) {
    this.secrets.delete(secretRefs.agentJira(agentId));
    const a = this.db.setAgentJira(agentId, null);
    if (a) this.agents.publish(agentId);
    return a;
  }

  // ---- sync -----------------------------------------------------------------------

  start() {
    const tick = () => {
      for (const p of this.db.listProjects()) if (p.jira) this.sync(p.id).catch(() => undefined);
    };
    setTimeout(tick, 2000).unref();
    this.timer = setInterval(tick, SYNC_EVERY_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  syncState(projectId: string): SyncState {
    return this.state.get(projectId) ?? { syncedAt: '', error: null };
  }

  publishTasks(projectId: string) {
    const s = this.syncState(projectId);
    this.bus.publish(channels.project(projectId), {
      t: 'tasks',
      projectId,
      tasks: this.db.listTasks(projectId),
      syncedAt: s.syncedAt,
      error: s.error,
    });
  }

  /** Pulls open (and recently closed) issues into the cache. Concurrent calls share one run. */
  sync(projectId: string): Promise<void> {
    const running = this.syncing.get(projectId);
    if (running) return running;
    const p = this.doSync(projectId).finally(() => this.syncing.delete(projectId));
    this.syncing.set(projectId, p);
    return p;
  }

  private async doSync(projectId: string) {
    const project = this.db.getProject(projectId);
    if (!project?.jira) return;
    try {
      const client = this.adminClient(project);
      const issues = await client.search(
        `project = "${project.jira.projectKey}" AND (statusCategory != Done OR updated >= -14d) ORDER BY updated DESC`,
        300,
      );
      const rows: TaskInput[] = issues.map((i) => ({
        key: i.key,
        summary: i.summary,
        status: i.status,
        statusCategory: i.statusCategory,
        assigneeAccountId: i.assigneeAccountId,
        assigneeName: i.assigneeName,
        priority: i.priority,
        issueType: i.issueType,
        labels: i.labels,
        url: i.url,
        updatedAt: i.updated,
      }));
      const firstSync = !this.state.has(projectId);
      const before = this.db.replaceTasks(projectId, rows);
      this.state.set(projectId, { syncedAt: new Date().toISOString(), error: null });

      // Someone assigned an issue to an agent directly in Jira: tell the agent.
      if (!firstSync) {
        for (const r of rows) {
          if (!r.assigneeAccountId || r.statusCategory === 'done') continue;
          if (before.has(r.key) && before.get(r.key) === r.assigneeAccountId) continue;
          const agent = this.db.agentByJiraAccount(projectId, r.assigneeAccountId);
          if (!agent) continue;
          this.messaging.send({
            projectId,
            from: SYSTEM,
            to: agent.handle,
            kind: 'system',
            body: `You were assigned ${r.key} in Jira: "${r.summary}". When you're free, call jira_start("${r.key}") to begin.`,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof JiraError || err instanceof HttpError ? err.message : String(err);
      this.state.set(projectId, { syncedAt: this.syncState(projectId).syncedAt, error: msg });
    }
    this.publishTasks(projectId);
  }
}
