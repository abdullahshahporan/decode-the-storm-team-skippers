// Parse, validate and index one replay. No DOM here, so node can test it.

export const CLASSES = {
  SCOUT: { name: 'Scout', cost: 80, speed: 42, payload: 4, battery: 85, sensor: 160 },
  RUNNER: { name: 'Runner', cost: 110, speed: 32, payload: 7.5, battery: 115, sensor: 100 },
  HEAVY: { name: 'Heavy', cost: 150, speed: 22, payload: 16, battery: 155, sensor: 80 },
};
export const COMPONENTS = [
  ['delivery_value', 'Delivery value', 450],
  ['ontime_sla', 'On-time service', 250],
  ['energy_efficiency', 'Energy efficiency', 175],
  ['fleet_safety', 'Fleet safety', 125],
  ['early_bonus', 'Early bonus', 60],
];
export const MAX_BYTES = 32 * 1024 * 1024;
export const DOCK_RADIUS = 25;

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const word = (v) => typeof v === 'string' && v.length > 0 && v.length < 200;
const list = (v, max) => Array.isArray(v) && v.length <= max;
const point = (p) => p && num(p.x) && num(p.y) && p.x >= -1 && p.x <= 1001 && p.y >= -1 && p.y <= 1001;
const zone = (z) => point(z) && word(z.id) && num(z.radius) && z.radius >= 0 && z.radius <= 1500;

function need(ok, message) {
  if (!ok) throw new Error(message);
}

// Score parts are printed with toFixed, so each one must be a number.
const scores = (c) => !!c && typeof c === 'object' && Object.values(c).every(num);

export function parseReplay(text) {
  let raw;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  need(raw && Array.isArray(raw.frames), 'This JSON has no frames. Choose a file written by run.py --save-replay.');
  need(raw.map_size === 1000 && word(raw.scenario_id), 'The map size or scenario id is missing.');
  need(raw.frames.length > 0 && raw.frames.length <= 2000, 'The replay has no usable frames.');
  need(num(raw.final_score?.total_score) && scores(raw.final_score.components), 'The final score is missing or damaged.');
  need(list(raw.hubs, 40) && raw.hubs.length > 0 && raw.hubs.every((h) => point(h) && word(h.id)), 'Hub positions are missing.');
  need(list(raw.events, 50000) && raw.events.every((e) => e && word(e.type) && num(e.tick)), 'The event list is damaged.');
  const ids = raw.frames[0].drones?.map?.((d) => d?.id);
  need(ids?.length > 0 && ids.length <= 14 && ids.every(word), 'The drone list is damaged.');
  raw.frames.forEach((f, i) => {
    const ok = f && f.tick === raw.frames[0].tick + i && num(f.score) && scores(f.components) && f.stats
      && num(f.wind?.vx) && num(f.wind?.vy)
      && list(f.drones, 14) && f.drones.length === ids.length
      && f.drones.every((d, j) => point(d) && d.id === ids[j] && num(d.battery) && num(d.max_battery) && d.max_battery > 0
        && word(d.status) && num(d.payload_weight) && list(d.cargo, 60))
      && list(f.orders, 600) && f.orders.every((o) => point(o) && word(o.id))
      && list(f.storms, 40) && f.storms.every(zone)
      && list(f.no_fly_zones, 40) && f.no_fly_zones.every(zone)
      && list(f.recon_zones, 40) && f.recon_zones.every(zone)
      && list(f.hubs, 40) && f.hubs.length === raw.hubs.length && f.hubs.every((h, j) => h?.id === raw.hubs[j].id);
    need(ok, `Frame ${i} is damaged, so the replay was not opened.`);
  });
  return raw;
}

// Joins consecutive ticks that share a status into spans: [{id, status, from, to}].
function spans(frames, pick) {
  const open = new Map();
  const out = [];
  frames.forEach((f, i) => {
    const now = new Map(pick(f));
    for (const [id, span] of open) if (now.get(id) !== span.status) open.delete(id);
    for (const [id, status] of now) {
      const span = open.get(id);
      if (span) span.to = i + 1;
      else {
        const fresh = { id, status, from: i, to: i + 1 };
        open.set(id, fresh);
        out.push(fresh);
      }
    }
  });
  return out;
}

