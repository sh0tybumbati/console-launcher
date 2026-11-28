// macOS: AppleScript for volume and power, the Gamepad API in the launcher window for the
// controller (macOS has no user-level way to read a pad system-wide without a signed helper).
// Wi-Fi via networksetup, Bluetooth via blueutil (brew install blueutil).
const path = require('path'), os = require('os');
const { run, which, firstExisting, ifaceStatus } = require('../common');

// Apps started from Finder get a bare PATH; make Homebrew tools findable.
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':');

exports.name = 'darwin';
exports.wm = { kind: 'other', canSwitch: false, focusPid: async () => false, focusLauncher: async () => false, whenWindow: async () => false };
exports.conn = require('../conn-adapter')(require('./wifi'), require('./bluetooth'));
exports.idle = null;
exports.startPad = () => null;

const osa = s => run('osascript', ['-e', s]);
exports.getVolume = async () => {
  const r = await osa('set s to get volume settings\nreturn (output volume of s as text) & " " & (output muted of s as text)');
  const [v, m] = r.trim().split(' ');
  return { vol: v ? Number(v) / 100 : 1, muted: m === 'true' };
};
exports.getAudio = async () => {
  const sinks = [];
  const list = await run('SwitchAudioSource', ['-a', '-t', 'output']);      // optional: brew install switchaudio-osx
  if (list) {
    const curr = (await run('SwitchAudioSource', ['-c', '-t', 'output'])).trim();
    list.split('\n').map(s => s.trim()).filter(Boolean).forEach(name => sinks.push({ id: name, name, def: name === curr }));
  }
  return { ...(await exports.getVolume()), sinks };
};
exports.setVolume = v => osa(`set volume output volume ${Math.round(Math.max(0, Math.min(1, v)) * 100)}`);
exports.stepVolume = d => osa(`set volume output volume ((output volume of (get volume settings)) ${d > 0 ? '+' : '-'} 3)`);
exports.toggleMute = () => osa('set volume output muted (not (output muted of (get volume settings)))');
exports.setSink = async name => {
  const list = (await run('SwitchAudioSource', ['-a', '-t', 'output'])).split('\n').map(s => s.trim());
  if (list.includes(name)) await run('SwitchAudioSource', ['-t', 'output', '-s', name]);
};

exports.display = {
  state: async () => ({ managed: null, unavailable: true, outputs: [], note: 'Change the resolution in System Settings › Displays.' }),
  apply: async () => ({ ok: false, error: 'Not supported on macOS' }),
  restore: async () => {},
};

exports.network = async () => {
  const ports = await run('networksetup', ['-listallhardwareports']);
  const dev = (ports.match(/Hardware Port: Wi-Fi\s*\nDevice: (\S+)/) || [])[1];
  if (dev) {
    const m = (await run('networksetup', ['-getairportnetwork', dev])).match(/Network: (.+)/);
    if (m) return m[1].trim();
  }
  return ifaceStatus();
};
exports.temps = async () => ({});   // needs a privileged helper on macOS

exports.power = id => {
  if (id === 'sleep') return run('pmset', ['sleepnow']);
  const ev = { reboot: 'rrst', poweroff: 'rsdn' }[id];   // loginwindow "really restart / shut down"
  if (ev) osa(`tell application "loginwindow" to «event aevt${ev}»`);
};

const APPS = ['/Applications', path.join(os.homedir(), 'Applications')];
const bundle = name => firstExisting(APPS.map(d => path.join(d, name.endsWith('.app') ? name : name + '.app')));
exports.browser = () => firstExisting(['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']
  .map(n => { const b = bundle(n); return b && path.join(b, 'Contents', 'MacOS', n); }));

// ["open", "-W", "-a", "Stremio"] counts as installed when Stremio.app exists.
exports.isInstalled = cmd => {
  if (cmd[0] === 'open') { const i = cmd.indexOf('-a'); return i < 0 || !!bundle(cmd[i + 1]); }
  return !!which(cmd[0]);
};
exports.killTree = pid => { try { process.kill(-pid, 'SIGTERM'); } catch {} };
exports.fullscreen = () => {};
