// Drones: three airframes, spinning rotors, cargo, battery ring, drop line and trails.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tint } from './ground.js';
import { FOG } from './shared.js';
import { DOCK_RADIUS } from '../replay.js';

const SHELL = '#f3f1ea';
const DARK = '#343b3e';
const HIVIS = '#ffc927';
const GLASS = '#11181b';

const box = (w, h, d, x, y, z, color, ry = 0) => tint(new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y, z), color);
const rod = (r, h, x, y, z, color, seg = 10) => tint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), color);
const ball = (sx, sy, sz, x, y, z, color, top) => tint(new THREE.SphereGeometry(1, 18, 12).scale(sx, sy, sz).translate(x, y, z), color, top);

// A straight arm from the hull to a motor, lying in the x-z plane.
function arm(x, z, w, h, y, color) {
  const len = Math.hypot(x, z);
  return tint(new THREE.BoxGeometry(len, h, w).translate(len / 2, y, 0).rotateY(-Math.atan2(z, x)), color);
}

// Nose points to +x. Rotor list: [x, y, z, radius].
function scout() {
  const spots = [[5.4, 4.8], [5.4, -4.8], [-4.8, 5.4], [-4.8, -5.4]];
  const parts = [
    ball(5.2, 1.5, 1.7, 0.4, 0, 0, SHELL),
    ball(2.0, 1.0, 1.25, 3.4, 0.35, 0, GLASS),
    ball(0.95, 0.95, 0.95, 3.6, -1.25, 0, GLASS),
    box(3.6, 0.34, 2.5, -1.6, 1.22, 0, HIVIS),
    box(2.6, 1.9, 0.28, -4.6, 1.3, 0, HIVIS),
  ];
  for (const [x, z] of spots) parts.push(arm(x, z, 0.55, 0.5, 0.35, DARK), rod(0.62, 1.4, x, 0.9, z, DARK));
  return { geometry: mergeGeometries(parts), rotors: spots.map(([x, z]) => [x, 1.75, z, 3.9]), cargoY: -2.6, half: 9 };
}

function runner() {
  const spots = [[7.4, 7.2], [7.4, -7.2], [-7.4, 7.2], [-7.4, -7.2]];
  const parts = [
    box(10.4, 2.5, 4.8, 0, 0.3, 0, SHELL),
    ball(2.6, 1.55, 2.3, 5.0, 0.25, 0, SHELL),
    ball(1.5, 0.85, 1.7, 6.2, 0.75, 0, GLASS),
    box(7.4, 0.5, 5.0, -0.6, 1.62, 0, HIVIS),
    box(3.6, 0.6, 2.2, -0.8, 2.0, 0, DARK),
    box(9.4, 0.4, 0.4, 0, -3.2, 3.0, DARK), box(9.4, 0.4, 0.4, 0, -3.2, -3.0, DARK),
  ];
  for (const x of [-2.6, 2.6]) for (const z of [-2.8, 2.8]) parts.push(box(0.4, 2.6, 0.4, x, -2.0, z, DARK));
  for (const [x, z] of spots) {
    parts.push(arm(x, z, 1.0, 0.8, 0.6, DARK), rod(0.95, 1.8, x, 1.1, z, DARK));
    parts.push(tint(new THREE.TorusGeometry(5.0, 0.2, 5, 26).rotateX(Math.PI / 2).translate(x, 2.1, z), SHELL));
  }
  return { geometry: mergeGeometries(parts), rotors: spots.map(([x, z]) => [x, 2.2, z, 4.6]), cargoY: -2.7, half: 12.5 };
}

function heavy() {
  const parts = [
    tint(new THREE.CylinderGeometry(5.8, 6.6, 3.2, 8).rotateY(Math.PI / 8).scale(1.15, 1, 0.9), SHELL),
    tint(new THREE.CylinderGeometry(4.6, 5.8, 1.2, 8).rotateY(Math.PI / 8).scale(1.15, 1, 0.9).translate(0, 2.1, 0), HIVIS),
    tint(new THREE.CylinderGeometry(2.6, 3.0, 1.0, 8).translate(-0.6, 3.1, 0), DARK),
    ball(2.2, 1.2, 2.6, 6.0, 0.4, 0, GLASS),
    box(13, 0.7, 0.7, 0, -5.4, 5.2, DARK), box(13, 0.7, 0.7, 0, -5.4, -5.2, DARK),
  ];
  for (const x of [-4, 4]) for (const z of [-1, 1]) parts.push(box(0.7, 5, 0.7, x, -3.1, z * 4.9, DARK));
  const spots = [];
  for (let i = 0; i < 6; i++) {
    const a = (i + 0.5) * (Math.PI / 3);
    const x = Math.cos(a) * 12.4;
    const z = Math.sin(a) * 12.4;
    spots.push([x, z]);
    parts.push(arm(x, z, 1.35, 1.2, 0.9, DARK), rod(1.25, 2.4, x, 1.4, z, DARK), rod(1.32, 0.5, x, 0.7, z, HIVIS));
  }
  return { geometry: mergeGeometries(parts), rotors: spots.map(([x, z]) => [x, 2.9, z, 5.7]), cargoY: -4.2, half: 18 };
}

