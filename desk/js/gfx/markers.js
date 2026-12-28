// Hubs with pad lights, order beacons, and delivery, crash and scan effects.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tint } from './ground.js';
import { FOG } from './shared.js';

export const PRIORITY_COLOR = { STANDARD: '#f4f6f4', URGENT: '#6db8ff', CRITICAL: '#ff6aa9' };
const OURS = '#ffc927';
const LAMP = { free: '#cfd6d2', charging: '#ffd34d', warning: '#ff9a3c', out: '#1b1f20' };

function deckTexture(hub, night) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const g = canvas.getContext('2d');
  g.fillStyle = night ? '#3a4144' : '#4a5153';
  g.fillRect(0, 0, 512, 512);
  g.strokeStyle = 'rgba(255,255,255,.07)';
  g.lineWidth = 2;
  for (let i = 0; i < 512; i += 64) {
    g.strokeRect(i, -4, 64, 520);
    g.strokeRect(-4, i, 520, 64);
  }
  g.strokeStyle = '#eef1ec';
  g.lineWidth = 9;
  g.beginPath();
  g.arc(256, 256, 150, 0, 7);
  g.stroke();
  g.lineWidth = 5;
  g.setLineDash([26, 20]);
  g.beginPath();
  g.arc(256, 256, 228, 0, 7);
  g.stroke();
  g.fillStyle = '#eef1ec';
  g.font = '700 150px "Segoe UI", system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(hub.id).slice(0, 4), 256, 264);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function createHubs(model, terrain, shared) {
  const group = new THREE.Group();
  const trash = [];
  const keep = (o) => (trash.push(o), o);
  const night = terrain.biome.night;
  const deckGeo = keep(new THREE.CylinderGeometry(25, 25.8, 3, 56));
  const legGeo = keep(new THREE.CylinderGeometry(21, 23, 30, 24));
  const side = keep(new THREE.MeshLambertMaterial({ color: '#2c3335' }));
  const legs = keep(new THREE.MeshLambertMaterial({ color: '#5b6161' }));
  const kit = keep(mergeGeometries([
    tint(new THREE.BoxGeometry(9, 9, 7).translate(0, 4.5, 0), '#cfd2ca', '#eceee7'),
    tint(new THREE.BoxGeometry(9.3, 1.9, 7.3).translate(0, 6.9, 0), '#1b2427'),
    tint(new THREE.BoxGeometry(10, 0.7, 8).translate(0, 9.3, 0), OURS),
    tint(new THREE.CylinderGeometry(0.22, 0.32, 15, 6).translate(3.2, 16, 2), '#3b4244'),
  ]));
  const kitMat = keep(new THREE.MeshLambertMaterial({ vertexColors: true }));
  const sockGeo = keep(mergeGeometries([0, 1, 2, 3].map((i) => tint(
    new THREE.CylinderGeometry(1.35 - i * 0.24, 1.5 - i * 0.24, 2.4, 10, 1, true).rotateZ(-Math.PI / 2).translate(1.2 + i * 2.4, 0, 0),
    i % 2 ? '#f5f3ec' : '#e8552d',
  ))));
  const sockMat = keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  const crateGeo = keep(tint(new THREE.BoxGeometry(2.6, 2.4, 2.6).translate(0, 1.2, 0), '#a97b48', '#d6a76c'));
  const crateMat = keep(new THREE.MeshLambertMaterial({ vertexColors: true }));
  const CRATES = 14;
  const crates = keep(new THREE.InstancedMesh(crateGeo, crateMat, model.hubs.length * CRATES));
  crates.castShadow = true;
  crates.frustumCulled = false;
  group.add(crates);
  const m = new THREE.Matrix4();

  const units = model.hubs.map((hub, index) => {
    const base = terrain.deck[index].h;
    const top = base + 3;
    const map = keep(deckTexture(hub, night));
    const face = keep(new THREE.MeshLambertMaterial({ map }));
    const deck = new THREE.Mesh(deckGeo, [side, face, side]);
    deck.position.set(hub.x, base + 1.5, hub.y);
    deck.rotation.y = 0;
    const leg = new THREE.Mesh(legGeo, legs);
    leg.position.set(hub.x, base - 15, hub.y);
    const hut = new THREE.Mesh(kit, kitMat);
    const inward = Math.atan2(500 - hub.y, 500 - hub.x) + 2.4;
    hut.position.set(hub.x + Math.cos(inward) * 33, terrain.ground(hub.x + Math.cos(inward) * 33, hub.y + Math.sin(inward) * 33) - 0.6, hub.y + Math.sin(inward) * 33);
    const sock = new THREE.Mesh(sockGeo, sockMat);
    sock.position.set(hut.position.x + 3.2, hut.position.y + 22.4, hut.position.z + 2);
    for (const o of [deck, leg, hut, sock]) o.castShadow = o.receiveShadow = true;
    group.add(deck, leg, hut, sock);
    const pads = Math.max(1, Math.min(8, hub.charge_pads | 0));
    const lamps = [];
    for (let i = 0; i < pads; i++) {
      const span = (Math.PI * 2) / pads;
      const geo = keep(new THREE.RingGeometry(18.4, 21.4, 28, 1, i * span + 0.13, span - 0.26).rotateX(-Math.PI / 2));
      const mat = keep(new THREE.MeshBasicMaterial({ color: LAMP.free, toneMapped: false }));
      const lamp = new THREE.Mesh(geo, mat);
      lamp.position.set(hub.x, top + 0.18, hub.y);
      group.add(lamp);
      lamps.push(mat);
    }
    const glow = new THREE.PointLight(night ? '#ffc478' : '#ffe2ae', 0, 130, 1.6);
    glow.position.set(hub.x, top + 20, hub.y);
    group.add(glow);
    for (let i = 0; i < CRATES; i++) crates.setMatrixAt(index * CRATES + i, m.makeScale(0, 0, 0));
    return { hub, top, lamps, glow, sock, waiting: -1 };
  });

  return {
    group, units,
    update(frame, time) {
      const blink = Math.sin(time * 5) > 0;
      const sockYaw = Math.atan2(-frame.wind.vy, frame.wind.vx);
      const droop = -Math.max(0, 1 - Math.hypot(frame.wind.vx, frame.wind.vy) / 11) * 1.1;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        const s = frame.hubs[i];
        const out = s.power_status === 'OUTAGE';
        for (let k = 0; k < u.lamps.length; k++) {
          const name = out ? 'out' : k < s.occupied_pads ? 'charging' : s.power_status === 'WARNING' && blink ? 'warning' : 'free';
          u.lamps[k].color.set(LAMP[name]);
        }
        u.glow.intensity = out ? 0 : night ? 2600 : 500;
        u.sock.rotation.set(0, sockYaw, droop);
        if (u.waiting !== s.waiting_orders) {
          u.waiting = s.waiting_orders;
          for (let k = 0; k < CRATES; k++) {
            const a = 0.5 + (k % 7) * 0.24;
            const on = k < s.waiting_orders ? 1 : 0;
            m.makeScale(on, on, on).setPosition(u.hub.x + Math.cos(a) * 15.2, u.top + (k > 6 ? 2.45 : 0), u.hub.y + Math.sin(a) * 15.2);
            crates.setMatrixAt(i * CRATES + k, m);
          }
          crates.instanceMatrix.needsUpdate = true;
        }
      }
    },
    dispose: () => trash.forEach((o) => o.dispose()),
  };
}

