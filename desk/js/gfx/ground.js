// Landscape: terrain, water, sky, trees, houses and city blocks.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FIELD, CITY, onStreet, random, noise } from '../terrain.js';
import { patch, srgb, NOISE, ZONES, FOG } from './shared.js';

const MASK = { min: -250, size: 1500, px: 1024 };

export function tint(geometry, hex, top = hex) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute('uv');
  g.computeBoundingBox();
  const { min, max } = g.boundingBox;
  const a = new THREE.Color(hex);
  const b = new THREE.Color(top);
  const pos = g.attributes.position;
  const out = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    c.lerpColors(a, b, (pos.getY(i) - min.y) / (max.y - min.y || 1)).toArray(out, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(out, 3));
  return g;
}

function terrainMesh(terrain, shared, heightMap) {
  const { biome, height, ground, roads } = terrain;
  const n = 224;
  const spread = (i) => {
    const u = (i / n) * 2 - 1;
    return 500 + 790 * u + 2700 * Math.sign(u) * Math.abs(u) ** 11;
  };
  const pos = new Float32Array((n + 1) ** 2 * 3);
  const nor = new Float32Array((n + 1) ** 2 * 3);
  const index = new Uint32Array(n * n * 6);
  const v = new THREE.Vector3();
  let k = 0;
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = spread(i);
      const z = spread(j);
      const h = height(x, z);
      const e = 2.5;
      const near = x > -650 && x < 1650 && z > -650 && z < 1650;
      const at = near ? ground : height;
      v.set(at(x - e, z) - at(x + e, z), 2 * e, at(x, z - e) - at(x, z + e)).normalize();
      pos.set([x, h, z], k);
      nor.set([v.x, v.y, v.z], k);
      k += 3;
    }
  }
  k = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      index.set([a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2], k);
      k += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = MASK.px;
  const g = canvas.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, MASK.px, MASK.px);
  g.strokeStyle = '#fff';
  g.lineCap = g.lineJoin = 'round';
  g.lineWidth = (6.5 / MASK.size) * MASK.px;
  const m = (value) => ((value - MASK.min) / MASK.size) * MASK.px;
  for (const road of roads) {
    g.beginPath();
    road.forEach(([x, z], i) => (i ? g.lineTo(m(x), m(z)) : g.moveTo(m(x), m(z))));
    g.stroke();
  }
  const mask = new THREE.CanvasTexture(canvas);
  mask.flipY = false;
  mask.anisotropy = 8;

  const color = (name) => ({ value: new THREE.Color(biome.ground[name]) });
  const material = patch(new THREE.MeshLambertMaterial(), shared, {
    key: `ground${biome.fields}${biome.city}`,
    uniforms: {
      cShore: color('shore'), cLow: color('low'), cMid: color('mid'), cHigh: color('high'), cRock: color('rock'), cSnow: color('snow'),
      uSnow: { value: biome.snowLine }, uMask: { value: mask },
    },
    pars: `
      uniform vec3 cShore, cLow, cMid, cHigh, cRock, cSnow; uniform float uSnow; uniform sampler2D uMask;
      ${biome.fields ? '#define FIELDS' : ''}
      ${biome.city ? '#define CITY' : ''}
      float gRoad = 0.0; float gStreet = 0.0;
      float gEdge = 1.0;
      vec2 cell2(vec2 p){ vec2 i = floor(p), f = fract(p); float best = 9.0; float second = 9.0; vec2 id = i;
        for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++){ vec2 g = vec2(x,y); vec2 o = vec2(h21(i+g), h21(i+g+31.7))*0.8;
          float d = length(g+o-f); if (d < best) { second = best; best = d; id = i+g; } else second = min(second, d); } gEdge = second - best; return id; }`,
    color: /* glsl */ `
      {
        float h = vW.y; vec2 p = vW.xz;
        vec2 pf = p + vec2(0.62, 0.48) * h; // slides the detail with height so cliffs do not smear
        float big = fb(p * 0.012), fine = fb(pf * 0.16), grain = vn(pf * 0.9);
        float up = clamp(vWN.y, 0.0, 1.0);
        vec3 g = mix(cLow, cMid, smoothstep(0.32, 0.68, big));
        g = mix(g, cHigh, smoothstep(17.0, 46.0, h + (big - 0.5) * 22.0));
        float outside = max(max(-p.x, p.x - 1000.0), max(-p.y, p.y - 1000.0));
        #ifdef FIELDS
          vec2 warp = p + (vec2(vn(p * 0.012), vn(p * 0.012 + 9.0)) - 0.5) * 46.0;
          vec2 id = cell2(warp / 52.0);
          float k = h21(id + 3.3);
          vec3 crop = k < 0.24 ? vec3(0.50, 0.38, 0.14) : k < 0.44 ? vec3(0.24, 0.31, 0.09) : k < 0.64 ? vec3(0.13, 0.22, 0.07) : k < 0.8 ? vec3(0.37, 0.33, 0.13) : vec3(0.21, 0.15, 0.09);
          float ang = h21(id + 8.1) * 3.14;
          float rows = sin(dot(p, vec2(cos(ang), sin(ang))) * 1.5) * (1.0 - smoothstep(300.0, 900.0, distance(vW, cameraPosition)));
          float farm = smoothstep(0.34, 0.36, h21(id + 1.9) * 0.45 + vn(id * 0.31) * 0.65) * smoothstep(0.965, 0.985, up) * smoothstep(3.0, 6.0, h) * (1.0 - smoothstep(24.0, 34.0, h));
          g = mix(g, crop * (1.0 + rows * 0.12), farm * 0.92);
          g = mix(g, vec3(0.055, 0.085, 0.03), farm * (1.0 - smoothstep(0.03, 0.075, gEdge)) * 0.75);
        #endif
        g *= 0.80 + fine * 0.30 + grain * 0.12;
        float rock = smoothstep(0.90, 0.72, up + (fine - 0.5) * 0.16);
        g = mix(g, cRock * (0.68 + fine * 0.6), rock);
        g = mix(g, cSnow, smoothstep(uSnow, uSnow + 34.0, h + (fine - 0.5) * 60.0) * smoothstep(0.52, 0.76, up));
        g = mix(cShore * (0.82 + fine * 0.28), g, smoothstep(0.6, 3.4, h + (fine - 0.5) * 2.4));
        g = mix(g, cShore * 0.55, 1.0 - smoothstep(-1.4, 0.5, h));
        vec2 muv = (p - ${MASK.min.toFixed(1)}) / ${MASK.size.toFixed(1)};
        if (muv.x > 0.0 && muv.x < 1.0 && muv.y > 0.0 && muv.y < 1.0) gRoad = texture2D(uMask, muv).r * step(0.2, h);
        #ifdef CITY
          vec2 q = abs(mod(p, ${CITY.block.toFixed(1)}) - ${(CITY.block / 2).toFixed(1)});
          float s = min(q.x, q.y);
          float inCity = 1.0 - smoothstep(500.0, 900.0, outside);
          gStreet = (1.0 - smoothstep(${(CITY.street - 1.6).toFixed(1)}, ${(CITY.street - 0.6).toFixed(1)}, s)) * inCity * step(0.5, h);
          g = mix(g * 1.5, vec3(0.040, 0.046, 0.050) * (0.8 + fine * 0.5), gStreet);
          float mid = (1.0 - smoothstep(0.35, 0.7, s)) * step(0.5, fract((q.x < q.y ? p.y : p.x) / 9.0));
          g = mix(g, vec3(0.30, 0.27, 0.18), mid * gStreet * 0.7);
        #else
          g = mix(g, vec3(0.46, 0.40, 0.29) * (0.78 + fine * 0.35), smoothstep(0.35, 0.75, gRoad));
        #endif
        // Contour every 5 units inside the map: the survey-sheet signature shared with the 2D map.
        float c5 = h / 5.0; float w5 = fwidth(c5);
        float contour = (1.0 - smoothstep(0.7, 1.6, abs(fract(c5 - 0.5) - 0.5) / max(w5, 1e-4))) * (1.0 - smoothstep(0.12, 0.45, w5));
        contour *= step(outside, 0.0) * step(1.0, h);
        g *= 1.0 - contour * 0.24;
        g = mix(g, g * 0.74, smoothstep(0.0, 26.0, outside) * 0.8);
        diffuseColor.rgb = g;
      }`,
    emissive: biome.city ? /* glsl */ `
      {
        vec2 p = vW.xz; vec2 q = abs(mod(p, ${CITY.block.toFixed(1)}) - ${(CITY.block / 2).toFixed(1)});
        float along = q.x < q.y ? p.y : p.x;
        float side = min(q.x, q.y);
        float lamp = abs(mod(along, 26.0) - 13.0);
        float far = smoothstep(500.0, 1500.0, distance(vW, cameraPosition));
        float pool = exp(-(lamp * lamp + (side - 8.6) * (side - 8.6)) / mix(26.0, 9.0, far)) * mix(0.8, 1.9, far) + 0.03;
        vec2 rim = max(-p, p - 1000.0); pool *= 1.0 - 0.75 * smoothstep(0.0, 160.0, max(rim.x, rim.y));
        totalEmissiveRadiance += vec3(1.0, 0.68, 0.36) * pool * 0.42 * gStreet * powerAt(p);
      }` : '',
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return { mesh, dispose: () => { geometry.dispose(); material.dispose(); mask.dispose(); heightMap.dispose(); } };
}

function waterMesh(terrain, shared, heightMap) {
  const { biome } = terrain;
  const geometry = new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...shared, uHeight: { value: heightMap },
      uDeep: { value: new THREE.Vector3(...srgb(biome.water.deep)) }, uShallow: { value: new THREE.Vector3(...srgb(biome.water.shallow)) },
      uSkyCol: { value: new THREE.Vector3(...srgb(biome.sky.horizon)) }, uSunCol: { value: new THREE.Vector3(...srgb(biome.sky.sun)) },
    },
    vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: /* glsl */ `
      varying vec3 vW; uniform sampler2D uHeight; uniform vec3 uDeep, uShallow, uSkyCol, uSunCol, uSun; uniform vec2 uWind; uniform float uNight;
      ${NOISE} ${ZONES} ${FOG}
      float wave(vec2 p){ return vn(p*0.05 + uTime*vec2(0.10,0.07))*1.5 + vn(p*0.13 - uTime*vec2(0.13,-0.10))*0.7 + vn(p*0.34 + uTime*vec2(-0.21,0.24))*0.28; }
      void main(){
        vec2 p = vW.xz; float dist = distance(vW, cameraPosition);
        vec2 uv = (p - ${FIELD.min.toFixed(1)}) / ${FIELD.size.toFixed(1)};
        float inField = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
        float depth = mix(16.0, -texture2D(uHeight, clamp(uv, 0.0, 1.0)).r, inField);
        float calm = 1.0 - smoothstep(500.0, 2200.0, dist) * 0.8;
        float e = 1.6; float w0 = wave(p);
        vec3 n = normalize(vec3((w0 - wave(p + vec2(e, 0.0))) * calm, 2.3, (w0 - wave(p + vec2(0.0, e))) * calm));
        vec3 v = normalize(cameraPosition - vW);
        float fres = 0.04 + 0.7 * pow(1.0 - max(dot(n, v), 0.0), 4.0);
        vec3 c = mix(uShallow, uDeep, smoothstep(0.0, 13.0, depth));
        c *= 0.90 + 0.16 * fb(p * 0.011 + uTime * 0.01) + (w0 - 1.2) * 0.05;
        c = mix(c, uSkyCol, fres * 0.8);
        float spec = pow(max(dot(reflect(-v, n), uSun), 0.0), 90.0);
        c += uSunCol * spec * mix(0.55, 0.22, uNight);
        float foam = smoothstep(1.15, 0.1, depth + sin(uTime * 0.7 + fb(p * 0.06) * 9.0) * 0.3) * smoothstep(0.34, 0.62, vn(p * 0.55 + uTime * 0.12));
        float gust = clamp(length(uWind) / 22.0, 0.0, 1.0);
        vec2 wd = normalize(uWind + 1e-4); vec2 q = vec2(dot(p, wd), dot(p, vec2(-wd.y, wd.x)));
        float caps = smoothstep(0.66, 0.78, vn(vec2(q.x * 0.62 - uTime * 0.9, q.y * 0.13)) * vn(vec2(q.x * 0.09 - uTime * 0.25, q.y * 0.06) + 5.0) * 1.35) * smoothstep(3.0, 9.0, depth) * gust * calm;
        c = mix(c, vec3(mix(0.93, 0.42, uNight)), clamp(foam * 0.7 + caps * 0.42, 0.0, 1.0));
        vec2 o = max(-p, p - 1000.0); c *= 1.0 - 0.16 * smoothstep(0.0, 26.0, max(o.x, o.y));
        c = paintZones(c, vW);
        gl_FragColor = vec4(haze(c, dist), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh, dispose: () => { geometry.dispose(); material.dispose(); } };
}

function skyMesh(terrain, shared) {
  const { biome } = terrain;
  const geometry = new THREE.SphereGeometry(5200, 32, 20);
  const vec = (hex) => ({ value: new THREE.Vector3(...srgb(hex)) });
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { ...shared, uTop: vec(biome.sky.top), uHor: vec(biome.sky.horizon), uSunCol: vec(biome.sky.sun), uClouds: { value: biome.clouds } },
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec3 vD; uniform vec3 uTop, uHor, uSunCol, uSun, uFogCol; uniform float uClouds, uNight, uTime; uniform vec2 uWind;
      ${NOISE}
      void main(){
        vec3 d = normalize(vD); float y = max(d.y, 0.0);
        vec3 c = mix(uFogCol, uHor, smoothstep(0.0, 0.10, y));
        c = mix(c, uTop, smoothstep(0.05, 0.62, y));
        float s = max(dot(d, uSun), 0.0);
        c += uSunCol * (pow(s, 7.0) * 0.16 + pow(s, 900.0) * 0.9) * mix(1.0, 0.35, uNight);
        vec2 q = d.xz / (y + 0.16);
        float f = fb(q * 1.5 + uTime * 0.004) * 0.72 + fb(q * 5.2 - uTime * 0.006) * 0.28;
        float cl = smoothstep(1.02 - uClouds * 0.62, 1.12 - uClouds * 0.42, f + 0.18) * smoothstep(0.015, 0.16, y);
        c = mix(c, mix(uHor * 1.04, uTop * 0.7 + uHor * 0.3, smoothstep(0.5, 0.95, f)), cl * 0.72);
        if (uNight > 0.5) { vec2 g = d.xz / (y + 0.3) * 90.0; float st = step(0.9965, h21(floor(g))) * smoothstep(0.42, 0.1, length(fract(g) - 0.5)); c += st * 0.5 * smoothstep(0.1, 0.4, y) * (1.0 - cl); }
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, dispose: () => { geometry.dispose(); material.dispose(); } };
}

const pineGeometry = () => mergeGeometries([
  tint(new THREE.CylinderGeometry(0.35, 0.5, 2, 5).translate(0, 1, 0), '#4c3b2a'),
  tint(new THREE.ConeGeometry(2.7, 4.4, 7, 1, true).translate(0, 3.6, 0), '#1c3323', '#345036'),
  tint(new THREE.ConeGeometry(2.1, 4, 7, 1, true).translate(0, 6, 0), '#233f2a', '#42613f'),
  tint(new THREE.ConeGeometry(1.35, 3.6, 7, 1, true).translate(0, 8.4, 0), '#2c4b31', '#587a4d'),
]);

function leafGeometry() {
  const crown = new THREE.IcosahedronGeometry(2.7, 1);
  const p = crown.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = 0.8 + 0.42 * noise(p.getX(i) * 1.3 + 9, p.getZ(i) * 1.3 + p.getY(i) * 2.1, 5);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.92, p.getZ(i) * k);
  }
  crown.translate(0, 4.6, 0);
  crown.computeVertexNormals();
  return mergeGeometries([
    tint(new THREE.CylinderGeometry(0.3, 0.5, 3, 5).translate(0, 1.5, 0), '#5a4733'),
    tint(crown, '#2f4a22', '#87a04c'),
  ]);
}

function forests(terrain, shared, rng, share, roofs) {
  const { biome, ground, hubs, roads, seed } = terrain;
  const spots = [[], []];
  const total = Math.round(biome.trees * share);
  const roadPoints = roads.flat();
  for (let tries = 0; tries < total * 14 && spots[0].length + spots[1].length < total; tries++) {
    const x = -330 + rng() * 1660;
    const z = -330 + rng() * 1560;
    const h = ground(x, z);
    if (h < 2.2 || h > biome.snowLine + 40) continue;
    if (noise(x / 95, z / 95, seed + 77) * 0.65 + noise(x / 31, z / 31, seed + 78) * 0.35 < (biome.city ? 0.2 : 0.53)) continue;
    if (Math.abs(ground(x + 4, z) - h) + Math.abs(ground(x, z + 4) - h) > 5.5) continue;
    if (biome.city && (onStreet(x, z) || roofs.at(x, z) > 0)) continue;
    if (hubs.some((q) => Math.hypot(q.x - x, q.y - z) < 37)) continue;
    if (roadPoints.some(([a, b]) => Math.abs(a - x) < 9 && Math.abs(b - z) < 9)) continue;
    spots[rng() < biome.pine ? 0 : 1].push([x, h, z]);
  }
  const material = patch(new THREE.MeshLambertMaterial({ vertexColors: true }), shared, {
    key: 'tree',
    vertex: `#ifdef USE_INSTANCING
      { float sway = sin(uTime * 1.7 + instanceMatrix[3].x * 0.05 + instanceMatrix[3].z * 0.07) * 0.5 + 0.7;
        transformed.xz += uWind * 0.0042 * sway * max(position.y - 1.5, 0.0); }
    #endif`,
  });
  const geometries = [pineGeometry(), leafGeometry()];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();
  const meshes = geometries.map((geometry, kind) => {
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, spots[kind].length));
    mesh.count = spots[kind].length;
    spots[kind].forEach(([x, h, z], i) => {
      const s = (kind ? 1.35 : 1.2) * (0.7 + rng() * 0.75);
      m.compose(new THREE.Vector3(x, h - 0.4, z), q.setFromAxisAngle(up, rng() * 6.28), new THREE.Vector3(s, s * (0.85 + rng() * 0.35), s));
      mesh.setMatrixAt(i, m);
      const t = 0.78 + rng() * 0.44;
      mesh.setColorAt(i, color.setRGB(t * (0.95 + rng() * 0.2), t, t * 0.94));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    return mesh;
  });
  return { meshes, dispose: () => { meshes.forEach((x) => x.dispose()); geometries.forEach((x) => x.dispose()); material.dispose(); } };
}

