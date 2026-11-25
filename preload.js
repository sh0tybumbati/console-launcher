const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  apps: () => ipcRenderer.invoke('apps'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: v => ipcRenderer.invoke('settings:set', v),
  audio: () => ipcRenderer.invoke('audio:get'),
  setVolume: v => ipcRenderer.invoke('audio:vol', v),
  toggleMute: () => ipcRenderer.invoke('audio:mute'),
  setSink: id => ipcRenderer.invoke('audio:sink', id),
  status: () => ipcRenderer.invoke('status'),
  launch: i => ipcRenderer.invoke('launch', i),
  onError: f => ipcRenderer.on('error', (_e, m) => f(m)),
});