const TALL = { STANDARD: 15, URGENT: 25, CRITICAL: 36 };

export function createOrders(model, surface) {
  const group = new THREE.Group();
  const max = Math.max(1, ...model.frames.map((f) => f.orders.length));
  const trash = [];
  const keep = (o) => (trash.push(o), o);
  // Shape carries the priority: box, diamond, arrow pointing down at the drop point.
  const heads = {
    STANDARD: new THREE.BoxGeometry(5.8, 5.8, 5.8),
    URGENT: new THREE.OctahedronGeometry(5.6),
    CRITICAL: new THREE.ConeGeometry(5.8, 11, 4).rotateX(Math.PI),
  };
  const mats = {};
  const meshes = {};
  for (const p in heads) {
    keep(heads[p]);
    mats[p] = keep(new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.0 }));
    // Instance colour also lights the marker a little, so it reads at night.
    mats[p].onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.42;');
    };
    meshes[p] = keep(new THREE.InstancedMesh(heads[p], mats[p], max));
    meshes[p].castShadow = true;
  }
  const stemGeo = keep(new THREE.CylinderGeometry(0.42, 0.42, 1, 6).translate(0, 0.5, 0));
  const stemMat = keep(new THREE.MeshBasicMaterial({ toneMapped: false }));
  meshes.stem = keep(new THREE.InstancedMesh(stemGeo, stemMat, max));
  const footGeo = keep(new THREE.RingGeometry(3.1, 4.3, 24).rotateX(-Math.PI / 2));
  meshes.foot = keep(new THREE.InstancedMesh(footGeo, stemMat, max));
  // Cold cargo wears a pale collar.
  const collarGeo = keep(new THREE.TorusGeometry(3.4, 0.75, 6, 18).rotateX(Math.PI / 2));
  const collarMat = keep(new THREE.MeshBasicMaterial({ color: '#a9ecff', toneMapped: false }));
  meshes.collar = keep(new THREE.InstancedMesh(collarGeo, collarMat, max));
  for (const k in meshes) {
    meshes[k].frustumCulled = false;
    group.add(meshes[k]);
  }
  const m = new THREE.Matrix4();
  const colors = Object.fromEntries(Object.entries(PRIORITY_COLOR).map(([k, v]) => [k, new THREE.Color(v)]));
  const ours = new THREE.Color(OURS);
  const late = new THREE.Color('#8d9492');
  const spots = new Map();
  let shown = -1;
  return {
    group,
    top: (o) => (spots.get(o.id) ?? 0) + TALL[o.priority in TALL ? o.priority : 'STANDARD'],
    update(frame, index, scaleUp) {
      if (shown === index + scaleUp * 1e-3) return;
      shown = index + scaleUp * 1e-3;
      const n = { STANDARD: 0, URGENT: 0, CRITICAL: 0, collar: 0 };
      frame.orders.forEach((o, i) => {
        const p = o.priority in TALL ? o.priority : 'STANDARD';
        let y = spots.get(o.id);
        if (y === undefined) spots.set(o.id, (y = surface(o.x, o.y)));
        const tall = TALL[p] * scaleUp;
        const color = o.status === 'LOADED' ? ours : frame.tick > o.deadline_tick ? late : colors[p];
        const s = scaleUp * (o.status === 'LOADED' ? 0.85 : 1);
        meshes[p].setMatrixAt(n[p], m.makeScale(s, s, s).setPosition(o.x, y + tall + 3, o.y));
        meshes[p].setColorAt(n[p]++, color);
        meshes.stem.setMatrixAt(i, m.makeScale(scaleUp, tall, scaleUp).setPosition(o.x, y, o.y));
        meshes.stem.setColorAt(i, color);
        meshes.foot.setMatrixAt(i, m.makeScale(scaleUp, 1, scaleUp).setPosition(o.x, y + 0.8, o.y));
        if (o.perishable) meshes.collar.setMatrixAt(n.collar++, m.makeScale(s, s, s).setPosition(o.x, y + tall * 0.62, o.y));
      });
      meshes.foot.instanceColor = meshes.stem.instanceColor;
      for (const p in heads) meshes[p].count = n[p];
      meshes.stem.count = meshes.foot.count = frame.orders.length;
      meshes.collar.count = n.collar;
      for (const k in meshes) {
        meshes[k].instanceMatrix.needsUpdate = true;
        if (meshes[k].instanceColor) meshes[k].instanceColor.needsUpdate = true;
      }
    },
    dispose: () => trash.forEach((o) => o.dispose()),
  };
}

