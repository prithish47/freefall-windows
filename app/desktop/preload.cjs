const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('freefall', {
  status: provider => ipcRenderer.invoke('freefall:status', provider),
  diagnose: provider => ipcRenderer.invoke('freefall:diagnose', provider),
  dictate: () => ipcRenderer.invoke('freefall:dictate'),
  saveKey: (provider, key) => ipcRenderer.invoke('freefall:save-key', provider, key),
  start: request => ipcRenderer.invoke('freefall:start', request),
  stop: () => ipcRenderer.invoke('freefall:stop'),
  openProviderKey: provider => ipcRenderer.invoke('freefall:provider-key', provider),
  openAnswerLink: url => ipcRenderer.invoke('freefall:answer-link', url),
  onRunEvent: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('freefall:run-event', listener);
    return () => ipcRenderer.removeListener('freefall:run-event', listener);
  },
});
