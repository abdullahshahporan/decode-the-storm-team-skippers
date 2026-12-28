// Page wiring: loading, tabs, keyboard, and the one animation loop.
import { parseReplay, buildModel, sameMap, positionAt, MAX_BYTES } from './replay.js';
import { Player } from './player.js';
import { createTerrain, paintCharts, biomeOf } from './terrain.js';
import { Map2D } from './map2d.js';
import { Timeline } from './timeline.js';
import { Inspector } from './inspector.js';
import { Compare } from './compare.js';
import { initPlan } from './plan.js';
import { hubNote } from './describe.js';
import { token, el } from './tokens.js';

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const player = new Player();
const map2d = new Map2D($('map2d'));
const timeline = new Timeline($('timeline'), player);
const layers = { labels: true, trails: true, orders: true, wind: true };
const inspector = new Inspector({ player, select, toast, follow: () => setFollow(!following) });
const compare = new Compare(player);
const plan = initPlan();

let model = null; // run on the mission page
let sel = null;
let page = 'mission';
let view = '3d';
let chose3d = false;   // an explicit click on 3D is never overruled
let following = false;
let scene = null;
let sceneError = '';
let items = [];
let ticket = 0;
let pairTicket = 0;
let quality = 'auto';
let pair = [null, null];
let dirty = true;
const terrains = new Map();
const loaded = new Map(); // url to model, so compare does not fetch twice

// ---------- messages ----------
let toastTimer = 0;
function toast(message) {
  $('toast-text').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 9000);
}
$('toast-close').addEventListener('click', () => ($('toast').hidden = true));

function busy(on, text = 'Opening replay') {
  $('loading').hidden = !on;
  $('loading-text').textContent = text;
  $('stage').setAttribute('aria-busy', String(on));
}
const paintPause = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------- loading ----------
function landscape(m) {
  const key = JSON.stringify([m.biome, m.seed, m.hubs.map((h) => [h.x, h.y])]);
  if (!terrains.has(key)) {
    const terrain = createTerrain(m.biome, m.seed, m.hubs);
    let chart;
    terrains.set(key, { terrain, get chart() { return (chart ??= paintCharts(terrain)); } });
    if (terrains.size > 4) terrains.delete(terrains.keys().next().value);
  }
  return terrains.get(key);
}

