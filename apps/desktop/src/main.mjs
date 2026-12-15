// Crew desktop shell (Electron main process).
//
// 1. Makes sure a Crew Hub is running: reuses one that's already up, or starts
//    `node apps/hub/src/index.ts` as a separate process. The Hub owns the agents,
//    so it can keep running after this window closes.
// 2. Opens the window: the Next.js dev server in development, or the static
//    build (apps/web/out) through the app:// protocol in production.
// 3. Gives the UI a small, explicit API through preload.cjs: the Hub token, a
//    native folder picker, notifications and "open in editor".
import { app, BrowserWindow, Notification, dialog, ipcMain, net, protocol, shell } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, '../../..');
const CREW_HOME = process.env.CREW_HOME ?? join(homedir(), '.crew');
// Keep in sync with HUB_DEFAULT_PORT / WEB_DEFAULT_PORT / HUB_APP_ID in packages/shared/src/types.ts.
const HUB_PORT = Number(process.env.CREW_HUB_PORT ?? 34596);
const WEB_PORT = Number(process.env.CREW_WEB_PORT ?? 34597);
const HUB_APP_ID = 'crew-hub';
const HUB_URL = `http://127.0.0.1:${HUB_PORT}`;
const WEB_OUT = join(REPO_ROOT, 'apps/web/out');
// CREW_WEB_URL=static loads the built UI (apps/web/out) even in development.
// The window has no system title bar: Crew draws its own window buttons in the sidebar,
// which leaves the whole height to the terminals. CREW_NATIVE_TITLEBAR=1 brings the system one back.
const FRAMELESS = process.env.CREW_NATIVE_TITLEBAR !== '1';
const DEV_URL =
  process.env.CREW_WEB_URL === 'static' ? null : (process.env.CREW_WEB_URL ?? (app.isPackaged ? null : `http://127.0.0.1:${WEB_PORT}`));

/** @type {import('node:child_process').ChildProcess | null} */
let hubProc = null;
/** @type {BrowserWindow | null} */
let win = null;

app.setName('Crew');
// Separate Electron profile, e.g. to run a second Crew (other CREW_HOME / port) next to your main one.
if (process.env.CREW_USER_DATA) app.setPath('userData', process.env.CREW_USER_DATA);

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// ---- Hub ----------------------------------------------------------------------

/** 'crew' if a Crew Hub answers on the port, 'other' if something else holds it, 'free' if nothing answers. */
async function probeHub() {
  try {
    const res = await fetch(`${HUB_URL}/health`, { signal: AbortSignal.timeout(800) });
    const body = await res.json().catch(() => null);
    return body?.app === HUB_APP_ID ? 'crew' : 'other';
  } catch (err) {
    // Connection refused: nothing is listening. Anything else (e.g. a non-HTTP server) means the port is taken.
    return err?.cause?.code === 'ECONNREFUSED' ? 'free' : 'other';
  }
}
const hubIsUp = async () => (await probeHub()) === 'crew';

async function ensureHub() {
  const state = await probeHub();
  if (state === 'crew') return { started: false };
  if (state === 'other') {
    throw new Error(`Port ${HUB_PORT} is used by another program, not Crew. Set CREW_HUB_PORT to a free port and restart Crew.`);
  }
  mkdirSync(CREW_HOME, { recursive: true });
  const log = openSync(join(CREW_HOME, 'hub.log'), 'a');
  // Run the Hub with the system Node (not Electron's), so native modules and
  // Node's TypeScript support match what `pnpm hub` uses.
  const nodeBin = process.env.CREW_NODE ?? 'node';
  hubProc = spawn(nodeBin, [join(REPO_ROOT, 'apps/hub/src/index.ts')], {
    cwd: REPO_ROOT,
    env: { ...process.env, CREW_HOME, CREW_HUB_PORT: String(HUB_PORT) },
    stdio: ['ignore', log, log],
    detached: true,
  });
  hubProc.on('error', (err) => dialog.showErrorBox('Crew Hub failed to start', `${err.message}\n\nIs Node.js on your PATH? Set CREW_NODE to its full path.`));
  for (let i = 0; i < 60; i++) {
    if (await hubIsUp()) return { started: true };
    if (hubProc.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`The Crew Hub did not start. See ${join(CREW_HOME, 'hub.log')}.`);
}

function readToken() {
  return readFileSync(join(CREW_HOME, 'token'), 'utf8').trim();
}

function stopHub() {
  let pid = hubProc?.pid;
  if (!pid) {
    try {
      pid = JSON.parse(readFileSync(join(CREW_HOME, 'hub.json'), 'utf8')).pid;
    } catch {}
  }
  if (pid) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
}

async function runningAgentCount() {
  try {
    const res = await fetch(`${HUB_URL}/api/projects`, { headers: { authorization: `Bearer ${readToken()}` } });
    const projects = await res.json();
    return projects.flatMap((p) => p.agents).filter((a) => a.status !== 'stopped').length;
  } catch {
    return 0;
  }
}

// ---- Window -------------------------------------------------------------------

function allowedOrigin(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'app:') return u.host === 'crew';
    return DEV_URL !== null && u.origin === new URL(DEV_URL).origin;
  } catch {
    return false;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0b0d12',
    title: 'Crew',
    // 'hidden' keeps native resizing, snapping and (on macOS) rounded corners while dropping the title bar.
    titleBarStyle: FRAMELESS ? 'hidden' : process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // Never navigate the app window away from the UI; open links in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!allowedOrigin(url)) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  // macOS: Crew's sidebar shows the close / minimize / full screen buttons instead of the traffic lights.
  if (FRAMELESS && process.platform === 'darwin') win.setWindowButtonVisibility(false);
  const sendState = () => win?.webContents.send('crew:window-state', windowState());
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, sendState);

  win.loadURL(DEV_URL ?? 'app://crew/index.html');
  win.on('closed', () => (win = null));
}