// Coarse roof heights so order markers stand on top of a building, not inside it.
function roofMap() {
  const cells = new Map();
  const key = (x, z) => Math.floor(x / 3) * 4096 + Math.floor(z / 3);
  return {
    add(x, z, w, d, top) {
      for (let a = x - w / 2; a <= x + w / 2 + 2; a += 3) {
        for (let b = z - d / 2; b <= z + d / 2 + 2; b += 3) cells.set(key(a, b), Math.max(cells.get(key(a, b)) || 0, top));
      }
    },
    at: (x, z) => cells.get(key(x, z)) || 0,
  };
}

function city(terrain, shared, rng, roofs) {
  const { ground, hubs, seed } = terrain;
  const boxes = [];
  const lot = 23;
  for (let x = -720; x < 1720; x += lot) {
    for (let z = -900; z < 1420; z += lot) {
      const cx = x + lot / 2;
      const cz = z + lot / 2;
      const r = (CITY.street + 9);
      if (onStreet(cx - 8, cz - 8) || onStreet(cx + 8, cz + 8) || onStreet(cx - 8, cz + 8) || onStreet(cx + 8, cz - 8)) continue;
      const g = ground(cx, cz);
      if (g < 2.4) continue;
      if (hubs.some((h) => Math.hypot(h.x - cx, h.y - cz) < 34 + r * 0.6)) continue;
      const density = noise(cx / 210, cz / 210, seed + 40);
      if (rng() > 0.55 + density * 0.6) continue;
      const out = Math.max(0, -cx, cx - 1000, -cz, cz - 1000);
      const near = cz > 1010;
      let h = 7 + density * density * 34 * (0.45 + rng() * 0.75);
      if (out > 30 && !near) h += Math.min(130, out * 0.32) * rng() * rng() * 1.5;
      h = Math.min(h, out > 30 ? (near ? 26 : 170) : 32);
      const w = lot - 4 - rng() * 4;
      const d = lot - 4 - rng() * 4;
      boxes.push([cx, g - 2, cz, w, h + 2, d]);
      roofs.add(cx, cz, w, d, g + h);
      if (h > 21 && rng() > 0.35) boxes.push([cx, g + h, cz, w * 0.58, 3 + rng() * 5, d * 0.58]);
      else if (rng() > 0.4) boxes.push([cx + w * 0.18, g + h, cz - d * 0.15, 4, 1.8, 5]);
    }
  }
  const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const material = patch(new THREE.MeshLambertMaterial(), shared, {
    key: 'city',
    color: `
      float wall = 1.0 - smoothstep(0.4, 0.6, abs(vWN.y));
      vec2 wuv = vec2(abs(vWN.x) > 0.5 ? vW.z : vW.x, vW.y) / vec2(3.1, 3.5);
      vec2 wf = fract(wuv);
      float detail = 1.0 - smoothstep(0.28, 0.75, max(fwidth(wuv.x), fwidth(wuv.y)));
      float pane = step(0.2, wf.x) * step(wf.x, 0.8) * step(0.26, wf.y) * step(wf.y, 0.78) * wall;
      diffuseColor.rgb *= mix(1.0, 0.55, pane * detail);
      diffuseColor.rgb *= 0.9 + 0.2 * vn(vW.xz * 0.5);`,
    emissive: `
      float lit = step(0.63, h21(floor(wuv) + floor(vW.xz / 23.0) * 1.7));
      float tone = h21(floor(wuv) * 1.31 + 4.0);
      vec3 lamp = mix(vec3(1.0, 0.60, 0.26), vec3(0.86, 0.90, 0.84), step(0.78, tone));
      float glow = mix(0.045, lit * pane * (0.55 + tone * 0.7), detail) * wall;
      vec2 rim = max(-vW.xz, vW.xz - 1000.0); glow *= 1.0 - 0.5 * smoothstep(0.0, 200.0, max(rim.x, rim.y));
      totalEmissiveRadiance += lamp * glow * 0.85 * uNight * powerAt(vW.xz);`,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, boxes.length);
  const m = new THREE.Matrix4();
  const color = new THREE.Color();
  boxes.forEach(([x, y, z, w, h, d], i) => {
    mesh.setMatrixAt(i, m.makeScale(w, h, d).setPosition(x, y, z));
    const t = 0.17 + rng() * 0.24;
    mesh.setColorAt(i, color.setRGB(t * 1.02, t * (1.02 + rng() * 0.12), t * (1.05 + rng() * 0.2)));
  });
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return { mesh, dispose: () => { mesh.dispose(); geometry.dispose(); material.dispose(); } };
}

function village(terrain, shared, rng, roofs) {
  const { ground, hubs, biome, roads } = terrain;
  const wall = new THREE.BoxGeometry(6, 3.6, 4.4).translate(0, 1.8, 0);
  const roof = new THREE.CylinderGeometry(3.3, 3.3, 6.8, 3, 1).rotateY(Math.PI / 2).rotateZ(Math.PI / 2).scale(1, 0.62, 0.95).translate(0, 4.55, 0);
  const geometry = mergeGeometries([tint(wall, '#d9d1be', '#eee7d6'), tint(roof, '#8a5140', '#a9644c')]);
  const material = patch(new THREE.MeshLambertMaterial({ vertexColors: true }), shared, { key: 'house' });
  const spots = [];
  for (let tries = 0; tries < 4000 && spots.length < biome.houses; tries++) {
    const road = roads[Math.floor(rng() * roads.length)];
    const i = 1 + Math.floor(rng() * (road.length - 2));
    const [x0, z0] = road[i];
    const yaw = Math.atan2(road[i + 1][1] - z0, road[i + 1][0] - x0);
    const side = (rng() < 0.5 ? -1 : 1) * (11 + rng() * 15);
    const x = x0 - Math.sin(yaw) * side + rng() * 8;
    const z = z0 + Math.cos(yaw) * side + rng() * 8;
    const h = ground(x, z);
    const dHub = Math.min(...hubs.map((q) => Math.hypot(q.x - x, q.y - z)));
    if (h < 2.5 || dHub < 40 || rng() > 1.25 - dHub / 260 || spots.some((s) => Math.hypot(s[0] - x, s[2] - z) < 11)) continue;
    spots.push([x, h - 0.5, z, -yaw + (rng() - 0.5) * 0.4, 0.95 + rng() * 0.55]);
  }
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, spots.length));
  mesh.count = spots.length;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  spots.forEach(([x, y, z, yaw, s], i) => {
    mesh.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, yaw), new THREE.Vector3(s, s, s)));
    roofs.add(x, z, 6 * s, 6 * s, y + 6 * s);
  });
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return { mesh, dispose: () => { mesh.dispose(); geometry.dispose(); material.dispose(); } };
}

