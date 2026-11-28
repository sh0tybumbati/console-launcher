// Wi-Fi on macOS through networksetup and system_profiler.
// Note: recent macOS versions hide nearby network names from apps that lack Location access.
const { exec } = require('../common');

async function device() {
  const r = await exec('networksetup', ['-listallhardwareports']);
  return (r.out.match(/Hardware Port: (?:Wi-Fi|AirPort)\s*\nDevice: (\S+)/) || [])[1] || null;
}
async function known(dev) {
  const r = await exec('networksetup', ['-listpreferredwirelessnetworks', dev]);
  return new Set(r.out.split('\n').slice(1).map(s => s.trim()).filter(Boolean));
}
const pct = sn => { const m = /(-?\d+)\s*dBm/.exec(sn || ''); return m ? Math.max(0, Math.min(100, 2 * (Number(m[1]) + 100))) : 0; };
const isOpen = mode => /none|open/i.test(mode || '');

exports.list = async () => {
  const base = { canToggle: true, canDisconnect: false, canForget: true };
  const dev = await device();
  if (!dev) return { ...base, available: false, error: 'No Wi-Fi adapter found' };
  const power = await exec('networksetup', ['-getairportpower', dev]);
  if (/:\s*Off/i.test(power.out)) return { ...base, available: true, enabled: false, networks: [] };
  const [prof, saved] = await Promise.all([exec('system_profiler', ['SPAirPortDataType', '-json'], 30000), known(dev)]);
  let iface = {};
  try {
    const all = JSON.parse(prof.out).SPAirPortDataType[0].spairport_airport_interfaces;
    iface = all.find(i => i._name === dev) || all[0] || {};
  } catch {}
  const cur = iface.spairport_current_network_information;
  const nets = [...(cur ? [{ ...cur, active: true }] : []), ...(iface.spairport_airport_other_local_wireless_networks || [])];
  const networks = [];
  let redacted = false;
  for (const n of nets) {
    const ssid = n._name;
    if (!ssid || /redacted/i.test(ssid)) { redacted = redacted || !!ssid; continue; }
    if (networks.some(x => x.ssid === ssid)) continue;
    networks.push({ ssid, signal: pct(n.spairport_signal_noise), secure: !isOpen(n.spairport_security_mode),
      security: n.spairport_security_mode || '', active: !!n.active, known: saved.has(ssid) });
  }
  return { ...base, available: true, enabled: true, networks,
    error: redacted && !networks.length ? 'macOS is hiding network names. Allow Location for Console in System Settings › Privacy & Security › Location Services.' : undefined };
};

exports.connect = async (ssid, pw) => {
  const dev = await device();
  if (!dev) return { ok: false, error: 'No Wi-Fi adapter found' };
  const r = await exec('networksetup', ['-setairportnetwork', dev, ssid, ...(pw ? [pw] : [])], 60000);
  const t = (r.out + r.err).trim();            // networksetup exits 0 even when joining fails
  if (r.ok && !/fail|error|could not|unable/i.test(t)) return { ok: true };
  return { ok: false, error: /could not find/i.test(t) ? 'Network not found' : 'Could not connect. Check the password.', needPassword: !/could not find/i.test(t) };
};
exports.disconnect = async () => ({ ok: false, error: 'Not supported on macOS' });
exports.forget = async ssid => {
  const dev = await device();
  const r = await exec('networksetup', ['-removepreferredwirelessnetwork', dev, ssid]);
  return r.ok && !/error|denied|requires/i.test(r.out) ? { ok: true } : { ok: false, error: 'macOS needs an administrator to forget networks. Use System Settings › Wi-Fi.' };
};
exports.setEnabled = async on => {
  const dev = await device();
  const r = await exec('networksetup', ['-setairportpower', dev, on ? 'on' : 'off']);
  return r.ok ? { ok: true } : { ok: false, error: 'Could not change Wi-Fi power' };
};