function windowState() {
  return {
    frameless: FRAMELESS,
    platform: process.platform,
    maximized: Boolean(win?.isMaximized()),
    fullScreen: Boolean(win?.isFullScreen()),
  };
}

/** Serves apps/web/out for app://crew/... with no way to escape the folder. */
function registerAppProtocol() {
  protocol.handle('app', (req) => {
    const { host, pathname } = new URL(req.url);
    if (host !== 'crew') return new Response('Not found', { status: 404 });
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(join(WEB_OUT, rel));
    if (!file.startsWith(WEB_OUT + sep)) return new Response('Forbidden', { status: 403 });
    const target = existsSync(file) ? file : join(WEB_OUT, 'index.html');
    return net.fetch(pathToFileURL(target).toString());
  });
}

// ---- IPC for the preload bridge -------------------------------------------------

function registerIpc() {
  const fromUi = (e) => allowedOrigin(e.senderFrame?.url ?? '');

  ipcMain.handle('crew:config', (e) => {
    if (!fromUi(e)) throw new Error('Not allowed');
    return { hubUrl: HUB_URL, token: readToken() };
  });

  ipcMain.handle('crew:pick-folder', async (e) => {
    if (!fromUi(e)) throw new Error('Not allowed');
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose a project folder (git repository)',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('crew:window-state', (e) => {
    if (!fromUi(e)) throw new Error('Not allowed');
    return windowState();
  });

  // The window buttons Crew draws in its sidebar. Closing goes through the usual quit question.
  ipcMain.handle('crew:window', (e, action) => {
    if (!fromUi(e) || !win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'close') win.close();
    else if (action === 'maximize') {
      // macOS's green button means full screen; elsewhere maximize / restore.
      if (process.platform === 'darwin') win.setFullScreen(!win.isFullScreen());
      else if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
  });

  ipcMain.on('crew:notify', (e, title, body) => {
    if (!fromUi(e) || !Notification.isSupported()) return;
    const n = new Notification({ title: String(title).slice(0, 100), body: String(body).slice(0, 300) });
    n.on('click', () => win?.show());
    n.show();
  });

  // The UI may open agent worktrees, plus skill definitions and a project's crew.json for viewing.
  const insideCrew = (p) =>
    typeof p === 'string' &&
    (resolve(p).startsWith(join(CREW_HOME, 'worktrees') + sep) || ['SKILL.md', 'crew.json'].includes(basename(resolve(p))));

  ipcMain.handle('crew:open-path', async (e, p) => {
    if (!fromUi(e) || !insideCrew(p)) return 'Only agent worktrees, skills and crew.json can be opened';
    return shell.openPath(p);
  });

  // Opens a worktree in the user's editor: $CREW_EDITOR, else VS Code, else the file manager.
  ipcMain.handle('crew:open-in-editor', async (e, p) => {
    if (!fromUi(e) || !insideCrew(p)) return 'Only agent worktrees, skills and crew.json can be opened';
    const editor = process.env.CREW_EDITOR ?? 'code';
    return new Promise((resolveOpen) => {
      const child = spawn(editor, [p], { detached: true, stdio: 'ignore' });
      child.on('error', async () => resolveOpen(await shell.openPath(p)));
      child.on('spawn', () => {
        child.unref();
        resolveOpen('');
      });
    });
  });
}

// ---- App lifecycle --------------------------------------------------------------

let quitting = false;

app.whenReady().then(async () => {
  registerAppProtocol();
  registerIpc();
  try {
    await ensureHub();
  } catch (err) {
    dialog.showErrorBox('Crew', String(err.message ?? err));
    app.quit();
    return;
  }
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

// Agents live in the Hub, so closing the window can leave them working. Ask.
app.on('before-quit', async (e) => {
  if (quitting) return;
  e.preventDefault();
  const n = await runningAgentCount();
  let stop = true;
  if (n > 0) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Stop agents and quit', 'Keep agents running in the background', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: `${n} agent${n === 1 ? ' is' : 's are'} still running.`,
      detail: 'If you keep them running, reopen Crew any time to see them again.',
    });
    if (response === 2) return;
    stop = response === 0;
  }
  if (stop) stopHub();
  quitting = true;
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
