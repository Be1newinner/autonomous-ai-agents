#!/usr/bin/env node
// Stands in for the real `claude` CLI in tests: records how it was launched, then waits.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) {
  console.log(`${process.env.FAKE_CLAUDE_VERSION ?? '9.9.9'} (Claude Code)`);
  process.exit(0);
}
if (process.argv.includes('-p')) {
  // Like the real CLI: the prompt follows -p, or comes on stdin when it doesn't.
  const next = process.argv[process.argv.indexOf('-p') + 1];
  let prompt = next && !next.startsWith('--') ? next : '';
  if (!prompt && !process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    prompt = Buffer.concat(chunks).toString('utf8');
  }
  const mode = process.argv[process.argv.indexOf('--permission-mode') + 1];
  const model = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'default';
  if (process.env.FAKE_REVIEW_LOG) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(process.env.FAKE_REVIEW_LOG, JSON.stringify({ model, viaStdin: !(next && !next.startsWith('--')), prompt }) + '\n');
  }
  // Per-model reviewer output, for tests of the second opinion.
  const byModel = process.env.FAKE_REVIEW_BY_MODEL ? JSON.parse(process.env.FAKE_REVIEW_BY_MODEL) : null;
  if (prompt.includes('VERDICT') && byModel && model in byModel) {
    console.log(byModel[model]);
    process.exit(0);
  }
  if (prompt.includes('VERDICT') && process.env.FAKE_REVIEW_VERDICT) {
    console.log(`VERDICT: ${process.env.FAKE_REVIEW_VERDICT}\n1. met\n(model ${process.argv[process.argv.indexOf('--model') + 1]})`);
    process.exit(0);
  }
  console.log(`## Summary\nFake analysis (mode ${mode}, model ${process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'default'}, cwd ${process.cwd()})\n${prompt.split('\n').find((l) => l.startsWith('Review #')) ?? ''}`);
  process.exit(0);
}
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k.startsWith('CREW_') || k === 'PORT' || k === 'CLAUDE_CONFIG_DIR' || k === 'CLAUDE_CODE_SUBAGENT_MODEL'),
);
writeFileSync(
  join(process.env.CREW_HOME, `fake-${process.env.CREW_AGENT}.json`),
  JSON.stringify({ bin: process.argv[1], args: process.argv.slice(2), cwd: process.cwd(), env, cols: process.stdout.columns, rows: process.stdout.rows }),
);
process.stdout.write(`fake claude for @${process.env.CREW_AGENT} ready\r\n`);
if (process.env.FAKE_CLAUDE_LIMIT) setTimeout(() => process.stdout.write(`\x1b[33m${process.env.FAKE_CLAUDE_LIMIT}\x1b[0m\r\n`), 300);
process.stdin.on('data', (d) => process.stdout.write(`got:${d}`));
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
