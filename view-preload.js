// Runs inside embedded web apps: Guide/Home button (or Select+Start) returns to the launcher.
const { ipcRenderer } = require('electron');
let held = 0;
setInterval(() => {
  let combo = false;
  for (const p of navigator.getGamepads()) {
    if (!p) continue;
    if (p.buttons[16]?.pressed || (p.buttons[8]?.pressed && p.buttons[9]?.pressed)) combo = true;
  }
  held = combo ? held + 1 : 0;
  if (held === 6) ipcRenderer.send('go-home'); // ~300ms hold
}, 50);
