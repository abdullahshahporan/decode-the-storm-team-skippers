// Score strip with event marks and hazard bands under one scrubber.
import { eventName, eventDetail } from './replay.js';
import { token, font, fit, el } from './tokens.js';

const GUTTER = 74;
const EDGE = 8;
const LANES = [['nfz', 'No-fly'], ['surge', 'Surge'], ['outage', 'Outage']];

export class Timeline {
  constructor(root, player) {
    this.root = root;
    this.player = player;
    this.canvas = root.querySelector('canvas');
    this.range = root.querySelector('input');
    this.tip = root.querySelector('.tip');
    this.base = document.createElement('canvas');
    this.runs = [];
    this.stale = true;
    this.range.addEventListener('input', () => {
      player.pause();
      player.seek(Number(this.range.value));
    });
    root.addEventListener('pointermove', (e) => this.hover(e));
    root.addEventListener('pointerleave', () => (this.tip.hidden = true));
    new ResizeObserver(() => (this.stale = true)).observe(this.canvas);
  }

  // One run on the mission page, two on the compare page.
  show(runs) {
    this.runs = runs;
    this.length = runs.length ? Math.max(...runs.map((r) => r.model.T)) : 1;
    this.range.max = this.length - 1;
    this.range.disabled = !runs.length;
    this.stale = true;
  }

  x(tick) {
    return GUTTER + EDGE + (tick / Math.max(1, this.length - 1)) * (this.w - GUTTER - EDGE * 2);
  }