// Every effect is a function of ticks since its event, so scrubbing shows it exactly too.
const LIFE = { DELIVERY: 5, CRASH: 26, RECON_SCAN: 7, NFZ_VIOLATION: 3 };

export function createEffects(model, surface, shared) {
  const group = new THREE.Group();
  const POOL = 26;
  const live = model.events.filter((e) => e.type in LIFE && Number.isFinite(e.x));
  // Some event types carry no position; the drone's recorded point fills the gap.
  for (const e of model.events) {
    if (e.type in LIFE && !Number.isFinite(e.x) && e.drone_id) {
      const d = model.frames[0].drones.findIndex((q) => q.id === e.drone_id);
      const t = Math.min(model.T - 1, e.tick);
      if (d >= 0) live.push({ ...e, x: model.x[d * model.T + t], y: model.y[d * model.T + t] });
    }
  }
  const ringGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const rings = [];
  for (let i = 0; i < POOL; i++) {
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { uA: { value: 0 }, uCol: { value: new THREE.Vector3() }, uSmoke: { value: 0 } },
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vP; uniform float uA; uniform vec3 uCol; void main(){ float r = length(vP); float px = fwidth(r);
        float line = 1.0 - smoothstep(0.035, 0.035 + px, abs(r - 0.95)); float fill = smoothstep(0.2, 0.95, r) * step(r, 0.95) * 0.3;
        float a = max(line, fill) * uA; if (a < 0.004) discard; gl_FragColor = vec4(uCol, a); }`,
    });
    const mesh = new THREE.Mesh(ringGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 6;
    group.add(mesh);
    rings.push(mesh);
  }
  // Smoke columns: puffs per crash, placed by age in the vertex shader.
  const crashes = live.filter((e) => e.type === 'CRASH');
  const per = 16;
  const count = Math.max(1, crashes.length * per);
  const smokeGeo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  smokeGeo.index = quad.index;
  smokeGeo.setAttribute('position', quad.attributes.position);
  const a = new Float32Array(count * 4);
  const b = new Float32Array(count * 2);
  crashes.forEach((e, c) => {
    for (let i = 0; i < per; i++) {
      a.set([e.x, surface(e.x, e.y) + 3, e.y, e.tick], (c * per + i) * 4);
      b.set([i / per, (i * 0.618) % 1], (c * per + i) * 2);
    }
  });
  smokeGeo.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  smokeGeo.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 2));
  smokeGeo.instanceCount = crashes.length * per;
  const smokeMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { ...shared, uTick: { value: 0 } },
    vertexShader: /* glsl */ `
      attribute vec4 aA; attribute vec2 aB; uniform float uTick, uTime; uniform vec2 uWind; varying vec2 vP; varying float vA, vHot, vDist;
      void main(){ float age = uTick - aA.w; float k = fract(aB.x + uTime * 0.12); float on = step(0.0, age);
        vec3 c = aA.xyz + vec3(uWind.x * k * 1.3 + (aB.y - 0.5) * 6.0, k * 52.0, uWind.y * k * 1.3 + (fract(aB.y * 7.0) - 0.5) * 6.0);
        vec4 mv = viewMatrix * vec4(c, 1.0); mv.xy += position.xy * (7.0 + k * 24.0) * (1.0 + smoothstep(1.4, 0.0, age) * 0.8);
        vP = position.xy * 2.0; vHot = smoothstep(2.4, 0.0, age) * (1.0 - k); vDist = -mv.z;
        vA = on * (1.0 - smoothstep(9.0, ${LIFE.CRASH}.0, age)) * smoothstep(0.0, 0.12, k) * (1.0 - k);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec2 vP; varying float vA, vHot, vDist; ${FOG} void main(){ float r = length(vP); float s = smoothstep(1.0, 0.1, r) * vA * 0.62; if (s < 0.005) discard;
      gl_FragColor = vec4(haze(mix(vec3(0.17, 0.18, 0.18), vec3(1.0, 0.55, 0.2), vHot), vDist), s); }`,
  });
  const smoke = new THREE.Mesh(smokeGeo, smokeMat);
  smoke.frustumCulled = false;
  smoke.renderOrder = 7;
  group.add(smoke);
  const color = { DELIVERY: [1, 0.85, 0.36], CRASH: [1, 0.36, 0.28], RECON_SCAN: [0.45, 0.95, 0.82], NFZ_VIOLATION: [1, 0.36, 0.28] };
  const reach = { DELIVERY: 42, CRASH: 48, RECON_SCAN: 170, NFZ_VIOLATION: 30 };
  return {
    group,
    update(t) {
      let n = 0;
      for (const e of live) {
        const age = (t - e.tick) / (e.type === 'CRASH' ? 6 : LIFE[e.type]);
        if (age < 0 || age >= 1 || n >= POOL) continue;
        const ring = rings[n++];
        const r = reach[e.type] * (0.12 + 0.88 * (1 - (1 - age) ** 3));
        ring.visible = true;
        ring.position.set(e.x, surface(e.x, e.y) + 3, e.y);
        ring.scale.set(r, 1, r);
        ring.material.uniforms.uA.value = (1 - age) * 0.95;
        ring.material.uniforms.uCol.value.fromArray(color[e.type]);
      }
      for (; n < POOL; n++) rings[n].visible = false;
      smokeMat.uniforms.uTick.value = t;
    },
    dispose() {
      rings.forEach((r) => r.material.dispose());
      [ringGeo, smokeGeo, quad, smokeMat].forEach((o) => o.dispose());
    },
  };
}
