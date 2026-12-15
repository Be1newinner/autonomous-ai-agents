// What the Electron preload script exposes as `window.crew`. When the UI is
// opened in a normal browser (handy for debugging), we fall back to a token in
// the URL hash: http://127.0.0.1:34597/#token=...&hub=http://127.0.0.1:34596

export interface HubConfig {
  hubUrl: string;
  token: string;
}

export interface CrewBridge {
  isElectron: true;
  config(): Promise<HubConfig>;
  pickFolder(): Promise<string | null>;
  notify(title: string, body: string): void;
  openPath(path: string): Promise<string>;
  openInEditor(path: string): Promise<string>;
  /** Window buttons for the frameless window (older desktop builds don't have it). */
  window?: WindowBridge;
}

export interface WindowState {
  /** False when the window keeps the system title bar (CREW_NATIVE_TITLEBAR=1): Crew then draws no buttons. */
  frameless: boolean;
  platform: string;
  maximized: boolean;
  fullScreen: boolean;
}

export interface WindowBridge {
  state(): Promise<WindowState>;
  /** Minimize, maximize or restore (full screen on macOS, like its green button), or close the window. */
  act(action: 'minimize' | 'maximize' | 'close'): Promise<void>;
  /** Called when the window is maximized, restored or enters or leaves full screen. Returns an unsubscribe function. */
  onState(cb: (s: WindowState) => void): () => void;
}

declare global {
  interface Window {
    crew?: CrewBridge;
  }
}

export const bridge = (): CrewBridge | null => (typeof window !== 'undefined' && window.crew) || null;

const STORAGE_KEY = 'crew.hub';

export async function loadHubConfig(): Promise<HubConfig | null> {
  const b = bridge();
  if (b) return b.config();
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const token = hash.get('token');
  if (token) {
    const cfg = { token, hubUrl: hash.get('hub') ?? 'http://127.0.0.1:34596' };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {}
    history.replaceState(null, '', window.location.pathname);
    return cfg;
  }
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return JSON.parse(saved) as HubConfig;
  } catch {}
  return null;
}

export function notify(title: string, body: string) {
  const b = bridge();
  if (b) return b.notify(title, body);
  if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body });
}
