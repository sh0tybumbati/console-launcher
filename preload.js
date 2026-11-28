const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  apps: () => ipcRenderer.invoke('apps'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: v => ipcRenderer.invoke('settings:set', v),
  audio: () => ipcRenderer.invoke('audio:get'),
  setVolume: v => ipcRenderer.invoke('audio:vol', v),
  toggleMute: () => ipcRenderer.invoke('audio:mute'),
  setSink: id => ipcRenderer.invoke('audio:sink', id),
  temps: () => ipcRenderer.invoke('temps'),
  status: () => ipcRenderer.invoke('status'),
  launch: i => ipcRenderer.invoke('launch', i),
  update: () => ipcRenderer.invoke('update:get'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: f => ipcRenderer.on('update', (_e, s) => f(s)),
  onBusy: f => ipcRenderer.on('busy', (_e, t, on) => f(t, on)),
  onError: f => ipcRenderer.on('error', (_e, m) => f(m)),
});
