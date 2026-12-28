// The flat map: same replay, same zones, seen from straight above.
import { positionAt } from './replay.js';
import { labelsFor } from './describe.js';
import { token, font, fit } from './tokens.js';

const TRAIL = 34;
const TAU = Math.PI * 2;

export class Map2D {
  constructor(canvas, { compact = false } = {}) {
    this.canvas = canvas;
    this.compact = compact;
    this.p = { x: 0, y: 0 };
    this.model = null;
    this.pattern = new Map();
  }

  load(model, chart) {
    this.model = model;
    this.chart = chart;
  }

  hatch(g, color, gap) {
    const key = color + gap;
    if (!this.pattern.has(key)) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = gap;
      const t = tile.getContext('2d');
      t.strokeStyle = color;
      t.lineWidth = gap / 4;
      for (const o of [-gap, 0, gap]) {
        t.beginPath();
        t.moveTo(o - 2, gap + 2);
        t.lineTo(o + gap + 2, -2);
        t.stroke();
      }
      this.pattern.set(key, g.createPattern(tile, 'repeat'));
    }
    return this.pattern.get(key);
  }

  render(t, sel, layers) {
    const { g, w, h } = fit(this.canvas);
    const { model } = this;
    if (!model || !w || !h) return;
    const pad = this.compact ? 10 : 22;
    const k = Math.min(w - pad * 2, h - pad * 2) / 1000;
    // Leaves room for the mission panel on the left when the stage is wide enough.
    const ox = Math.max((w - 1000 * k) / 2, this.compact || w < 700 ? 0 : Math.min(308, w - 1000 * k - pad));
    const oy = (h - 1000 * k) / 2;
    Object.assign(this, { k, ox, oy });
    const X = (x) => ox + x * k;
    const Y = (y) => oy + y * k;
    const i = Math.min(model.T - 1, Math.floor(t));
    const u = t - i;
    const f = model.frames[i];
    const next = model.frames[Math.min(model.T - 1, i + 1)];
    this.frame = f;

    g.fillStyle = token('bg');
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    for (const s of this.chart) g.drawImage(s.image, X(s.min), Y(s.min), s.size * k, s.size * k);
    // Outside the 1000 by 1000 map is dimmed.
    g.fillStyle = token('map-outside');
    g.beginPath();
    g.rect(0, 0, w, h);
    g.rect(X(0), Y(0), 1000 * k, 1000 * k);
    g.fill('evenodd');
    g.strokeStyle = token('map-edge');
    g.lineWidth = 1;
    g.strokeRect(X(0) - 0.5, Y(0) - 0.5, 1000 * k + 1, 1000 * k + 1);

    const circle = (x, y, r) => {
      g.beginPath();
      g.arc(X(x), Y(y), Math.max(0, r * k), 0, TAU);
    };
    for (const r of f.recon_zones) {
      circle(r.x, r.y, r.radius);
      g.fillStyle = token('recon-fill');
      g.fill();
      g.setLineDash([2, 5]);
      g.lineWidth = 2;
      g.strokeStyle = token('recon');
      g.stroke();
      g.setLineDash([]);
    }
    f.storms.forEach((s, n) => {
      const e = next.storms[n]?.id === s.id ? next.storms[n] : s;
      const x = s.x + (e.x - s.x) * u;
      const y = s.y + (e.y - s.y) * u;
      const r = s.radius + (e.radius - s.radius) * u;
      circle(x, y, r);
      g.fillStyle = token('storm-fill');
      g.fill();
      g.strokeStyle = token('storm');
      g.lineWidth = 2;
      g.stroke();
      // Spiral arms turn with the replay tick, so a paused map stands still.
      g.lineWidth = 1.5;
      for (let a = 0; a < 3; a++) {
        g.beginPath();
        for (let q = 0; q <= 14; q++) {
          const rr = r * k * (0.16 + q * 0.052);
          const an = a * (TAU / 3) + t * 0.12 + q * 0.19;
          g.lineTo(X(x) + Math.cos(an) * rr, Y(y) + Math.sin(an) * rr);
        }
        g.stroke();
      }
      if (s.surge_status !== 'CALM' && s.target_radius > r + 1) {
        circle(x, y, s.target_radius);
        g.setLineDash([7, 5]);
        g.stroke();
        g.setLineDash([]);
      }
    });
    for (const z of f.no_fly_zones) {
      const active = z.status === 'ACTIVE';
      circle(z.x, z.y, z.radius);
      g.fillStyle = token(active ? 'nfz-fill' : 'warn-fill');
      g.fill();
      if (active) {
        g.fillStyle = this.hatch(g, token('nfz-hatch'), 9);
        g.fill();
      }
      g.strokeStyle = token(active ? 'nfz' : 'warn');
      g.lineWidth = active ? 3 : 2;
      if (!active) g.setLineDash([8, 6]);
      g.stroke();
      g.setLineDash([]);
    }

    const pick = sel?.kind === 'drone' ? sel.index : -1;
    if (layers.trails) {
      g.lineJoin = g.lineCap = 'round';
      for (let d = 0; d < model.D; d++) {
        const span = d === pick ? TRAIL * 2.6 : TRAIL;
        for (let part = 0; part < 4; part++) {
          const from = Math.max(0, i - Math.round((span * (part + 1)) / 4));
          const to = Math.max(0, i - Math.round((span * part) / 4));
          if (from === to && part) continue;
          g.beginPath();
          for (let q = from; q <= to; q++) g.lineTo(X(model.x[d * model.T + q]), Y(model.y[d * model.T + q]));
          if (part === 0) {
            positionAt(model, d, t, this.p);
            g.lineTo(X(this.p.x), Y(this.p.y));
          }
          g.globalAlpha = (1 - part * 0.24) * (pick < 0 || pick === d ? 0.9 : 0.35);
          g.strokeStyle = token('accent');
          g.lineWidth = d === pick ? 3 : 1.6;
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }

    if (layers.orders) for (const o of f.orders) this.order(g, X(o.x), Y(o.y), o, f.tick, sel?.kind === 'order' && sel.id === o.id);
    model.hubs.forEach((hub, n) => this.hub(g, X(hub.x), Y(hub.y), hub, f.hubs[n], sel?.kind === 'hub' && sel.index === n));

    if (pick >= 0 && !f.drones[pick].crashed) {
      positionAt(model, pick, t, this.p);
      circle(this.p.x, this.p.y, model.frames[0].drones[pick].sensor_radius || 0);
      g.strokeStyle = token('accent-soft');
      g.lineWidth = 1;
      g.stroke();
      g.setLineDash([5, 4]);
      g.strokeStyle = token('accent');
      g.lineWidth = 1.5;
      for (const id of f.drones[pick].cargo) {
        const o = f.orders.find((q) => q.id === id);
        if (!o) continue;
        g.beginPath();
        g.moveTo(X(this.p.x), Y(this.p.y));
        g.lineTo(X(o.x), Y(o.y));
        g.stroke();
      }
      g.setLineDash([]);
    }
    for (let d = 0; d < model.D; d++) if (d !== pick) this.drone(g, X, Y, d, t, f, i, false);
    if (pick >= 0) this.drone(g, X, Y, pick, t, f, i, true);
    this.effects(g, X, Y, t);
    if (layers.labels) this.labels(g, X, Y, w, h, f, sel, t);
  }

  order(g, x, y, o, tick, picked) {
    const loaded = o.status === 'LOADED';
    const r = (this.compact ? 3 : 4.4) * (o.priority === 'CRITICAL' ? 1.25 : 1);
    g.beginPath();
    if (o.priority === 'CRITICAL') {
      g.moveTo(x - r, y - r);
      g.lineTo(x + r, y - r);
      g.lineTo(x, y + r);
    } else if (o.priority === 'URGENT') {
      g.moveTo(x, y - r * 1.25);
      g.lineTo(x + r * 1.25, y);
      g.lineTo(x, y + r * 1.25);
      g.lineTo(x - r * 1.25, y);
    } else g.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
    g.closePath();
    g.lineWidth = 3;
    g.strokeStyle = token('ink-shadow');
    g.stroke();
    g.fillStyle = loaded ? token('accent') : tick > o.deadline_tick ? token('late') : token(`order-${String(o.priority).toLowerCase()}`) || token('text');
    g.fill();
    if (o.perishable) {
      g.beginPath();
      g.arc(x, y, r * 1.9, 0, TAU);
      g.lineWidth = 1.2;
      g.strokeStyle = token('cold');
      g.stroke();
    }
    if (picked) this.halo(g, x, y, 13);
  }

  halo(g, x, y, r) {
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.lineWidth = 2;
    g.strokeStyle = token('accent');
    g.stroke();
  }

  hub(g, x, y, hub, state, picked) {
    const r = Math.max(9, 25 * this.k);
    const out = state.power_status === 'OUTAGE';
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fillStyle = token('hub');
    g.fill();
    const pads = Math.max(1, Math.min(8, hub.charge_pads | 0));
    for (let n = 0; n < pads; n++) {
      g.beginPath();
      g.arc(x, y, r, (n / pads) * TAU + 0.16, ((n + 1) / pads) * TAU - 0.16);
      g.lineWidth = 3.5;
      g.strokeStyle = out ? token('pad-out') : n < state.occupied_pads ? token('accent') : state.power_status === 'WARNING' ? token('warn') : token('pad-free');
      g.stroke();
    }
    g.fillStyle = token('text');
    g.font = font(this.compact ? 11 : 13, 600);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (out) {
      g.strokeStyle = token('nfz');
      g.lineWidth = 2.5;
      g.beginPath();
      g.moveTo(x - r * 0.5, y - r * 0.5);
      g.lineTo(x + r * 0.5, y + r * 0.5);
      g.moveTo(x + r * 0.5, y - r * 0.5);
      g.lineTo(x - r * 0.5, y + r * 0.5);
      g.stroke();
    } else g.fillText(hub.id, x, y + 0.5);
    if (picked) this.halo(g, x, y, r + 6);
  }

  drone(g, X, Y, d, t, f, i, picked) {
    const { model } = this;
    const o = f.drones[d];
    positionAt(model, d, t, this.p);
    const x = X(this.p.x);
    const y = Y(this.p.y);
    const r = this.compact ? 5.5 : 8;
    if (o.crashed) {
      g.lineWidth = 5;
      for (const [c, lw] of [[token('ink-shadow'), 5], [token('nfz'), 2.2]]) {
        g.strokeStyle = c;
        g.lineWidth = lw;
        g.beginPath();
        g.moveTo(x - r * 0.6, y - r * 0.6);
        g.lineTo(x + r * 0.6, y + r * 0.6);
        g.moveTo(x + r * 0.6, y - r * 0.6);
        g.lineTo(x - r * 0.6, y + r * 0.6);
        g.stroke();
      }
      if (picked) this.halo(g, x, y, r + 7);
      return;
    }
    const j = Math.min(model.T - 1, i + 1);
    let vx = model.x[d * model.T + j] - model.x[d * model.T + i];
    let vy = model.y[d * model.T + j] - model.y[d * model.T + i];
    if (Math.hypot(vx, vy) < 1) [vx, vy] = [0, -1];
    g.save();
    g.translate(x, y);
    g.rotate(Math.atan2(vy, vx));
    g.beginPath();
    if (o.drone_class === 'SCOUT') {
      g.moveTo(r * 1.15, 0);
      g.lineTo(-r * 0.85, r * 0.62);
      g.lineTo(-r * 0.45, 0);
      g.lineTo(-r * 0.85, -r * 0.62);
    } else if (o.drone_class === 'HEAVY') {
      for (let n = 0; n < 6; n++) g.lineTo(Math.cos((n * TAU) / 6) * r * 1.12, Math.sin((n * TAU) / 6) * r * 1.12);
    } else {
      g.moveTo(r * 1.15, 0);
      g.lineTo(r * 0.2, r * 0.8);
      g.lineTo(-r * 0.85, r * 0.8);
      g.lineTo(-r * 0.85, -r * 0.8);
      g.lineTo(r * 0.2, -r * 0.8);
    }
    g.closePath();
    g.lineWidth = 3.5;
    g.strokeStyle = token('ink-shadow');
    g.stroke();
    g.fillStyle = token('accent');
    g.fill();
    if (o.payload_weight > 0) {
      g.fillStyle = token('on-accent');
      g.fillRect(-r * 0.35, -r * 0.3, r * 0.6, r * 0.6);
    }
    g.restore();
    if (!this.compact || picked) {
      const q = o.battery / o.max_battery;
      g.lineWidth = 2;
      g.strokeStyle = token('ink-shadow');
      g.beginPath();
      g.arc(x, y, r + 5, 0, TAU);
      g.stroke();
      g.strokeStyle = q < 0.15 ? token('nfz') : q < 0.35 ? token('warn') : token('text');
      g.beginPath();
      g.arc(x, y, r + 5, -Math.PI / 2, -Math.PI / 2 + q * TAU);
      g.stroke();
    }
    if (picked) this.halo(g, x, y, r + 10);
  }

  effects(g, X, Y, t) {
    for (const e of this.model.events) {
      const age = (t - e.tick) / 5;
      if (age < 0) break;
      if (age >= 1 || !Number.isFinite(e.x) || (e.type !== 'DELIVERY' && e.type !== 'CRASH' && e.type !== 'RECON_SCAN')) continue;
      g.beginPath();
      g.arc(X(e.x), Y(e.y), (e.type === 'RECON_SCAN' ? 60 : 24) * (1 - (1 - age) ** 3), 0, TAU);
      g.globalAlpha = 1 - age;
      g.lineWidth = 3;
      g.strokeStyle = token(e.type === 'DELIVERY' ? 'accent' : e.type === 'CRASH' ? 'nfz' : 'recon');
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  labels(g, X, Y, w, h, f, sel, t) {
    const boxes = [];
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    const size = 13;
    for (const item of labelsFor(this.model, f, sel)) {
      if (this.compact && item.kind === 'drone' && !item.strong) continue;
      let x = item.x;
      let y = item.z;
      let lift = 0;
      if (item.drone !== undefined) {
        positionAt(this.model, item.drone, t, this.p);
        x = this.p.x;
        y = this.p.y;
        lift = -26;
      } else if (item.hub !== undefined) {
        y = this.model.hubs[item.hub].y;
        lift = Math.max(9, 25 * this.k) + 16;
      } else if (item.order) lift = -24;
      g.font = font(size, 600);
      const nameW = g.measureText(item.name).width;
      g.font = font(size);
      const noteW = item.note ? g.measureText(item.note).width + 6 : 0;
      const bw = nameW + noteW + 12;
      const left = Math.min(w - bw - 4, Math.max(4, X(x) - bw / 2));
      const top = Math.min(h - 24, Math.max(4, Y(y) + lift - 10));
      if (!item.strong && boxes.some((b) => left < b[2] && left + bw > b[0] && top < b[3] && top + 20 > b[1])) continue;
      boxes.push([left - 2, top - 1, left + bw + 2, top + 21]);
      g.fillStyle = token('label');
      g.beginPath();
      g.roundRect(left, top, bw, 20, 4);
      g.fill();
      if (item.kind === 'nfz' || item.kind === 'warn' || item.strong) {
        g.fillStyle = token(item.kind === 'nfz' ? 'nfz' : item.kind === 'warn' ? 'warn' : 'accent');
        g.fillRect(left, top + 3, 3, 14);
      }
      g.fillStyle = token('text');
      g.font = font(size, 600);
      g.fillText(item.name, left + 7, top + 10.5);
      if (item.note) {
        g.fillStyle = token('muted');
        g.font = font(size);
        g.fillText(item.note, left + 13 + nameW, top + 10.5);
      }
    }
  }

  pick(px, py, frame, t) {
    let best = null;
    let reach = 22;
    const test = (x, y, bias, hit) => {
      const d = Math.hypot(this.ox + x * this.k - px, this.oy + y * this.k - py) + bias;
      if (d < reach) {
        reach = d;
        best = hit;
      }
    };
    for (let d = 0; d < this.model.D; d++) {
      positionAt(this.model, d, t, this.p);
      test(this.p.x, this.p.y, frame.drones[d].crashed ? 6 : -4, { kind: 'drone', index: d });
    }
    frame.orders.forEach((o) => test(o.x, o.y, 0, { kind: 'order', id: o.id }));
    this.model.hubs.forEach((h, i) => test(h.x, h.y, 2, { kind: 'hub', index: i }));
    return best;
  }
}
