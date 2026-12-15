import { adfToText, textToAdf } from './adf.ts';

export type StatusCategory = 'new' | 'indeterminate' | 'done';

export interface JiraUser {
  accountId: string;
  displayName: string;
  emailAddress?: string;
}

export interface JiraIssueSummary {
  key: string;
  summary: string;
  status: string;
  statusCategory: StatusCategory;
  assigneeAccountId: string | null;
  assigneeName: string | null;
  priority: string | null;
  issueType: string | null;
  labels: string[];
  updated: string;
  url: string;
}

export interface JiraIssueDetail extends JiraIssueSummary {
  description: string;
  parent: string | null;
  links: string[];
  comments: { author: string; created: string; body: string }[];
}

export interface JiraTransition {
  id: string;
  name: string;
  to: string;
  toCategory: StatusCategory;
}

export class JiraError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface JiraCredentials {
  site: string;
  email: string;
  token: string;
}

/**
 * Accepts "acme", "acme.atlassian.net" or a full URL. Plain http is only
 * allowed for localhost (used by tests and local fakes).
 */
export function normalizeSite(input: string): string {
  let s = input.trim().replace(/\/+$/, '');
  if (!s) throw new JiraError(400, 'Jira site is required');
  if (!/^https?:\/\//.test(s)) s = 'https://' + (s.includes('.') ? s : `${s}.atlassian.net`);
  const u = new URL(s);
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !local) throw new JiraError(400, 'Jira site must use https');
  return `${u.protocol}//${u.host}`;
}

const SUMMARY_FIELDS = ['summary', 'status', 'assignee', 'priority', 'issuetype', 'labels', 'updated'];

type RawIssue = { key: string; fields: Record<string, any> };

export class JiraClient {
  readonly site: string;
  private auth: string;

  constructor(c: JiraCredentials) {
    this.site = normalizeSite(c.site);
    this.auth = 'Basic ' + Buffer.from(`${c.email}:${c.token}`).toString('base64');
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.site + path, {
        method,
        headers: {
          authorization: this.auth,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new JiraError(0, `Can't reach Jira at ${this.site}: ${(err as Error).message}`);
    }
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msgs = data && typeof data === 'object' ? [...(data.errorMessages ?? []), ...Object.values(data.errors ?? {})] : [];
      const detail = msgs.length ? msgs.join('; ') : res.statusText;
      const hint =
        res.status === 401
          ? ' (check the email and API token)'
          : res.status === 403
            ? ' (this Jira account lacks permission)'
            : '';
      throw new JiraError(res.status, `Jira ${method} ${path.split('?')[0]} failed (${res.status}): ${detail}${hint}`);
    }
    return data as T;
  }

  browseUrl(key: string) {
    return `${this.site}/browse/${key}`;
  }

  private summarize(i: RawIssue): JiraIssueSummary {
    const f = i.fields ?? {};
    return {
      key: i.key,
      summary: f.summary ?? '',
      status: f.status?.name ?? 'Unknown',
      statusCategory: (f.status?.statusCategory?.key ?? 'new') as StatusCategory,
      assigneeAccountId: f.assignee?.accountId ?? null,
      assigneeName: f.assignee?.displayName ?? null,
      priority: f.priority?.name ?? null,
      issueType: f.issuetype?.name ?? null,
      labels: f.labels ?? [],
      updated: f.updated ?? '',
      url: this.browseUrl(i.key),
    };
  }

  myself() {
    return this.req<JiraUser>('GET', '/rest/api/3/myself');
  }

  getProject(key: string) {
    return this.req<{ id: string; key: string; name: string }>('GET', `/rest/api/3/project/${encodeURIComponent(key)}`);
  }