const CRUISE = { SCOUT: 66, RUNNER: 57, HEAVY: 49 };
const PARKED = new Set(['DOCKED', 'CHARGING', 'LOADING', 'WAITING_PAD', 'NO_POWER', 'UNLOADING']);

// Altitude is display only. Drones sharing a hub are stacked above the pad, never shifted sideways.
export function flightPlan(model, terrain, surface) {
  const { T, D, x, y, frames, crashTick } = model;
  const alt = new Float32Array(D * T);
  const parked = new Uint8Array(D * T);
  const slots = new Int32Array(model.hubs.length);
  for (let t = 0; t < T; t++) {
    slots.fill(0);
    for (let d = 0; d < D; d++) {
      const o = frames[t].drones[d];
      const k = d * T + t;
      if (o.crashed) {
        alt[k] = surface(o.x, o.y) + 2.4;
        continue;
      }
      let hub = -1;
      if (PARKED.has(o.status)) hub = model.hubs.findIndex((h) => Math.hypot(h.x - o.x, h.y - o.y) <= DOCK_RADIUS + 0.2);
      if (hub >= 0) {
        alt[k] = terrain.deck[hub].h + 9 + slots[hub]++ * 13;
        parked[k] = 1;
      } else if (o.status === 'DELIVERING') alt[k] = Math.max(surface(o.x, o.y) + 13, 24);
      else alt[k] = Math.max(CRUISE[o.drone_class] || 55, surface(o.x, o.y) + 14);
    }
  }
  const eased = alt.slice();
  for (let d = 0; d < D; d++) {
    for (let t = 1; t < T - 1; t++) {
      const k = d * T + t;
      if (parked[k] || (crashTick[d] >= 0 && t >= crashTick[d] - 1)) continue;
      eased[k] = alt[k - 1] * 0.22 + alt[k] * 0.56 + alt[k + 1] * 0.22;
    }
  }
  return { alt: eased, parked };
}

// Two soft wedges that read as a spinning blade.
function rotorBlur() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d');
  const sweep = g.createConicGradient(0, 64, 64);
  for (const o of [0, 0.5]) {
    sweep.addColorStop(o, 'rgba(250,251,248,.62)');
    sweep.addColorStop(o + 0.24, 'rgba(250,251,248,.26)');
    sweep.addColorStop(o + 0.499, 'rgba(250,251,248,.2)');
  }
  g.fillStyle = sweep;
  g.beginPath();
  g.arc(64, 64, 62, 0, 7);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,.95)';
  g.lineWidth = 3;
  g.stroke();
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const TRAIL_TICKS = 34;

