// Wi-Fi (NetworkManager / nmcli) and Bluetooth (BlueZ / bluetoothctl) for the Settings screens.
const { execFile, spawn } = require('child_process');

const sh = (cmd, args, timeout = 15000) => new Promise(res =>
  execFile(cmd, args, { timeout, env: { ...process.env, LC_ALL: 'C' } }, (e, out, err) =>
    res({ ok: !e, out: String(out || ''), err: String(err || e?.message || '').trim() })));

// nmcli -t separates fields with ':' and escapes literal ones as '\:'
const fields = line => line.split(/(?<!\\):/).map(f => f.replace(/\\:/g, ':').replace(/\\\\/g, '\\'));

// ---------------- Wi-Fi ----------------
async function wifiDevice() {
  const r = await sh('nmcli', ['-t', '-f', 'DEVICE,TYPE', 'dev']);
  const l = r.out.split('\n').map(fields).find(f => f[1] === 'wifi');
  return l ? l[0] : null;
}

async function wifiState(rescan = false) {
  const radio = (await sh('nmcli', ['radio', 'wifi'])).out.trim() === 'enabled';
  const dev = await wifiDevice();
  if (!dev) return { available: false, on: false, networks: [] };
  if (!radio) return { available: true, on: false, networks: [] };
  const saved = new Set((await sh('nmcli', ['-t', '-f', 'NAME,TYPE', 'con', 'show'])).out.split('\n')
    .map(fields).filter(f => f[1] === '802-11-wireless').map(f => f[0]));
  const list = await sh('nmcli', ['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'dev', 'wifi', 'list', '--rescan', rescan ? 'yes' : 'auto'], 30000);
  const by = new Map();
  for (const f of list.out.split('\n').filter(Boolean).map(fields)) {
    const [use, ssid, signal, sec] = f;
    if (!ssid) continue;                                  // hidden networks
    const n = { ssid, signal: Number(signal) || 0, secure: !!sec && sec !== '--', connected: use === '*', saved: saved.has(ssid) };
    const o = by.get(ssid);
    if (!o || n.connected || (!o.connected && n.signal > o.signal)) by.set(ssid, n);
  }
  const networks = [...by.values()].sort((a, b) => b.connected - a.connected || b.saved - a.saved || b.signal - a.signal);
  return { available: true, on: true, networks };
}

async function wifiConnect(ssid, password) {
  const r = password
    ? await sh('nmcli', ['dev', 'wifi', 'connect', ssid, 'password', password], 60000)
    : await sh('nmcli', ['dev', 'wifi', 'connect', ssid], 60000);   // saved or open network
  if (r.ok) return { ok: true };
  const e = r.err || r.out;
  return { ok: false, error: /secrets were required|802-1x|password|psk/i.test(e) ? 'Wrong password' : /No network with SSID/i.test(e) ? 'Network not found' : e.replace(/^Error: /, '').split('\n')[0] };
}
const wifiDisconnect = async () => { const d = await wifiDevice(); return d ? sh('nmcli', ['dev', 'disconnect', d]) : null; };
const wifiForget = ssid => sh('nmcli', ['con', 'delete', 'id', ssid]);
const wifiRadio = on => sh('nmcli', ['radio', 'wifi', on ? 'on' : 'off']);

// ---------------- Bluetooth ----------------
const bt = (args, timeout) => sh('bluetoothctl', args, timeout);
let scanner = null;

async function btDevice(mac, name) {
  const info = (await bt(['info', mac], 5000)).out;
  const get = k => (info.match(new RegExp(`^\\s*${k}: (.*)$`, 'm')) || [])[1];
  return { mac, name: get('Alias') || get('Name') || name || mac, paired: get('Paired') === 'yes', connected: get('Connected') === 'yes',
    icon: get('Icon') || '' };
}

async function btState() {
  const show = await bt(['show'], 5000);
  if (!show.ok || /No default controller/i.test(show.out + show.err)) return { available: false, on: false, devices: [] };
  const on = /Powered: yes/.test(show.out);
  const list = (await bt(['devices'], 5000)).out.split('\n').map(l => l.match(/^Device ([0-9A-F:]{17}) (.*)$/i)).filter(Boolean);
  const devices = await Promise.all(list.map(m => btDevice(m[1], m[2])));
  // nameless devices only show their address; hide those while searching
  devices.sort((a, b) => b.connected - a.connected || b.paired - a.paired || a.name.localeCompare(b.name));
  return { available: true, on, scanning: !!scanner, devices };
}

const btPower = on => bt(['power', on ? 'on' : 'off'], 8000);
function btScan(on) {
  if (on && !scanner) {
    scanner = spawn('bluetoothctl', ['--timeout', '180', 'scan', 'on'], { stdio: 'ignore' });
    scanner.on('exit', () => { scanner = null; });
    scanner.on('error', () => { scanner = null; });
  } else if (!on && scanner) { scanner.kill(); scanner = null; }
}
async function btPair(mac) {
  const p = await bt(['--agent', 'NoInputNoOutput', 'pair', mac], 30000);
  if (!/Pairing successful|AlreadyExists/i.test(p.out + p.err)) {
    return { ok: false, error: /AuthenticationFailed|AuthenticationCanceled/.test(p.out + p.err) ? 'The device refused to pair' : 'Pairing failed. Put the device in pairing mode and try again.' };
  }
  await bt(['trust', mac], 8000);
  const c = await bt(['connect', mac], 20000);
  return { ok: true, connected: /Connection successful/i.test(c.out) };
}
const btConnect = async mac => ({ ok: /Connection successful/i.test((await bt(['connect', mac], 20000)).out) });
const btDisconnect = mac => bt(['disconnect', mac], 10000);
const btRemove = mac => bt(['remove', mac], 10000);

module.exports = { wifiState, wifiConnect, wifiDisconnect, wifiForget, wifiRadio,
  btState, btPower, btScan, btPair, btConnect, btDisconnect, btRemove, stop: () => btScan(false) };
