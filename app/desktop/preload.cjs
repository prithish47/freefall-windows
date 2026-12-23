const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('freefall', {
  status: () => ipcRenderer.invoke('freefall:status'),
  diagnose: () => ipcRenderer.invoke('freefall:diagnose'),
  dictate: () => ipcRenderer.invoke('freefall:dictate'),
  saveKey: key => ipcRenderer.invoke('freefall:save-key', key),
  start: request => ipcRenderer.invoke('freefall:start', request),
  stop: () => ipcRenderer.invoke('freefall:stop'),
  openNvidia: () => ipcRenderer.invoke('freefall:nvidia'),
  onRunEvent: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('freefall:run-event', listener);
    return () => ipcRenderer.removeListener('freefall:run-event', listener);
  },
});
