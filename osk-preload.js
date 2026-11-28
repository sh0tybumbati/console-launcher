const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('osk', {
  out: v => ipcRenderer.send('osk:out', v),
  close: () => ipcRenderer.send('osk:close'),
  wake: () => ipcRenderer.send('osk:wake'),
  onPad: f => ipcRenderer.on('osk:pad', (_e, b) => f(b)),
  onShow: f => ipcRenderer.on('osk:show', (_e, on) => f(on)),
  onBlank: f => ipcRenderer.on('osk:blank', (_e, on) => f(on)),
  onVolume: f => ipcRenderer.on('osk:vol', (_e, p, m) => f(p, m)),
});
