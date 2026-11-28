// Wraps the Windows/macOS Wi-Fi and Bluetooth modules (list/connect/... style) in the same
// functions the Settings screens call on Linux (platform/linux/connectivity.js).
const bad = error => ({ ok: false, error });
const safe = f => (...a) => Promise.resolve().then(() => f(...a)).catch(e => bad(e.message));
const btId = id => typeof id === 'string' && id.length > 0 && id.length < 300 && !/[\r\n"]/.test(id);

module.exports = (wifi, bt) => {
  const security = new Map();   // ssid -> security type from the last scan (Windows needs it for new profiles)
  return {
    wifiState: safe(async () => {
      const r = await wifi.list();
      const networks = (r.networks || []).map(n => { security.set(n.ssid, n.security || '');
        return { ssid: n.ssid, signal: n.signal, secure: n.secure, connected: !!n.active, saved: !!n.known }; })
        .sort((a, b) => b.connected - a.connected || b.saved - a.saved || b.signal - a.signal);
      return { available: r.available !== false, on: r.enabled !== false, networks, error: r.error };
    }),
    wifiConnect: safe(async (ssid, pw) => {
      ssid = String(ssid || ''); pw = String(pw || '');
      if (!ssid || Buffer.byteLength(ssid) > 32) return bad('Network names are 1 to 32 characters');
      if (pw && (pw.length < 8 || pw.length > 63) && !/^[0-9a-f]{64}$/i.test(pw)) return bad('Wi-Fi passwords are 8 to 63 characters');
      return wifi.connect(ssid, pw, { security: security.get(ssid) || '' });
    }),
    wifiDisconnect: safe(() => wifi.disconnect()),
    wifiForget: safe(ssid => wifi.forget(String(ssid))),
    wifiRadio: safe(on => wifi.setEnabled(!!on)),

    btState: safe(async () => {
      const r = await bt.list();
      if (!r.available) return { available: false, on: false, devices: [], error: r.error };
      const devices = (r.devices || []).map(d => ({ mac: d.id, name: d.name || d.id, paired: !!d.paired, connected: !!d.connected,
        icon: { gamepad: 'input-gaming', audio: 'audio-headset', input: 'input-keyboard' }[d.kind] || '' }))
        .sort((a, b) => b.connected - a.connected || b.paired - a.paired || a.name.localeCompare(b.name));
      return { available: true, on: !!r.enabled, scanning: !!r.scanning, devices };
    }),
    btPower: safe(on => bt.setEnabled(!!on)),
    btScan: on => bt.scan(!!on),
    btPair: safe(id => btId(id) ? bt.pair(id) : bad('Invalid device')),
    btConnect: safe(id => btId(id) ? bt.connect(id) : bad('Invalid device')),
    btDisconnect: safe(id => btId(id) ? bt.disconnect(id) : bad('Invalid device')),
    btRemove: safe(id => btId(id) ? bt.forget(id) : bad('Invalid device')),
    stop: () => bt.stop(),
  };
};
