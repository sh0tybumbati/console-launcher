const { app, BrowserWindow, WebContentsView, ipcMain } = require('electron');
const net = require('net');
const { screen } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');

const apps = JSON.parse(fs.readFileSync(process.env.CONSOLE_APPS || path.join(__dirname, 'apps.json'), 'utf8'));
let win, view = null, current = null, svc = null;
// In the Console session (labwc) apps keep running behind Home; elsewhere Home closes them.
const wm = require('./platform/linux/wm');
const display = require('./platform/linux/display');
const power = require('./platform/linux/power');
const SESSION = !!process.env.CONSOLE_SESSION, SUPERVISED = !!process.env.CONSOLE_SUPERVISED;
// Apps keep running behind Home wherever we can switch windows both ways (labwc session, Hyprland).
const MULTI = wm.canSwitch;
const appClass = a => a.wmclass || a.fullscreen;   // window class pattern, for apps not in our process tree
let fg = 'home', viewApp = null;   // fg: what is on screen: 'home' | 'view' | 'ext'
const SETTINGS = path.join(os.homedir(), '.config', 'console-launcher', 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } };
// First launch option that is actually installed (apps.json may give several as "cmds").
function installed(cmd) {
  if (cmd[0] === 'flatpak') return require('child_process').spawnSync('flatpak', ['info', cmd[2]], { stdio: 'ignore' }).status === 0;
  return (process.env.PATH || '').split(path.delimiter).some(d => { try { fs.accessSync(path.join(d, cmd[0]), fs.constants.X_OK); return true; } catch { return false; } });
}
const run = (cmd, args) => new Promise(res => execFile(cmd, args, { timeout: 3000 }, (e, out) => res(e ? '' : String(out))));
const updater = require('./updater');
const conn = require('./platform/linux/connectivity');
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
    if (svc && svc.exitCode === null) { try { svc.stdin.write('key home\n'); } catch {} }
    else spawn('wtype', ['-k', 'F13'], { stdio: 'ignore' }).on('error', () => {});   // no controller service
  }
  else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }   // labwc does it all in the session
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
  if (c.app.stop) spawn(c.app.stop[0], c.app.stop.slice(1), { stdio: 'ignore', detached: true }).unref();
  else if (c.pid) { try { process.kill(-c.pid, 'SIGTERM'); } catch {} }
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

// Guide button from guide-service.py: leave whatever is running, show the launcher.
function padMode(on) { try { svc?.stdin.write(on ? 'mode on\n' : 'mode off\n'); } catch {} }

