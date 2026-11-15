#!/usr/bin/env node
// Stands in for the real `claude` CLI in tests: records how it was launched, then waits.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('CREW_') || k === 'PORT'));
writeFileSync(join(process.env.CREW_HOME, `fake-${process.env.CREW_AGENT}.json`), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env }));
process.stdout.write(`fake claude for @${process.env.CREW_AGENT} ready\r\n`);
process.stdin.on('data', (d) => process.stdout.write(`got:${d}`));
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
