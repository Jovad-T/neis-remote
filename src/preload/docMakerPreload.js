const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('docMakerApi', {
  getInitData: () => ipcRenderer.invoke('docMaker:init'),
  saveState: (patch) => ipcRenderer.invoke('docMaker:save', patch),
  copyRich: (payload) => ipcRenderer.invoke('docMaker:copyRich', payload),
  copyText: (text) => ipcRenderer.invoke('tools:copyText', text),
  readClipboard: () => ipcRenderer.invoke('tools:readClipboard'),
  openExternalAi: (payload) => ipcRenderer.invoke('tools:openExternalAi', payload),
  extAiShow: (payload) => ipcRenderer.invoke('extAi:show', payload),
  extAiSetRect: (payload) => ipcRenderer.invoke('extAi:setRect', payload),
  extAiHide: () => ipcRenderer.invoke('extAi:hide'),
  extAiInsertPrompt: (payload) => ipcRenderer.invoke('extAi:insertPrompt', payload),
  extAiGrabAnswer: (payload) => ipcRenderer.invoke('extAi:grabAnswer', payload),
  extAiReload: (payload) => ipcRenderer.invoke('extAi:reload', payload),
  extAiOpenBrowser: (payload) => ipcRenderer.invoke('extAi:openBrowser', payload),
  onExtAiState: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('extAi:state', listener);
    return () => ipcRenderer.removeListener('extAi:state', listener);
  },
  exportDocx: (payload) => ipcRenderer.invoke('docMaker:exportDocx', payload),
  generateAi: (req) => ipcRenderer.invoke('docMaker:ai', req),
  listModels: (payload) => ipcRenderer.invoke('docMaker:listModels', payload),
  openInEdufine: (payload) => ipcRenderer.invoke('docMaker:openInEdufine', payload),
});
