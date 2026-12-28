// The 3D stage: builds a scene for one replay, moves the camera and draws labels.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeShared, Z, MAX_ZONES } from './gfx/shared.js';
import { createLandscape } from './gfx/ground.js';
import { createFleet } from './gfx/craft.js';
import { createWeather } from './gfx/weather.js';
import { createHubs, createOrders, createEffects } from './gfx/markers.js';
import { Labels } from './labels.js';
import { labelsFor } from './describe.js';

const QUALITY = {
  high: { trees: 1, clouds: 1, shadow: 2048, ratio: 2 },
  low: { trees: 0.4, clouds: 0.5, shadow: 1024, ratio: 1 },
};

export class Scene3D {
  // Throws when WebGL is missing; the caller then stays on the 2D map.
  constructor(host, labelHost) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'stage-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    host.prepend(this.canvas);
    const info = this.renderer.getContext().getExtension('WEBGL_debug_renderer_info');
    this.gpu = info ? String(this.renderer.getContext().getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    this.software = /swiftshader|llvmpipe|software|basic render/i.test(this.gpu);
    this.camera = new THREE.PerspectiveCamera(38, 1, 3, 9000);
    this.controls = new OrbitControls(this.camera, this.canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.09, minDistance: 70, maxDistance: 2300, maxPolarAngle: 1.5, zoomToCursor: false });
    this.controls.addEventListener('start', () => {
      this.fly = null;
      this.onGrab?.();
    });
    this.labels = new Labels(labelHost);
    this.layers = { labels: true, trails: true, orders: true, wind: true };
    this.follow = -1;
    this.fly = null;
    this.qualityName = 'high';
    this.world = null;
    this.v = new THREE.Vector3();
    this.w = new THREE.Vector3();
    this.lastJump = -1;
    this.lost = false;
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      this.onLost?.();
    });
  }

  load(model, terrain) {
    this.clear();
    const q = QUALITY[this.qualityName];
    const { biome } = terrain;
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(biome.fog.color, biome.fog.near, biome.fog.far);
    const shared = makeShared(biome);
    const sun = new THREE.DirectionalLight(biome.sun.color, biome.sun.power);
    sun.castShadow = true;
    sun.shadow.mapSize.set(q.shadow, q.shadow);
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 1.2;
    sun.shadow.radius = 2.4;
    const hemi = new THREE.HemisphereLight(biome.hemi.sky, biome.hemi.ground, biome.hemi.power);
    scene.add(sun, sun.target, hemi);
    const land = createLandscape(terrain, shared, q);
    const fleet = createFleet(model, terrain, land.surface, shared);
    const weather = createWeather(model, terrain, shared, q);
    const hubs = createHubs(model, terrain, shared);
    const orders = createOrders(model, land.surface);
    const effects = createEffects(model, land.surface, shared);
    scene.add(land.group, fleet.group, weather.group, hubs.group, orders.group, effects.group);
    // Links from the selected drone to the drop points of its cargo.
    const linkPos = new THREE.BufferAttribute(new Float32Array(12 * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const linkGeo = new THREE.BufferGeometry().setAttribute('position', linkPos);
    const linkMat = new THREE.LineDashedMaterial({ color: '#ffe08a', dashSize: 9, gapSize: 6, transparent: true, opacity: 0.95, depthTest: false });
    const links = new THREE.LineSegments(linkGeo, linkMat);
    links.frustumCulled = false;
    links.renderOrder = 9;
    scene.add(links);
    this.world = { model, terrain, scene, shared, sun, land, fleet, weather, hubs, orders, effects, links, linkPos, linkGeo, linkMat };
    this.applyLayers();
    this.resize();
    this.overview(true);
    this.lastJump = -1;
    this.shadowKey = 0;
    this.measureCover();
    this.renderer.compile(scene, this.camera);
  }

  clear() {
    const w = this.world;
    if (!w) return;
    for (const part of [w.land, w.fleet, w.weather, w.hubs, w.orders, w.effects]) part.dispose();
    w.linkGeo.dispose();
    w.linkMat.dispose();
    w.sun.dispose();
    this.renderer.renderLists.dispose();
    this.labels.clear();
    w.shared.uNoise.value.dispose();
    this.world = null;
  }

  setQuality(name) {
    if (name === this.qualityName) return;
    this.qualityName = name;
    if (!this.world) return;
    const { model, terrain } = this.world;
    const eye = this.camera.position.clone();
    const target = this.controls.target.clone();
    this.load(model, terrain);
    this.camera.position.copy(eye);
    this.controls.target.copy(target);
  }

  applyLayers() {
    const w = this.world;
    if (!w) return;
    w.fleet.trail.visible = this.layers.trails;
    w.orders.group.visible = this.layers.orders;
    w.weather.wind.visible = this.layers.wind;
    if (!this.layers.labels) this.labels.hideAll();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.width = w;
    this.height = h;
    const ratio = Math.min(devicePixelRatio || 1, QUALITY[this.qualityName].ratio);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.measureCover();
    this.world?.fleet.trail.material.uniforms.uRes.value.set(w / 2, h / 2);
  }

  // Page controls over the stage: labels keep out of these boxes.
  measureCover() {
    const box = this.host.getBoundingClientRect();
    this.labels.cover = [...this.host.querySelectorAll('.hud, .views, .legend')].map((n) => {
      const r = n.getBoundingClientRect();
      return { l: r.left - box.left - 4, r: r.right - box.left + 4, t: r.top - box.top - 4, b: r.bottom - box.top + 4 };
    });
  }

  overview(now) {
    this.follow = -1;
    const aspect = this.width / this.height || 1.6;
    // Far enough that the whole 1000 by 1000 map fits the current stage shape.
    const dist = aspect > 1.1 ? 1440 : 1440 + (1.1 - aspect) * 1150;
    const eye = new THREE.Vector3(500, dist * 0.60, 540 + dist * 0.80);
    this.moveTo(eye, new THREE.Vector3(500, 0, 540), now ? 0 : 0.75);
  }

  setFollow(d) {
    const p = this.world?.fleet.pose[d];
    this.follow = p ? d : -1;
    if (!p) return;
    const back = new THREE.Vector3(-Math.cos(p.yaw), 0, Math.sin(p.yaw)).multiplyScalar(140);
    this.moveTo(new THREE.Vector3(p.x, p.y, p.z).add(back).add(new THREE.Vector3(0, 54, 0)), new THREE.Vector3(p.x, p.y, p.z), 0.75);
  }

  moveTo(eye, target, seconds) {
    if (!seconds || this.still) {
      this.camera.position.copy(eye);
      this.controls.target.copy(target);
      this.fly = null;
      return;
    }
    this.fly = { t: 0, seconds, eye, target, eye0: this.camera.position.clone(), target0: this.controls.target.clone() };
  }

  zones(frame, next, u, sel) {
    const { shared, fleet, model } = this.world;
    const list = shared.uZones.value;
    let n = 0;
    const put = (x, y, r, kind) => n < MAX_ZONES && list[n++].set(x, y, r, kind);
    frame.hubs.forEach((h, i) => {
      if (h.power_status === 'OUTAGE') put(model.hubs[i].x, model.hubs[i].y, 150, Z.DARK);
    });
    for (const r of frame.recon_zones) put(r.x, r.y, r.radius, Z.RECON);
    frame.storms.forEach((s, i) => {
      const e = next.storms[i]?.id === s.id ? next.storms[i] : s;
      const x = s.x + (e.x - s.x) * u;
      const y = s.y + (e.y - s.y) * u;
      put(x, y, s.radius + (e.radius - s.radius) * u, Z.STORM);
      if (s.surge_status !== 'CALM' && s.target_radius > s.radius + 1) put(x, y, s.target_radius, Z.SURGE);
    });
    for (const z of frame.no_fly_zones) put(z.x, z.y, z.radius, z.status === 'ACTIVE' ? Z.NFZ : Z.NFZ_WARN);
    if (sel?.kind === 'drone') {
      const p = fleet.pose[sel.index];
      put(p.x, p.z, p.half * 1.25, Z.SELECT);
      if (!p.crashed) put(p.x, p.z, model.frames[0].drones[sel.index].sensor_radius || 0, Z.SENSOR);
    } else if (sel?.kind === 'hub') {
      const h = model.hubs[sel.index];
      put(h.x, h.y, 34, Z.SELECT);
    } else if (sel?.kind === 'order') {
      const o = frame.orders.find((q) => q.id === sel.id);
      if (o) put(o.x, o.y, 13, Z.SELECT);
    }
    shared.uZoneCount.value = n;
  }

  drawLinks(frame, sel) {
    const { links, linkPos, linkGeo, fleet, orders } = this.world;
    let n = 0;
    if (sel?.kind === 'drone' && !frame.drones[sel.index].crashed) {
      const p = fleet.pose[sel.index];
      for (const id of frame.drones[sel.index].cargo) {
        const o = frame.orders.find((q) => q.id === id);
        if (!o || n >= 12) continue;
        linkPos.setXYZ(n * 2, p.x, p.y, p.z);
        linkPos.setXYZ(n * 2 + 1, o.x, orders.top(o), o.y);
        n++;
      }
    }
    links.visible = n > 0;
    if (!n) return;
    linkGeo.setDrawRange(0, n * 2);
    linkPos.needsUpdate = true;
    links.computeLineDistances();
  }

  // t: float tick. dt: seconds since the last picture. jumps: changes on every seek.
  render(t, dt, jumps, sel) {
    const w = this.world;
    if (!w || this.lost) return;
    const { model, shared, fleet, sun } = w;
    const snap = jumps !== this.lastJump;
    this.lastJump = jumps;
    const i = Math.min(model.T - 1, Math.floor(t));
    const frame = model.frames[i];
    const next = model.frames[Math.min(model.T - 1, i + 1)];
    const u = t - i;
    if (!this.still) shared.uTime.value += dt;
    shared.uWind.value.set(frame.wind.vx, frame.wind.vy);
    const far = this.camera.position.distanceTo(this.controls.target);
    // Craft and markers are drawn larger from far away so the overview stays readable.
    const scaleUp = Math.round(THREE.MathUtils.clamp(far / 780, 0.62, 1.9) * 20) / 20;
    fleet.update(t, this.still ? 0 : dt, sel?.kind === 'drone' ? sel.index : -1, snap, scaleUp);
    w.weather.update(frame, next, u, this.still ? 0 : dt, snap, far);
    w.hubs.update(frame, shared.uTime.value);
    w.orders.update(frame, i, scaleUp);
    w.effects.update(t);
    this.zones(frame, next, u, sel);
    this.drawLinks(frame, sel);
    this.moveCamera(dt, snap);

    // The shadow box tightens around the subject when the camera is close.
    const close = far < 460;
    const half = close ? 300 : 760;
    const c = this.controls.target;
    const cx = close ? Math.round(c.x / 20) * 20 : 500;
    const cz = close ? Math.round(c.z / 20) * 20 : 500;
    sun.target.position.set(cx, 0, cz);
    sun.position.copy(shared.uSun.value).multiplyScalar(1500).add(sun.target.position);
    // Haze starts beyond the subject, so a pulled-back camera still sees the map clearly.
    const push = Math.max(0, far - 1450);
    const { near, far: end } = w.terrain.biome.fog;
    w.scene.fog.near = near + push;
    w.scene.fog.far = end + push;
    shared.uFogRange.value.set(near + push, end + push);

    // From the overview only scenery casts shadows, so the map is drawn once and reused.
    const key = close ? -1 : 1;
    const shadow = this.renderer.shadowMap;
    shadow.autoUpdate = false;
    this.odd = !this.odd;
    if (close && this.odd) shadow.needsUpdate = true; // every second frame is enough for soft shadows
    if (key !== this.shadowKey) {
      this.shadowKey = key;
      shadow.needsUpdate = true;
      w.fleet.castShadows(close);
    }
    if (sun.shadow.camera.right !== half) {
      Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 200, far: 3000 });
      sun.shadow.camera.updateProjectionMatrix();
    }
    w.land.sky.position.copy(this.camera.position);
    this.renderer.render(w.scene, this.camera);
    if (this.layers.labels) this.drawLabels(frame, next, u, sel);
  }

  moveCamera(dt, snap) {
    const f = this.fly;
    const p = this.follow >= 0 ? this.world.fleet.pose[this.follow] : null;
    if (f) {
      if (p) {
        this.v.set(p.x, p.y, p.z).sub(f.target);
        f.target.add(this.v);
        f.eye.add(this.v);
      }
      f.t = Math.min(1, f.t + dt / f.seconds);
      const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
      this.camera.position.lerpVectors(f.eye0, f.eye, k);
      this.controls.target.lerpVectors(f.target0, f.target, k);
      if (f.t >= 1) this.fly = null;
    } else if (p) {
      this.v.set(p.x, p.y, p.z).sub(this.controls.target);
      if (!snap) this.v.multiplyScalar(1 - Math.exp(-dt * 7));
      this.controls.target.add(this.v);
      this.camera.position.add(this.v);
    }
    this.controls.update();
    const floor = this.world.land.surface(this.camera.position.x, this.camera.position.z) + 10;
    if (this.camera.position.y < floor) this.camera.position.y = floor;
  }

  project(x, y, z) {
    this.w.set(x, y, z).project(this.camera);
    return this.w.z < 1 ? this.w : null;
  }

  drawLabels(frame, next, u, sel) {
    const { model, fleet, hubs, orders } = this.world;
    this.labels.begin(this.width, this.height);
    if (this.labelFrame !== frame || this.labelSel !== sel) {
      this.labelFrame = frame;
      this.labelSel = sel;
      this.labelItems = labelsFor(model, frame, sel, this.world.weather.wallTop);
    }
    for (const item of this.labelItems) {
      let x = item.x;
      let y = item.y;
      let z = item.z;
      if (item.drone !== undefined) {
        const p = fleet.pose[item.drone];
        x = p.x;
        y = p.y + p.half * 0.95 + 5;
        z = p.z;
      } else if (item.storm !== undefined) {
        const e = next.storms[item.storm] || frame.storms[item.storm];
        x += (e.x - x) * u;
        z += (e.y - z) * u;
      } else if (item.hub !== undefined) y = hubs.units[item.hub].top - 4;
      else if (item.order) y = orders.top(item.order) + 12;
      const at = this.project(x, y, z);
      if (at) this.labels.place(item, (at.x * 0.5 + 0.5) * this.width, (-at.y * 0.5 + 0.5) * this.height);
    }
    this.labels.end();
  }

  // Nearest thing to a click, measured on screen so small targets stay easy to hit.
  pick(px, py, frame) {
    const { model, fleet, hubs, orders } = this.world;
    let best = null;
    let reach = 26;
    const test = (x, y, z, bias, hit) => {
      const at = this.project(x, y, z);
      if (!at) return;
      const d = Math.hypot((at.x * 0.5 + 0.5) * this.width - px, (-at.y * 0.5 + 0.5) * this.height - py) + bias;
      if (d < reach) {
        reach = d;
        best = hit;
      }
    };
    fleet.pose.forEach((p, i) => test(p.x, p.y, p.z, p.crashed ? 6 : -6, { kind: 'drone', index: i }));
    if (this.layers.orders) frame.orders.forEach((o) => test(o.x, orders.top(o) + 3, o.y, 0, { kind: 'order', id: o.id }));
    model.hubs.forEach((h, i) => test(h.x, hubs.units[i].top, h.y, 4, { kind: 'hub', index: i }));
    return best;
  }
}
