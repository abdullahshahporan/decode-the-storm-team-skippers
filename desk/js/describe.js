// Words for what is on the map. Used by both views and the inspector.
const STATUS = {
  MOVING: 'Flying', DOCKED: 'Docked', CHARGING: 'Charging', LOADING: 'Loading', DELIVERING: 'Delivering',
  HOVER: 'Hovering', NO_POWER: 'No power', WAITING_PAD: 'Waiting for a pad', CRASHED: 'Crashed',
};
export const statusText = (s) => STATUS[s] || String(s).slice(0, 30).toLowerCase().replaceAll('_', ' ');
export const pct = (d) => Math.round((d.battery / d.max_battery) * 100);
export const priorityText = (p) => ({ STANDARD: 'Standard', URGENT: 'Urgent', CRITICAL: 'Critical' })[p] || String(p).slice(0, 20);

export function hubNote(hub) {
  if (hub.power_status === 'OUTAGE') return `Power out until ${hub.blackout_end}`;
  if (hub.power_status === 'WARNING') return `Power out in ${hub.blackout_in}`;
  return '';
}

// In drawing order: earlier labels win when two would overlap.
export function labelsFor(model, frame, sel, wallTop = 0) {
  const out = [];
  if (sel?.kind === 'drone') {
    const d = frame.drones[sel.index];
    out.push({ key: `d${sel.index}`, kind: 'drone', strong: true, drone: sel.index, name: d.id, note: d.crashed ? 'Crashed' : `${pct(d)}%` });
  } else if (sel?.kind === 'order') {
    const o = frame.orders.find((q) => q.id === sel.id);
    if (o) out.push({ key: 'order', kind: 'order', strong: true, order: o, x: o.x, z: o.y, name: o.id, note: `${priorityText(o.priority)}, due ${o.deadline_tick}` });
  }
  for (const z of frame.no_fly_zones) {
    const active = z.status === 'ACTIVE';
    out.push({
      key: `z${z.id}`, kind: active ? 'nfz' : 'warn', x: z.x, y: (active ? wallTop : 15) + 6, z: z.y - z.radius * 0.35,
      name: active ? 'No-fly zone' : 'No-fly warning', note: active ? `until ${z.end_tick}` : `starts ${z.start_tick}`,
    });
  }
  frame.hubs.forEach((h, i) => {
    const hub = model.hubs[i];
    const note = hubNote(h);
    out.push({ key: `h${i}`, kind: h.power_status === 'OUTAGE' ? 'nfz' : h.power_status === 'WARNING' ? 'warn' : 'hub', below: true, hub: i, x: hub.x, y: 0, z: hub.y + 27, name: String(hub.name || hub.id).slice(0, 24), note });
  });
  for (const [index, s] of frame.storms.entries()) {
    const note = s.surge_status === 'SURGE' ? 'surging' : s.surge_status === 'WARNING' ? `will grow to ${Math.round(s.target_radius)}` : '';
    out.push({ key: `s${s.id}`, kind: s.surge_status === 'WARNING' ? 'warn' : 'storm', storm: index, x: s.x, y: 165, z: s.y, name: `Storm ${s.id}`, note });
  }
  for (const r of frame.recon_zones) {
    out.push({ key: `r${r.id}`, kind: 'recon', x: r.x, y: 8, z: r.y, name: `Recon ${r.id}`, note: `${r.hidden_order_count} hidden orders` });
  }
  frame.drones.forEach((d, i) => {
    if (sel?.kind === 'drone' && sel.index === i) return;
    if (d.crashed) return;
    out.push({ key: `d${i}`, kind: 'drone', drone: i, name: d.id, note: `${pct(d)}%` });
  });
  return out;
}
