const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nikkeHost', {
  readSave: () => ipcRenderer.invoke('save:readAll'),
  writeSave: (data) => ipcRenderer.invoke('save:writeAll', data),
  resetSave: () => ipcRenderer.invoke('save:resetAll'),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggleFullscreen'),
});
