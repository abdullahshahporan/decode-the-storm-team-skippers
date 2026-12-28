// Illustrated ground for each biome. Heights are scenery: no rule or position depends on them.
// The 3D scene and the 2D map both read this file, so they show the same landscape.

export const FIELD = { min: -700, size: 2400, n: 400 };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function noise(x, y, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  return mix(
    mix(hash(ix, iy, seed), hash(ix + 1, iy, seed), u),
    mix(hash(ix, iy + 1, seed), hash(ix + 1, iy + 1, seed), u),
    v,
  );
}

function fbm(x, y, seed, octaves) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x, y, seed + i * 17);
    norm += amp;
    amp *= 0.5;
    x = x * 2.03 + 11.3;
    y = y * 2.03 - 7.7;
  }
  return sum / norm;
}

function ridged(x, y, seed, octaves) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    let v = 1 - Math.abs(noise(x, y, seed + i * 31) * 2 - 1);
    v *= v * weight;
    weight = clamp(v * 1.8, 0, 1);
    sum += v * amp;
    norm += amp;
    amp *= 0.5;
    x = x * 2.05 + 3.1;
    y = y * 2.05 + 9.2;
  }
  return sum / norm;
}

// Colours are sRGB hex. low/mid/high follow height, shore sits at the water line.
export const BIOMES = {
  valley: {
    label: 'Valley',
    ground: { shore: '#b8a97c', low: '#75904c', mid: '#567442', high: '#8a8a58', rock: '#8b8372', snow: '#f0f2ee' },
    snowLine: 330, fields: 1, city: 0, trees: 2200, pine: 0.35, houses: 70,
    water: { deep: '#1d5560', shallow: '#4f9a94' },
    sky: { top: '#4f8ec2', horizon: '#f3dcb6', sun: '#ffd9a0' },
    sun: { dir: [-0.74, 0.40, -0.36], color: '#ffd49a', power: 5.2 },
    hemi: { sky: '#a9cdf0', ground: '#5d5c44', power: 1.25 },
    fog: { color: '#e9d5b4', near: 1250, far: 3700 },
    night: 0, clouds: 0.5,
  },
  coastal_gale: {
    label: 'Coastal gale',
    ground: { shore: '#cbbf9b', low: '#7f9560', mid: '#637f50', high: '#7f8264', rock: '#7c7f7c', snow: '#eef1f0' },
    snowLine: 900, fields: 0, city: 0, trees: 1300, pine: 0.8, houses: 80,
    water: { deep: '#153f4d', shallow: '#3f8a8b' },
    sky: { top: '#5d7f93', horizon: '#cfd9d6', sun: '#fff0d2' },
    sun: { dir: [-0.70, 0.40, -0.30], color: '#ffeed2', power: 3.7 },
    hemi: { sky: '#b9d2df', ground: '#59614f', power: 1.45 },
    fog: { color: '#c3d0cf', near: 1200, far: 3300 },
    night: 0, clouds: 0.95,
  },
  urban_night: {
    label: 'Urban night',
    ground: { shore: '#2c3338', low: '#2f373a', mid: '#333a3b', high: '#33403a', rock: '#3d4243', snow: '#9aa4a6' },
    snowLine: 900, fields: 0, city: 1, trees: 900, pine: 0, houses: 0,
    water: { deep: '#0b1b24', shallow: '#1c3a44' },
    sky: { top: '#0b131b', horizon: '#3b4549', sun: '#c8d6dc' },
    sun: { dir: [-0.62, 0.52, -0.40], color: '#b4d0e2', power: 3.0 },
    hemi: { sky: '#6f8c9c', ground: '#4c4434', power: 1.3 },
    fog: { color: '#2b363b', near: 1100, far: 2900 },
    night: 1, clouds: 0.35,
  },
  mountain_frontier: {
    label: 'Mountain frontier',
    ground: { shore: '#8d8b80', low: '#6f7a4e', mid: '#7a7a57', high: '#958c76', rock: '#6f6a64', snow: '#f3f6f8' },
    snowLine: 74, fields: 0, city: 0, trees: 2500, pine: 1, houses: 46,
    water: { deep: '#204a58', shallow: '#5b9aa0' },
    sky: { top: '#4a81b0', horizon: '#ecd9c6', sun: '#ffd2a1' },
    sun: { dir: [0.76, 0.36, -0.36], color: '#ffcd98', power: 5.4 },
    hemi: { sky: '#a3c6ea', ground: '#5f584b', power: 1.3 },
    fog: { color: '#dccfc6', near: 1300, far: 4000 },
    night: 0, clouds: 0.45,
  },
  archipelago: {
    label: 'Archipelago',
    ground: { shore: '#e5d5a5', low: '#7ba257', mid: '#558248', high: '#6b8450', rock: '#8a8270', snow: '#eef1f0' },
    snowLine: 900, fields: 0, city: 0, trees: 1500, pine: 0.15, houses: 60,
    water: { deep: '#0d5266', shallow: '#4fb3a8' },
    sky: { top: '#3f8cba', horizon: '#dfeae4', sun: '#fff2d0' },
    sun: { dir: [-0.66, 0.46, -0.34], color: '#ffedc8', power: 4.4 },
    hemi: { sky: '#bfe0ee', ground: '#5f7a66', power: 1.45 },
    fog: { color: '#d3e2de', near: 1500, far: 4000 },
    night: 0, clouds: 0.5,
  },
};

