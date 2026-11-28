// Bluetooth on Windows through native/win-bluetooth.ps1 (Windows Runtime pairing APIs).
// Windows reconnects paired controllers by itself when they're switched on, so there's no Connect.
const path = require('path');
const { nativeDir, exec, looksLikeController } = require('../common');

const ps = async (args, timeout = 30000) => {
  const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(nativeDir, 'win-bluetooth.ps1'), ...args], timeout);
  try { return JSON.parse(r.out.trim().split('\n').pop()); } catch { return { ok: false, error: (r.err || 'Bluetooth helper failed').trim() }; }
};
const PAIR_MSG = { AuthenticationFailure: 'Pairing was rejected. Put the device back in pairing mode and try again.',
  ConnectionRejected: 'The device refused the connection', Failed: 'Pairing failed. Is the device in pairing mode?',
  AuthenticationTimeout: 'The device did not respond in time', HardwareFailure: 'Bluetooth adapter error',
  RequiredHandlerNotRegistered: 'This device needs a PIN; pair it in Windows Settings › Bluetooth instead' };

// Nearby devices come from a slow inquiry, repeated in the background while the screen is open.
let scanning = false, nearby = new Map();
async function scanLoop() {
  while (scanning) {
    const r = await ps(['scan'], 60000);
    const now = Date.now();
    for (const d of r.devices || []) nearby.set(d.id, { ...d, seen: now });
    for (const [id, d] of nearby) if (now - d.seen > 90000) nearby.delete(id);
  }
}
const fix = d => ({ ...d, kind: d.kind === 'other' && looksLikeController(d.name) ? 'gamepad' : d.kind });

exports.list = async () => {
  const r = await ps(['list']);
  const base = { canToggle: true, canConnect: false, scanning };
  if (!r.available) return { ...base, available: false, error: r.error || 'No Bluetooth adapter found' };
  if (!r.enabled) return { ...base, available: true, enabled: false, devices: [] };
  const paired = (r.devices || []).map(fix);
  const ids = new Set(paired.map(d => d.id));
  return { ...base, available: true, enabled: true, devices: [...paired, ...[...nearby.values()].filter(d => !ids.has(d.id)).map(fix)] };
};
exports.scan = on => {
  if (on && !scanning) { scanning = true; scanLoop(); }
  else if (!on) scanning = false;
  return { ok: true };
};
exports.pair = async id => {
  const r = await ps(['pair', id], 60000);
  if (r.ok) nearby.delete(id);
  return r.ok ? { ok: true } : { ok: false, error: PAIR_MSG[r.status] || r.error || `Pairing failed (${r.status})` };
};
exports.connect = async () => ({ ok: false, error: 'Switch the controller on; Windows connects paired devices by itself' });
exports.disconnect = exports.connect;
exports.forget = async id => {
  const r = await ps(['unpair', id]);
  return r.ok ? { ok: true } : { ok: false, error: r.error || `Could not forget the device (${r.status})` };
};
exports.setEnabled = async on => {
  const r = await ps(['power', on ? 'on' : 'off']);
  return r.ok ? { ok: true } : { ok: false, error: r.status === 'DeniedByUser' ? 'Windows denied access to the Bluetooth radio' : r.error || 'Could not change Bluetooth power' };
};
exports.stop = () => exports.scan(false);
