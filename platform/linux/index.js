// Linux: the Console session (labwc) or an app on another desktop (e.g. Omarchy/Hyprland).
// PipeWire for audio, NetworkManager + BlueZ for Settings, sysfs temps, systemd power,
// native/linux-pad.py (evdev + uinput) for the controller.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { nativeDir, run, which, ifaceStatus, nvidiaTemp } = require('../common');
const audio = require('./audio');

exports.name = 'linux';
exports.wm = require('./wm');
exports.display = require('./display');
exports.conn = require('./connectivity');
exports.idle = require('./power');           // screen off, sleep, controller batteries

// The controller service. Its notifications arrive on the launcher's unix socket (main.js);
// commands go to its stdin. Logs go to our stdout ([pad] lines).
exports.startPad = (_onLine, onExit) => {
  if (!which('python3')) return null;
  const p = spawn('python3', ['-I', path.join(nativeDir, 'linux-pad.py')], { stdio: ['pipe', 'inherit', 'inherit'] });
  p.stdin.on('error', () => {});
  p.on('error', e => console.error('controller service failed:', e.message));
  p.on('exit', () => onExit && onExit());
  return { send: l => { try { p.stdin.write(l + '\n'); } catch {} }, kill: () => p.kill(), alive: () => p.exitCode === null && !p.killed };
};

exports.getVolume = audio.volume;
exports.getAudio = async () => ({ ...(await audio.volume()), sinks: await audio.outputs() });
exports.setVolume = audio.setVolume;
exports.stepVolume = audio.stepVolume;
exports.toggleMute = audio.toggleMute;
exports.setSink = audio.setOutput;

exports.network = async () => {
  const out = await run('nmcli', ['-t', '-f', 'TYPE,STATE,CONNECTION', 'dev']);
  if (!out) return ifaceStatus();
  const l = out.split('\n').map(x => x.split(':')).find(p => p[1] === 'connected' && (p[0] === 'wifi' || p[0] === 'ethernet'));
  return l ? (l[0] === 'wifi' ? l[2] : 'Wired') : 'Offline';
};

// CPU/GPU temperatures straight from sysfs; returns whatever exists.
exports.temps = async () => {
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
    const pick = re => (temps.find(t => re.test(t.label)) || temps[0]).c;
    if (['coretemp', 'k10temp', 'zenpower'].includes(name) && out.cpu == null) out.cpu = pick(/Package|Tctl|Tdie/);
    else if (['amdgpu', 'radeon', 'nouveau', 'i915', 'xe'].includes(name) && out.gpu == null) out.gpu = pick(/edge|junction/i);
  }
  if (out.cpu == null) { const t = rd('/sys/class/thermal/thermal_zone0/temp'); if (t) out.cpu = Number(t) / 1000; }
  if (out.gpu == null) { const g = await nvidiaTemp(); if (g != null) out.gpu = g; }   // proprietary NVIDIA has no hwmon
  return out;
};

exports.power = id => {
  const cmd = { sleep: 'suspend', reboot: 'reboot', poweroff: 'poweroff' }[id];
  if (cmd) spawn('systemctl', [cmd], { stdio: 'ignore', detached: true }).unref();
};

exports.browser = () => ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome',
  'brave-browser', 'brave', 'microsoft-edge-stable', 'vivaldi-stable'].map(which).find(Boolean) || null;

exports.isInstalled = cmd => cmd[0] === 'flatpak'
  ? spawnSync('flatpak', ['info', cmd[2]], { stdio: 'ignore' }).status === 0
  : !!which(cmd[0]);

exports.killTree = pid => { try { process.kill(-pid, 'SIGTERM'); } catch {} };

// X11/XWayland apps with no fullscreen flag, on desktops we can't drive directly:
// wait for the window, then ask for fullscreen with xdotool.
exports.fullscreen = function fullscreenWhenReady(wmClass, tries = 60) {
  if (!which('xdotool')) return;
  const find = spawn('xdotool', ['search', '--class', wmClass]);
  let out = '';
  find.stdout.on('data', d => out += d);
  find.on('error', () => {});
  find.on('close', () => {
    const id = out.trim().split('\n').filter(Boolean).pop();
    if (id) setTimeout(() => spawn('xdotool', ['windowstate', '--add', 'FULLSCREEN', id], { stdio: 'ignore' }), 800);
    else if (tries > 0) setTimeout(() => fullscreenWhenReady(wmClass, tries - 1), 500);
  });
};
