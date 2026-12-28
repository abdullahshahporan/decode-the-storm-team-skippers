// Fleet budget and competition score calculators.
import { CLASSES } from './replay.js';
import { fleet, readNumber, setScore, composite, MAX_FLEET } from './calc.js';
import { icon } from './inspector.js';
import { el } from './tokens.js';

const $ = (id) => document.getElementById(id);
const MAPS = [
  ['pub_01_valley_ops', 'Valley Ops', 1000],
  ['pub_02_gale_corridor', 'Gale Corridor', 1050],
  ['pub_03_cold_chain_surge', 'Cold Chain Surge', 1000],
  ['pub_04_frontier_relay', 'Frontier Relay', 1100],
];

export function initPlan() {
  const counts = { SCOUT: 3, RUNNER: 4, HEAVY: 2 };
  const rows = {};
  $('plan-map').replaceChildren(...MAPS.map(([id, name, b]) => el('option', { value: id, text: `${name}, ${b}` })), el('option', { value: 'custom', text: 'Custom budget' }));
  $('plan-classes').replaceChildren(...Object.entries(CLASSES).map(([key, c]) => {
    const count = el('output', { class: 'num count' });
    const less = el('button', { type: 'button', 'aria-label': `Remove one ${c.name}`, onclick: () => { counts[key]--; drawFleet(); } }, icon('i-minus'));
    const more = el('button', { type: 'button', 'aria-label': `Add one ${c.name}`, onclick: () => { counts[key]++; drawFleet(); } }, icon('i-plus'));
    rows[key] = { count, less, more };
    return el('li', {},
      icon(`craft-${key.toLowerCase()}`, 'craft'),
      el('span', { class: 'what' }, el('b', { text: `${c.name}, ${c.cost} credits` }), el('span', { class: 'muted', text: `${c.payload} kg, speed ${c.speed}, battery ${c.battery}, sensor ${c.sensor}` })),
      el('span', { class: 'stepper' }, less, count, more));
  }));

  function budget() {
    const r = readNumber($('plan-budget').value, 0, 100000);
    return r.value !== null && !Number.isInteger(r.value) ? { value: null, error: 'Use a whole number.' } : r;
  }

  function drawFleet() {
    const b = budget();
    const r = fleet(counts, b.value);
    for (const key in rows) {
      rows[key].count.textContent = counts[key];
      rows[key].less.disabled = counts[key] <= 0;
      rows[key].more.disabled = r.size >= MAX_FLEET;
    }
    $('plan-cost').textContent = `${r.cost} credits`;
    $('plan-size').textContent = `${r.size} of ${MAX_FLEET} drones, ${r.payload.toFixed(1)} kg lift in total`;
    // One block per drone, as wide as its share of the budget.
    const scale = Math.max(b.value || 0, r.cost, 1);
    const blocks = [];
    let sum = 0;
    for (const key in counts) {
      for (let i = 0; i < counts[key]; i++) {
        sum += CLASSES[key].cost;
        const block = el('span', { class: `block${b.value !== null && sum > b.value ? ' over' : ''}` }, icon(`craft-${key.toLowerCase()}`, 'craft'));
        block.style.flexGrow = CLASSES[key].cost;
        blocks.push(block);
      }
    }
    const rest = el('span', { class: 'block-rest' });
    rest.style.flexGrow = Math.max(0, scale - r.cost);
    $('plan-bar').replaceChildren(...blocks, rest);
    const hints = [];
    if (r.ok) {
      hints.push(`Valid draft with ${r.left} credits left.`);
      if (!counts.HEAVY) hints.push('No Heavy, so orders above 7.5 kg cannot be carried.');
    }
    const note = $('plan-verdict');
    note.textContent = [b.error, ...r.problems, ...hints].filter(Boolean).join(' ');
    note.dataset.state = r.ok ? 'ok' : 'bad';
  }

  $('plan-map').addEventListener('change', (e) => {
    const map = MAPS.find((m) => m[0] === e.target.value);
    if (map) $('plan-budget').value = map[2];
    drawFleet();
  });
  $('plan-budget').addEventListener('input', () => {
    $('plan-map').value = 'custom';
    drawFleet();
  });

  const field = (id, name, max, hint) => {
    const input = el('input', { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'Unknown', 'aria-describedby': `${id}-error` });
    const error = el('span', { class: 'error', id: `${id}-error` });
    input.addEventListener('input', drawScore);
    input.limit = max;
    input.errorNode = error;
    return el('label', { class: 'field', for: id }, el('span', { text: name }), input, error);
  };
  $('score-public').replaceChildren(...MAPS.map(([id, name]) => field(`s-${id}`, name, 1060)));
  $('score-private').replaceChildren(...Array.from({ length: 7 }, (_, i) => field(`s-private-${i + 1}`, `Private ${i + 1}`, 1060)));
  $('score-video').replaceChildren(field('s-video', 'Video mark, 0 to 100', 100));

  const read = (root) => [...$(root).querySelectorAll('input')].map((input) => {
    const r = readNumber(input.value, 0, input.limit);
    input.errorNode.textContent = r.error;
    input.setAttribute('aria-invalid', String(Boolean(r.error)));
    return r.value;
  });

  function drawScore() {
    const pub = read('score-public');
    const priv = read('score-private');
    const [video] = read('score-video');
    const a = setScore(pub);
    const b = setScore(priv);
    const total = composite(b.value, a.value, video);
    const show = (id, r) => {
      $(id).textContent = r.value === null ? 'Unknown' : r.value.toFixed(2);
      $(`${id}-note`).textContent = r.value === null ? `${r.known} of ${r.total} maps entered` : `Mean ${r.mean.toFixed(2)}, weakest ${r.min.toFixed(2)}`;
    };
    show('set-public', a);
    show('set-private', b);
    $('set-total').textContent = total === null ? 'Unknown' : total.toFixed(2);
    const missing = [a.value === null && 'public scores', b.value === null && 'private scores', video === null && 'a video mark'].filter(Boolean);
    $('set-total-note').textContent = missing.length ? `Still needs ${missing.join(', ')}.` : '0.60 private + 0.10 public + 3 x video mark';
    const tip = $('score-tip');
    if (a.value !== null) {
      const worst = pub.indexOf(Math.min(...pub));
      const lifted = pub.map((v, i) => (i === worst ? v + 10 : v));
      const best = pub.indexOf(Math.max(...pub));
      const other = pub.map((v, i) => (i === best ? v + 10 : v));
      tip.textContent = `Ten more points on ${MAPS[worst][1]}, the weakest map, add ${(setScore(lifted).value - a.value).toFixed(2)} to the public set. The same on ${MAPS[best][1]} adds ${(setScore(other).value - a.value).toFixed(2)}.`;
    } else tip.textContent = 'Set score = 0.70 x mean + 0.30 x weakest map. A blank field stays unknown and is never counted as zero.';
  }
  $('score-clear').addEventListener('click', () => {
    document.querySelectorAll('#plan .score input').forEach((i) => (i.value = ''));
    drawScore();
  });
  $('plan-budget').value = 1000;
  drawFleet();
  drawScore();

  return {
    // Offers every variant that has all four public maps on disk.
    offer(items) {
      const groups = new Map();
      for (const it of items) {
        if (!groups.has(it.variant)) groups.set(it.variant, {});
        groups.get(it.variant)[it.scenario_id] = it.final_score;
      }
      const full = [...groups].filter(([, s]) => MAPS.every(([id]) => Number.isFinite(s[id])));
      $('score-fill').replaceChildren(...full.map(([name, scores]) => el('button', { type: 'button', text: `Use ${name} scores`, onclick: () => {
        for (const [id] of MAPS) $(`s-${id}`).value = scores[id];
        drawScore();
      } })));
    },
    useFleet(model) {
      for (const key in counts) counts[key] = model.frames[0].drones.filter((d) => d.drone_class === key).length;
      const known = MAPS.find((m) => m[0] === model.scenarioId && m[2] === model.raw.fleet_budget);
      $('plan-map').value = known ? known[0] : 'custom';
      $('plan-budget').value = model.raw.fleet_budget;
      drawFleet();
    },
  };
}