async function fetchModel(url) {
  if (loaded.has(url)) return loaded.get(url);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The server could not send this replay (${response.status}).`);
  const item = items.find((i) => i.url === url);
  const m = buildModel(parseReplay(await response.text()), item?.variant || 'file');
  loaded.set(url, m);
  const old = [...loaded.keys()].filter((k) => !k.startsWith('file/'));
  if (old.length > 6) loaded.delete(old[0]);
  return m;
}

async function open(getModel, name) {
  const mine = ++ticket;
  if (model) setPage('mission');
  player.pause();
  busy(true, `Opening ${name}`);
  try {
    const next = await getModel();
    if (mine !== ticket) return;
    busy(true, `Building ${next.name}`);
    await paintPause();
    if (mine !== ticket) return;
    await use(next);
  } catch (error) {
    if (mine === ticket) toast(`${error.message}${model ? ' The previous replay is still open.' : ''}`);
  } finally {
    if (mine === ticket) busy(false);
  }
}

async function use(next) {
  const { terrain } = landscape(next);
  if (!scene && !sceneError) {
    try {
      if (query.get('webgl') === '0') throw new Error('3D is switched off.');
      const { Scene3D } = await import('./scene3d.js');
      scene = new Scene3D($('stage'), $('labels'));
      scene.still = calm.matches;
      scene.layers = layers;
      scene.qualityName = wantedQuality();
      scene.onGrab = () => {};
      scene.onLost = () => {
        sceneError = 'The graphics driver stopped the 3D view. The 2D map has the same replay.';
        setView('2d');
        toast(sceneError);
      };
    } catch (error) {
      sceneError = 'This browser has no WebGL, so the 2D map is shown.';
      console.info('3D view unavailable:', error.message);
      $('view-3d').disabled = true;
      $('view-3d').title = sceneError;
      setView('2d');
    }
  }
  model = next;
  if (view === '2d') map2d.load(next, landscape(next).chart);
  sel = null;
  following = false;
  scene?.load(next, terrain);
  player.load(next.T);
  inspector.load(next);
  timeline.show([{ model: next, color: token('accent'), name: 'Live score' }]);
  $('empty').hidden = true;
  $('hud').hidden = false;
  coverStale = true;
  $('hud-name').textContent = next.name;
  $('hud-meta').textContent = `${biomeOf(next.biome).label}, ${next.label}`;
  $('hud-final').textContent = next.final.total_score.toFixed(2);
  document.title = `${next.name}, replay desk`;
  frameStats.reset();
  select(null);
  refresh();
}

async function openFile(file) {
  if (!file) return;
  const name = file.name.slice(0, 60);
  const url = `file/${name}`;
  await open(async () => {
    if (file.size > MAX_BYTES) throw new Error('This file is larger than 32 MB.');
    const m = buildModel(parseReplay(await file.text()), name);
    // An opened file joins the lists, so it can be compared too.
    loaded.set(url, m);
    items = items.filter((i) => i.url !== url);
    items.push({ url, source: 'file', variant: name, scenario_id: m.scenarioId, scenario_name: m.name, final_score: m.final.total_score });
    fillPickers();
    return m;
  }, name);
  $('replay').value = [...loaded].find(([, m]) => m === model)?.[0] || '';
}

function optionText(i) {
  return `${i.scenario_name || i.scenario_id}, ${i.final_score == null ? 'no score' : i.final_score.toFixed(2)}`;
}

function fillPicker(select, blank) {
  const groups = new Map();
  for (const i of items) {
    if (!groups.has(i.variant)) groups.set(i.variant, []);
    groups.get(i.variant).push(i);
  }
  const nodes = [...groups].map(([name, list]) => {
    const group = el('optgroup', { label: name });
    group.append(...list.map((i) => el('option', { value: i.url, text: select.id === 'replay' ? optionText(i) : `${i.scenario_name || i.scenario_id}, ${name}` })));
    return group;
  });
  select.replaceChildren(el('option', { value: '', text: blank }), ...nodes);
}

async function loadList() {
  try {
    const response = await fetch('/api/replays');
    if (!response.ok) throw new Error(String(response.status));
    items = await response.json();
    // Team runs come first, samples last.
    items.sort((a, b) => (a.source > b.source) - (a.source < b.source) || a.variant.localeCompare(b.variant) || a.scenario_id.localeCompare(b.scenario_id));
  } catch {
    items = [];
    toast('The replay list did not load. Start the desk with "py desk/serve.py", or open a file.');
  }
  fillPickers();
  plan.offer(items);
}

function fillPickers() {
  for (const [id, blank] of [['replay', items.length ? 'Choose a replay' : 'No replays found'], ['cmp-pick-a', 'Choose run A'], ['cmp-pick-b', 'Choose run B']]) {
    const keep = $(id).value;
    fillPicker($(id), blank);
    $(id).value = keep;
    if ($(id).selectedIndex < 0) $(id).value = '';
  }
}

$('replay').addEventListener('change', (e) => {
  const url = e.target.value;
  if (url) open(() => fetchModel(url), e.target.selectedOptions[0].textContent);
});
$('file').addEventListener('change', (e) => {
  openFile(e.target.files[0]);
  e.target.value = '';
});
$('empty-open').addEventListener('click', () => $('file').click());

let dragDepth = 0;
addEventListener('dragenter', (e) => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  dragDepth++;
  $('drop').hidden = false;
});
addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop').hidden = true;
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  openFile(e.dataTransfer.files[0]);
});

// ---------- selection and view ----------
function select(next) {
  if (next && sel && next.kind === sel.kind && next.index === sel.index && next.id === sel.id) next = sel;
  sel = next;
  if (following && sel?.kind !== 'drone') setFollow(false);
  else if (following) scene?.setFollow(sel.index);
  inspector.setSelection(sel);
  $('cam-follow').disabled = view !== '3d';
  dirty = true;
}

function setFollow(on) {
  if (on && !model) return;
  if (on && sel?.kind !== 'drone') {
    const f = model.frames[player.frame];
    const busyOne = f.drones.findIndex((d) => !d.crashed && d.status === 'MOVING');
    following = false;
    select({ kind: 'drone', index: Math.max(0, busyOne >= 0 ? busyOne : f.drones.findIndex((d) => !d.crashed)) });
  }
  following = on;
  if (on) {
    if (view !== '3d') setView('3d');
    scene?.setFollow(sel.index);
  } else if (scene) scene.follow = -1;
  $('cam-follow').setAttribute('aria-pressed', String(on));
  $('sel-follow').textContent = on ? 'Stop following' : 'Follow';
}

function overview() {
  setFollow(false);
  scene?.overview(false);
}

function setView(next) {
  if (next === '3d' && (sceneError || !scene)) {
    if (sceneError) toast(sceneError);
    next = '2d';
  }
  view = next;
  if (view === '2d' && model && map2d.model !== model) map2d.load(model, landscape(model).chart);
  $('stage').dataset.view = view;
  $('view-3d').setAttribute('aria-pressed', String(view === '3d'));
  $('view-2d').setAttribute('aria-pressed', String(view === '2d'));
  $('cam-follow').disabled = $('cam-over').disabled = view !== '3d';
  if (view === '2d' && following) setFollow(false);
  dirty = true;
}

$('view-3d').addEventListener('click', () => { chose3d = true; setView('3d'); });
$('view-2d').addEventListener('click', () => setView('2d'));
$('cam-over').addEventListener('click', overview);
$('cam-follow').addEventListener('click', () => setFollow(!following));

for (const d of document.querySelectorAll('#stage details')) d.addEventListener('toggle', () => (coverStale = true));

for (const name of Object.keys(layers)) {
  $(`layer-${name}`).addEventListener('change', (e) => {
    layers[name] = e.target.checked;
    scene?.applyLayers();
    dirty = true;
  });
}

function wantedQuality() {
  if (quality !== 'auto') return quality;
  return scene?.software || Math.min(innerWidth, innerHeight) < 600 ? 'low' : 'high';
}
$('quality').addEventListener('change', (e) => {
  quality = e.target.value;
  frameStats.reset();
  scene?.setQuality(wantedQuality());
});

let down = null;
$('stage').addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
$('stage').addEventListener('pointerup', (e) => {
  if (!down || !model || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  if (e.target !== $('map2d') && e.target !== scene?.canvas) return;
  const box = $('stage').getBoundingClientRect();
  const f = model.frames[player.frame];
  const x = e.clientX - box.left;
  const y = e.clientY - box.top;
  select(view === '3d' ? scene.pick(x, y, f) : map2d.pick(x, y, f, player.tick));
});

// ---------- pages ----------
function setPage(next) {
  if (next === page) return;
  page = next;
  player.pause();
  for (const b of document.querySelectorAll('[data-page]')) {
    if (b.dataset.page === page) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  for (const id of ['mission', 'compare', 'plan']) $(id).hidden = id !== page;
  $('transport').hidden = page === 'plan';
  document.body.dataset.page = page;
  if (page === 'mission' && model) {
    timeline.show([{ model, color: token('accent'), name: 'Live score' }]);
    player.length = model.T;
    player.seek(player.tick);
  }
  if (page === 'compare') startCompare();
  dirty = true;
}
document.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => setPage(b.dataset.page)));

function startCompare() {
  if (!pair[0] && model) {
    const here = items.find((i) => loaded.get(i.url) === model) || items.find((i) => i.scenario_id === model.scenarioId);
    const other = here && items.find((i) => i.scenario_id === here.scenario_id && i.variant !== here.variant);
    // The starter bot is the baseline, so it takes side A when it is one of the two.
    const flip = other && /starter|baseline/i.test(other.variant) && !/^(starter|baseline)$/i.test(here.variant);
    $('cmp-pick-a').value = (flip ? other : here)?.url || '';
    $('cmp-pick-b').value = (flip ? here : other)?.url || '';
  }
  loadPair();
}

async function loadPair() {
  const urls = [$('cmp-pick-a').value, $('cmp-pick-b').value];
  const mine = ++pairTicket;
  if (!urls[0] || !urls[1]) {
    pair = [null, null];
    timeline.show([]);
    compare.refuse('Choose two runs of the same map. For example, the starter bot and your candidate on Gale Corridor.');
    return;
  }
  try {
    const [a, b] = await Promise.all(urls.map(fetchModel));
    if (mine !== pairTicket || page !== 'compare') return;
    if (!sameMap(a, b)) {
      pair = [null, null];
      timeline.show([]);
      compare.refuse(`These runs use different maps: ${a.name} and ${b.name}. Scores and positions only compare on the same map, so pick two runs of one map.`);
      return;
    }
    pair = [a, b];
    compare.load(a, b, landscape(a).chart);
    timeline.show([{ model: a, color: token('accent'), name: 'Run A' }, { model: b, color: token('run-b'), name: 'Run B' }]);
    player.length = Math.max(a.T, b.T);
    player.seek(player.tick);
  } catch (error) {
    if (mine === pairTicket) compare.refuse(error.message);
  }
}
$('cmp-pick-a').addEventListener('change', loadPair);
$('cmp-pick-b').addEventListener('change', loadPair);
$('cmp-swap').addEventListener('click', () => {
  const a = $('cmp-pick-a').value;
  $('cmp-pick-a').value = $('cmp-pick-b').value;
  $('cmp-pick-b').value = a;
  loadPair();
});
$('plan-use').addEventListener('click', () => (model ? plan.useFleet(model) : toast('Open a replay first.')));

// ---------- transport ----------
$('t-play').addEventListener('click', () => player.toggle());
$('t-prev').addEventListener('click', () => player.step(-1));
$('t-next').addEventListener('click', () => player.step(1));
$('t-start').addEventListener('click', () => player.step(-player.frame));
$('t-speed').addEventListener('change', (e) => player.setSpeed(Number(e.target.value)));
$('t-mark').addEventListener('click', mark);
function mark() {
  if (!model || page !== 'mission') return;
  inspector.addBookmark();
  inspector.showTab($('tab-marks'));
}

player.addEventListener('state', () => {
  $('t-play').dataset.playing = String(player.playing);
  $('t-play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
});
player.addEventListener('tick', refresh);

const chips = $('hud-now');
let chipKey = '';
let coverStale = true;
function refresh() {
  dirty = true;
  timeline.sync();
  $('t-tick').textContent = player.frame;
  $('t-last').textContent = `of ${player.length - 1}`;
  if (!model || page !== 'mission') return;
  const f = model.frames[Math.min(player.frame, model.T - 1)];
  $('hud-live').textContent = f.score.toFixed(1);
  const speed = Math.hypot(f.wind.vx, f.wind.vy);
  $('hud-wind').textContent = speed.toFixed(1);
  $('hud-arrow').style.transform = `rotate(${(Math.atan2(f.wind.vy, f.wind.vx) * 180) / Math.PI}deg)`;
  const now = [];
  for (const z of f.no_fly_zones) now.push([z.status === 'ACTIVE' ? 'bad' : 'warn', z.status === 'ACTIVE' ? 'i-ban' : 'i-warn', z.status === 'ACTIVE' ? `${z.id} closed until ${z.end_tick}` : `${z.id} closes at ${z.start_tick}`]);
  f.hubs.forEach((h, i) => {
    const note = hubNote(h);
    if (note) now.push([h.power_status === 'OUTAGE' ? 'bad' : 'warn', 'i-power', `${model.hubs[i].id} ${note.toLowerCase()}`]);
  });
  for (const s of f.storms) if (s.surge_status !== 'CALM') now.push([s.surge_status === 'SURGE' ? 'storm' : 'warn', 'i-storm', s.surge_status === 'SURGE' ? `Storm ${s.id} surging` : `Storm ${s.id} will surge`]);
  const key = now.join('|');
  if (key !== chipKey) {
    chipKey = key;
    coverStale = true;
    chips.replaceChildren(...now.map(([state, name, text]) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'icon');
      svg.setAttribute('aria-hidden', 'true');
      const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      u.setAttribute('href', `#${name}`);
      svg.append(u);
      return el('li', { class: `now-${state}` }, svg, el('span', { text }));
    }));
  }
  inspector.update();
}

