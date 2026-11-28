// Helpers shared by every platform module.
const { execFile, spawn } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');

// Files that external programs (python, powershell) must read can't live inside app.asar.
const nativeDir = path.join(__dirname, '..', 'native').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

const run = (cmd, args, timeout = 3000) =>
  new Promise(res => execFile(cmd, args, { timeout, windowsHide: true }, (e, out) => res(e ? '' : String(out))));

// Like run(), but keeps stderr and the exit status (for showing why something failed).
const exec = (cmd, args, timeout = 10000, opts = {}) =>
  new Promise(res => execFile(cmd, args, { timeout, windowsHide: true, ...opts },
    (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || (e && e.code === 'ENOENT' ? `${cmd} not found` : '')) })));

function which(name) {
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : null;
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    for (const e of exts) {
      const f = path.join(d, name + e);
      try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {}
    }
  }
  return null;
}
const firstExisting = list => list.find(f => f && fs.existsSync(f)) || null;

// "Connected"/"Offline" from the OS's interface list, for when there's no nicer source.
function ifaceStatus() {
  const up = Object.values(os.networkInterfaces()).flat()
    .some(i => i && !i.internal && (i.family === 'IPv4' || i.family === 4) && !i.address.startsWith('169.254.'));
  return up ? 'Connected' : 'Offline';
}

async function nvidiaTemp() {
  const g = await run('nvidia-smi', ['--query-gpu=temperature.gpu', '--format=csv,noheader']);
  const n = parseInt(g); return isNaN(n) ? null : n;
}

// Long-running helper process speaking a line protocol on stdin/stdout.
// Lines it prints go to onLine; request(cmd, prefix) resolves with the next line starting with prefix.
function lineHelper(cmd, args, onLine, onExit) {
  let p;
  try { p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }); } catch { return null; }
  const waiting = [];
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const w = waiting.findIndex(x => line.startsWith(x.prefix));
      if (w >= 0) { const [x] = waiting.splice(w, 1); clearTimeout(x.t); x.res(line); }
      else onLine(line);
    }
  });
  p.stdin.on('error', () => {});
  p.on('error', e => { console.error(`${cmd} failed:`, e.message); onExit && onExit(); });
  p.on('exit', () => { waiting.splice(0).forEach(x => x.res('')); onExit && onExit(); });
  return {
    send(line) { try { p.stdin.write(line + '\n'); } catch {} },
    request(line, prefix, ms = 2000) {
      return new Promise(res => {
        const x = { prefix, res, t: setTimeout(() => { waiting.splice(waiting.indexOf(x), 1); res(''); }, ms) };
        waiting.push(x); this.send(line);
      });
    },
    kill() { try { p.kill(); } catch {} },
  };
}

// Best guess from a Bluetooth device name, for systems that don't report a device class.
const looksLikeController = name => /controller|gamepad|joy-?con|xbox|dualsense|dualshock|8bitdo|stadia|joystick|gamesir|backbone|razer kishi|nintendo|wireless controller/i.test(name || '');

module.exports = { nativeDir, run, exec, looksLikeController, which, firstExisting, ifaceStatus, nvidiaTemp, lineHelper };
