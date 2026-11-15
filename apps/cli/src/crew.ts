#!/usr/bin/env node
// crew status                     list projects and agents
// crew send <@agent|all> <text>   message an agent as the human (first project, or --project <name>)
// crew stop-all                   kill switch for every project
// crew url                        browser URL for the UI, including the token
import { readFileSync } from 'node:fs';
import { WEB_DEFAULT_PORT, hubRequest, paths, readHubInfo, type AgentView, type Project } from '@crew/shared';

type P = Project & { agents: AgentView[] };

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};

function token() {
  try {
    return readFileSync(paths.token(), 'utf8').trim();
  } catch {
    console.error(`No Crew token at ${paths.token()}. Start the Hub first (pnpm dev or pnpm hub).`);
    process.exit(1);
  }
}

const api = <T>(method: string, path: string, body?: unknown) =>
  hubRequest<T>(method, '/api' + path, { body, headers: { authorization: `Bearer ${token()}` } });

async function pickProject(name?: string): Promise<P> {
  const list = await api<P[]>('GET', '/projects');
  const p = name ? list.find((x) => x.name === name || x.id === name) : list[0];
  if (!p) throw new Error(name ? `No project "${name}"` : 'No projects yet');
  return p;
}

const cmd = args.shift();
try {
  switch (cmd) {
    case 'status': {
      for (const p of await api<P[]>('GET', '/projects')) {
        console.log(`\x1b[1m${p.name}\x1b[0m  ${p.repoPath}  (base ${p.baseBranch})`);
        for (const a of p.agents) {
          const unread = a.unread ? `  ✉ ${a.unread}` : '';
          console.log(`  @${a.handle.padEnd(12)} ${a.role.padEnd(10)} ${a.status.padEnd(17)} ${a.taskKey ?? '-'}${unread}`);
        }
      }
      break;
    }
    case 'send': {
      const project = flag('--project');
      const [to, ...rest] = args;
      if (!to || !rest.length) throw new Error('Usage: crew send <@agent|all> <message>');
      const p = await pickProject(project);
      await api('POST', `/projects/${p.id}/messages`, { to: to === 'all' ? '*' : to.replace(/^@/, ''), body: rest.join(' ') });
      console.log('Sent.');
      break;
    }
    case 'stop-all': {
      for (const p of await api<P[]>('GET', '/projects')) {
        const r = await api<{ stopped: number }>('POST', `/projects/${p.id}/stop-all`);
        console.log(`${p.name}: stopped ${r.stopped}`);
      }
      break;
    }
    case 'url': {
      const hub = readHubInfo().url;
      console.log(`http://127.0.0.1:${process.env.CREW_WEB_PORT ?? WEB_DEFAULT_PORT}/#token=${encodeURIComponent(token())}&hub=${encodeURIComponent(hub)}`);
      break;
    }
    default:
      console.log('Usage: crew <status | send <@agent|all> <message> [--project name] | stop-all | url>');
      process.exit(cmd ? 1 : 0);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
