#!/usr/bin/env node
// Usage (configured by the Hub in the agent's settings.json):
//   node hook.ts <EventName>
// Claude Code passes the hook payload as JSON on stdin. We forward it to the
// Hub and print the Hub's response (if any) on stdout, which Claude Code reads
// as the hook's JSON output.
//
// A hook must never break the agent: on any error we exit 0 with no output.
import { hubRequest } from '@crew/shared';

const event = process.argv[2] ?? 'Unknown';
const token = process.env.CREW_SESSION_TOKEN;

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

try {
  if (!token) process.exit(0);
  const raw = await readStdin();
  let payload: unknown = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw };
  }
  const res = await hubRequest<{ output?: unknown }>('POST', `/internal/hooks/${encodeURIComponent(event)}`, {
    body: payload,
    headers: { 'x-crew-agent-token': token },
    timeoutMs: 4_000,
  });
  if (res && res.output !== undefined && res.output !== null) {
    process.stdout.write(JSON.stringify(res.output));
  }
} catch (err) {
  if (process.env.CREW_HOOK_DEBUG) console.error('[crew-hook]', err);
}
process.exit(0);