  /** Enhanced JQL search (POST /rest/api/3/search/jql), following pagination up to `max`. */
  async search(jql: string, max = 100): Promise<JiraIssueSummary[]> {
    const out: JiraIssueSummary[] = [];
    let nextPageToken: string | undefined;
    do {
      const page = await this.req<{ issues: RawIssue[]; nextPageToken?: string; isLast?: boolean }>('POST', '/rest/api/3/search/jql', {
        jql,
        fields: SUMMARY_FIELDS,
        maxResults: Math.min(100, max - out.length),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      out.push(...page.issues.map((i) => this.summarize(i)));
      nextPageToken = page.isLast === false || (page.isLast === undefined && page.nextPageToken) ? page.nextPageToken : undefined;
    } while (nextPageToken && out.length < max);
    return out;
  }

  async getIssue(key: string): Promise<JiraIssueDetail> {
    const fields = [...SUMMARY_FIELDS, 'description', 'parent', 'issuelinks', 'comment'].join(',');
    const i = await this.req<RawIssue>('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`);
    const f = i.fields ?? {};
    const links: string[] = (f.issuelinks ?? []).map((l: any) =>
      l.outwardIssue
        ? `${l.type?.outward ?? 'relates to'} ${l.outwardIssue.key}`
        : `${l.type?.inward ?? 'relates to'} ${l.inwardIssue?.key}`,
    );
    const comments = (f.comment?.comments ?? []).map((c: any) => ({
      author: c.author?.displayName ?? 'unknown',
      created: c.created ?? '',
      body: adfToText(c.body),
    }));
    return {
      ...this.summarize(i),
      description: adfToText(f.description),
      parent: f.parent?.key ?? null,
      links,
      comments,
    };
  }

  /** accountId null unassigns. */
  async assign(key: string, accountId: string | null) {
    await this.req('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}/assignee`, { accountId });
  }

  async transitions(key: string): Promise<JiraTransition[]> {
    const r = await this.req<{ transitions: any[] }>('GET', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
    return r.transitions.map((t) => ({
      id: String(t.id),
      name: t.name,
      to: t.to?.name ?? t.name,
      toCategory: (t.to?.statusCategory?.key ?? 'indeterminate') as StatusCategory,
    }));
  }

  async transition(key: string, transitionId: string) {
    await this.req('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: transitionId } });
  }

  /** Finds the transition matching `target` by destination status or transition name, case-insensitively. */
  async findTransition(key: string, target: string): Promise<JiraTransition> {
    const want = target.trim().toLowerCase();
    const options = await this.transitions(key);
    const t =
      options.find((o) => o.to.toLowerCase() === want) ??
      options.find((o) => o.name.toLowerCase() === want) ??
      options.find((o) => o.to.toLowerCase().includes(want) || o.name.toLowerCase().includes(want));
    if (!t) {
      throw new JiraError(400, `Can't move ${key} to "${target}". Available: ${options.map((o) => `"${o.to}"`).join(', ') || 'none'}.`);
    }
    return t;
  }

  /** Moves an issue to the status named `target`. Returns the new status name. */
  async transitionTo(key: string, target: string): Promise<string> {
    const t = await this.findTransition(key, target);
    await this.transition(key, t.id);
    return t.to;
  }

  async comment(key: string, text: string) {
    await this.req('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: textToAdf(text) });
  }

  async createIssue(o: { projectKey: string; summary: string; description?: string; issueType?: string; labels?: string[] }) {
    const r = await this.req<{ key: string }>('POST', '/rest/api/3/issue', {
      fields: {
        project: { key: o.projectKey },
        summary: o.summary,
        issuetype: { name: o.issueType ?? 'Task' },
        ...(o.description ? { description: textToAdf(o.description) } : {}),
        ...(o.labels?.length ? { labels: o.labels } : {}),
      },
    });
    return r.key;
  }
}

/** Compact one-line form used in tool output. */
export function issueLine(i: JiraIssueSummary, who?: string) {
  const meta = [i.priority, i.issueType].filter(Boolean).join(', ');
  return `${i.key} [${i.status}]${meta ? ` (${meta})` : ''} ${i.summary}${who !== undefined ? ` (assignee: ${who})` : ''}`;
}

/**
 * Short form for quick lookups: the facts and a trimmed description, no links or comments.
 * Costs a fraction of `issueText`; the agent asks for the full ticket only when it needs it.
 */
export function issueBrief(i: JiraIssueDetail, maxDescription = 1200) {
  const d = i.description.trim();
  const body = d.length > maxDescription ? trimKeepingCriteria(d, maxDescription) : d || '(no description)';
  const who = i.assigneeName ?? 'unassigned';
  return `${i.key}: ${i.summary}\n${i.status} · ${i.priority ?? '-'} · ${who}\n\n${body}`;
}

/** Room kept for the acceptance criteria when a long description is trimmed. */
const MAX_CRITERIA_CHARS = 2000;
const CRITERIA_HEADING = /^[^\n]*\b(acceptance\s+criteria|definition\s+of\s+done)\b[^\n]*$/im;

/**
 * Trims a long description but keeps its acceptance criteria whole: they define "done", and Crew writes them at the
 * end of the description, which is exactly the part a plain cut drops.
 */
function trimKeepingCriteria(d: string, max: number): string {
  const more = (n: number) => `… (${n} more characters; call jira_get with full=true for everything)`;
  const sec = criteriaSection(d);
  // No criteria, or they're already inside the part a plain cut keeps.
  if (!sec || sec.end <= max) return `${d.slice(0, max)}\n${more(d.length - max)}`;
  let criteria = d.slice(sec.start, sec.end).trim();
  if (criteria.length > MAX_CRITERIA_CHARS) criteria = `${criteria.slice(0, MAX_CRITERIA_CHARS)}\n… (criteria continue; call jira_get with full=true)`;
  const head = d.slice(0, Math.min(sec.start, max)).trim();
  const left = d.length - head.length - (sec.end - sec.start);
  return [head, left > 0 ? more(left) : '', criteria].filter(Boolean).join('\n\n');
}

/** Where the "Acceptance criteria" heading and its list are: up to the first plain paragraph after the list. */
function criteriaSection(d: string): { start: number; end: number } | null {
  const m = CRITERIA_HEADING.exec(d);
  if (!m) return null;
  let pos = m.index + m[0].length;
  let items = 0;
  while (pos < d.length) {
    const nl = d.indexOf('\n', pos + 1);
    const lineEnd = nl < 0 ? d.length : nl;
    const line = d.slice(pos, lineEnd).replace(/^\n/, '');
    const isItem = /^\s*([-*•+]|\d+[.)]|\[[ xX]?\])\s+/.test(line) || (items > 0 && /^\s{2,}\S/.test(line));
    if (line.trim() && !isItem && items > 0) break;
    if (isItem) items++;
    pos = lineEnd;
  }
  return { start: m.index, end: pos };
}

/** Full text form of an issue, given to an agent when it starts the task. */
export function issueText(i: JiraIssueDetail) {
  const parts = [
    `${i.key}: ${i.summary}`,
    `Type: ${i.issueType ?? '-'} · Priority: ${i.priority ?? '-'} · Status: ${i.status}${i.labels.length ? ` · Labels: ${i.labels.join(', ')}` : ''}`,
  ];
  if (i.parent) parts.push(`Parent: ${i.parent}`);
  if (i.links.length) parts.push(`Links: ${i.links.join('; ')}`);
  parts.push(`URL: ${i.url}`, '', 'Description:', i.description || '(no description)');
  if (i.comments.length) {
    parts.push('', `Comments (latest ${Math.min(5, i.comments.length)}):`);
    for (const c of i.comments.slice(-5)) parts.push(`- ${c.author} (${c.created.slice(0, 10)}): ${c.body.replace(/\n/g, '\n  ')}`);
  }
  return parts.join('\n');
}