export const biomeOf = (name) => BIOMES[name] || BIOMES.valley;

const SHAPES = {
  valley(x, z, s, out) {
    const river = 545 + 120 * Math.sin(z / 230 + 1.1) + 34 * Math.sin(z / 83);
    const gap = Math.abs(x - river);
    const base = 6 + fbm(x / 270, z / 270, s, 4) * 22 + ridged(x / 150, z / 150, s + 2, 3) * 11;
    const hills = smooth(30, 850, out) * smooth(40, 620, gap) * (40 + 330 * ridged(x / 760, z / 760, s + 5, 5));
    return mix(-7, base + hills, smooth(13, 62, gap));
  },
  coastal_gale(x, z, s, out) {
    const land = fbm(x / 330 + 3.1, z / 330 + 1.7, s, 5);
    const sea = smooth(100, 900, out) * smooth(-0.35, 0.5, (x + z - 1000) / 1600);
    const hills = smooth(40, 900, out) * smooth(0.15, -0.5, (x + z - 1000) / 1600) * 260 * ridged(x / 620, z / 620, s, 5);
    return (land - 0.485) * 120 - sea * 60 + hills;
  },
  urban_night(x, z, s, out) {
    const canal = Math.abs(z - (640 + 70 * Math.sin(x / 260 + 0.6)));
    const base = 5 + fbm(x / 340, z / 340, s, 3) * 5;
    const hills = smooth(350, 1500, out) * 190 * ridged(x / 900, z / 900, s, 4);
    return mix(-5, base + hills, smooth(17, 27, canal));
  },
  mountain_frontier(x, z, s, out) {
    const base = 2 + ridged(x / 330, z / 330, s, 5) * 64;
    const wall = smooth(10, 700, out) * (70 + 640 * ridged(x / 880 + 2.2, z / 880, s + 3, 6));
    return (base < 7 ? 7 - (7 - base) * 3.2 : base) - 4 + wall;
  },
  archipelago(x, z, s, out) {
    const land = fbm(x / 240 + 7.7, z / 240 + 2.3, s, 5);
    const far = smooth(300, 1200, out) * smooth(0.52, 0.72, fbm(x / 640, z / 640, s + 9, 3)) * 260;
    return (land - 0.545) * 170 - 2 + far;
  },
};

export function createTerrain(biomeName, seed, hubs) {
  const biome = biomeOf(biomeName);
  const shape = SHAPES[biomeName in SHAPES ? biomeName : 'valley'];
  const s = seed % 9973;

  function raw(x, z) {
    const dx = Math.max(0, -x, x - 1000);
    const dz = Math.max(0, -z, z - 1000);
    const out = Math.hypot(dx, dz);
    let h = shape(x, z, s, out);
    // Inside the map the ground stays below the flight layer.
    const roof = 34 + out * 0.9;
    if (h > roof * 0.6) h = roof * 0.6 + (roof * 0.4) * (1 - Math.exp(-(h - roof * 0.6) / (roof * 0.4)));
    if (out > 0) h = mix(h, shape(x, z, s, out), smooth(0, 260, out));
    return Math.max(h, -26);
  }

  const deck = hubs.map((h) => ({ x: h.x, z: h.y, h: Math.max(raw(h.x, h.y), 5) }));

  function height(x, z) {
    let h = raw(x, z);
    for (const d of deck) {
      const r = Math.hypot(x - d.x, z - d.z);
      if (r < 95) h = mix(d.h, h, smooth(30, 95, r));
    }
    return h;
  }

  const { min, size, n } = FIELD;
  const grid = new Float32Array(n * n);
  const cell = size / (n - 1);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) grid[j * n + i] = height(min + i * cell, min + j * cell);

  // Bilinear read of the grid, cheap enough for every frame.
  function ground(x, z) {
    const gx = clamp((x - min) / cell, 0, n - 1.001);
    const gz = clamp((z - min) / cell, 0, n - 1.001);
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const u = gx - i;
    const v = gz - j;
    const k = j * n + i;
    return mix(mix(grid[k], grid[k + 1], u), mix(grid[k + n], grid[k + n + 1], u), v);
  }

  return { biome, seed: s, hubs, deck, height, ground, grid, roads: makeRoads(hubs, s) };
}