// ---------- keyboard ----------
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || $('keys').open) return;
  const at = e.target;
  if (at.matches?.('input:not([type=range]):not([type=checkbox]), select, textarea')) return;
  const onButton = at.matches?.('button, summary, input[type=checkbox]');
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const jump = e.shiftKey ? 10 : 1;
  const actions = {
    ' ': () => !onButton && player.toggle(),
    ArrowLeft: () => player.step(-jump),
    ArrowRight: () => player.step(jump),
    Home: () => player.step(-player.length),
    End: () => player.step(player.length),
    f: () => setFollow(!following),
    o: overview,
    b: mark,
    2: () => setView('2d'),
    3: () => { chose3d = true; setView('3d'); },
    Escape: () => select(null),
    '?': () => $('keys').showModal(),
  };
  if (!(key in actions) || page === 'plan') return;
  if (page === 'compare' && !/^( |Arrow|Home|End)/.test(key)) return;
  if (actions[key]() !== false) e.preventDefault();
});
$('keys-open').addEventListener('click', () => $('keys').showModal());

// ---------- loop ----------
const frameStats = {
  frames: 0, time: 0, fps: 0, slow: 0,
  reset() {
    this.frames = this.time = this.slow = 0;
    this.skip = 40;
  },
  add(dt) {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    this.frames++;
    this.time += dt;
    if (this.time < 1) return;
    this.fps = this.frames / this.time;
    this.frames = this.time = 0;
    $('fps').textContent = view === '3d' && scene ? `${Math.round(this.fps)} fps, ${scene.qualityName} quality` : '';
    this.slow = this.fps < 34 ? this.slow + 1 : 0;
    if (this.slow >= 3 && quality === 'auto' && scene?.qualityName === 'high') {
      scene.setQuality('low');
      toast('Quality was lowered to keep the replay smooth. You can change it under Display.');
      this.reset();
    } else if (this.slow >= 3 && this.fps < 12 && quality === 'auto' && view === '3d' && !chose3d) {
      setView('2d');
      toast('3D is too slow on this computer, so the 2D map is shown. Press 3D to go back.');
      this.reset();
    }
  },
};
frameStats.reset();