export function createLandscape(terrain, shared, quality) {
  const group = new THREE.Group();
  const rng = random(terrain.seed + 1);
  const half = new Uint16Array(terrain.grid.length);
  for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(terrain.grid[i]);
  const heightMap = new THREE.DataTexture(half, FIELD.n, FIELD.n, THREE.RedFormat, THREE.HalfFloatType);
  heightMap.magFilter = heightMap.minFilter = THREE.LinearFilter;
  heightMap.needsUpdate = true;

  const roofs = roofMap();
  const parts = [terrainMesh(terrain, shared, heightMap), waterMesh(terrain, shared, heightMap), skyMesh(terrain, shared)];
  if (terrain.biome.city) parts.push(city(terrain, shared, rng, roofs));
  else parts.push(village(terrain, shared, rng, roofs));
  const trees = forests(terrain, shared, rng, quality.trees, roofs);
  for (const part of parts) group.add(part.mesh);
  group.add(...trees.meshes);
  return {
    group,
    sky: parts[2].mesh,
    casters: [parts[3].mesh, ...trees.meshes],
    // Top of whatever stands at a point: ground, water or roof.
    surface: (x, z) => Math.max(terrain.ground(x, z), 0, roofs.at(x, z)),
    dispose() {
      parts.forEach((p) => p.dispose());
      trees.dispose();
    },
  };
}
