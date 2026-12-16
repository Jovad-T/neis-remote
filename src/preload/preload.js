const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neisRemote', {
  getInitialState: () => ipcRenderer.invoke('app:getInitialState'),
  updateConfig: (patch) => ipcRenderer.invoke('config:update', patch),
  resetConfig: () => ipcRenderer.invoke('config:reset'),
  exportConfig: () => ipcRenderer.invoke('config:export'),
  importConfig: () => ipcRenderer.invoke('config:import'),
  pickLocalFile: (mode) => ipcRenderer.invoke('dialog:pickLocal', mode),

  setWindowMode: (mode) => ipcRenderer.invoke('window:setMode', mode),
  windowAction: (action, payload) => ipcRenderer.invoke('window:action', action, payload),
  setModalOpen: (isOpen) => ipcRenderer.invoke('window:setModalOpen', isOpen),
  setPowerBarOpen: (isOpen) => ipcRenderer.invoke('window:setPowerBarOpen', isOpen),
  reportToolbarHeight: (height) => ipcRenderer.send('layout:toolbarHeight', height),

  openService: (serviceKey) => ipcRenderer.invoke('service:open', serviceKey),
  triggerButton: (buttonId, opts) => ipcRenderer.invoke('button:trigger', buttonId, opts || {}),
  tabAction: (action, payload) => ipcRenderer.invoke('tab:action', action, payload),

  scanCurrentMenus: () => ipcRenderer.invoke('menu:scanCurrent'),
  extendSessionNow: () => ipcRenderer.invoke('keepAlive:extendNow'),
  refreshApp: (opts) => ipcRenderer.invoke('app:refresh', opts || {}),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  downloadUpdate: () => ipcRenderer.invoke('app:downloadUpdate'),
  setDownloadBarOpen: (isOpen) => ipcRenderer.invoke('downloads:setBarOpen', Boolean(isOpen)),
  openDownloadedFile: (filePath) => ipcRenderer.invoke('downloads:openFile', filePath),
  showDownloadedInFolder: (filePath) => ipcRenderer.invoke('downloads:showInFolder', filePath),
  clearDownloads: () => ipcRenderer.invoke('downloads:clear'),

  onStateUpdate: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('app:stateUpdate', handler);
    return () => ipcRenderer.removeListener('app:stateUpdate', handler);
  },
  onToast: (callback) => {
    const handler = (_event, toast) => callback(toast);
    ipcRenderer.on('app:toast', handler);
    return () => ipcRenderer.removeListener('app:toast', handler);
  },
});
