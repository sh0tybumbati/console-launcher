// Display settings: outputs, resolution, refresh rate, scale.
//   Console session (labwc): read and change with wlr-randr; saved choices are re-applied at start.
//   Hyprland: read-only (the desktop owns monitor config, e.g. Omarchy's ~/.config/hypr/monitors.lua).
const { execFile } = require('child_process');
const wm = require('./wm');

const run = (cmd, args, timeout = 6000) => new Promise(res =>
  execFile(cmd, args, { timeout }, (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || e?.message || '') })));

const r2 = n => Math.round(n * 100) / 100;

function tidyModes(list) {   // unique, biggest first, fastest first
  const seen = new Set(), out = [];
  for (const m of list) {
    const k = `${m.width}x${m.height}@${r2(m.refresh)}`;
    if (seen.has(k)) continue; seen.add(k); out.push({ width: m.width, height: m.height, refresh: r2(m.refresh), preferred: !!m.preferred });
  }
  return out.sort((a, b) => b.width * b.height - a.width * a.height || b.refresh - a.refresh);
}

async function wlrState() {
  const r = await run('wlr-randr', ['--json']);
  if (!r.ok) return null;
  let outs; try { outs = JSON.parse(r.out); } catch { return null; }
  return outs.map(o => {
    const cur = o.modes.find(m => m.current) || o.modes[0] || {};
    return { name: o.name, label: [o.make, o.model].filter(Boolean).join(' ') || o.description || o.name, enabled: o.enabled,
      width: cur.width, height: cur.height, refresh: r2(cur.refresh || 0), scale: r2(o.scale || 1), modes: tidyModes(o.modes) };
  });
}

async function hyprState() {
  const r = await run('hyprctl', ['monitors', '-j']);
  let mons; try { mons = JSON.parse(r.out); } catch { return null; }
  return mons.map(m => ({ name: m.name, label: m.description || m.name, enabled: !m.disabled,
    width: m.width, height: m.height, refresh: r2(m.refreshRate), scale: r2(m.scale),
    modes: tidyModes((m.availableModes || []).map(s => { const x = s.match(/(\d+)x(\d+)@([\d.]+)/); return x && { width: +x[1], height: +x[2], refresh: +x[3] }; }).filter(Boolean)) }));
}

async function state() {
  if (wm.kind === 'hyprland') return { managed: 'Hyprland', outputs: (await hyprState()) || [] };
  const outputs = await wlrState();
  return outputs ? { managed: null, outputs } : { managed: null, unavailable: true, outputs: [] };
}

async function apply(name, c) {
  if (wm.kind === 'hyprland') return { ok: false, error: 'Display settings are managed by Hyprland' };
  const args = ['--output', name];
  if (c.width && c.height) args.push('--mode', c.refresh ? `${c.width}x${c.height}@${c.refresh}Hz` : `${c.width}x${c.height}`);
  if (c.scale) args.push('--scale', String(c.scale));
  const r = await run('wlr-randr', args);
  return r.ok ? { ok: true } : { ok: false, error: r.err.trim().split('\n')[0] || 'Could not change the display' };
}

// Session start: re-apply saved choices for outputs that are connected now.
async function restore(saved) {
  if (!saved || wm.kind !== 'labwc') return;
  const outs = (await wlrState()) || [];
  for (const o of outs) if (saved[o.name]) await apply(o.name, saved[o.name]);
}

module.exports = { state, apply, restore };
