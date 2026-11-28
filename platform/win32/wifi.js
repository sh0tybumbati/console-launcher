// Wi-Fi on Windows through netsh. New networks get a WLAN profile written to a temporary file,
// so the password never appears on a command line.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { exec } = require('../common');

// netsh wants name="My Network"; Node's own quoting of the whole argument confuses it.
const netsh = (args, timeout = 10000) => exec('netsh', ['wlan', ...args], timeout, { windowsVerbatimArguments: true });
const q = s => `"${s}"`;
const xml = s => s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const LOCATION_MSG = 'Windows only lists Wi-Fi networks to apps when Location is on: Settings › Privacy & security › Location.';

async function current() {
  const r = await netsh(['show', 'interfaces']);
  const m = r.out.match(/^\s*SSID\s*:\s*(.+)$/m);     // only shown while connected
  return { ok: r.ok, out: r.out, ssid: m ? m[1].trim() : null };
}
async function profiles() {
  const r = await netsh(['show', 'profiles']);
  const body = r.out.split(/-{5,}/).slice(1).join('\n');   // user profiles come after the dashed header lines
  return new Set(body.split('\n').map(l => (l.match(/^\s{4}[^:]+?\s:\s(.+)$/) || [])[1]).filter(Boolean).map(s => s.trim()));
}

exports.list = async () => {
  const base = { canToggle: false, canDisconnect: true, canForget: true, available: true, enabled: true };
  const [scan, cur, saved] = await Promise.all([netsh(['show', 'networks', 'mode=bssid']), current(), profiles()]);
  if (/no wireless interface|wlansvc|is not running/i.test(scan.out + cur.out) && !/SSID/.test(scan.out))
    return { ...base, available: false, error: 'No Wi-Fi adapter found' };
  if (/location/i.test(scan.out) && !/SSID \d/.test(scan.out)) return { ...base, networks: [], error: LOCATION_MSG };
  const networks = [];
  for (const block of scan.out.split(/^SSID \d+\s*:/m).slice(1)) {
    const ssid = block.split('\n')[0].trim();
    if (!ssid) continue;
    const auth = (block.match(/Authenti\w*\s*:\s*(.+)/i) || [])[1] || '';
    const signal = Math.max(0, ...[...block.matchAll(/(\d+)%/g)].map(m => Number(m[1])));
    if (networks.some(n => n.ssid === ssid)) continue;
    networks.push({ ssid, signal, secure: !/^open/i.test(auth.trim()), security: auth.trim(),
      active: cur.ssid === ssid, known: saved.has(ssid) });
  }
  return { ...base, networks };
};

function profileXml(ssid, pw, hidden, security) {
  const auth = !pw ? 'open' : /WPA3/i.test(security) && !/WPA2/i.test(security) ? 'WPA3SAE' : 'WPA2PSK';
  const sec = pw
    ? `<authEncryption><authentication>${auth}</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption>
      <sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${xml(pw)}</keyMaterial></sharedKey>`
    : '<authEncryption><authentication>open</authentication><encryption>none</encryption><useOneX>false</useOneX></authEncryption>';
  return `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${xml(ssid)}</name>
  <SSIDConfig><SSID><name>${xml(ssid)}</name></SSID><nonBroadcast>${hidden ? 'true' : 'false'}</nonBroadcast></SSIDConfig>
  <connectionType>ESS</connectionType><connectionMode>auto</connectionMode>
  <MSM><security>${sec}</security></MSM>
</WLANProfile>`;
}

exports.connect = async (ssid, pw, { hidden, security = '' } = {}) => {
  if (ssid.includes('"')) return { ok: false, error: 'Network names with quotes are not supported on Windows' };
  const isKnown = (await profiles()).has(ssid);
  let added = false;
  if (!isKnown || pw) {
    const file = path.join(os.tmpdir(), `console-wifi-${crypto.randomBytes(6).toString('hex')}.xml`);
    fs.writeFileSync(file, profileXml(ssid, pw, hidden, security), { mode: 0o600 });
    const r = await netsh(['add', 'profile', `filename=${q(file)}`, 'user=current']);
    fs.rmSync(file, { force: true });
    if (!r.ok) return { ok: false, error: (r.out || r.err).trim().split('\n')[0] || 'Could not save the network' };
    added = true;
  }
  const c = await netsh(['connect', `name=${q(ssid)}`, `ssid=${q(ssid)}`]);
  if (c.ok) {
    for (let i = 0; i < 20; i++) {           // netsh returns before the connection is up
      await new Promise(r => setTimeout(r, 1000));
      if ((await current()).ssid === ssid) return { ok: true };
    }
  }
  if (added && !isKnown) await netsh(['delete', 'profile', `name=${q(ssid)}`]);
  const secure = !!pw || (!!security && !/^open/i.test(security));
  return { ok: false, error: secure ? 'Could not connect. Check the password.' : 'Could not connect', needPassword: secure };
};

exports.disconnect = async () => { await netsh(['disconnect']); return { ok: true }; };
exports.forget = async ssid => {
  const r = await netsh(['delete', 'profile', `name=${q(ssid)}`]);
  return r.ok ? { ok: true } : { ok: false, error: (r.out || r.err).trim() || 'Could not forget the network' };
};
exports.setEnabled = async () => ({ ok: false, error: 'Turn Wi-Fi on or off in Windows settings' });
