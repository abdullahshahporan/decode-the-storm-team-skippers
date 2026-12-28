// Two runs of one map on one clock.
import { COMPONENTS, CLASSES } from './replay.js';
import { Map2D } from './map2d.js';
import { token, font, fit, el } from './tokens.js';

const $ = (id) => document.getElementById(id);
const LAYERS = { trails: true, orders: true, labels: true };

export function fleetText(model) {
  const n = {};
  for (const d of model.frames[0].drones) n[d.drone_class] = (n[d.drone_class] || 0) + 1;
  return Object.entries(n).map(([c, k]) => `${k} ${CLASSES[c]?.name || c}`).join(', ');
}

export class Compare {
  constructor(player) {
    this.player = player;
    this.maps = [new Map2D($('cmp-a'), { compact: true }), new Map2D($('cmp-b'), { compact: true })];
    this.gap = $('cmp-gap');
    this.runs = null;
    new ResizeObserver(() => (this.dirty = true)).observe(this.gap);
  }

  // Shows a message instead of maps when there is nothing valid to compare.
  refuse(message) {
    this.runs = null;
    $('cmp-message').textContent = message;
    $('cmp-message').hidden = false;
    $('cmp-body').hidden = true;
  }

  load(a, b, chart) {
    this.runs = [a, b];
    this.maps[0].load(a, chart);
    this.maps[1].load(b, chart);
    $('cmp-message').hidden = true;
    $('cmp-body').hidden = false;
    this.dirty = true;
    this.length = Math.min(a.T, b.T);
    [a, b].forEach((m, i) => {
      $(`cmp-fleet-${i ? 'b' : 'a'}`).textContent = fleetText(m);
    });
    const diff = (x, y, digits = 1) => {
      const d = y - x;
      return `${d > 0 ? '+' : d < 0 ? '\u2212' : ''}${Math.abs(d).toFixed(digits)}`;
    };
    const rows = COMPONENTS.map(([key, name]) => [name, a.final.components[key] ?? 0, b.final.components[key] ?? 0]);
    rows.push(['Final score', a.final.total_score, b.final.total_score]);
    $('cmp-table').replaceChildren(...rows.map(([name, x, y], i) => el('tr', { class: i === rows.length - 1 ? 'total' : '' },
      el('th', { scope: 'row', text: name }), el('td', { class: 'num', text: x.toFixed(i === rows.length - 1 ? 2 : 1) }), el('td', { class: 'num', text: y.toFixed(i === rows.length - 1 ? 2 : 1) }), el('td', { class: 'num strong', text: diff(x, y, i === rows.length - 1 ? 2 : 1) }))));
  }

  render(t) {
    if (!this.runs) return;
    for (const m of this.maps) m.render(Math.min(t, m.model.T - 1), null, LAYERS);
    this.paintGap(t);
    const i = this.player.frame;
    if (i === this.shown && !this.dirty) return;
    this.shown = i;
    this.dirty = false;
    this.runs.forEach((m, n) => {
      const f = m.frames[Math.min(i, m.T - 1)];
      $(`cmp-live-${n ? 'b' : 'a'}`).textContent = `${f.score.toFixed(1)} live, ${f.stats.delivered_orders} delivered`;
    });
    const k = Math.min(i, this.length - 1);
    const d = this.runs[1].frames[k].score - this.runs[0].frames[k].score;
    $('cmp-lead').textContent = Math.abs(d) < 0.05 ? `Level at tick ${k}` : `Run ${d > 0 ? 'B' : 'A'} leads by ${Math.abs(d).toFixed(1)} live points at tick ${k}`;
  }

  paintGap(t) {
    const { g, w, h } = fit(this.gap);
    if (!w || !h) return;
    g.clearRect(0, 0, w, h);
    const [a, b] = this.runs;
    const n = this.length;
    const gaps = this.gapOf === a && this.gapWith === b ? this.gaps : (this.gaps = Array.from({ length: n }, (_, i) => b.frames[i].score - a.frames[i].score));
    this.gapOf = a;
    this.gapWith = b;
    const top = Math.max(10, ...gaps);
    const low = Math.min(-10, ...gaps);
    const left = 48;
    const X = (i) => left + (i / (n - 1)) * (w - left - 8);
    const Y = (v) => 10 + ((top - v) / (top - low)) * (h - 20);
    g.font = font(13);
    g.fillStyle = token('muted');
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    g.fillText('0', left - 10, Y(0));
    if (top > 12) g.fillText(`+${Math.round(top)}`, left - 10, Y(top) + 3);
    if (low < -12) g.fillText(`\u2212${Math.round(-low)}`, left - 10, Y(low) - 3);
    g.textAlign = 'left';
    for (const [sign, color] of [[1, token('run-b')], [-1, token('accent')]]) {
      g.beginPath();
      g.moveTo(X(0), Y(0));
      gaps.forEach((v, i) => g.lineTo(X(i), Y(sign > 0 ? Math.max(0, v) : Math.min(0, v))));
      g.lineTo(X(n - 1), Y(0));
      g.globalAlpha = 0.28;
      g.fillStyle = color;
      g.fill();
      g.globalAlpha = 1;
      g.save();
      g.beginPath();
      if (sign > 0) g.rect(0, 0, w, Y(0));
      else g.rect(0, Y(0), w, h);
      g.clip();
      g.beginPath();
      gaps.forEach((v, i) => g.lineTo(X(i), Y(v)));
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.stroke();
      g.restore();
    }
    g.strokeStyle = token('line');
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(left, Math.round(Y(0)) + 0.5);
    g.lineTo(w - 8, Math.round(Y(0)) + 0.5);
    g.stroke();
    const x = Math.round(X(Math.min(t, n - 1))) + 0.5;
    g.strokeStyle = token('text');
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x, 4);
    g.lineTo(x, h - 4);
    g.stroke();
  }
}
