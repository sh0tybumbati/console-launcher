const { app, BrowserWindow, WebContentsView, ipcMain, screen, shell, globalShortcut } = require('electron');
const net = require('net');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const plat = require('./platform');
const { which } = require('./platform/common');
const updater = require('./updater');
const { wm, display, conn } = plat;

// Keep the profile (embedded web app logins) in ~/.config/console-launcher (Linux),
// %APPDATA%\console-launcher (Windows) or ~/Library/Application Support/console-launcher (macOS).
const DATA = path.join(app.getPath('appData'), 'console-launcher');
app.setPath('userData', DATA);

const LINUX = process.platform === 'linux';
const SESSION = !!process.env.CONSOLE_SESSION, SUPERVISED = !!process.env.CONSOLE_SUPERVISED;
// Apps keep running behind Home wherever we can switch windows both ways (labwc session, Hyprland).
const MULTI = wm.canSwitch;
const windowed = process.argv.includes('--windowed');

// ---- apps.json: shared entries plus per-OS overrides ("linux" / "win32" / "darwin" keys, "platforms" filter).
// $CONSOLE_APPS, else your own copy in the data folder, else the bundled one.
function loadApps() {
  const files = [process.env.CONSOLE_APPS, path.join(DATA, 'apps.json'), path.join(__dirname, 'apps.json')].filter(Boolean);
  let list = null;
  for (const f of files) { try { list = JSON.parse(fs.readFileSync(f, 'utf8')); break; } catch {} }
  return list.filter(a => !a.platforms || a.platforms.includes(process.platform))
    .map(({ linux, win32, darwin, platforms, ...a }) => ({ ...a, ...({ linux, win32, darwin }[process.platform] || {}) }));
}
const apps = loadApps();
const appClass = a => a.wmclass || a.fullscreen;   // window class pattern, for apps not in our process tree

const SETTINGS = path.join(DATA, 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } };

// %HOME%, %APP% and any environment variable (%LOCALAPPDATA%, %ProgramFiles(x86)%, ...) in commands.
const expand = s => s.replace(/%([^%]+)%/g, (m, k) => {
  if (k === 'HOME') return os.homedir();
  if (k === 'APP') return __dirname;
  const key = Object.keys(process.env).find(e => e.toLowerCase() === k.toLowerCase());
  return key ? process.env[key] : m;
});
const installed = cmd => plat.isInstalled(cmd.map(expand));
const isURL = s => /^[a-z][\w+.-]*:\/\//i.test(s);

let win, view = null, current = null, pad = null, nativePad = false;
let fg = 'home', viewApp = null;   // fg: what is on screen: 'home' | 'view' | 'ext'
const SOCK = path.join(process.env.XDG_RUNTIME_DIR || '/tmp', 'console-launcher.sock');

function fit() {
  if (!win) return;
  const [w, h] = win.getContentSize(), b = { x: 0, y: 0, width: w, height: h };
  if (view) view.setBounds(b);
  if (oskView) oskView.setBounds(b);
}

// What is running in the background, for the shelf ("Resume" / "Y Close").
function running() {
  const a = view ? viewApp : current ? current.app : null;
  return a ? { idx: apps.indexOf(a), name: a.name } : null;
}
const sendRunning = () => { if (win && !win.isDestroyed()) win.webContents.send('running', running()); };

// Bring the launcher forward. Wayland gives clients no way to raise themselves, so in the
// session the controller service presses F13, which labwc's rc.xml binds to focus+raise it.
function raiseLauncher() {
  if (wm.kind === 'hyprland') { wm.focusLauncher(); return; }
  if (SESSION) {
    if (pad?.alive?.()) pad.send('key home');
    else spawn('wtype', ['-k', 'F13'], { stdio: 'ignore' }).on('error', () => {});   // no controller service
    return;
  }
  if (!win) return;
  if (win.isMinimized()) win.restore();
  if (process.platform === 'win32') {          // Windows only lets the foreground app take focus; borrow it
    win.setAlwaysOnTop(true); win.show(); win.focus();
    setTimeout(() => win && !win.isDestroyed() && win.setAlwaysOnTop(false), 300);
  } else {
    if (process.platform === 'darwin') app.focus({ steal: true });
    win.show(); win.focus();
  }
}

