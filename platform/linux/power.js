// Screen-off, sleep and controller batteries.
const { execFile, spawn } = require('child_process');
const fs = require('fs'), path = require('path');

const run = (cmd, args, timeout = 4000) => new Promise(res =>
  execFile(cmd, args, { timeout }, (e, out) => res(e ? null : String(out))));
const has = cmd => (process.env.PATH || '').split(':').some(d => { try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch { return false; } });

// Something is making sound (a film, a game): don't blank the screen.
async function mediaPlaying() {
  const out = await run('pactl', ['list', 'sink-inputs']);
  return !!out && /Corked:\s*no/.test(out);
}

// Display power: wlopm (wlr-output-power-management) turns the panel off for real; returns false
// when it isn't installed so the caller can fall back to a black overlay.
async function displayPower(on) {
  if (!has('wlopm')) return false;
  return (await run('wlopm', [on ? '--on' : '--off', '*'])) !== null;
}

const suspend = () => spawn('systemctl', ['suspend'], { stdio: 'ignore', detached: true }).unref();

// Keyboard/mouse idle via swayidle (ext-idle-notify; honours idle inhibitors such as a playing
// video). Calls onIdle() after `secs` without input and onActive() when input resumes.
function watchInput(secs, onIdle, onActive) {
  if (!has('swayidle')) return null;
  const p = spawn('swayidle', ['-w', 'timeout', String(secs), 'echo idle', 'resume', 'echo active'], { stdio: ['ignore', 'pipe', 'ignore'] });
  p.stdout.on('data', d => { for (const l of String(d).split('\n')) { if (l === 'idle') onIdle(); else if (l === 'active') onActive(); } });
  p.on('error', () => {});
  return p;
}

// Batteries of controllers/headsets: power_supply entries with scope=Device (the laptop's own
// battery has no scope and is skipped).
function deviceBatteries() {
  const base = '/sys/class/power_supply', out = [];
  let ents = []; try { ents = fs.readdirSync(base); } catch {}
  const rd = (d, f) => { try { return fs.readFileSync(path.join(base, d, f), 'utf8').trim(); } catch { return null; } };
  for (const d of ents) {
    if (rd(d, 'scope') !== 'Device' || rd(d, 'type') !== 'Battery') continue;
    if (rd(d, 'present') === '0') continue;
    const cap = rd(d, 'capacity'), level = rd(d, 'capacity_level');
    if (cap == null && (level == null || level === 'Unknown')) continue;
    out.push({ id: d, name: rd(d, 'model_name') || 'Controller', percent: cap != null ? Number(cap) : null,
      level: level || null, charging: rd(d, 'status') === 'Charging' });
  }
  return out;
}

module.exports = { mediaPlaying, displayPower, suspend, watchInput, deviceBatteries, has };
