// Volume and audio outputs through PipeWire's PulseAudio interface (pactl).
// When the default output is a DSP filter (Omarchy's equalizer or speaker tuning, EasyEffects),
// volume goes to the real output underneath, the same one the desktop's volume keys change.
const { execFile } = require('child_process');

const pactl = (args, timeout = 3000) => new Promise(res =>
  execFile('pactl', args, { timeout, env: { ...process.env, LC_ALL: 'C' } }, (e, out) => res(e ? null : String(out))));
const json = async args => { try { return JSON.parse(await pactl(['-f', 'json', ...args])); } catch { return null; } };

async function sinks() { return (await json(['list', 'sinks'])) || []; }
const isVirtual = s => s.properties?.['node.virtual'] === 'true' || !!s.properties?.['node.link-group'] && !String(s.name).startsWith('alsa_');

// The sink whose volume is the one you hear: the default, or what a filter on it feeds.
async function target(all) {
  all = all || await sinks();
  const name = ((await pactl(['get-default-sink'])) || '').trim();
  let s = all.find(x => x.name === name);
  for (let hop = 0; s && isVirtual(s) && hop < 4; hop++) {
    const group = s.properties['node.link-group'];
    const ins = (await json(['list', 'sink-inputs'])) || [];
    const feed = ins.find(i => (group && i.properties['node.link-group'] === group && !i.properties['application.name'])
      || i.properties['node.name'] === `${s.name}.output`);
    const next = feed && all.find(x => x.index === feed.sink);
    if (!next || next === s) break;
    s = next;
  }
  return s || null;
}

const pct = s => { const ch = Object.values(s.volume || {})[0]; return ch ? parseInt(ch.value_percent) / 100 : 1; };

async function volume() {
  const s = await target();
  return s ? { vol: pct(s), muted: !!s.mute } : { vol: 1, muted: false };
}
// The physical outputs (filters are hidden); "def" marks the one in use.
async function outputs() {
  const all = await sinks(), t = await target(all);
  return all.filter(s => !isVirtual(s)).map(s => ({ id: s.name, name: (s.description || s.name).replace(/^Built-in Audio /, ''), def: !!t && s.name === t.name }));
}
async function setVolume(v) {
  const s = await target(); if (!s) return;
  await pactl(['set-sink-volume', s.name, Math.round(Math.max(0, Math.min(1, v)) * 100) + '%']);
}
async function stepVolume(d) {
  const s = await target(); if (!s) return;
  await pactl(['set-sink-mute', s.name, '0']);
  await pactl(['set-sink-volume', s.name, Math.round(Math.max(0, Math.min(1, pct(s) + (d > 0 ? 0.03 : -0.03))) * 100) + '%']);
}
async function toggleMute() { const s = await target(); if (s) await pactl(['set-sink-mute', s.name, 'toggle']); }
// Switch output and move playing apps over (not a filter's own stream, that would rewire the filter).
async function setOutput(name) {
  const all = await sinks();
  if (!all.some(s => s.name === name)) return;
  await pactl(['set-default-sink', name]);
  for (const i of (await json(['list', 'sink-inputs'])) || [])
    if (i.properties['application.name'] && i.properties['application.name'] !== 'EasyEffects') await pactl(['move-sink-input', String(i.index), name]);
}
// Something is playing (a film, a game): don't blank the screen.
async function playing() {
  const ins = (await json(['list', 'sink-inputs'])) || [];
  return ins.some(i => i.properties['application.name'] && !i.corked);
}

module.exports = { volume, outputs, setVolume, stepVolume, toggleMute, setOutput, playing };