function hideView() {
  if (!view || fg !== 'view') return;
  win.contentView.removeChildView(view);
  view.webContents.executeJavaScript("document.querySelectorAll('video,audio').forEach(m=>m.pause())").catch(() => {});
  fg = 'home'; win.webContents.focus(); sendRunning();
}
function closeView() {
  if (!view) return;
  if (fg === 'view') win.contentView.removeChildView(view);
  view.webContents.close();
  view = null; viewApp = null;
  if (fg === 'view') fg = 'home';
  win.webContents.focus(); sendRunning();
}
const goHome = () => MULTI ? hideView() : closeView();

function closeExternal() {
  if (!current) return;
  const c = current; current = null;
  if (c.app.stop) {
    const stop = c.app.stop.map(expand);
    if (isURL(stop[0])) shell.openExternal(stop[0]);
    else spawn(stop[0], stop.slice(1), { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
  } else if (c.pid) plat.killTree(c.pid);
  if (fg === 'ext') fg = 'home';
  sendRunning();
}
const closeRunning = () => { closeView(); closeExternal(); };

function resume() {
  if (view && fg !== 'view') {
    win.contentView.addChildView(view); fit(); fg = 'view'; view.webContents.focus(); padMode(true); stackOsk();
  } else if (current && fg !== 'ext') {
    fg = 'ext'; padMode(!current.app.nopad);
    if (wm.kind === 'hyprland') wm.focusPid(current.pid, appClass(current.app));
    else win.minimize();   // labwc: the app is the next window down and gets focus
  }
}

// Apps with their own controller support (Steam) get the raw pad: the service stops mapping it to keys.
const padMode = on => pad?.send(on ? 'mode on' : 'mode off');

// Guide: from an app, go home (the app keeps running where we can switch back); from home, back to the app.
function guidePressed() {
  if (idle.blank) return wake();
  console.log(`[home] guide: fg=${fg} view=${!!view} app=${current?.app.name || '-'} osk=${oskOpen}`);
  if (oskOpen) return setOsk(false);
  if (fg === 'home' && MULTI && (view || current)) return resume();
  padMode(true);
  if (fg === 'view') return goHome();
  if (current && !MULTI) closeExternal();
  fg = 'home';
  raiseLauncher(); sendRunning();
}

// ---- overlay: on-screen keyboard + volume indicator ----
// Session: a transparent always-on-top window over everything (labwc rule "Console Overlay*"),
// mapped once at startup so showing/hiding never moves keyboard focus away from the app.
// Elsewhere: a transparent view on top of the launcher window (covers home and web apps).
let overlay = null, oskView = null, oskOpen = false;
const oskWC = () => overlay ? overlay.webContents : oskView?.webContents;
function createOverlay() {
  const web = { preload: path.join(__dirname, 'osk-preload.js'), sandbox: true };
  if (SESSION) {
    const { width, height } = screen.getPrimaryDisplay().size;   // not fullscreen: Electron drops transparency there
    overlay = new BrowserWindow({ title: 'Console Overlay', width, height, x: 0, y: 0, frame: false, transparent: true, backgroundColor: '#00000000',
      alwaysOnTop: true, focusable: false, skipTaskbar: true, hasShadow: false, resizable: false, webPreferences: web });
    overlay.setIgnoreMouseEvents(true);
    overlay.loadFile(path.join(__dirname, 'osk.html'));
  } else {
    oskView = new WebContentsView({ webPreferences: web });
    oskView.setBackgroundColor('#00000000');
    oskView.webContents.loadFile(path.join(__dirname, 'osk.html'));
  }
}
function stackOsk() {   // keep the keyboard view above a web app view
  if (!oskView || !oskOpen) return;
  win.contentView.removeChildView(oskView); win.contentView.addChildView(oskView); fit();
}
function setOsk(on) {
  on = !!on;
  if (on === oskOpen) return;
  if (on && fg === 'ext' && !SESSION) return;     // no overlay over native apps outside the session
  oskOpen = on;
  pad?.send(on ? 'osk on' : 'osk off');
  if (overlay) overlay.setIgnoreMouseEvents(!on);
  else if (on) { win.contentView.addChildView(oskView); fit(); }
  else win.contentView.removeChildView(oskView);
  oskWC()?.send('osk:show', on);
}
const WC_KEYS = { Backspace: 'Backspace', Enter: 'Enter', Left: 'Left', Right: 'Right', Tab: 'Tab' };
ipcMain.on('osk:out', (_e, v) => {
  if (fg === 'ext') {          // native app: type through the controller service's virtual keyboard
    pad?.send(v.text != null ? `type ${v.text.replace(/\n/g, '')}` : `tap ${v.key}`);
    return;
  }
  const wc = fg === 'view' && view ? view.webContents : win.webContents;
  if (v.text != null) return wc.insertText(v.text);
  const keyCode = WC_KEYS[v.key]; if (!keyCode) return;
  wc.sendInputEvent({ type: 'keyDown', keyCode });
  if (v.key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  wc.sendInputEvent({ type: 'keyUp', keyCode });
});
ipcMain.on('osk:close', () => setOsk(false));
ipcMain.on('osk:wake', () => activity());
ipcMain.handle('osk:open', (_e, on) => setOsk(on === 'toggle' ? !oskOpen : on !== false));
// Gamepad API presses from the launcher page (no controller service): the keyboard takes them while it is open.
ipcMain.handle('pad-btn', (_e, b) => { if (!oskOpen) return false; oskWC()?.send('osk:pad', String(b)); return true; });

// ---- volume indicator ----
let hudWin = null, hudTimer = null, hudBusy = false;
const hudJS = (pct, muted, top) => `(()=>{let e=document.getElementById('__vol');
 if(!e){e=document.createElement('div');e.id='__vol';document.documentElement.appendChild(e);}
 e.style.cssText='position:fixed;left:50%;top:${top}px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:16px;'
  +'padding:14px 24px;border-radius:40px;background:rgba(18,18,22,.88);color:#fff;font:600 22px system-ui,sans-serif;'
  +'box-shadow:0 10px 40px rgba(0,0,0,.5),inset 0 0 0 1px rgba(255,255,255,.14);pointer-events:none;transition:opacity .25s;opacity:1';
 e.innerHTML='<span style="font-size:26px">${muted ? '🔇' : pct < 34 ? '🔈' : pct < 67 ? '🔉' : '🔊'}</span>'
  +'<span style="width:240px;height:8px;border-radius:5px;background:rgba(255,255,255,.25);overflow:hidden"><i style="display:block;height:100%;width:${muted ? 0 : pct}%;background:#fff;border-radius:5px"></i></span>'
  +'<span style="width:62px;text-align:right">${muted ? 'Muted' : pct + '%'}</span>';
 clearTimeout(window.__volT);window.__volT=setTimeout(()=>{e.style.opacity=0},1600);})()`;

async function showVolume() {
  if (hudBusy) return; hudBusy = true;
  setTimeout(() => { hudBusy = false; }, 90);
  const { vol, muted } = await plat.getVolume();
  const pct = Math.round(Math.min(1, vol) * 100);
  if (win && !win.isDestroyed()) win.webContents.send('volume', vol, muted);    // keeps Settings in step
  if (overlay) { overlay.webContents.send('osk:vol', pct, muted); return; }
  if (fg === 'view' && view) { view.webContents.executeJavaScript(hudJS(pct, muted, 36)).catch(() => {}); return; }
  if (fg !== 'ext') { win.webContents.executeJavaScript(hudJS(pct, muted, 36)).catch(() => {}); return; }
  // A native app is on screen. On a Linux desktop, use its own indicator: a window of ours would be
  // tiled or drawn as an opaque black box by the compositor (Hyprland), and might never hide.
  if (LINUX) {
    if (which('omarchy-osd')) spawn('omarchy-osd', ['-i', muted || !pct ? 'volume-muted' : 'volume-high', '-p', String(pct)], { stdio: 'ignore' }).on('error', () => {});
    return;
  }
  // Windows/macOS: a small always-on-top overlay window.
  if (!hudWin || hudWin.isDestroyed()) {
    hudWin = new BrowserWindow({ title: 'Console Overlay Volume', width: 520, height: 90, frame: false, transparent: true, alwaysOnTop: true, focusable: false,
      skipTaskbar: true, show: false, hasShadow: false, resizable: false, webPreferences: { sandbox: true } });
    hudWin.setIgnoreMouseEvents(true);
    await hudWin.loadURL('data:text/html,<title>Console Overlay Volume</title><body style="margin:0;background:transparent;overflow:hidden">');
  }
  try { const { x, width } = screen.getPrimaryDisplay().bounds; hudWin.setPosition(x + Math.round((width - 520) / 2), 30); } catch {}
  hudWin.setAlwaysOnTop(true, 'screen-saver');
  await hudWin.webContents.executeJavaScript(hudJS(pct, muted, 0));
  hudWin.showInactive();
  clearTimeout(hudTimer); hudTimer = setTimeout(() => { if (hudWin && !hudWin.isDestroyed()) hudWin.hide(); }, 1800);
}
let volChain = Promise.resolve();      // trigger steps arrive every 120 ms: apply them in order
const stepVolume = d => { volChain = volChain.then(() => plat.stepVolume(d)).catch(() => {}).then(showVolume); return volChain; };

// ---- controller service ----
// Linux: native/linux-pad.py, notifications on a unix socket. Windows: native/win-helper.ps1,
// notifications on its stdout. macOS: none; the launcher page reads the pad with the Gamepad API.
function padLine(t) {
  if (t === 'home') guidePressed();
  else if (t === 'vol') showVolume();
  else if (t === 'vol+' || t === 'vol-') stepVolume(t === 'vol+' ? 1 : -1);
  else if (t === 'act') activity();
  else if (t === 'osk') setOsk(!oskOpen);
  else if (t.startsWith('pad ')) oskWC()?.send('osk:pad', t.slice(4));
  else if (t.startsWith('ready')) setNativePad(t === 'ready mapper');
}
function setNativePad(on) { nativePad = on; if (win && !win.isDestroyed()) win.webContents.send('pad', on); }
function startPad() {
  if (LINUX) {
    try { fs.unlinkSync(SOCK); } catch {}
    net.createServer(c => c.on('data', d => { for (const t of String(d).split('\n')) if (t) padLine(t); })).listen(SOCK);
  }
  if (process.env.CONSOLE_NO_PAD) return;
  pad = plat.startPad(padLine, () => { pad = null; setNativePad(false); });
  if (pad && LINUX) nativePad = true;
  const sp = readSettings().mouseSpeed; if (sp) pad?.send(`speed ${sp | 0}`);
}

function openEmbedded(a) {
  if (view) return;
  viewApp = a; fg = 'view';
  view = new WebContentsView({ webPreferences: {
    partition: 'persist:' + a.partition,
    preload: path.join(__dirname, 'view-preload.js'),
    sandbox: true } });
  if (a.ua) view.webContents.setUserAgent(a.ua);
  win.contentView.addChildView(view);
  fit(); stackOsk();
  const wc = view.webContents;
  wc.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'F1') { e.preventDefault(); goHome(); } });
  wc.setWindowOpenHandler(({ url }) => { wc.loadURL(url); return { action: 'deny' }; });
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) win.webContents.send('error', `${a.name} failed to load: ${desc}`);
  });
  wc.loadURL(a.url);
  wc.focus();
  sendRunning();
}