export function buildModel(raw, label = '') {
  const frames = raw.frames;
  const T = frames.length;
  const D = frames[0].drones.length;
  const x = new Float32Array(D * T);
  const y = new Float32Array(D * T);
  const crashTick = new Array(D).fill(-1);
  for (let t = 0; t < T; t++) {
    for (let d = 0; d < D; d++) {
      const o = frames[t].drones[d];
      x[d * T + t] = o.x;
      y[d * T + t] = o.y;
      if (o.crashed && crashTick[d] < 0) crashTick[d] = t;
    }
  }
  let scoreMax = 0;
  for (const f of frames) scoreMax = Math.max(scoreMax, f.score);
  const orders = new Map();
  for (const f of frames) for (const o of f.orders) if (!orders.has(o.id)) orders.set(o.id, o);
  return {
    raw, frames, T, D, x, y, crashTick, scoreMax, orders, label,
    key: `${raw.scenario_id}|${raw.team_name}|${raw.final_score.total_score}|${D}`,
    scenarioId: raw.scenario_id,
    name: typeof raw.scenario_name === 'string' ? raw.scenario_name.slice(0, 80) : raw.scenario_id,
    biome: raw.biome,
    seed: Number.isFinite(raw.seed) ? raw.seed : 1,
    hubs: raw.hubs,
    final: raw.final_score,
    events: raw.events.map((e, i) => ({ ...e, i })).sort((a, b) => a.tick - b.tick || a.i - b.i),
    lanes: {
      nfz: spans(frames, (f) => f.no_fly_zones.map((z) => [z.id, z.status])),
      surge: spans(frames, (f) => f.storms.filter((s) => s.surge_status !== 'CALM').map((s) => [s.id, s.surge_status])),
      outage: spans(frames, (f) => f.hubs.filter((h) => h.power_status && h.power_status !== 'ONLINE').map((h) => [h.id, h.power_status])),
    },
  };
}

// Recorded position, interpolated between two real frames. A crashed drone never moves.
export function positionAt(model, d, t, out) {
  const T = model.T;
  const i = Math.min(T - 1, Math.max(0, Math.floor(t)));
  const j = Math.min(T - 1, i + 1);
  const crash = model.crashTick[d];
  const u = crash >= 0 && i >= crash ? 0 : t - i;
  out.x = model.x[d * T + i] + (model.x[d * T + j] - model.x[d * T + i]) * u;
  out.y = model.y[d * T + i] + (model.y[d * T + j] - model.y[d * T + i]) * u;
  return out;
}

export function sameMap(a, b) {
  return a.scenarioId === b.scenarioId && a.raw.seed === b.raw.seed && a.T === b.T && a.hubs.length === b.hubs.length
    && a.hubs.every((h, i) => h.x === b.hubs[i].x && h.y === b.hubs[i].y);
}

const EVENT_NAMES = {
  DELIVERY: 'Delivery', CRASH: 'Crash', HUB_BLACKOUT: 'Power out', HUB_RESTORED: 'Power back',
  RECON_SCAN: 'Recon scan', NFZ_VIOLATION: 'No-fly hit', UNLOAD: 'Relay unload',
};
export const eventName = (type) => EVENT_NAMES[type] || String(type).slice(0, 40).toLowerCase().replaceAll('_', ' ');

export function eventDetail(e) {
  const bits = [];
  if (e.drone_id) bits.push(e.drone_id);
  if (e.type === 'DELIVERY') {
    bits.push(e.order_id, `+${num(e.points) ? e.points.toFixed(1) : '?'}`, e.ontime ? 'on time' : 'late');
  } else if (e.type === 'RECON_SCAN') bits.push(e.zone_id, `${e.revealed_count} orders found`);
  else if (e.type === 'HUB_BLACKOUT') bits.push(e.hub_id, `until tick ${e.end_tick}`);
  else bits.push(e.order_id, e.zone_id, e.hub_id);
  return bits.filter((b) => b != null && b !== '').map(String).join(', ').slice(0, 160);
}
