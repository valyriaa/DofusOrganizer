const { ipcRenderer } = require('electron');
const config = require('./settings');

window.appContext = {
  setClickableArea: (isClickable) => ipcRenderer.send('clickable-area', isClickable),
  moveWindow: (dx, dy) => ipcRenderer.invoke('move-window', dx, dy),
  showSettings: () => ipcRenderer.invoke('show-settings'),
  showVm: () => ipcRenderer.invoke('show-vm'),
  hideVmWindow: () => ipcRenderer.invoke('hide-vm'),
  renderScripts: () => ipcRenderer.invoke('vm-scripts'),
  saveScript: (nameId, script) => ipcRenderer.invoke('vm-save', nameId, script),
  deleteVmScript: (nameId) => ipcRenderer.invoke('vm-delete', nameId),
  getVmContexts: () => ipcRenderer.invoke('vm-contexts'),
  runScript: (script, ctx) => ipcRenderer.invoke('vm-run', script, ctx),
  stopScript: (script, ctx) => ipcRenderer.invoke('vm-stop', script, ctx),
  stopContexts: (contexts) => ipcRenderer.invoke('ctx-stop', contexts),
  onVmContextChange: (cb) => ipcRenderer.on('on-vm-change', cb),
  offVmContextChange: (cb) => ipcRenderer.off('on-vm-change', cb),
  onVmContextPacket: (cb) => {
    ipcRenderer.on('on-vm-packet', cb);
    ipcRenderer.send('on-vm-packet-active', true);
  },
  offVmContextPacket: (cb) => {
    ipcRenderer.off('on-vm-packet', cb);
    ipcRenderer.send('on-vm-packet-active', false);
  },
  onVmExport: (messages) => ipcRenderer.invoke('on-vm-packet-export', messages),
  onVmOutput: (cb) => ipcRenderer.on('vm-output', cb),
  offVmOutput: (cb) => ipcRenderer.off('vm-output', cb),
  hideSettings: () => ipcRenderer.invoke('hide-settings'),
  getLocal: () => ipcRenderer.invoke('get-local'),
  getSettings: () => ipcRenderer.invoke('get-settings').then(result => !result ? result : JSON.parse(result)),
  updateSettings: (key, val) => ipcRenderer.invoke('update-settings', key, val),
  getMapExtractionStatus: (gameId) => ipcRenderer.invoke('map-extraction-status', gameId),
  confirmMapReextract: (gameId) => ipcRenderer.invoke('map-extraction-confirm', gameId),
  runMapExtraction: (gameId) => ipcRenderer.invoke('map-extraction-run', gameId),
  onMapExtractionProgress: (cb) => {
    const listener = (_event, progress) => cb(progress);
    ipcRenderer.on('map-extraction-progress', listener);
    return () => ipcRenderer.off('map-extraction-progress', listener);
  },
  syncPlay: (sync = true) => ipcRenderer.invoke('sync-play', sync),
  tabProcessor: (tabId) => (type, ...args) => ipcRenderer.invoke('process-execute', tabId, type, ...args),
  processImage: (id) => ipcRenderer.invoke('process-frame', id),
  notify: (type, message) => ipcRenderer.invoke('notify', type, message),
  onImageContent: (cb) => ipcRenderer.on("image-content", (_, payload) => cb(payload)),
  versionData: () => ipcRenderer.invoke('version-data'),
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),
  closeApp: () => ipcRenderer.invoke('close-app'),
  getSuggestionsFor: (...args) => ipcRenderer.invoke('getSuggestionsFor', ...args),
  applySuggestionFor: (...args) => ipcRenderer.invoke('applySuggestionFor', ...args),
  dofus_protocol_dir: config.dofus_protocol_dir,
  dofus_servers: config.dofus_servers,
  appSettings: config.instance.object(),
  ipcRenderer
};