function trails(model, plan, shared) {
  const { T, D, x, y } = model;
  const count = D * T * 2;
  const pos = new Float32Array(count * 3);
  const prev = new Float32Array(count * 3);
  const next = new Float32Array(count * 3);
  const info = new Float32Array(count * 3);
  const index = [];
  for (let d = 0; d < D; d++) {
    const last = model.crashTick[d] >= 0 ? model.crashTick[d] : T - 1;
    for (let t = 0; t < T; t++) {
      const at = (i) => {
        const k = d * T + Math.min(T - 1, Math.max(0, i));
        return [x[k], plan.alt[k], y[k]];
      };
      for (let s = 0; s < 2; s++) {
        const v = ((d * T + t) * 2 + s) * 3;
        pos.set(at(t), v);
        prev.set(at(t - 1), v);
        next.set(at(t + 1), v);
        info.set([t, s * 2 - 1, d], v);
      }
      if (t < last) {
        const a = (d * T + t) * 2;
        index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('aPrev', new THREE.BufferAttribute(prev, 3));
  geometry.setAttribute('aNext', new THREE.BufferAttribute(next, 3));
  geometry.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
  geometry.setIndex(index);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { ...shared, uTick: { value: 0 }, uPick: { value: -1 }, uRes: { value: new THREE.Vector2(1, 1) } },
    vertexShader: /* glsl */ `
      attribute vec3 aPrev, aNext, aInfo; uniform vec2 uRes; uniform float uPick; varying float vT, vD, vS; varying float vDist;
      vec2 ndc(vec4 c){ return c.xy / max(c.w, 0.001) * uRes; }
      void main(){
        mat4 pv = projectionMatrix * viewMatrix;
        vec4 c = pv * vec4(position, 1.0);
        vec2 dir = ndc(pv * vec4(aNext, 1.0)) - ndc(pv * vec4(aPrev, 1.0));
        dir = length(dir) < 0.01 ? vec2(1.0, 0.0) : normalize(dir);
        float w = aInfo.z == uPick ? 2.8 : 1.9;
        c.xy += vec2(-dir.y, dir.x) * aInfo.y * w / uRes * c.w;
        vT = aInfo.x; vS = aInfo.y; vD = aInfo.z; vDist = c.w;
        gl_Position = c;
      }`,
    fragmentShader: /* glsl */ `
      varying float vT, vD, vS; varying float vDist; uniform float uTick, uPick; ${FOG}
      void main(){
        bool pick = vD == uPick; float age = (uTick - vT) / (pick ? 90.0 : ${TRAIL_TICKS}.0);
        if (age < 0.0 || age > 1.0) discard;
        float a = pow(1.0 - age, 1.4) * (uPick < -0.5 ? 0.85 : pick ? 1.0 : 0.38);
        vec3 c = mix(vec3(1.0, 0.80, 0.24), vec3(1.0, 0.97, 0.88), smoothstep(0.35, 0.0, age) * 0.7);
        gl_FragColor = vec4(haze(c, vDist), a * smoothstep(1.0, 0.55, abs(vS)));
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return mesh;
}

export function createFleet(model, terrain, surface, shared) {
  const { D, T } = model;
  const group = new THREE.Group();
  const frames = { SCOUT: scout(), RUNNER: runner(), HEAVY: heavy() };
  const plan = flightPlan(model, terrain, surface);
  const shell = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.08 });
  shell.emissive.set(terrain.biome.night ? '#54585a' : '#2b2c2b');
  const ids = model.frames[0].drones;
  const cls = ids.map((d) => (d.drone_class in frames ? d.drone_class : 'RUNNER'));
  const bodies = {};
  const slotOf = [];
  for (const name of Object.keys(frames)) {
    const n = cls.filter((c) => c === name).length;
    const mesh = new THREE.InstancedMesh(frames[name].geometry, shell, Math.max(1, n));
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    bodies[name] = mesh;
    group.add(mesh);
  }
  cls.forEach((c) => slotOf.push(bodies[c].count++));

  const rotorTotal = cls.reduce((n, c) => n + frames[c].rotors.length, 0);
  const blade = mergeGeometries([
    new THREE.BoxGeometry(1.94, 0.03, 0.1), new THREE.CylinderGeometry(0.11, 0.13, 0.16, 8),
  ]);
  const bladeMat = new THREE.MeshStandardMaterial({ color: '#15191a', roughness: 0.6 });
  const blades = new THREE.InstancedMesh(blade, bladeMat, rotorTotal);
  const discGeo = new THREE.CircleGeometry(1, 28).rotateX(-Math.PI / 2);
  const blur = rotorBlur();
  const discMat = new THREE.MeshBasicMaterial({ map: blur, color: '#ffffff', transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const discs = new THREE.InstancedMesh(discGeo, discMat, rotorTotal);
  discs.instanceMatrix = blades.instanceMatrix;
  discs.renderOrder = 5;

  const crateGeo = mergeGeometries([
    tint(new THREE.BoxGeometry(4.6, 3.2, 3.6), '#b98a55', '#d3a268'),
    tint(new THREE.BoxGeometry(4.7, 3.3, 0.7), '#f6f3e8'),
  ]);
  const crateMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const crates = new THREE.InstancedMesh(crateGeo, crateMat, D);
  crates.castShadow = true;

  // Battery ring: the arc length is the charge left.
  const ringGeo = new THREE.InstancedBufferGeometry();
  ringGeo.index = new THREE.PlaneGeometry(1, 1).index;
  ringGeo.setAttribute('position', new THREE.PlaneGeometry(1, 1).attributes.position);
  const ringPos = new THREE.InstancedBufferAttribute(new Float32Array(D * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const ringInfo = new THREE.InstancedBufferAttribute(new Float32Array(D * 2), 2).setUsage(THREE.DynamicDrawUsage);
  ringGeo.setAttribute('aPos', ringPos);
  ringGeo.setAttribute('aInfo', ringInfo);
  ringGeo.instanceCount = D;
  const ringMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
    vertexShader: `attribute vec4 aPos; attribute vec2 aInfo; varying vec2 vP; varying vec2 vI;
      void main(){ vP = position.xy * 2.0; vI = aInfo;
        vec4 mv = viewMatrix * vec4(aPos.xyz, 1.0); mv.xy += position.xy * aPos.w * 2.5; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec2 vP; varying vec2 vI;
      void main(){ float r = length(vP); float px = fwidth(r); if (vI.x < 0.0) discard;
        float w = clamp(mix(0.036, 0.05, vI.y), px * 1.25, px * mix(1.6, 2.2, vI.y));
        float band = 1.0 - smoothstep(w - px, w + px, abs(r - 0.9));
        float a = atan(vP.x, vP.y) / 6.28318; a = a < 0.0 ? a + 1.0 : a;
        float on = step(a, vI.x);
        vec3 c = vI.x < 0.15 ? vec3(1.0, 0.34, 0.27) : vI.x < 0.35 ? vec3(1.0, 0.64, 0.22) : vec3(0.97, 0.98, 0.95);
        gl_FragColor = vec4(mix(vec3(0.06, 0.08, 0.08), c, on), band * mix(0.32, 0.95, on)); }`,
  });
  const rings = new THREE.Mesh(ringGeo, ringMat);
  rings.frustumCulled = false;
  rings.renderOrder = 8;

  // Dark disc behind each drone in the overview, so the airframe stands out from busy ground.
  const backMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uShow: { value: 0 } },
    vertexShader: `attribute vec4 aPos; attribute vec2 aInfo; varying vec2 vP; varying float vOn;
      void main(){ vP = position.xy * 2.0; vOn = aInfo.x;
        vec4 mv = viewMatrix * vec4(aPos.xyz, 1.0); mv.xy += position.xy * aPos.w * 2.5; gl_Position = projectionMatrix * mv;
        vec4 back = projectionMatrix * (mv - vec4(0.0, 0.0, 14.0, 0.0)); gl_Position.z = back.z / back.w * gl_Position.w; }`,
    fragmentShader: `varying vec2 vP; varying float vOn; uniform float uShow;
      void main(){ if (vOn < 0.0 || uShow < 0.01) discard; float r = length(vP); float px = fwidth(r);
        gl_FragColor = vec4(0.05, 0.07, 0.075, (1.0 - smoothstep(0.9 - px, 0.9, r)) * uShow); }`,
  });
  const backs = new THREE.Mesh(ringGeo, backMat);
  backs.frustumCulled = false;
  backs.renderOrder = 4.5;

  // One thin line from each drone to the ground point it is recorded at.
  const dropPos = new THREE.BufferAttribute(new Float32Array(D * 6), 3).setUsage(THREE.DynamicDrawUsage);
  const dropGeo = new THREE.BufferGeometry().setAttribute('position', dropPos);
  const dropMat = new THREE.LineBasicMaterial({ color: '#fff3cf', transparent: true, opacity: 0.42, depthWrite: false });
  const drops = new THREE.LineSegments(dropGeo, dropMat);
  drops.frustumCulled = false;
  drops.renderOrder = 4;
  const spotGeo = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);
  const spotMat = new THREE.MeshBasicMaterial({ color: '#0c1112', transparent: true, opacity: 0.34, depthWrite: false });
  const spots = new THREE.InstancedMesh(spotGeo, spotMat, D);
  spots.renderOrder = 3;

  const trail = trails(model, plan, shared);
  group.add(blades, discs, crates, backs, rings, drops, spots, trail);
  for (const m of [blades, discs, crates, spots]) m.frustumCulled = false;

  const pose = ids.map((_, d) => ({ x: model.x[d * T], y: 0, z: model.y[d * T], yaw: 0, tilt: 0, speed: 0, crashed: false, half: frames[cls[d]].half, pct: 1 }));
  const root = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  const part = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YZX');
  const at = new THREE.Vector3();
  const size = new THREE.Vector3();
  let spin = 0;

  function update(t, dt, pick, snap, scaleUp) {
    const i = Math.min(T - 1, Math.floor(t));
    const j = Math.min(T - 1, i + 1);
    const frame = model.frames[i];
    spin += dt * 34;
    backMat.uniforms.uShow.value = 0.62 * Math.min(1, Math.max(0, (scaleUp - 0.9) / 0.6));
    let r = 0;
    for (let d = 0; d < D; d++) {
      const o = frame.drones[d];
      const p = pose[d];
      const a = d * T + i;
      const b = d * T + j;
      const u = o.crashed ? 0 : t - i;
      p.x = model.x[a] + (model.x[b] - model.x[a]) * u;
      p.z = model.y[a] + (model.y[b] - model.y[a]) * u;
      p.y = plan.alt[a] + (plan.alt[b] - plan.alt[a]) * u;
      p.crashed = o.crashed;
      p.pct = o.battery / o.max_battery;
      const vx = model.x[b] - model.x[a];
      const vz = model.y[b] - model.y[a];
      p.speed = o.crashed ? 0 : Math.hypot(vx, vz);
      if (p.speed > 1.5) {
        const want = Math.atan2(-vz, vx);
        const diff = Math.atan2(Math.sin(want - p.yaw), Math.cos(want - p.yaw));
        p.yaw += snap ? diff : diff * Math.min(1, dt * 7);
      }
      const tilt = Math.min(0.3, p.speed * 0.008);
      p.tilt += snap ? tilt - p.tilt : (tilt - p.tilt) * Math.min(1, dt * 5);
      const s = scaleUp * (d === pick ? 1.12 : 1);
      if (o.crashed) euler.set(0.5, p.yaw, -0.42);
      else euler.set(0, p.yaw, -p.tilt);
      root.compose(at.set(p.x, p.y, p.z), quat.setFromEuler(euler), size.set(s, s, s));
      const design = frames[cls[d]];
      bodies[cls[d]].setMatrixAt(slotOf[d], root);
      const resting = plan.parked[a] && plan.parked[b];
      for (let n = 0; n < design.rotors.length; n++) {
        const [x, y, z, rad] = design.rotors[n];
        const angle = o.crashed ? n * 1.3 : (n % 2 ? -1 : 1) * spin * (resting ? 0.35 : 1) + n;
        const c = Math.cos(angle) * rad;
        const q = Math.sin(angle) * rad;
        const e = part.elements;
        e[0] = c; e[1] = 0; e[2] = -q; e[3] = 0;
        e[4] = 0; e[5] = rad; e[6] = 0; e[7] = 0;
        e[8] = q; e[9] = 0; e[10] = c; e[11] = 0;
        e[12] = x; e[13] = y; e[14] = z; e[15] = 1;
        blades.setMatrixAt(r++, local.multiplyMatrices(root, part));
      }
      const load = o.crashed ? 0 : o.payload_weight / (o.max_payload || 1);
      const k = load > 0 ? 0.62 + 0.55 * Math.min(1, load) : 0;
      part.makeScale(k, k, k).setPosition(0, design.cargoY - k * 1.3, 0);
      crates.setMatrixAt(d, local.multiplyMatrices(root, part));
      ringPos.setXYZW(d, p.x, p.y, p.z, p.half * s);
      ringInfo.setXY(d, o.crashed ? -1 : p.pct, d === pick ? 1 : 0);
      const floor = Math.max(surface(p.x, p.z), 0) + 0.7;
      dropPos.setXYZ(d * 2, p.x, plan.parked[a] || o.crashed ? floor : p.y - 2, p.z);
      dropPos.setXYZ(d * 2 + 1, p.x, floor, p.z);
      const f = o.crashed || plan.parked[a] ? 0 : p.half * 0.42 * s;
      spots.setMatrixAt(d, local.makeScale(f, 1, f).setPosition(p.x, floor, p.z));
    }
    for (const name in bodies) bodies[name].instanceMatrix.needsUpdate = true;
    blades.instanceMatrix.needsUpdate = true;
    crates.instanceMatrix.needsUpdate = true;
    spots.instanceMatrix.needsUpdate = true;
    ringPos.needsUpdate = ringInfo.needsUpdate = dropPos.needsUpdate = true;
    trail.material.uniforms.uTick.value = t;
    trail.material.uniforms.uPick.value = pick;
  }

  return {
    group, pose, trail, plan, update,
    castShadows(on) {
      for (const name in bodies) bodies[name].castShadow = on;
      crates.castShadow = on;
    },
    dispose() {
      for (const name in bodies) bodies[name].dispose();
      [blades, discs, crates, spots].forEach((m) => m.dispose());
      Object.values(frames).forEach((f) => f.geometry.dispose());
      [blur, blade, discGeo, crateGeo, ringGeo, dropGeo, spotGeo, trail.geometry, shell, bladeMat, discMat, crateMat, ringMat, backMat, dropMat, spotMat, trail.material].forEach((o) => o.dispose());
    },
  };
}
