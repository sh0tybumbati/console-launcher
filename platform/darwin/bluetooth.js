// Bluetooth on macOS through blueutil (brew install blueutil); macOS has no built-in CLI for pairing.
const { exec, which, looksLikeController } = require('../common');

const bu = (args, timeout = 15000) => exec('blueutil', args, timeout);
const json = r => { try { return JSON.parse(r.out); } catch { return []; } };
const dev = d => ({ id: d.address, name: d.name || d.address, named: !!d.name, paired: !!d.paired, connected: !!d.connected,
  kind: looksLikeController(d.name) ? 'gamepad' : 'other' });

let scanning = false, nearby = new Map();
async function scanLoop() {
  while (scanning) {
    const r = await bu(['--inquiry', '8', '--format', 'json'], 30000);
    const now = Date.now();
    for (const d of json(r)) nearby.set(d.address, { ...dev(d), seen: now });
    for (const [id, d] of nearby) if (now - d.seen > 90000) nearby.delete(id);
    if (!r.ok) await new Promise(res => setTimeout(res, 3000));
  }
}

exports.list = async () => {
  const base = { canToggle: true, canConnect: true, scanning };
  if (!which('blueutil')) return { ...base, available: false, error: 'Install blueutil to pair from here: brew install blueutil. Or use System Settings › Bluetooth.' };
  const p = await bu(['--power']);
  if (!p.ok) return { ...base, available: false, error: 'No Bluetooth adapter found' };
  if (p.out.trim() !== '1') return { ...base, available: true, enabled: false, devices: [] };
  const paired = json(await bu(['--paired', '--format', 'json'])).map(dev);
  const ids = new Set(paired.map(d => d.id));
  return { ...base, available: true, enabled: true, devices: [...paired, ...[...nearby.values()].filter(d => !ids.has(d.id))] };
};
exports.scan = on => {
  if (on && !scanning) { scanning = true; scanLoop(); }
  else if (!on) scanning = false;
  return { ok: true };
};
exports.pair = async id => {
  const r = await bu(['--pair', id], 45000);
  if (!r.ok) return { ok: false, error: (r.err.trim().split('\n')[0]) || 'Pairing failed. Is the device in pairing mode?' };
  nearby.delete(id);
  const c = await bu(['--connect', id], 30000);
  return c.ok ? { ok: true } : { ok: true, warning: 'Paired, but not connected yet' };
};
exports.connect = async id => { const r = await bu(['--connect', id], 30000); return r.ok ? { ok: true } : { ok: false, error: 'Could not connect' }; };
exports.disconnect = async id => { const r = await bu(['--disconnect', id]); return r.ok ? { ok: true } : { ok: false, error: 'Could not disconnect' }; };
exports.forget = async id => { const r = await bu(['--unpair', id]); return r.ok ? { ok: true } : { ok: false, error: 'Could not forget the device. Use System Settings › Bluetooth.' }; };
exports.setEnabled = async on => { const r = await bu(['--power', on ? '1' : '0']); return r.ok ? { ok: true } : { ok: false, error: 'Could not change Bluetooth power' }; };
exports.stop = () => exports.scan(false);
