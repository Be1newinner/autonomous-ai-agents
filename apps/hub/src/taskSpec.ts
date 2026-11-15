// What "done" means for a task (acceptance criteria) and which files it may touch (scope).
// Pure helpers; the Hub stores them next to the Jira task and shows them to the developer.

const clean = (s: string) => s.trim().replace(/^[-*•]\s*/, '').trim();

/** Normalises a list of criteria: trims bullets and blanks. */
export function normalizeCriteria(list: readonly string[] | undefined): string[] {
  return (list ?? []).map(clean).filter(Boolean);
}

/** A scope entry as a plain repo-relative path: no leading ./ or /, no trailing slash or glob tail. */
export function normalizeScopePath(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/\*\*?(\/\*)*$/, '')
    .replace(/\/+$/, '');
}

export function normalizeScope(list: readonly string[] | undefined): string[] {
  return [...new Set((list ?? []).map(normalizeScopePath).filter(Boolean))];
}

/** True when one path is the same as, or inside, the other (on a path boundary). */
export function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

/** The pairs of paths that overlap between two scopes. */
export function scopeOverlaps(a: readonly string[], b: readonly string[]): string[] {
  const hits: string[] = [];
  for (const x of a) for (const y of b) if (pathsOverlap(x, y)) hits.push(x.length <= y.length ? x : y);
  return [...new Set(hits)];
}

/** True when a Jira description already carries an "Acceptance criteria" section. */
export function descriptionHasCriteria(description: string | null | undefined): boolean {
  return /acceptance\s+criteria|definition\s+of\s+done/i.test(description ?? '');
}

export function criteriaText(criteria: readonly string[]): string {
  return criteria.map((c) => `- ${c}`).join('\n');
}

/** The task definition as shown to a developer. */
export function specText(spec: { acceptance: readonly string[]; scope: readonly string[] }): string {
  const parts: string[] = [];
  if (spec.acceptance.length) parts.push(`Acceptance criteria (your definition of done):\n${criteriaText(spec.acceptance)}`);
  if (spec.scope.length) {
    parts.push(
      `Scope: this task is expected to touch only: ${spec.scope.join(', ')}. ` +
        `If you need to change anything else, message the Project Manager first; a teammate may be working there.`,
    );
  }
  return parts.join('\n\n');
}
