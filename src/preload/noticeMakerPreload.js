const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('noticeMakerApi', {
  getInitData: () => ipcRenderer.invoke('noticeMaker:init'),
  saveState: (patch) => ipcRenderer.invoke('noticeMaker:save', patch),
  copyRich: (payload) => ipcRenderer.invoke('noticeMaker:copyRich', payload),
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
  exportDocx: (payload) => ipcRenderer.invoke('noticeMaker:exportDocx', payload),
  exportPdf: (payload) => ipcRenderer.invoke('noticeMaker:exportPdf', payload),
  printPage: () => ipcRenderer.invoke('noticeMaker:print'),
  generateAi: (req) => ipcRenderer.invoke('noticeMaker:ai', req),
  listModels: (payload) => ipcRenderer.invoke('noticeMaker:listModels', payload),
  openEdufineDraft: (payload) => ipcRenderer.invoke('noticeMaker:openEdufineDraft', payload),
  pickTemplateFile: () => ipcRenderer.invoke('noticeMaker:pickTemplateFile'),
  pickTemplateImage: (kind) => ipcRenderer.invoke('noticeMaker:pickTemplateImage', kind),
  clearTemplateAsset: (kind) => ipcRenderer.invoke('noticeMaker:clearTemplateAsset', kind),
  openAttachedTemplate: (payload) => ipcRenderer.invoke('noticeMaker:openAttachedTemplate', payload),
  exportFilledTemplate: (payload) => ipcRenderer.invoke('noticeMaker:exportFilledTemplate', payload),
});
