// Windows: one long-running PowerShell helper (native/win-helper.ps1) reads XInput pads, maps
// them to keyboard/mouse with SendInput, and drives Core Audio volume and the display mode.
// Wi-Fi via netsh, Bluetooth via native/win-bluetooth.ps1. Nothing extra to install.
const { spawn } = require('child_process');
const path = require('path');
const { nativeDir, run, which, firstExisting, ifaceStatus, nvidiaTemp, lineHelper } = require('../common');

let helper = null;
exports.name = 'win32';
exports.wm = { kind: 'other', canSwitch: false, focusPid: async () => false, focusLauncher: async () => false, whenWindow: async () => false };
exports.conn = require('../conn-adapter')(require('./wifi'), require('./bluetooth'));
exports.idle = null;

// Lines from the helper: "ready mapper|nomapper", "home", "vol" (it changed the volume itself).
exports.startPad = (onLine, onExit) => {
  helper = lineHelper('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(nativeDir, 'win-helper.ps1')],
    onLine, () => { helper = null; onExit && onExit(); });
  return helper;
};

const jsonAfter = (line, prefix) => { try { return JSON.parse(line.slice(prefix.length)); } catch { return null; } };
exports.getVolume = async () => {
  const r = helper ? await helper.request('vol get', 'volume ') : '';
  const [, v, m] = r.split(' ');
  return { vol: v ? parseFloat(v) : 1, muted: m === '1' };
};
exports.getAudio = async () => {
  const outs = helper ? jsonAfter(await helper.request('audio outputs', 'outputs '), 'outputs ') : null;
  return { ...(await exports.getVolume()), sinks: outs || [] };
};
exports.setVolume = v => helper?.send(`vol set ${Math.max(0, Math.min(1, v)).toFixed(3)}`);
exports.stepVolume = d => helper?.send(`vol step ${d > 0 ? 0.03 : -0.03}`);
exports.toggleMute = () => helper?.send('vol mute');
exports.setSink = id => { if (/^[\w{}.\-#\\?&]+$/.test(String(id))) helper?.send(`audio set ${id}`); };

// Display mode of the primary screen. Changes are temporary: Windows' own setting comes back
// when Console quits (reset()) or after a reboot. Saved choices are re-applied at each start.
let touched = false;
const tidy = modes => { const seen = new Set();
  return modes.map(m => ({ width: m.w, height: m.h, refresh: m.hz, preferred: false }))
    .filter(m => { const k = `${m.width}x${m.height}@${m.refresh}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.width * b.height - a.width * a.height || b.refresh - a.refresh); };
exports.display = {
  async state() {
    const d = helper ? jsonAfter(await helper.request('display list', 'display '), 'display ') : null;
    if (!d) return { managed: null, unavailable: true, outputs: [], note: 'Display settings need the controller helper, which is not running.' };
    return { managed: null, temporary: true, noScale: true, outputs: [{ name: 'primary', label: (d.name || 'Display').replace(/^\\\\\.\\/, ''),
      enabled: true, width: d.current.w, height: d.current.h, refresh: d.current.hz, scale: 1, modes: tidy(d.modes) }] };
  },
  async apply(_name, c) {
    if (!helper) return { ok: false, error: 'The controller helper is not running' };
    touched = true;
    const r = await helper.request(`display set ${c.width | 0} ${c.height | 0} ${Math.round(c.refresh) | 0}`, 'displayset ');
    return r === 'displayset ok' ? { ok: true } : { ok: false, error: 'Windows refused that mode' };
  },
  async restore(saved) {
    const want = saved && saved.primary; if (!want) return;
    const s = await exports.display.state(), o = s.outputs[0];
    if (o && (o.width !== want.width || o.height !== want.height || Math.round(o.refresh) !== Math.round(want.refresh))) await exports.display.apply('primary', want);
  },
  async reset() { if (touched && helper) { touched = false; await helper.request('display reset', 'displayset '); } },
};

exports.network = async () => {
  const out = await run('netsh', ['wlan', 'show', 'interfaces']);
  const m = out.match(/^\s*SSID\s*:\s*(.+)$/m);
  if (m) return m[1].trim();
  return ifaceStatus() === 'Connected' ? 'Wired' : 'Offline';
};

// CPU temperature needs admin (WMI) on Windows; GPU via nvidia-smi when present.
exports.temps = async () => { const g = await nvidiaTemp(); return g == null ? {} : { gpu: g }; };

exports.power = id => {
  const c = { sleep: ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']],
              reboot: ['shutdown.exe', ['/r', '/t', '0']], poweroff: ['shutdown.exe', ['/s', '/t', '0']] }[id];
  if (c) spawn(c[0], c[1], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
};

const PF = process.env.ProgramFiles, PF86 = process.env['ProgramFiles(x86)'], LAD = process.env.LOCALAPPDATA;
exports.browser = () => firstExisting([
  PF86 && path.join(PF86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  PF && path.join(PF, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  PF && path.join(PF, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  PF86 && path.join(PF86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  LAD && path.join(LAD, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  PF && path.join(PF, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
]) || which('msedge') || which('chrome');

exports.isInstalled = cmd => !!which(cmd[0]);
exports.killTree = pid => spawn('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
exports.fullscreen = () => {};
