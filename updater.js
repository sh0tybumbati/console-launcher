// Auto-update against the git repo the launcher runs from: fetch, compare with upstream,
// fast-forward when it is safe, then relaunch. Packaged builds (no .git) report "unsupported".
const { execFile } = require('child_process');
const fs = require('fs'), path = require('path');

const DIR = __dirname;
const git = (args, timeout = 60000) => new Promise(res =>
  execFile('git', ['-C', DIR, ...args], { timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' } },
    (e, out, err) => res({ ok: !e, out: String(out).trim(), err: String(err || e?.message || '').trim() })));

let state = { status: 'idle', behind: 0, ahead: 0, commits: [], version: '', checked: 0, error: '' };
let busy = false, listener = () => {};
const set = v => { state = { ...state, ...v }; listener(state); return state; };

async function version() {
  const r = await git(['log', '-1', '--format=%h %cs']);
  return r.ok ? r.out : '';
}

async function check() {
  if (busy) return state;
  if (!fs.existsSync(path.join(DIR, '.git'))) return set({ status: 'unsupported', error: 'Not a git checkout' });
  busy = true; set({ status: 'checking', error: '' });
  try {
    const v = await version();
    const f = await git(['fetch', '--quiet', 'origin']);
    if (!f.ok) return set({ status: 'error', version: v, error: /resolve host|unable to access|network/i.test(f.err) ? 'Offline' : 'Could not reach the repo', checked: Date.now() });
    const c = await git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
    if (!c.ok) return set({ status: 'error', version: v, error: 'No upstream branch', checked: Date.now() });
    const [ahead, behind] = c.out.split(/\s+/).map(Number);
    const log = behind ? (await git(['log', '--format=%s', '-n', '8', 'HEAD..@{u}'])).out.split('\n').filter(Boolean) : [];
    const dirty = (await git(['status', '--porcelain', '--untracked-files=no'])).out !== '';
    const status = !behind ? 'current' : ahead ? 'diverged' : dirty ? 'modified' : 'available';
    return set({ status, behind, ahead, commits: log, version: v, checked: Date.now() });
  } finally { busy = false; }
}

// Fast-forward only; returns true when new code is on disk and the app should relaunch.
async function apply() {
  if (busy) return false;
  if ((await check()).status !== 'available') return false;
  busy = true; set({ status: 'installing' });
  try {
    const before = (await git(['rev-parse', 'HEAD'])).out;
    const p = await git(['merge', '--ff-only', '--quiet', '@{u}']);
    if (!p.ok) { set({ status: 'error', error: 'Update failed: ' + p.err.split('\n')[0] }); return false; }
    // npm deps only when package.json changed (the launcher has none today).
    const changed = (await git(['diff', '--name-only', before, 'HEAD'])).out.split('\n');
    if (changed.includes('package.json') && fs.existsSync(path.join(DIR, 'package-lock.json'))) {
      await new Promise(res => execFile('npm', ['ci', '--omit=dev'], { cwd: DIR, timeout: 300000 }, res));
    }
    set({ status: 'installed', behind: 0, version: await version() });
    return true;
  } finally { busy = false; }
}

module.exports = { check, apply, get: () => state, onChange: f => { listener = f; } };