// One launcher at a time (it can be started from Roost, the app launcher or the session).
// `console-launcher --home` (a keybind or shortcut) tells the running one to come back.
const wantsHome = process.argv.includes('--home');
if (!app.requestSingleInstanceLock() || wantsHome) app.exit(0);
app.on('second-instance', (_e, argv) => { if (!win) return; if (argv.includes('--home')) guidePressed(); else raiseLauncher(); });

app.whenReady().then(() => {
  createOverlay();       // first, so the launcher window maps after it and takes focus
  const mac = process.platform === 'darwin';
  win = new BrowserWindow({ fullscreen: !windowed && !mac, simpleFullscreen: !windowed && mac,   // macOS: no separate Space, so launched apps open on top
    width: 1600, height: 900, frame: windowed && !SESSION, backgroundColor: '#0b0d12', title: 'Console',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.setMenuBarVisibility(false);
  win.on('resize', fit);
  // F11: fullscreen <-> window, for running it as an app on a desktop
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11' && !SESSION) { e.preventDefault(); mac ? win.setSimpleFullScreen(!win.isSimpleFullScreen()) : win.setFullScreen(!win.isFullScreen()); }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  if (process.env.CONSOLE_DEBUG) win.webContents.on('console-message', (e) => console.log('[ui]', e.message));
  startPad();
  startUpdates();
  // Saved resolution: the session's own (labwc), or for as long as Console runs (Windows; it waits for the helper).
  setTimeout(() => display.restore(readSettings().display).catch(() => {}), LINUX ? 0 : 1500);
  startIdle();
  // Keyboard fallback for Home where the OS allows global shortcuts (not Wayland; the session binds F13 / Super+Esc).
  if (!LINUX) try { globalShortcut.register('Control+Alt+H', guidePressed); } catch {}
});

// ---- screen off + sleep (Console session only; a desktop has its own idle handling) ----
// Activity = a pad press (from the controller service), keyboard/mouse (swayidle, if installed),
// or something playing sound. Settings: screenOff / sleepAfter, in minutes (0 = never).
const idle = { last: Date.now(), blank: false, kbIdle: true, sway: null, overlay: false };
function activity() { idle.last = Date.now(); if (idle.blank) wake(); }
async function blankScreen() {
  if (idle.blank) return;
  idle.blank = true; console.log('[idle] screen off');
  pad?.send('blank on');
  if (!(await plat.idle.displayPower(false))) { idle.overlay = true; overlay?.setIgnoreMouseEvents(false); overlay?.webContents.send('osk:blank', true); }
}
async function wake() {
  if (!idle.blank) return;
  idle.blank = false; idle.last = Date.now(); console.log('[idle] screen on');
  pad?.send('blank off');
  if (idle.overlay) { idle.overlay = false; overlay?.webContents.send('osk:blank', false); overlay?.setIgnoreMouseEvents(!oskOpen); }
  else await plat.idle.displayPower(true);
}
function goToSleep() {
  console.log('[idle] suspend');
  hideView();          // pauses a web app's video
  if (plat.idle) plat.idle.suspend(); else plat.power('sleep');
  setTimeout(() => { idle.last = Date.now(); wake(); }, 3000);   // runs again once we resume
}
function startIdle() {
  if (!SESSION || !plat.idle) return;
  idle.sway = plat.idle.watchInput(10, () => { idle.kbIdle = true; }, () => { idle.kbIdle = false; activity(); });
  if (idle.sway) idle.kbIdle = false;
  setInterval(async () => {
    const st = readSettings(), off = st.screenOff ?? 15, sleep = st.sleepAfter ?? 0;
    if (!idle.kbIdle || await plat.idle.mediaPlaying()) idle.last = Date.now();
    const mins = (Date.now() - idle.last) / 60000;
    if (sleep && mins >= sleep) { idle.last = Date.now(); goToSleep(); return; }
    if (off && mins >= off) blankScreen();
  }, 5000);
}
ipcMain.handle('batteries', () => plat.idle ? plat.idle.deviceBatteries() : []);
ipcMain.handle('power:tools', () => plat.idle ? { wlopm: plat.idle.has('wlopm'), swayidle: plat.idle.has('swayidle') } : {});
// Power menu: sleep, reboot, poweroff, quit (Sign out in the session).
ipcMain.handle('power', (_e, id) => {
  if (id === 'sleep') return goToSleep();
  if (id === 'quit') { closeRunning(); return app.quit(); }
  if (id === 'reboot' || id === 'poweroff') { closeRunning(); plat.power(id); }
});

// ---- updates: check at start and every 6 h; install automatically only while idle at home ----
const UPDATE_EVERY = 6 * 3600e3;
function startUpdates() {
  updater.onChange(st => { if (win && !win.isDestroyed()) win.webContents.send('update', st); });
  const tick = async () => {
    const st = await updater.check();
    if (st.status === 'available' && readSettings().autoUpdate && !view && !current) installUpdate();
  };
  setTimeout(tick, 20000);            // let the network come up after boot
  setInterval(tick, UPDATE_EVERY);
}
async function installUpdate() {
  if (!(await updater.apply())) return;
  closeRunning();
  // Under the session supervisor, exit code 75 means "start me again"; otherwise relaunch ourselves.
  setTimeout(() => { if (!SUPERVISED) app.relaunch(); app.exit(SUPERVISED ? 75 : 0); }, 1500);
}
// Wi-Fi + Bluetooth for Settings: one channel, function name + args.
const CONN = new Set(['wifiState', 'wifiConnect', 'wifiDisconnect', 'wifiForget', 'wifiRadio',
  'btState', 'btPower', 'btScan', 'btPair', 'btConnect', 'btDisconnect', 'btRemove']);
ipcMain.handle('conn', async (_e, fn, ...args) => CONN.has(fn) ? conn[fn](...args) : null);
ipcMain.handle('display:get', () => display.state());
ipcMain.handle('display:set', (_e, name, c) => display.apply(name, c));
ipcMain.handle('env', () => ({ session: SESSION, wm: wm.kind, platform: process.platform, nativePad }));
ipcMain.handle('running', () => running());
ipcMain.handle('close-running', () => closeRunning());
ipcMain.handle('update:get', () => updater.get());
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', () => installUpdate());

ipcMain.on('go-home', goHome);
ipcMain.on('pad-home', guidePressed);      // Guide seen by the launcher page's Gamepad API (macOS)
ipcMain.handle('temps', () => plat.temps());
ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:set', (_e, v) => {
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(v, null, 1));
  if (v.mouseSpeed) pad?.send(`speed ${Number(v.mouseSpeed) | 0}`);
});
ipcMain.handle('audio:get', () => plat.getAudio());
ipcMain.handle('audio:vol', (_e, v) => plat.setVolume(Number(v)));
ipcMain.handle('audio:step', (_e, d) => stepVolume(d));
ipcMain.handle('audio:mute', () => plat.toggleMute());
ipcMain.handle('audio:sink', (_e, id) => plat.setSink(id));
ipcMain.handle('apps', () => apps.map(({ cmd, cmds, install, ua, stop, url, partition, open, ...pub }) => pub));
ipcMain.handle('status', () => plat.network());
let installing = false;
// Missing app with an "install" recipe (flatpak --user / winget / brew, no admin): install it, then launch it.
function installThenLaunch(i) {
  const a = apps[i];
  if (installing) return;
  installing = true;
  const busy = (text, on = true) => win.webContents.send('busy', text, on);
  busy(`Installing ${a.name}`);
  const inst = a.install.map(expand);
  const p = spawn(inst[0], inst.slice(1), { stdio: 'ignore', windowsHide: true });
  p.on('error', () => { installing = false; busy('', false); win.webContents.send('error', `Could not install ${a.name}`); });
  p.on('exit', code => {
    installing = false;
    if (code === 0 && a.cmds.find(installed)) { busy(`Opening ${a.name}`); setTimeout(() => busy('', false), 4500); launchApp(i); }
    else { busy('', false); win.webContents.send('error', `Installing ${a.name} failed (exit ${code})`); }
  });
}

