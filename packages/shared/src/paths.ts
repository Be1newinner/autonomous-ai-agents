import { homedir } from 'node:os';
import { join } from 'node:path';

/** Root of Crew's local state. Override with CREW_HOME (useful for tests). */
export function crewHome(): string {
  return process.env.CREW_HOME ?? join(homedir(), '.crew');
}

export const paths = {
  home: () => crewHome(),
  db: () => join(crewHome(), 'crew.db'),
  token: () => join(crewHome(), 'token'),
  hubInfo: () => join(crewHome(), 'hub.json'),
  agentDir: (agentId: string) => join(crewHome(), 'agents', agentId),
  worktreesRoot: (projectId: string) => join(crewHome(), 'worktrees', projectId),
  browserProfile: (agentId: string) => join(crewHome(), 'browsers', agentId),
};