// One loop drives 3D, 2D and charts, so it uses requestAnimationFrame instead of the renderer's own loop.
let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  player.advance(dt);
  const t = calm.matches ? player.frame : player.tick;
  if (page === 'mission' && model) {
    if (view === '3d') {
      if (coverStale) scene.measureCover();
      coverStale = false;
      scene.render(t, dt, player.jumps, sel);
      frameStats.add(dt);
    } else if (player.playing || dirty) map2d.render(t, sel, layers);
  } else if (page === 'compare' && (player.playing || dirty)) compare.render(t);
  if (page !== 'plan' && (player.playing || dirty || timeline.stale)) timeline.paint();
  dirty = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) player.pause();
});
calm.addEventListener('change', () => scene && (scene.still = calm.matches));
new ResizeObserver(() => {
  scene?.resize();
  dirty = true;
}).observe($('stage'));
new ResizeObserver(() => (dirty = true)).observe($('compare'));

// Read-only hooks for check.mjs.
window.desk = {
  get state() {
    return {
      page, view, following, sel, tick: player.tick, playing: player.playing, scenario: model?.scenarioId, label: model?.label,
      final: model?.final.total_score, fps: frameStats.fps, gpu: scene?.gpu, quality: scene?.qualityName, info: scene?.renderer.info.render,
      memory: scene?.renderer.info.memory,
    };
  },
  drones: () => model.frames[0].drones.map((d, i) => {
    if (view === '3d') return { id: d.id, x: scene.world.fleet.pose[i].x, y: scene.world.fleet.pose[i].z };
    const p = positionAt(model, i, player.tick, { x: 0, y: 0 });
    return { id: d.id, x: p.x, y: p.y };
  }),
  seek: (t) => player.seek(t),
  camera: (eye, target) => scene.moveTo(scene.camera.position.clone().set(...eye), scene.controls.target.clone().set(...target), 0),
};

// ---------- start ----------
async function start() {
  if (matchMedia('(max-width: 900px)').matches) $('display').open = false;
  if (['high', 'low'].includes(query.get('quality'))) $('quality').value = quality = query.get('quality');
  await loadList();
  const wanted = items.find((i) => i.url === query.get('replay')) || items.find((i) => i.scenario_id === 'pub_02_gale_corridor') || items[0];
  if (wanted) {
    $('replay').value = wanted.url;
    await open(() => fetchModel(wanted.url), optionText(wanted));
    if (query.has('tick')) player.seek(Number(query.get('tick')) || 0);
    if (query.get('view') === '2d') setView('2d');
    const d = model?.frames[0].drones.findIndex((q) => q.id === query.get('drone')) ?? -1;
    if (d >= 0) select({ kind: 'drone', index: d });
    if (query.has('follow')) setFollow(true);
  } else {
    busy(false);
    $('empty').hidden = false;
  }
  if (['compare', 'plan'].includes(query.get('page'))) setPage(query.get('page'));
  document.body.dataset.ready = 'true';
}
requestAnimationFrame(loop);
start();
