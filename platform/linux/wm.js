// Window-manager adapter: bring the launcher or an app's window forward, fullscreen.
//   labwc     the Console session: F13 keybind raises the launcher, minimizing it reveals the app
//   hyprland  run as an app on a Hyprland desktop (e.g. Omarchy): hyprctl focus + fullscreen
//   other     no control: apps are closed on Home, as before
const { execFile } = require('child_process');
const fs = require('fs');

const kind = process.env.CONSOLE_SESSION ? 'labwc' : process.env.HYPRLAND_INSTANCE_SIGNATURE ? 'hyprland' : 'other';

const run = (cmd, args) => new Promise(res =>
  execFile(cmd, args, { timeout: 4000 }, (e, out) => res(e ? '' : String(out))));

// ---- Hyprland ----
let lua = null;   // Hyprland 0.5x+ dispatches Lua (hl.dsp.*); older versions take the classic syntax
async function dispatch(luaExpr, legacy) {
  if (lua !== false) {
    const out = await run('hyprctl', ['dispatch', luaExpr]);
    if (/^ok/m.test(out)) { lua = true; return true; }
    if (lua === true) return false;
  }
  const out = await run('hyprctl', ['dispatch', ...legacy]);
  if (/^ok/m.test(out)) { lua = false; return true; }
  return false;
}
async function clients() {
  try { return JSON.parse(await run('hyprctl', ['clients', '-j'])); } catch { return []; }
}
// pid plus all of its descendants (apps are often started through wrappers: flatpak, scripts)
function tree(root) {
  const kids = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(Number(d));
    } catch {}
  }
  const out = new Set([root]), todo = [root];
  while (todo.length) for (const k of kids.get(todo.pop()) || []) if (!out.has(k)) { out.add(k); todo.push(k); }
  return out;
}
// The app's window: by process tree first, else by window class (for apps like Steam whose
// launcher process hands off to an already running instance and exits).
async function windowOf(pid, cls) {
  const pids = tree(pid), all = await clients();
  let ws = all.filter(c => pids.has(c.pid));
  if (!ws.length && cls) { const re = new RegExp(`^(${cls})$`, 'i'); ws = all.filter(c => re.test(c.class) || re.test(c.initialClass || '')); }
  ws.sort((a, b) => a.focusHistoryID - b.focusHistoryID);
  return ws[0] || null;
}
async function focusFullscreen(w) {
  const a = `address:${w.address}`;
  await dispatch(`hl.dsp.focus({ window = "${a}" })`, ['focuswindow', a]);
  if (!w.fullscreen) await dispatch(`hl.dsp.window.fullscreen({ mode = "fullscreen", action = "set", window = "${a}" })`, ['fullscreenstate', '2', '2']);
  return true;
}

module.exports = {
  kind,
  // Can apps keep running behind Home (we can switch windows both ways)?
  canSwitch: kind !== 'other',
  // Hyprland: focus a window belonging to pid (or its children), fullscreen. Returns false if none yet.
  async focusPid(pid, cls) {
    if (kind !== 'hyprland') return false;
    const w = await windowOf(pid, cls);
    return w ? focusFullscreen(w) : false;
  },
  // Hyprland: the launcher's own window (our process exactly; launched apps are our children too).
  async focusLauncher() {
    if (kind !== 'hyprland') return false;
    const w = (await clients()).find(c => c.pid === process.pid && c.title === 'Console');
    return w ? focusFullscreen(w) : false;
  },
  // Hyprland: wait for a freshly launched app's window, then bring it forward fullscreen.
  async whenWindow(pid, cls, tries = 40) {
    if (kind !== 'hyprland') return false;
    for (let i = 0; i < tries; i++) {
      const w = await windowOf(pid, cls);
      if (w) return focusFullscreen(w);
      await new Promise(r => setTimeout(r, 500));
    }
    return false;
  },
};
