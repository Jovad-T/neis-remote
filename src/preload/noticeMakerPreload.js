const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('noticeMakerApi', {
  getInitData: () => ipcRenderer.invoke('noticeMaker:init'),
  saveState: (patch) => ipcRenderer.invoke('noticeMaker:save', patch),
  copyRich: (payload) => ipcRenderer.invoke('noticeMaker:copyRich', payload),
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
