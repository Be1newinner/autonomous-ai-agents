// Detecting and stopping a leftover Next.js dev server, using a stand-in
// process and a lock file in a temporary folder (never the real apps/web).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRunningNextServer, isAlive, isNextServerFor, stopProcess } from '../lib/staleNext.ts';

function fakeApp() {
  const appDir = mkdtempSync(join(tmpdir(), 'crew-next-'));
  mkdirSync(join(appDir, '.next/dev'), { recursive: true });
  return appDir;
}

function writeLock(appDir, pid) {
  writeFileSync(join(appDir, '.next/dev/lock'), JSON.stringify({ pid, port: 3000, appUrl: 'http://127.0.0.1:3000', startedAt: Date.now() }));
}

/** A long-running process whose command line looks like a Next.js server, started in `cwd`. */
function fakeNextServer(cwd) {
  return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'next-server'], { cwd, stdio: 'ignore' });
}

test('no lock, or a lock for a dead process, means nothing is running', () => {
  const appDir = fakeApp();
  assert.equal(findRunningNextServer(appDir), null);
  writeLock(appDir, 999999);
  assert.equal(findRunningNextServer(appDir), null);
});

test('finds, identifies and stops a leftover server for this folder', async () => {
  const appDir = fakeApp();
  const proc = fakeNextServer(appDir);
  await new Promise((r) => proc.once('spawn', r));
  writeLock(appDir, proc.pid);

  const found = findRunningNextServer(appDir);
  assert.equal(found?.pid, proc.pid);
  assert.equal(isNextServerFor(proc.pid, appDir), true);
  assert.equal(isNextServerFor(proc.pid, fakeApp()), false, 'different folder: not ours');
  assert.equal(await stopProcess(proc.pid, 2000), true);
  assert.equal(isAlive(proc.pid), false);
});

test('refuses to identify a process that is not a Next.js server', async () => {
  const appDir = fakeApp();
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: appDir, stdio: 'ignore' });
  await new Promise((r) => other.once('spawn', r));
  try {
    assert.equal(isNextServerFor(other.pid, appDir), false);
  } finally {
    other.kill();
  }
});
