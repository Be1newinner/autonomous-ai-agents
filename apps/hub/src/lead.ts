// Every project has one Lead: the Project Manager, the "main CLI" that manages
// tasks and delegates them to the developer agents.
// It's created automatically, and started when the project is opened in the UI.
import type { CrewDb } from '@crew/db';
import type { Agent } from '@crew/shared/types';

export const LEAD_HANDLE = 'project-manager';
export const LEAD_ROLE = 'project-manager';

/** Returns the project's Lead, creating `@pm` if there isn't one. */
export function ensureLead(db: CrewDb, projectId: string): { lead: Agent; created: boolean } {
  const agents = db.listAgents(projectId);
  const existing = agents.find((a) => a.isLead);
  if (existing) return { lead: existing, created: false };

  let handle = LEAD_HANDLE;
  for (let n = 2; agents.some((a) => a.handle === handle); n++) handle = `${LEAD_HANDLE}-${n}`;
  const p = db.getProject(projectId)!;
  const lead = db.createAgent({
    projectId,
    handle,
    role: LEAD_ROLE,
    isLead: true,
    permissionMode: p.settings.defaultPermissionMode,
    personaNotes: '',
  });
  db.audit('crew', 'lead.create', lead.id, { handle });
  return { lead, created: true };
}
