const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neisAutoApi', {
  getInitData: () => ipcRenderer.invoke('neisAuto:init'),
  saveState: (patch) => ipcRenderer.invoke('neisAuto:save', patch),
  getSessionStatus: () => ipcRenderer.invoke('neisAuto:getSessionStatus'),
  openPortalLogin: () => ipcRenderer.invoke('neisAuto:openPortalLogin'),
  extendSessionNow: () => ipcRenderer.invoke('neisAuto:extendSessionNow'),
  importFile: () => ipcRenderer.invoke('neisAuto:importFile'),
  exportCsv: (payload) => ipcRenderer.invoke('neisAuto:exportCsv', payload),
  copyText: (text) => ipcRenderer.invoke('neisAuto:copyText', text),
  readClipboard: () => ipcRenderer.invoke('neisAuto:readClipboard'),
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
  navigateMenu: (payload) => ipcRenderer.invoke('neisAuto:navigateMenu', payload),
  readRoster: (payload) => ipcRenderer.invoke('neisAuto:readRoster', payload),
  switchGroup: (payload) => ipcRenderer.invoke('neisAuto:switchGroup', payload),
  readActivityDates: (payload) => ipcRenderer.invoke('neisAuto:readActivityDates', payload),
  selectActivityDate: (payload) => ipcRenderer.invoke('neisAuto:selectActivityDate', payload),
  clickSubTab: (payload) => ipcRenderer.invoke('neisAuto:clickSubTab', payload),
  prepareScreen: (payload) => ipcRenderer.invoke('neisAuto:prepareScreen', payload),
  restoreToolTab: () => ipcRenderer.invoke('neisAuto:restoreToolTab'),
  fillOne: (payload) => ipcRenderer.invoke('neisAuto:fillOne', payload),
  runBatch: (payload) => ipcRenderer.invoke('neisAuto:runBatch', payload),
  stopBatch: () => ipcRenderer.invoke('neisAuto:stopBatch'),
  runAudit: (payload) => ipcRenderer.invoke('neisAuto:runAudit', payload),
  autoFixTypos: (payload) => ipcRenderer.invoke('neisAuto:autoFixTypos', payload),
  exportAuditCsv: (payload) => ipcRenderer.invoke('neisAuto:exportAuditCsv', payload),
  generateAi: (req) => ipcRenderer.invoke('neisAuto:ai', req),
  listModels: (payload) => ipcRenderer.invoke('neisAuto:listModels', payload),
  onProgress: (callback) => {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on('neisAuto:progress', handler);
    return () => ipcRenderer.removeListener('neisAuto:progress', handler);
  },
});
