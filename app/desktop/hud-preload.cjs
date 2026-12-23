const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('freefallHud', {
  onStage: callback => ipcRenderer.on('freefall:hud-stage', (_event, stage) => callback(stage)),
});
