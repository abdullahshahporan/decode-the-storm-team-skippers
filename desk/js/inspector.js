// Right-hand panel: selection details, fleet roster, events, score and bookmarks.
import { CLASSES, COMPONENTS, eventName, eventDetail } from './replay.js';
import { statusText, pct, priorityText } from './describe.js';
import { el } from './tokens.js';

const STORE = 'desk.bookmarks.v1';
const $ = (id) => document.getElementById(id);

function put(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export function icon(name, cls = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

export class Inspector {
  constructor({ player, select, follow, toast }) {
    this.player = player;
    this.select = select;
    this.toast = toast;
    this.model = null;
    this.sel = null;
    this.tabs = [...document.querySelectorAll('.tabs [role=tab]')];
    this.tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => this.showTab(tab));
      tab.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        e.stopPropagation();
        const next = this.tabs[(i + (e.key === 'ArrowRight' ? 1 : this.tabs.length - 1)) % this.tabs.length];
        this.showTab(next);
        next.focus();
      });
    });
    $('sel-close').addEventListener('click', () => select(null));
    $('sel-follow').addEventListener('click', follow);
    $('event-type').addEventListener('change', () => this.fillEvents());
    $('event-mine').addEventListener('change', () => this.fillEvents());
    $('mark-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.addBookmark($('mark-note').value.trim().slice(0, 300));
      $('mark-note').value = '';
    });
    $('mark-export').addEventListener('click', () => this.exportBookmarks());
  }

  showTab(tab) {
    for (const t of this.tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    }
  }

  load(model) {
    this.model = model;
    this.sel = null;
    this.readBookmarks();
    this.rows = model.frames[0].drones.map((d, i) => {
      const status = el('span', { class: 'muted' });
      const cargo = el('span', { class: 'num muted' });
      const fill = el('i');
      const level = el('span', { class: 'num' });
      const row = el('button', { class: 'drone-row', type: 'button', onclick: () => this.select({ kind: 'drone', index: i }) },
        icon(`craft-${d.drone_class in CLASSES ? d.drone_class.toLowerCase() : 'runner'}`, 'craft'),
        el('span', { class: 'who' }, el('b', { text: d.id }), status),
        cargo,
        el('span', { class: 'level' }, level, el('span', { class: 'meter' }, fill)));
      return { row, status, cargo, fill, level };
    });
    $('roster').replaceChildren(...this.rows.map((r) => r.row));

    $('score-table').replaceChildren(...COMPONENTS.map(([key, name, max]) => {
      const final = model.final.components[key] ?? 0;
      const live = el('td', { class: 'num' });
      const fill = el('i');
      fill.style.transform = `scaleX(${Math.min(1, final / max)})`;
      const row = el('tr', {},
        el('th', { scope: 'row' }, el('span', { text: name }), el('span', { class: 'meter' }, fill)),
        live, el('td', { class: 'num strong', text: final.toFixed(1) }), el('td', { class: 'num muted', text: String(max) }));
      row.live = live;
      row.key = key;
      return row;
    }));
    put($('final-total'), model.final.total_score.toFixed(2));
    const s = model.final.stats || {};
    const n = (v) => (Number.isFinite(v) ? v : '?');
    $('final-facts').replaceChildren(...[
      ['Delivered', `${n(s.delivered_orders)} of ${n(s.total_orders)} orders`],
      ['On time', `${n(s.ontime_orders)}, late ${n(s.late_orders)}`],
      ['Crashed drones', String(n(s.crashed_drones))],
      ['No-fly hits', String(n(s.nfz_violations))],
      ['Invalid actions', String(n(s.invalid_actions))],
      ['Fleet cost', `${n(model.raw.fleet_cost)} of ${n(model.raw.fleet_budget)} credits`],
    ].flatMap(([a, b]) => [el('dt', { text: a }), el('dd', { text: b })]));

    const types = [...new Set(model.events.map((e) => e.type))].sort();
    $('event-type').replaceChildren(el('option', { value: '', text: `All events (${model.events.length})` }),
      ...types.map((t) => el('option', { value: t, text: `${eventName(t)} (${model.events.filter((e) => e.type === t).length})` })));
    $('event-mine').checked = false;
    this.fillEvents();
    this.fillBookmarks();
    this.setSelection(null);
  }

  setSelection(sel) {
    this.sel = sel;
    this.rows?.forEach((r, i) => r.row.setAttribute('aria-pressed', String(sel?.kind === 'drone' && sel.index === i)));
    $('selection').hidden = !sel;
    $('event-mine').disabled = sel?.kind !== 'drone';
    if ($('event-mine').checked) {
      if (sel?.kind !== 'drone') $('event-mine').checked = false;
      this.fillEvents();
    }
    this.selShape = '';
    this.update();
  }

  update() {
    const { model } = this;
    if (!model) return;
    const f = model.frames[Math.min(this.player.frame, model.T - 1)];
    f.drones.forEach((d, i) => {
      const r = this.rows[i];
      const p = d.crashed ? 0 : pct(d);
      put(r.status, d.crashed ? `Crashed at ${model.crashTick[i]}` : statusText(d.status));
      put(r.cargo, d.payload_weight > 0 ? `${d.payload_weight.toFixed(1)} kg` : '');
      put(r.level, d.crashed ? 'Lost' : `${p}%`);
      r.fill.style.transform = `scaleX(${p / 100})`;
      r.row.dataset.level = d.crashed ? 'lost' : p < 15 ? 'bad' : p < 35 ? 'low' : 'ok';
    });
    for (const row of $('score-table').children) put(row.live, (f.components[row.key] ?? 0).toFixed(1));
    put($('live-total'), f.score.toFixed(2));
    this.updateSelection(f);
    this.markEvents(f.tick);
  }

  updateSelection(f) {
    const { sel, model } = this;
    if (!sel) return;
    let title = '';
    let kind = '';
    let facts = [];
    let cargo = [];
    if (sel.kind === 'drone') {
      const d = f.drones[sel.index];
      title = d.id;
      kind = CLASSES[d.drone_class]?.name || String(d.drone_class);
      cargo = d.cargo;
      facts = [
        ['Status', d.crashed ? `Crashed at tick ${model.crashTick[sel.index]}` : statusText(d.status)],
        ['Battery', `${d.battery.toFixed(1)} of ${d.max_battery} (${pct(d)}%)`],
        ['Cargo', `${d.payload_weight.toFixed(1)} of ${d.max_payload} kg`],
        ['Position', `x ${d.x.toFixed(1)}, y ${d.y.toFixed(1)}`],
        ['Bot label', d.debug_label ? String(d.debug_label).slice(0, 120) : 'None'],
      ];
    } else if (sel.kind === 'order') {
      const o = f.orders.find((q) => q.id === sel.id);
      const known = o || model.orders.get(sel.id);
      title = sel.id;
      kind = `${priorityText(known.priority)} order`;
      const left = known.deadline_tick - f.tick;
      facts = o ? [
        ['Status', o.status === 'LOADED' ? `On ${o.assigned_drone || 'a drone'}` : `Waiting at ${o.hub_id}`],
        ['Due', left >= 0 ? `Tick ${o.deadline_tick}, ${left} left` : `Tick ${o.deadline_tick}, ${-left} late`],
        ['Expires', `Tick ${o.expire_tick}`],
        ['Weight', `${o.weight} kg`],
        ['Freshness', o.perishable ? `${Math.round(o.freshness * 100)}%, loses ${(o.decay_rate * 100).toFixed(1)} points a tick` : 'Does not spoil'],
      ] : [['Status', f.tick < known.spawn_tick ? `Appears at tick ${known.spawn_tick}` : 'No longer on the map'], ['Weight', `${known.weight} kg`], ['Due', `Tick ${known.deadline_tick}`]];
    } else {
      const hub = model.hubs[sel.index];
      const h = f.hubs[sel.index];
      title = `${hub.id} ${hub.name || ''}`;
      kind = 'Hub';
      const here = f.drones.filter((d) => !d.crashed && Math.hypot(d.x - hub.x, d.y - hub.y) <= 25.1).length;
      facts = [
        ['Power', h.power_status === 'OUTAGE' ? `Out until tick ${h.blackout_end}` : h.power_status === 'WARNING' ? `On, goes out in ${h.blackout_in} ticks` : 'On'],
        ['Pads in use', `${h.occupied_pads} of ${hub.charge_pads}`],
        ['Orders waiting', String(h.waiting_orders)],
        ['Drones here', String(here)],
      ];
    }
    put($('sel-title'), title);
    put($('sel-kind'), kind);
    $('sel-follow').hidden = sel.kind !== 'drone';
    const list = $('sel-facts');
    const shape = facts.map((x) => x[0]).join();
    if (this.selShape !== shape) {
      this.selShape = shape;
      list.replaceChildren(...facts.flatMap(([a]) => [el('dt', { text: a }), el('dd')]));
    }
    facts.forEach(([, b], i) => put(list.children[i * 2 + 1], b));
    const ids = cargo.join();
    if (this.cargoIds !== ids) {
      this.cargoIds = ids;
      $('sel-cargo').replaceChildren(...cargo.map((id) => el('button', { type: 'button', class: 'chip', text: id, onclick: () => this.select({ kind: 'order', id }) })));
    }
  }

  fillEvents() {
    const type = $('event-type').value;
    const mine = $('event-mine').checked && this.sel?.kind === 'drone' ? this.model.frames[0].drones[this.sel.index].id : null;
    const items = this.model.events.filter((e) => (!type || e.type === type) && (!mine || e.drone_id === mine));
    this.eventRows = items.slice(0, 600).map((e) => {
      const row = el('button', { type: 'button', class: 'event-row', onclick: () => this.jump(e) },
        el('span', { class: 'num', text: String(e.tick) }),
        icon(({ DELIVERY: 'i-box', CRASH: 'i-cross', RECON_SCAN: 'i-scan', NFZ_VIOLATION: 'i-ban', HUB_BLACKOUT: 'i-power', HUB_RESTORED: 'i-power' })[e.type] || 'i-dot', `icon ev-${e.type === 'DELIVERY' && !e.ontime ? 'LATE' : /^[A-Z_]+$/.test(e.type) ? e.type : 'OTHER'}`),
        el('span', { class: 'what' }, el('b', { text: eventName(e.type) }), el('span', { class: 'muted', text: eventDetail(e) })));
      return { row, tick: e.tick };
    });
    $('events').replaceChildren(...this.eventRows.map((r) => r.row));
    if (!items.length) $('events').append(el('p', { class: 'muted pad', text: 'No events match this filter.' }));
    if (items.length > 600) $('events').append(el('p', { class: 'muted pad', text: 'The first 600 are listed. Pick a type to see the rest.' }));
    this.nowRow = null;
    this.markEvents(this.player.frame);
  }

  markEvents(tick) {
    let now = null;
    for (const r of this.eventRows) {
      if (r.tick > tick) break;
      now = r;
    }
    if (now === this.nowRow) return;
    this.nowRow?.row.removeAttribute('aria-current');
    now?.row.setAttribute('aria-current', 'true');
    this.nowRow = now;
    const box = $('events');
    if (now && this.player.playing && box.offsetParent) box.scrollTop = now.row.offsetTop - box.clientHeight / 2;
  }

  jump(e) {
    this.player.pause();
    this.player.seek(Math.min(this.model.T - 1, e.tick));
    const d = this.model.frames[0].drones.findIndex((q) => q.id === e.drone_id);
    if (d >= 0) this.select({ kind: 'drone', index: d });
    else if (e.hub_id) {
      const h = this.model.hubs.findIndex((q) => q.id === e.hub_id);
      if (h >= 0) this.select({ kind: 'hub', index: h });
    }
  }

  readBookmarks() {
    this.marks = [];
    try {
      const all = JSON.parse(localStorage.getItem(STORE) || '{}');
      const mine = all[this.model.key];
      if (Array.isArray(mine)) {
        this.marks = mine.filter((m) => Number.isInteger(m?.tick) && m.tick >= 0 && m.tick < this.model.T)
          .map((m) => ({ tick: m.tick, note: String(m.note || '').slice(0, 300) }));
      }
    } catch { /* storage blocked or damaged: start with an empty list */ }
  }

  saveBookmarks() {
    try {
      const all = JSON.parse(localStorage.getItem(STORE) || '{}');
      if (this.marks.length) all[this.model.key] = this.marks;
      else delete all[this.model.key];
      localStorage.setItem(STORE, JSON.stringify(all));
    } catch {
      this.toast('This browser blocks storage. Export the bookmarks before you close the page.');
    }
  }

  addBookmark(note = '') {
    if (!this.model) return;
    const tick = Math.min(this.player.frame, this.model.T - 1);
    const old = this.marks.find((m) => m.tick === tick);
    if (old) old.note = note || old.note;
    else this.marks.push({ tick, note });
    this.marks.sort((a, b) => a.tick - b.tick);
    this.saveBookmarks();
    this.fillBookmarks();
  }

  fillBookmarks() {
    $('mark-count').textContent = this.marks.length ? ` (${this.marks.length})` : '';
    $('mark-export').disabled = !this.marks.length;
    $('marks').replaceChildren(...this.marks.map((m) => {
      const note = el('input', { type: 'text', maxlength: 300, placeholder: 'Add a note', 'aria-label': `Note for tick ${m.tick}`, onchange: (e) => { m.note = e.target.value; this.saveBookmarks(); } });
      note.value = m.note;
      return el('li', {},
        el('button', { type: 'button', class: 'chip', text: `Tick ${m.tick}`, onclick: () => { this.player.pause(); this.player.seek(m.tick); } }),
        note,
        el('button', { type: 'button', class: 'ghost', 'aria-label': `Delete bookmark at tick ${m.tick}`, onclick: () => { this.marks.splice(this.marks.indexOf(m), 1); this.saveBookmarks(); this.fillBookmarks(); } }, icon('i-cross')));
    }));
    if (!this.marks.length) $('marks').append(el('li', { class: 'muted', text: 'No bookmarks yet. Press B to mark the current tick.' }));
  }

  exportBookmarks() {
    const { model } = this;
    const data = {
      scenario: model.scenarioId, run: model.label, team: model.raw.team_name, final_score: model.final.total_score,
      bookmarks: this.marks.map((m) => {
        const f = model.frames[m.tick];
        return {
          tick: f.tick, note: m.note, live_score: f.score,
          events: model.events.filter((e) => e.tick === f.tick).map(({ i, ...e }) => e),
          drones: f.drones.map((d) => ({ id: d.id, status: d.status, x: d.x, y: d.y, battery: d.battery, debug_label: d.debug_label })),
        };
      }),
    };
    const link = el('a', { download: `bookmarks_${model.scenarioId.replace(/[^\w-]/g, '_')}.json` });
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }
}
