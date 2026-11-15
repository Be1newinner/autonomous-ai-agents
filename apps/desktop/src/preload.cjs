// Runs in the sandboxed renderer before the Next.js app. Exposes only these
// functions as `window.crew`; the UI gets no Node.js or Electron access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('crew', {
  isElectron: true,
  config: () => ipcRenderer.invoke('crew:config'),
  pickFolder: () => ipcRenderer.invoke('crew:pick-folder'),
  notify: (title, body) => ipcRenderer.send('crew:notify', title, body),
  openPath: (path) => ipcRenderer.invoke('crew:open-path', path),
  openInEditor: (path) => ipcRenderer.invoke('crew:open-in-editor', path),
});
