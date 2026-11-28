// Conflict radar: files changed by more than one developer at the same time.
// `findConflicts` is what the UI polls; `ConflictWatcher` runs it in the background and tells the
// developers involved (once per file and pair), so they coordinate before merge time.
import type { CrewDb } from '@crew/db';
import { changedPaths } from '@crew/git-worktrees';
import type { AgentManager } from './agents.ts';
import { SYSTEM, type Messaging } from './messaging.ts';

export interface Conflict {
  file: string;
  handles: string[];
}

/**
 * Files changed (relative to where each developer started) by more than one developer. The Project Manager
 * is left out: its branch holds everything merged so far, which would make every file look contested.
 */
export async function findConflicts(db: CrewDb, agents: AgentManager, projectId: string): Promise<Conflict[]> {
  const byFile = new Map<string, string[]>();
  for (const v of agents.views(projectId)) {
    if (v.isLead || !v.worktreePath) continue;
    const base = await agents.startBranchFor(v).catch(() => db.getProject(projectId)!.baseBranch);
    const files = await changedPaths(v.worktreePath, base).catch(() => []);
    for (const f of files) byFile.set(f, [...(byFile.get(f) ?? []), v.handle]);
  }
  return [...byFile].filter(([, hs]) => hs.length > 1).map(([file, handles]) => ({ file, handles: handles.sort() }));
}

const keyOf = (c: Conflict) => `${c.file}\0${c.handles.join(',')}`;

/** Splits the current conflicts into ones not yet announced, and the set to remember (resolved ones drop out). */
export function newConflicts(announced: ReadonlySet<string>, current: readonly Conflict[]): { fresh: Conflict[]; keep: Set<string> } {
  const keep = new Set(current.map(keyOf));
  return { fresh: current.filter((c) => !announced.has(keyOf(c))), keep };
}

/** One message per developer, listing every newly contested file and who else is on it. */
export function conflictMessages(fresh: readonly Conflict[]): Map<string, string> {
  const per = new Map<string, string[]>();
  for (const c of fresh) {
    for (const h of c.handles) {
      const others = c.handles.filter((x) => x !== h).map((x) => `@${x}`).join(', ');
      per.set(h, [...(per.get(h) ?? []), `${c.file} (also changed by ${others})`]);
    }
  }
  return new Map(
    [...per].map(([h, lines]) => [
      h,
      `[crew] Heads-up: you're editing files a teammate has changed too:\n- ${lines.join('\n- ')}\n` +
        `Message them (send_message) to agree who changes what, and commit small and often so merges stay easy. If it needs a decision, tell the Project Manager.`,
    ]),
  );
}

export class ConflictWatcher {
  private announced = new Map<string, Set<string>>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  private find: (projectId: string) => Promise<Conflict[]>;
  private notify: (projectId: string, handle: string, body: string) => void;
  private projects: () => string[];

  constructor(
    find: (projectId: string) => Promise<Conflict[]>,
    notify: (projectId: string, handle: string, body: string) => void,
    projects: () => string[],
  ) {
    this.find = find;
    this.notify = notify;
    this.projects = projects;
  }

  static forHub(db: CrewDb, agents: AgentManager, messaging: Messaging) {
    return new ConflictWatcher(
      (id) => findConflicts(db, agents, id),
      (projectId, to, body) => messaging.send({ projectId, from: SYSTEM, to, kind: 'system', body }),
      () => db.listProjects().map((p) => p.id),
    );
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const id of this.projects()) {
        const current = await this.find(id).catch(() => null);
        if (!current) continue;
        const { fresh, keep } = newConflicts(this.announced.get(id) ?? new Set(), current);
        this.announced.set(id, keep);
        for (const [handle, body] of conflictMessages(fresh)) this.notify(id, handle, body);
      }
    } finally {
      this.running = false;
    }
  }

  start(ms = 60_000) {
    this.timer ??= setInterval(() => void this.tick(), ms).unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
