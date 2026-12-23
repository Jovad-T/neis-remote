const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('printPreviewApi', {
  init: () => ipcRenderer.invoke('printPreview:init'),
  render: (opts) => ipcRenderer.invoke('printPreview:render', opts),
  printNow: (opts) => ipcRenderer.invoke('printPreview:printNow', opts),
  savePdf: (opts) => ipcRenderer.invoke('printPreview:savePdf', opts),
  systemDialog: (opts) => ipcRenderer.invoke('printPreview:systemDialog', opts),
});