// Each hub joins its nearest neighbour already on the network, then leaves the map on one side.
function makeRoads(hubs, seed) {
  const roads = [];
  const joined = [hubs[0]];
  const left = hubs.slice(1);
  const bend = (a, b, k) => {
    const pts = [];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / len;
    const ny = (b.x - a.x) / len;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const w = Math.sin(t * Math.PI) * (noise(t * 3 + k * 9.1, k, seed) - 0.5) * len * 0.42;
      pts.push([mix(a.x, b.x, t) + nx * w, mix(a.y, b.y, t) + ny * w]);
    }
    return pts;
  };
  let k = 1;
  while (left.length) {
    let best = null;
    for (const a of joined) {
      for (const b of left) {
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (!best || d < best.d) best = { a, b, d };
      }
    }
    roads.push(bend(best.a, best.b, k++));
    joined.push(best.b);
    left.splice(left.indexOf(best.b), 1);
  }
  for (const h of hubs) {
    const exits = [[h.x, { x: -240, y: h.y + 60 }], [1000 - h.x, { x: 1240, y: h.y - 50 }], [h.y, { x: h.x + 40, y: -240 }], [1000 - h.y, { x: h.x - 50, y: 1240 }]];
    exits.sort((a, b) => a[0] - b[0]);
    roads.push(bend(h, exits[0][1], k++));
  }
  return roads;
}

// Streets every 104 units in the city biome. Returns true on a street.
export const CITY = { block: 104, street: 11 };
export function onStreet(x, z) {
  const half = CITY.street;
  const mx = Math.abs(((x % CITY.block) + CITY.block) % CITY.block - CITY.block / 2);
  const mz = Math.abs(((z % CITY.block) + CITY.block) % CITY.block - CITY.block / 2);
  return mx < half || mz < half;
}

// Flat chart for the 2D map: hill shade, tint and contour lines. A coarse sheet covers the
// surroundings and a fine one covers the 1000 unit map.
export const SHEETS = [{ min: -700, size: 2400, px: 640 }, { min: -10, size: 1020, px: 1100 }];
export const paintCharts = (terrain) => SHEETS.map((s) => ({ ...s, image: paintSheet(terrain, s) }));
function paintSheet(terrain, CHART) {
  const { px } = CHART;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d');
  const image = g.createImageData(px, px);
  const data = image.data;
  const { biome, ground, seed } = terrain;
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const col = Object.fromEntries(Object.entries({ ...biome.ground, ...biome.water }).map(([k, v]) => [k, hex(v)]));
  const step = CHART.size / px;
  const [lx, , lz] = biome.sun.dir;
  for (let j = 0; j < px; j++) {
    for (let i = 0; i < px; i++) {
      const x = CHART.min + i * step;
      const z = CHART.min + j * step;
      const h = ground(x, z);
      const gx = ground(x + 3, z) - ground(x - 3, z);
      const gz = ground(x, z + 3) - ground(x, z - 3);
      let r;
      let gr;
      let b;
      let shade = 1;
      if (h < 0) {
        const t = clamp(-h / 14, 0, 1);
        r = mix(col.shallow[0], col.deep[0], t);
        gr = mix(col.shallow[1], col.deep[1], t);
        b = mix(col.shallow[2], col.deep[2], t);
        if (h > -0.9) shade = 1.35;
      } else {
        const t1 = smooth(2, 16, h);
        const t2 = smooth(16, 32, h);
        const t0 = smooth(0.4, 2.6, h);
        const pick = (k) => mix(col.shore[k], mix(mix(col.low[k], col.mid[k], t1), col.high[k], t2), t0);
        r = pick(0);
        gr = pick(1);
        b = pick(2);
        shade = clamp(1 - (gx * -lx + gz * -lz) * -0.085, 0.55, 1.4);
        const line = h / 5;
        const slope = Math.hypot(gx, gz) / 6 / 5 * step;
        if (Math.abs(line - Math.round(line)) < slope * 0.75) shade *= 0.86;
        shade *= 0.97 + noise(x / 7, z / 7, seed) * 0.07;
      }
      if (biome.city && h > 0 && !onStreet(x, z)) shade *= 1.32;
      const k = (j * px + i) * 4;
      data[k] = r * shade;
      data[k + 1] = gr * shade;
      data[k + 2] = b * shade;
      data[k + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  g.lineJoin = g.lineCap = 'round';
  for (const [width, color] of [[5.5, 'rgba(20,28,28,.28)'], [3, biome.night ? '#8f8259' : '#e6dcc0']]) {
    g.strokeStyle = color;
    g.lineWidth = width / step;
    for (const road of terrain.roads) {
      g.beginPath();
      road.forEach(([x, z], i) => (i ? g.lineTo((x - CHART.min) / step, (z - CHART.min) / step) : g.moveTo((x - CHART.min) / step, (z - CHART.min) / step)));
      g.stroke();
    }
  }
  // Mute the chart so routes and zones stay the strongest marks.
  g.fillStyle = biome.night ? 'rgba(16,21,22,.25)' : 'rgba(28,36,36,.26)';
  g.fillRect(0, 0, px, px);
  return canvas;
}
