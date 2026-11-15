// In-memory stand-in for the parts of Jira Cloud REST v3 that Crew uses.
// Enforces the same rules Crew relies on: basic auth, only admins can assign
// and create, and non-admins can only transition or comment on their own issues.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { textToAdf } from '../adf.ts';

export interface FakeUser {
  email: string;
  token: string;
  accountId: string;
  displayName: string;
  admin?: boolean;
}

interface FakeIssue {
  key: string;
  summary: string;
  description: string;
  status: string;
  assignee: string | null;
  priority: string;
  issueType: string;
  labels: string[];
  updated: string;
  comments: { author: string; body: unknown; created: string }[];
}

const STATUSES: Record<string, 'new' | 'indeterminate' | 'done'> = {
  'To Do': 'new',
  'In Progress': 'indeterminate',
  'In Review': 'indeterminate',
  Done: 'done',
};

export class FakeJira {
  users: FakeUser[];
  projectKey: string;
  issues = new Map<string, FakeIssue>();
  requests: { method: string; path: string; user: string | null }[] = [];
  private server: Server;
  private seq = 0;
  url = '';

  constructor(opts: { projectKey?: string; users: FakeUser[] }) {
    this.projectKey = opts.projectKey ?? 'SHOP';
    this.users = opts.users;
    this.server = createServer((req, res) => this.handle(req, res).catch((e) => this.send(res, 500, { errorMessages: [String(e)] })));
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }

  addIssue(i: Partial<FakeIssue> & { summary: string }): string {
    const key = `${this.projectKey}-${++this.seq}`;
    this.issues.set(key, {
      key,
      description: '',
      status: 'To Do',
      assignee: null,
      priority: 'Medium',
      issueType: 'Task',
      labels: [],
      comments: [],
      updated: new Date().toISOString(),
      ...i,
    });
    return key;
  }

  private send(res: ServerResponse, status: number, body?: unknown) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  }

  private user(req: IncomingMessage): FakeUser | null {
    const h = String(req.headers.authorization ?? '');
    if (!h.startsWith('Basic ')) return null;
    const [email, token] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    return this.users.find((u) => u.email === email && u.token === token) ?? null;
  }

  private raw(i: FakeIssue, fields?: string[]) {
    const a = i.assignee ? this.users.find((u) => u.accountId === i.assignee) : null;
    const all: Record<string, unknown> = {
      summary: i.summary,
      status: { name: i.status, statusCategory: { key: STATUSES[i.status] } },
      assignee: a ? { accountId: a.accountId, displayName: a.displayName } : null,
      priority: { name: i.priority },
      issuetype: { name: i.issueType },
      labels: i.labels,
      updated: i.updated,
      description: i.description ? textToAdf(i.description) : null,
      comment: {
        comments: i.comments.map((c) => ({ author: { displayName: c.author }, body: c.body, created: c.created })),
      },
      issuelinks: [],
      parent: null,
    };
    const f = fields ? Object.fromEntries(Object.entries(all).filter(([k]) => fields.includes(k))) : all;
    return { key: i.key, fields: f };
  }

  private async body(req: IncomingMessage): Promise<any> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const t = Buffer.concat(chunks).toString();
    return t ? JSON.parse(t) : {};
  }

  /** Supports the JQL Crew generates: project, assignee = currentUser()/accountId/EMPTY, statusCategory, key in (...). */
  private match(jql: string, i: FakeIssue, u: FakeUser): boolean {
    const q = jql.replace(/ORDER BY.*$/i, '');
    if (/assignee\s*=\s*currentUser\(\)/i.test(q) && i.assignee !== u.accountId) return false;
    if (/assignee\s+is\s+EMPTY/i.test(q) && i.assignee) return false;
    const notDone = /statusCategory\s*!=\s*Done/i.test(q);
    const orUpdated = /OR\s+updated/i.test(q);
    if (notDone && !orUpdated && STATUSES[i.status] === 'done') return false;
    return true;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const u = this.user(req);
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    this.requests.push({ method: req.method ?? '', path, user: u?.email ?? null });
    if (!u) return this.send(res, 401, { errorMessages: ['Unauthorized'] });

    let m: RegExpMatchArray | null;
    if (req.method === 'GET' && path === '/rest/api/3/myself') {
      return this.send(res, 200, { accountId: u.accountId, displayName: u.displayName, emailAddress: u.email });
    }
    if (req.method === 'GET' && (m = path.match(/^\/rest\/api\/3\/project\/([^/]+)$/))) {
      if (m[1] !== this.projectKey) return this.send(res, 404, { errorMessages: ['No project could be found'] });
      return this.send(res, 200, { id: '10000', key: this.projectKey, name: 'Shop' });
    }
    if (req.method === 'POST' && path === '/rest/api/3/search/jql') {
      const b = await this.body(req);
      const all = [...this.issues.values()].filter((i) => this.match(b.jql ?? '', i, u));
      return this.send(res, 200, { issues: all.slice(0, b.maxResults ?? 50).map((i) => this.raw(i, b.fields)), isLast: true });
    }
    if (req.method === 'POST' && path === '/rest/api/3/issue') {
      if (!u.admin) return this.send(res, 403, { errorMessages: ['You do not have permission to create issues'] });
      const b = await this.body(req);
      const key = this.addIssue({ summary: b.fields.summary, issueType: b.fields.issuetype?.name ?? 'Task', labels: b.fields.labels ?? [] });
      return this.send(res, 201, { key });
    }
    if ((m = path.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/[a-z]+)?$/))) {
      const issue = this.issues.get(decodeURIComponent(m[1]!));
      if (!issue) return this.send(res, 404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
      const sub = m[2];
      const own = u.admin || issue.assignee === u.accountId;
      if (req.method === 'GET' && !sub) return this.send(res, 200, this.raw(issue));
      if (req.method === 'PUT' && sub === '/assignee') {
        if (!u.admin) return this.send(res, 403, { errorMessages: ['You do not have permission to assign issues.'] });
        const b = await this.body(req);
        issue.assignee = b.accountId ?? null;
        issue.updated = new Date().toISOString();
        return this.send(res, 204);
      }
      if (req.method === 'GET' && sub === '/transitions') {
        return this.send(res, 200, {
          transitions: Object.keys(STATUSES)
            .filter((s) => s !== issue.status)
            .map((s, n) => ({ id: String(11 + n), name: s, to: { name: s, statusCategory: { key: STATUSES[s] } } })),
        });
      }
      if (req.method === 'POST' && sub === '/transitions') {
        if (!own) return this.send(res, 403, { errorMessages: ['You do not have permission to transition this issue.'] });
        const b = await this.body(req);
        const target = Object.keys(STATUSES).filter((s) => s !== issue.status)[Number(b.transition?.id) - 11];
        if (!target) return this.send(res, 400, { errorMessages: ['Invalid transition'] });
        issue.status = target;
        issue.updated = new Date().toISOString();
        return this.send(res, 204);
      }
      if (req.method === 'POST' && sub === '/comment') {
        if (!own) return this.send(res, 403, { errorMessages: ['You do not have permission to comment.'] });
        const b = await this.body(req);
        issue.comments.push({ author: u.displayName, body: b.body, created: new Date().toISOString() });
        return this.send(res, 201, { id: String(issue.comments.length) });
      }
    }
    return this.send(res, 404, { errorMessages: [`Fake Jira: no route for ${req.method} ${path}`] });
  }
}
