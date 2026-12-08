const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('docMakerApi', {
  getInitData: () => ipcRenderer.invoke('docMaker:init'),
  saveState: (patch) => ipcRenderer.invoke('docMaker:save', patch),
  copyRich: (payload) => ipcRenderer.invoke('docMaker:copyRich', payload),
  exportDocx: (payload) => ipcRenderer.invoke('docMaker:exportDocx', payload),
  generateAi: (req) => ipcRenderer.invoke('docMaker:ai', req),
  listModels: (payload) => ipcRenderer.invoke('docMaker:listModels', payload),
  openInEdufine: (payload) => ipcRenderer.invoke('docMaker:openInEdufine', payload),
});