// Guide: from an app, go home (app keeps running in the session); from home, back to the app.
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
  try { svc?.stdin.write(on ? 'osk on\n' : 'osk off\n'); } catch {}
  if (overlay) overlay.setIgnoreMouseEvents(!on);
  else if (on) { win.contentView.addChildView(oskView); fit(); }
  else win.contentView.removeChildView(oskView);
  oskWC()?.send('osk:show', on);
}
const WC_KEYS = { Backspace: 'Backspace', Enter: 'Enter', Left: 'Left', Right: 'Right', Tab: 'Tab' };
ipcMain.on('osk:out', (_e, v) => {
  if (fg === 'ext') {          // native app: type through the controller service's virtual keyboard
    try { svc?.stdin.write(v.text != null ? `type ${v.text.replace(/\n/g, '')}\n` : `tap ${v.key}\n`); } catch {}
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
ipcMain.handle('osk:open', (_e, on) => setOsk(on !== false));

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
  await new Promise(r => setTimeout(r, 70));            // let wpctl apply the step first
  const out = await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@']);
  const m = out.match(/[\d.]+/); if (!m) return;
  const pct = Math.round(parseFloat(m[0]) * 100), muted = /MUTED/.test(out);
  if (overlay) { overlay.webContents.send('osk:vol', pct, muted); return; }
  if (view) { view.webContents.executeJavaScript(hudJS(pct, muted, 36)).catch(() => {}); return; }
  if (!current) { win.webContents.executeJavaScript(hudJS(pct, muted, 36)).catch(() => {}); return; }
  // external app on screen: small always-on-top overlay window (best effort under Wayland)
  if (!hudWin || hudWin.isDestroyed()) {
    hudWin = new BrowserWindow({ title: 'Console Overlay Volume', width: 520, height: 90, frame: false, transparent: true, alwaysOnTop: true, focusable: false,
      skipTaskbar: true, show: false, hasShadow: false, resizable: false, webPreferences: { sandbox: true } });
    hudWin.setIgnoreMouseEvents(true);
    await hudWin.loadURL('data:text/html,<title>Console Overlay Volume</title><body style="margin:0;background:transparent;overflow:hidden">');
  }
  try { const { width } = screen.getPrimaryDisplay().bounds; hudWin.setPosition(Math.round((width - 520) / 2), 30); } catch {}
  hudWin.setAlwaysOnTop(true, 'screen-saver');
  await hudWin.webContents.executeJavaScript(hudJS(pct, muted, 0));
  hudWin.showInactive();
  clearTimeout(hudTimer); hudTimer = setTimeout(() => { if (hudWin && !hudWin.isDestroyed()) hudWin.hide(); }, 1800);
}

function startGuideService() {
  try { fs.unlinkSync(SOCK); } catch {}
  net.createServer(c => c.on('data', d => {
    for (const t of String(d).split('\n')) {
      if (t === 'home') guidePressed();
      else if (t === 'vol') showVolume();
      else if (t === 'act') activity();
      else if (t === 'osk') setOsk(!oskOpen);
      else if (t.startsWith('pad ')) oskWC()?.send('osk:pad', t.slice(4));
    }
  })).listen(SOCK);
  if (process.env.CONSOLE_NO_PAD) return;
  svc = spawn('python3', ['-I', path.join(__dirname, 'guide-service.py')], { stdio: ['pipe', 'inherit', 'inherit'] });
  svc.stdin.on('error', () => {});
  const sp = readSettings().mouseSpeed; if (sp) svc.stdin.write(`speed ${sp | 0}\n`);
  svc.on('error', e => console.error('guide service failed:', e.message));
}

// External X11/XWayland apps with no fullscreen flag: wait for the window, then ask the WM to fullscreen it.
function fullscreenWhenReady(wmClass, tries = 60) {
  const find = spawn('xdotool', ['search', '--class', wmClass]);
  let out = '';
  find.stdout.on('data', d => out += d);
  find.on('error', () => {});
  find.on('close', () => {
    const id = out.trim().split('\n').filter(Boolean).pop();
    if (id) setTimeout(() => spawn('xdotool', ['windowstate', '--add', 'FULLSCREEN', id], { stdio: 'ignore' }), 800);
    else if (tries > 0) setTimeout(() => fullscreenWhenReady(wmClass, tries - 1), 500);
  });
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
if (!app.requestSingleInstanceLock()) { app.exit(0); }
app.on('second-instance', () => { if (win) raiseLauncher(); });

app.whenReady().then(() => {
  createOverlay();       // first, so the launcher window maps after it and takes focus
  win = new BrowserWindow({ fullscreen: true, frame: false, backgroundColor: '#0b0d12',
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.setMenuBarVisibility(false);
  win.on('resize', fit);
  // F11: fullscreen <-> window, for running it as an app on a desktop
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11' && !SESSION) { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  if (process.env.CONSOLE_DEBUG) win.webContents.on('console-message', (e) => console.log('[ui]', e.message));
  startGuideService();
  startUpdates();
  display.restore(readSettings().display);
  startIdle();     // Console session: saved resolution/scale per output
});

// ---- screen off + sleep (Console session only; a desktop has its own idle handling) ----
// Activity = a pad press (from the controller service), keyboard/mouse (swayidle, if installed),
// or something playing sound. Settings: screenOff / sleepAfter, in minutes (0 = never).
const idle = { last: Date.now(), blank: false, kbIdle: true, sway: null, overlay: false };
function activity() { idle.last = Date.now(); if (idle.blank) wake(); }
async function blankScreen() {
  if (idle.blank) return;
  idle.blank = true; console.log('[idle] screen off');
  try { svc?.stdin.write('blank on\n'); } catch {}
  if (!(await power.displayPower(false))) { idle.overlay = true; overlay?.setIgnoreMouseEvents(false); overlay?.webContents.send('osk:blank', true); }
}
async function wake() {
  if (!idle.blank) return;
  idle.blank = false; idle.last = Date.now(); console.log('[idle] screen on');
  try { svc?.stdin.write('blank off\n'); } catch {}
  if (idle.overlay) { idle.overlay = false; overlay?.webContents.send('osk:blank', false); overlay?.setIgnoreMouseEvents(!oskOpen); }
  else await power.displayPower(true);
}
function goToSleep() {
  console.log('[idle] suspend');
  hideView();          // pauses a web app's video
  power.suspend();
  setTimeout(() => { idle.last = Date.now(); wake(); }, 3000);   // runs again once we resume
}
function startIdle() {
  if (!SESSION) return;
  idle.sway = power.watchInput(10, () => { idle.kbIdle = true; }, () => { idle.kbIdle = false; activity(); });
  if (idle.sway) idle.kbIdle = false;
  setInterval(async () => {
    const st = readSettings(), off = st.screenOff ?? 15, sleep = st.sleepAfter ?? 0;
    if (!idle.kbIdle || await power.mediaPlaying()) idle.last = Date.now();
    const mins = (Date.now() - idle.last) / 60000;
    if (sleep && mins >= sleep) { idle.last = Date.now(); goToSleep(); return; }
    if (off && mins >= off) blankScreen();
  }, 5000);
}
ipcMain.handle('sleep', () => goToSleep());
ipcMain.handle('batteries', () => power.deviceBatteries());
ipcMain.handle('power:tools', () => ({ wlopm: power.has('wlopm'), swayidle: power.has('swayidle') }));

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
ipcMain.handle('env', () => ({ session: SESSION, wm: wm.kind, platform: process.platform }));
ipcMain.handle('running', () => running());
ipcMain.handle('close-running', () => closeRunning());
ipcMain.handle('update:get', () => updater.get());
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', () => installUpdate());

ipcMain.on('go-home', goHome);
// CPU/GPU temperatures straight from sysfs (no extra tools needed); returns whatever exists.
function readTemps() {
  const out = {}, base = '/sys/class/hwmon';
  const rd = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };
  let dirs = []; try { dirs = fs.readdirSync(base); } catch {}
  for (const d of dirs) {
    const name = rd(`${base}/${d}/name`); if (!name) continue;
    const temps = [];
    for (let n = 1; n <= 12; n++) {
      const v = rd(`${base}/${d}/temp${n}_input`); if (v === null) continue;
      temps.push({ label: rd(`${base}/${d}/temp${n}_label`) || '', c: Number(v) / 1000 });
    }
    if (!temps.length) continue;
    const pick = (re) => (temps.find(t => re.test(t.label)) || temps[0]).c;
    if (['coretemp', 'k10temp', 'zenpower'].includes(name) && out.cpu == null) out.cpu = pick(/Package|Tctl|Tdie/);
    else if (['amdgpu', 'radeon', 'nouveau'].includes(name) && out.gpu == null) out.gpu = pick(/edge|junction/i);
  }
  if (out.cpu == null) { const t = rd('/sys/class/thermal/thermal_zone0/temp'); if (t) out.cpu = Number(t) / 1000; }
  return out;
}
ipcMain.handle('temps', async () => {
  const t = readTemps();
  if (t.gpu == null) {   // proprietary NVIDIA exposes no hwmon temp
    const g = await run('nvidia-smi', ['--query-gpu=temperature.gpu', '--format=csv,noheader']);
    if (g && !isNaN(parseInt(g))) t.gpu = parseInt(g);
  }
  return t;
});
ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:set', (_e, v) => {
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(v, null, 1));
  if (v.mouseSpeed) try { svc?.stdin.write(`speed ${Number(v.mouseSpeed) | 0}\n`); } catch {}
});
ipcMain.handle('audio:get', async () => {
  const vol = await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@']);
  const st = await run('wpctl', ['status']);
  const block = (st.split('Sinks:')[1] || '').split('Sources:')[0] || '';
  const sinks = block.split('\n').map(l => l.match(/^[\s│├└─]*(\*)?\s*(\d+)\.\s+(.+?)\s+\[vol/)).filter(Boolean)
    .map(m => ({ id: Number(m[2]), name: m[3].replace(/^Built-in Audio /, ''), def: !!m[1] }));
  return { vol: parseFloat((vol.match(/[\d.]+/) || [1])[0]), muted: /MUTED/.test(vol), sinks };
});
ipcMain.handle('audio:vol', (_e, v) => run('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', String(Math.max(0, Math.min(1.5, v)))]));
ipcMain.handle('audio:mute', () => run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', 'toggle']));
ipcMain.handle('audio:sink', (_e, id) => run('wpctl', ['set-default', String(id | 0)]));
ipcMain.handle('apps', () => apps.map(({ cmd, cmds, install, ua, stop, url, partition, ...pub }) => pub));
ipcMain.handle('status', () => new Promise(res => execFile('nmcli', ['-t', '-f', 'TYPE,STATE,CONNECTION', 'dev'], { timeout: 3000 }, (err, out) => {
  if (err) return res('');
  const l = String(out).split('\n').map(x => x.split(':')).find(p => p[1] === 'connected' && (p[0] === 'wifi' || p[0] === 'ethernet'));
  res(l ? (l[0] === 'wifi' ? l[2] : 'Wired') : 'Offline');
})));
let installing = false;
// Missing app with an "install" recipe (user-level flatpak, so no sudo): install it, then launch it.
function installThenLaunch(i) {
  const a = apps[i];
  if (installing) return;
  installing = true;
  const busy = (text, on = true) => win.webContents.send('busy', text, on);
  busy(`Installing ${a.name}`);
  const p = spawn(a.install[0], a.install.slice(1), { stdio: 'ignore' });
  p.on('error', () => { installing = false; busy('', false); win.webContents.send('error', `Could not install ${a.name}`); });
  p.on('exit', code => {
    installing = false;
    if (code === 0 && a.cmds.find(installed)) { busy(`Opening ${a.name}`); setTimeout(() => busy('', false), 4500); launchApp(i); }
    else { busy('', false); win.webContents.send('error', `Installing ${a.name} failed (exit ${code})`); }
  });
}

ipcMain.handle('launch', (_e, i) => launchApp(i));
function launchApp(i) {
  const a = apps[i];
  if (a.quit) { closeRunning(); return app.quit(); }
  if (a.system) closeRunning();
  const r = running();
  if (r && r.idx === i) return resume();
  if (r && !a.power && !a.settings) closeRunning();     // one app at a time, like a console
  if (a.url && a.embed !== false) return openEmbedded(a);
  const pick = a.cmds ? a.cmds.find(installed) : null;
  if (a.cmds && !pick) {
    if (a.install) return installThenLaunch(i);
    return win.webContents.send('error', `${a.name} is not installed`);
  }
  const cmd = (pick || a.cmd || ['chromium', `--app=${a.url}`, '--start-fullscreen',
      `--user-data-dir=%HOME%/.config/console-launcher/${a.partition}`,
      '--password-store=basic', '--no-first-run', '--disable-session-crashed-bubble'])
    .map(s => s.replace('%HOME%', os.homedir()).replace('%APP%', __dirname));
  const child = spawn(cmd[0], cmd.slice(1), { stdio: 'ignore', detached: true });
  current = { app: a, pid: child.pid }; fg = 'ext'; sendRunning();
  padMode(!a.nopad);   // apps with their own controller support (Steam) get the raw pad
  if (wm.kind === 'hyprland') wm.whenWindow(child.pid, appClass(a));          // focus + fullscreen it
  else if (a.fullscreen && !SESSION) fullscreenWhenReady(a.fullscreen);     // labwc maximizes everything itself
  child.on('error', () => win.webContents.send('error', `Could not start ${a.name} (is "${cmd[0]}" installed?)`));
  child.on('exit', () => {
    if (a.stop || !current || current.pid !== child.pid) return;   // Steam's launcher pid exits early
    const wasFg = fg === 'ext';
    current = null; if (wasFg) fg = 'home'; padMode(true); sendRunning();
    if (win && wasFg) raiseLauncher();
  });
  child.unref();
}
app.on('will-quit', () => { idle.sway?.kill(); conn.stop(); svc?.kill(); try { fs.unlinkSync(SOCK); } catch {} });
app.on('window-all-closed', () => app.quit());
