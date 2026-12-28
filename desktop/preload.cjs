// The start window's only way to talk to the app. The game window gets no such access.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('app', {
  state: () => ipcRenderer.invoke('state'),
  do: (what) => ipcRenderer.invoke('do', what),
  onState: (f) => { ipcRenderer.on('state', (_e, s) => f(s)); },
});