// Web apps that don't embed (DRM) open in an installed Chromium-family browser as a fullscreen app window.
function browserCmd(a) {
  const b = plat.browser();
  return b && [b, `--app=${a.url}`, '--start-fullscreen', `--user-data-dir=${path.join(DATA, a.partition)}`,
    '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--disable-session-crashed-bubble'];
}

ipcMain.handle('launch', (_e, i) => launchApp(i));
function launchApp(i) {
  const a = apps[i];
  if (!a) return;
  if (a.quit) { closeRunning(); return app.quit(); }
  if (a.system) closeRunning();
  const r = running();
  if (r && r.idx === i) return resume();
  if (r && !a.power && !a.settings) closeRunning();     // one app at a time, like a console
  if (a.url && a.embed !== false) return openEmbedded(a);
  if (a.open) {      // URL scheme handled by another app, e.g. steam://open/bigpicture
    shell.openExternal(a.open);
    current = { app: a, pid: null }; fg = 'ext'; sendRunning();
    padMode(!a.nopad);
    return;
  }
  const pick = a.cmds ? a.cmds.find(installed) : null;
  if (a.cmds && !pick) {
    if (a.install) return installThenLaunch(i);
    return win.webContents.send('error', `${a.name} is not installed`);
  }
  let cmd = pick || a.cmd || (a.url && browserCmd(a));
  if (!cmd) return win.webContents.send('error', `${a.name} needs Chrome, Edge or Chromium installed`);
  cmd = cmd.map(expand);
  const child = spawn(cmd[0], cmd.slice(1), { stdio: 'ignore', detached: true, windowsHide: false });
  current = { app: a, pid: child.pid }; fg = 'ext'; sendRunning();
  padMode(!a.nopad);   // apps with their own controller support (Steam) get the raw pad
  if (wm.kind === 'hyprland') wm.whenWindow(child.pid, appClass(a));          // focus + fullscreen it
  else if (a.fullscreen && !SESSION) plat.fullscreen(a.fullscreen);         // labwc maximizes everything itself
  child.on('error', () => win.webContents.send('error', `Could not start ${a.name} (is "${cmd[0]}" installed?)`));
  child.on('exit', () => {
    if (a.stop || !current || current.pid !== child.pid) return;   // Steam's launcher pid exits early
    const wasFg = fg === 'ext';
    current = null; if (wasFg) fg = 'home'; padMode(true); sendRunning();
    if (win && wasFg) raiseLauncher();
  });
  child.unref();
}
// Windows: put the desktop's own resolution back before leaving.
let quitting = false;
app.on('before-quit', e => {
  if (quitting || !display.reset) return;
  e.preventDefault(); quitting = true;
  Promise.race([display.reset(), new Promise(r => setTimeout(r, 3000))]).catch(() => {}).finally(() => app.quit());
});
app.on('will-quit', () => {
  globalShortcut.unregisterAll(); idle.sway?.kill(); conn.stop(); pad?.kill();
  if (LINUX) try { fs.unlinkSync(SOCK); } catch {}
});
app.on('window-all-closed', () => app.quit());