  paint() {
    if (!this.canvas.clientWidth) return;
    if (this.stale) this.paintBase();
    const { g, w, h } = fit(this.canvas);
    g.clearRect(0, 0, w, h);
    g.drawImage(this.base, 0, 0, w, h);
    if (!this.runs.length) return;
    const x = Math.round(this.x(this.player.tick)) + 0.5;
    g.strokeStyle = token('text');
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x, 2);
    g.lineTo(x, h - 2);
    g.stroke();
    g.fillStyle = token('text');
    g.beginPath();
    g.moveTo(x - 6, 0);
    g.lineTo(x + 6, 0);
    g.lineTo(x + 6, 5);
    g.lineTo(x, 11);
    g.lineTo(x - 6, 5);
    g.fill();
  }

  paintBase() {
    this.stale = false;
    const { w, h } = fit(this.canvas);
    this.w = w;
    this.base.width = this.canvas.width;
    this.base.height = this.canvas.height;
    const g = this.base.getContext('2d');
    g.setTransform(this.canvas.width / w, 0, 0, this.canvas.height / h, 0, 0);
    if (!this.runs.length) return;
    const laneH = 16;
    const eventH = 16;
    const plotH = h - eventH - laneH * LANES.length - 8;
    const top = 8;
    const max = Math.max(...this.runs.map((r) => r.model.scoreMax), 1) * 1.04;
    const y = (score) => top + (plotH - top) * (1 - score / max);
    this.y = y;
    const left = GUTTER + EDGE;
    const right = w - EDGE;

    g.font = font(13);
    g.textBaseline = 'middle';
    g.fillStyle = token('muted');
    g.fillText('Score', 0, top + 12);
    g.fillText('Events', 0, plotH + eventH / 2 + 2);
    g.strokeStyle = token('grid');
    g.lineWidth = 1;
    for (let t = 0; t < this.length; t += 40) {
      const x = Math.round(this.x(t)) + 0.5;
      g.beginPath();
      g.moveTo(x, top);
      g.lineTo(x, h);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(left, plotH + 0.5);
    g.lineTo(right, plotH + 0.5);
    g.stroke();

    this.runs.forEach((run, n) => {
      const { frames } = run.model;
      g.beginPath();
      frames.forEach((f, i) => g.lineTo(this.x(i), y(f.score)));
      if (n === 0 && this.runs.length === 1) {
        g.save();
        g.lineTo(this.x(frames.length - 1), plotH);
        g.lineTo(left, plotH);
        g.fillStyle = token('accent-wash');
        g.fill();
        g.restore();
        g.beginPath();
        frames.forEach((f, i) => g.lineTo(this.x(i), y(f.score)));
      }
      g.strokeStyle = run.color;
      g.lineWidth = 2;
      g.lineJoin = 'round';
      g.stroke();
    });

    const cy = plotH + eventH / 2 + 2;
    const single = this.runs.length === 1;
    this.runs.forEach((run, n) => {
      const mid = single ? cy : cy + (n ? 4 : -4);
      for (const e of run.model.events) {
        const x = this.x(Math.min(e.tick, this.length - 1));
        g.lineWidth = 1.8;
        if (e.type === 'DELIVERY') {
          g.fillStyle = single ? token(e.ontime ? 'accent' : 'late') : run.color;
          g.fillRect(x - 1, mid - (single ? 5 : 3), 2, single ? 10 : 6);
        } else if (e.type === 'CRASH') {
          const r = single ? 3.6 : 2.6;
          g.strokeStyle = token('nfz');
          g.beginPath();
          g.moveTo(x - r, mid - r);
          g.lineTo(x + r, mid + r);
          g.moveTo(x + r, mid - r);
          g.lineTo(x - r, mid + r);
          g.stroke();
        } else if (e.type === 'RECON_SCAN') {
          g.strokeStyle = token('recon');
          g.beginPath();
          g.arc(x, mid, single ? 4 : 2.6, 0, 7);
          g.stroke();
        } else if (e.type === 'NFZ_VIOLATION') {
          g.fillStyle = token('nfz');
          g.beginPath();
          g.moveTo(x - 4, mid + 4);
          g.lineTo(x + 4, mid + 4);
          g.lineTo(x, mid - 4);
          g.fill();
        }
      }
    });

    LANES.forEach(([key, name], n) => {
      const ly = plotH + eventH + 6 + n * laneH;
      g.fillStyle = token('muted');
      g.fillText(name, 0, ly + laneH / 2);
      g.fillStyle = token('track');
      g.fillRect(left, ly + 3, right - left, laneH - 6);
      for (const s of this.runs[0].model.lanes[key]) {
        const a = this.x(s.from);
        const b = this.x(Math.min(this.length - 1, s.to));
        const live = s.status !== 'WARNING';
        if (live) {
          g.fillStyle = token(key === 'surge' ? 'storm' : 'nfz');
          g.fillRect(a, ly + 2, Math.max(2, b - a), laneH - 4);
        } else {
          g.strokeStyle = token('warn');
          g.lineWidth = laneH - 7;
          g.setLineDash([4, 3]);
          g.beginPath();
          g.moveTo(a, ly + laneH / 2);
          g.lineTo(b, ly + laneH / 2);
          g.stroke();
          g.setLineDash([]);
        }
      }
    });
  }

  sync() {
    if (document.activeElement !== this.range || Number(this.range.value) !== this.player.frame) this.range.value = this.player.frame;
    this.range.setAttribute('aria-valuetext', `Tick ${this.player.frame}`);
  }

  hover(e) {
    if (!this.runs.length || e.pointerType === 'touch') return;
    const box = this.root.getBoundingClientRect();
    const px = e.clientX - box.left;
    const span = this.w - GUTTER - EDGE * 2;
    const tick = Math.round(((px - GUTTER - EDGE) / span) * (this.length - 1));
    if (tick < 0 || tick >= this.length) {
      this.tip.hidden = true;
      return;
    }
    if (tick !== this.tipTick || this.tip.hidden) {
      this.tipTick = tick;
      const rows = [el('b', { text: `Tick ${tick}` })];
      for (const run of this.runs) {
        const f = run.model.frames[tick];
        if (f) rows.push(el('span', { text: `${this.runs.length > 1 ? `${run.name}: ` : 'Live score '}${f.score.toFixed(1)}` }));
      }
      if (this.runs.length === 1) {
        const near = this.runs[0].model.events.filter((q) => Math.abs(q.tick - tick) <= 1);
        for (const q of near.slice(0, 4)) rows.push(el('span', { text: `${eventName(q.type)}: ${eventDetail(q)}` }));
        if (near.length > 4) rows.push(el('span', { text: `and ${near.length - 4} more` }));
      }
      this.tip.replaceChildren(...rows);
      this.tip.hidden = false;
    }
    const w = this.tip.offsetWidth;
    this.tip.style.transform = `translate(${Math.min(box.width - w, Math.max(0, px - w / 2))}px, calc(-100% - 8px))`;
  }
}
