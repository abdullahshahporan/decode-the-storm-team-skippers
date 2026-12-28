// Storm cloud columns with rain, no-fly walls and wind streaks.
import * as THREE from 'three';
import { random } from '../terrain.js';
import { NOISE, FOG, srgb } from './shared.js';

const WALL = 92;

function puffTexture() {
  const px = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d');
  const rng = random(11);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 46; i++) {
    const a = rng() * 6.28;
    const d = Math.sqrt(rng()) * 33;
    const r = 11 + rng() * 17;
    const x = 64 + Math.cos(a) * d;
    const y = 64 + Math.sin(a) * d;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,.17)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, px, px);
  }
  const texture = new THREE.CanvasTexture(canvas);
  return texture;
}

export function createWeather(model, terrain, shared, quality) {
  const group = new THREE.Group();
  const { biome } = terrain;
  const rng = random(terrain.seed + 9);
  const stormCount = Math.max(0, ...model.frames.map((f) => f.storms.length));
  const nfzCount = Math.max(0, ...model.frames.map((f) => f.no_fly_zones.length));
  const puffMap = puffTexture();
  const trash = [puffMap];
  const quad = new THREE.PlaneGeometry(1, 1);
  trash.push(quad);
  const light = biome.night ? '#80929c' : '#d3dadb';
  const dark = biome.night ? '#1e272c' : '#3f4c53';

  const storms = [];
  const near = { value: 60 }; // clouds closer than this fade out, so they never hide a followed drone
  const n = Math.round(230 * quality.clouds);
  const rain = Math.round(620 * quality.clouds);
  for (let s = 0; s < stormCount; s++) {
    const uniforms = {
      ...shared, uMap: { value: puffMap }, uStorm: { value: new THREE.Vector4() }, uForce: { value: 0 }, uNear: near,
      uLight: { value: new THREE.Vector3(...srgb(light)) }, uDark: { value: new THREE.Vector3(...srgb(dark)) },
    };
    const cloud = new THREE.InstancedBufferGeometry();
    cloud.index = quad.index;
    cloud.setAttribute('position', quad.attributes.position);
    const a = new Float32Array(n * 4);
    const b = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // Three spiral arms on top, a loose skirt below. The eye stays open.
      const armed = i < n * 0.8;
      const rn = armed ? 0.2 + 0.74 * Math.sqrt(rng()) : 0.62 + 0.3 * rng();
      const armAngle = Math.floor(rng() * 3) * 2.094 - rn * 3.1 + (rng() - 0.5) * 0.62;
      const y = armed ? 88 + (1 - rn) * 34 + rng() * 10 : 52 + rng() * 40;
      a.set([armed ? armAngle : rng() * 6.283, rn, y, armed ? 0.24 + 0.2 * rng() : 0.22 + 0.12 * rng()], i * 4);
      b.set([rng() * 6.283, armed ? 0.3 + 0.6 * (1 - rn) + 0.25 * rng() : rng() * 0.3, armed ? 0.62 : 0.24], i * 3);
    }
    cloud.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
    cloud.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 3));
    cloud.instanceCount = n;
    const cloudMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms,
      vertexShader: /* glsl */ `
        attribute vec4 aA; attribute vec3 aB; uniform vec4 uStorm; uniform float uTime, uForce, uNear;
        varying vec2 vUv; varying float vLit, vA, vDist;
        void main(){
          float ang = aA.x + uTime * (0.16 + uForce * 0.16) / (0.42 + aA.y);
          float R = uStorm.z;
          vec3 c = vec3(uStorm.x + cos(ang) * aA.y * R, aA.z + sin(uTime * 0.6 + aB.x) * 2.0, uStorm.y + sin(ang) * aA.y * R);
          vec4 mv = viewMatrix * vec4(c, 1.0);
          float s = aA.w * R * 1.5; float r = aB.x + uTime * 0.07; mat2 m = mat2(cos(r), sin(r), -sin(r), cos(r));
          mv.xy += m * position.xy * s;
          vUv = position.xy + 0.5; vLit = aB.y + position.y * 0.16; vDist = -mv.z;
          vA = aB.z * uStorm.w * smoothstep(uNear, uNear * 2.2, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; varying float vLit, vA, vDist; uniform sampler2D uMap; uniform vec3 uLight, uDark; uniform float uForce; ${FOG}
        void main(){ float a = texture2D(uMap, vUv).a; if (a < 0.01) discard;
          vec3 c = mix(uDark, uLight, clamp(vLit * (1.0 - uForce * 0.22) + (a - 0.5) * 0.42, 0.0, 1.0));
          gl_FragColor = vec4(haze(c, vDist), min(a * 1.15, 1.0) * vA); }`,
    });
    const clouds = new THREE.Mesh(cloud, cloudMat);
    clouds.renderOrder = 7;

    const drops = new THREE.InstancedBufferGeometry();
    drops.index = quad.index;
    drops.setAttribute('position', quad.attributes.position);
    const seed = new Float32Array(rain * 3);
    for (let i = 0; i < rain; i++) seed.set([rng() * 6.283, Math.sqrt(rng()), rng()], i * 3);
    drops.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
    drops.instanceCount = rain;
    const rainMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 aSeed; uniform vec4 uStorm; uniform vec2 uWind; uniform float uTime, uForce; varying float vA; varying float vDist;
        void main(){
          float H = 90.0; float fall = fract(aSeed.z - uTime * (0.95 + uForce * 0.4)); float y = fall * H;
          vec3 lean = vec3(uWind.x, 0.0, uWind.y) * 0.011;
          vec3 base = vec3(uStorm.x + cos(aSeed.x) * aSeed.y * uStorm.z, y, uStorm.y + sin(aSeed.x) * aSeed.y * uStorm.z) - lean * (H - y) * -1.0;
          vec3 dir = normalize(vec3(-lean.x, 1.0, -lean.z));
          vec4 a = viewMatrix * vec4(base, 1.0); vec3 vd = normalize(mat3(viewMatrix) * dir);
          vec3 side = normalize(cross(vd, vec3(0.0, 0.0, 1.0)));
          float w = max(0.2, -a.z * 0.00075);
          a.xyz += vd * position.y * (11.0 + uForce * 6.0) + side * position.x * w;
          vA = uStorm.w * smoothstep(0.0, 0.14, fall) * smoothstep(1.0, 0.8, fall) * smoothstep(20.0, 110.0, -a.z); vDist = -a.z;
          gl_Position = projectionMatrix * a; }`,
      fragmentShader: `varying float vA; varying float vDist; ${FOG} void main(){ gl_FragColor = vec4(haze(vec3(0.84, 0.92, 0.96), vDist), vA * 0.42); }`,
    });
    const rainMesh = new THREE.Mesh(drops, rainMat);
    rainMesh.renderOrder = 6;
    clouds.frustumCulled = rainMesh.frustumCulled = false;
    group.add(rainMesh, clouds);
    trash.push(cloud, cloudMat, drops, rainMat);
    storms.push({ uniforms, clouds, rainMesh, force: 0 });
  }

  const wallGeo = new THREE.CylinderGeometry(1, 1, 1, 128, 1, true).translate(0, 0.5, 0);
  trash.push(wallGeo);
  const walls = [];
  for (let i = 0; i < nfzCount; i++) {
    const uniforms = { ...shared, uActive: { value: 0 }, uRadius: { value: 1 }, uTall: { value: 1 } };
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms,
      vertexShader: 'varying vec3 vP; varying vec3 vL; void main(){ vL = position; vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
        varying vec3 vP, vL; uniform float uActive, uRadius, uTall; ${FOG}
        void main(){
          float a = atan(vL.z, vL.x) * uRadius; float y = vL.y * uTall; float px = fwidth(y) + 0.001; float dist = distance(vP, cameraPosition);
          float hatchW = fwidth(a + y);
          float hatch = smoothstep(0.5 - hatchW / 14.0, 0.5 + hatchW / 14.0, abs(fract((a + y) / 14.0) - 0.5) * 2.0);
          float top = 1.0 - smoothstep(px, px * 2.2, uTall - y - 0.8);
          float dash = step(0.42, fract(atan(vL.z, vL.x) * uRadius / 15.0));
          vec3 col; float al;
          if (uActive > 0.5) {
            col = vec3(0.98, 0.27, 0.22); al = 0.13 + hatch * 0.20 * (1.0 - vL.y * 0.45);
            col = mix(col, vec3(1.0, 0.52, 0.45), top); al = max(al, top * 0.95);
          } else {
            col = vec3(1.0, 0.66, 0.24); al = dash * (0.10 + top * 0.85);
          }
          al *= smoothstep(8.0, 60.0, dist);
          if (!gl_FrontFacing) al *= 0.75;
          gl_FragColor = vec4(haze(col, dist * 0.7), al);
        }`,
    });
    const mesh = new THREE.Mesh(wallGeo, material);
    mesh.renderOrder = 5;
    mesh.frustumCulled = false;
    mesh.visible = false;
    group.add(mesh);
    trash.push(material);
    walls.push({ mesh, uniforms, tall: 0 });
  }

  const streakCount = Math.round(210 * quality.clouds);
  const streaks = new THREE.InstancedBufferGeometry();
  streaks.index = quad.index;
  streaks.setAttribute('position', quad.attributes.position);
  const seed = new Float32Array(streakCount * 4);
  for (let i = 0; i < streakCount; i++) seed.set([rng(), rng(), rng(), rng()], i * 4);
  streaks.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  streaks.instanceCount = streakCount;
  const drift = new THREE.Vector2();
  const streakMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { ...shared, uDrift: { value: drift } },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed; uniform vec2 uWind, uDrift; uniform float uTime; varying float vA, vX;
      void main(){
        float sp = length(uWind); vec2 dir = sp > 0.01 ? uWind / sp : vec2(1.0, 0.0);
        vec2 p = fract(aSeed.xy + uDrift * (0.8 + aSeed.w * 0.5)) * 1200.0 - 100.0;
        vec3 c = vec3(p.x, 36.0 + aSeed.z * 74.0, p.y);
        vec3 along = vec3(dir.x, 0.0, dir.y);
        vec4 v = viewMatrix * vec4(c, 1.0); vec3 vd = normalize(mat3(viewMatrix) * along);
        vec3 side = normalize(cross(vd, vec3(0.0, 0.0, 1.0)) + vec3(0.0001));
        v.xyz += vd * position.x * (10.0 + sp * 2.6) + side * position.y * max(0.5, -v.z * 0.0011);
        vX = position.x + 0.5;
        vA = smoothstep(2.0, 14.0, sp) * (0.5 + 0.5 * sin(uTime * 0.9 + aSeed.w * 40.0)) * smoothstep(130.0, 420.0, -v.z);
        gl_Position = projectionMatrix * v; }`,
    fragmentShader: 'varying float vA, vX; void main(){ gl_FragColor = vec4(vec3(1.0), vA * 0.36 * smoothstep(0.0, 0.8, vX) * smoothstep(1.0, 0.92, vX)); }',
  });
  const wind = new THREE.Mesh(streaks, streakMat);
  wind.frustumCulled = false;
  wind.renderOrder = 6;
  group.add(wind);
  trash.push(streaks, streakMat);

  return {
    group, wind, wallTop: WALL,
    update(frame, next, u, dt, snap, distance) {
      near.value = Math.min(distance, 170) * 0.9;
      const ease = snap ? 1 : 1 - Math.exp(-dt * 6);
      for (let i = 0; i < storms.length; i++) {
        const s = frame.storms[i];
        const o = storms[i];
        o.clouds.visible = o.rainMesh.visible = Boolean(s);
        if (!s) continue;
        const e = next.storms[i]?.id === s.id ? next.storms[i] : s;
        o.uniforms.uStorm.value.set(s.x + (e.x - s.x) * u, s.y + (e.y - s.y) * u, s.radius + (e.radius - s.radius) * u, 1);
        o.force += ((s.surge_status === 'SURGE' ? 1 : 0) - o.force) * ease;
        o.uniforms.uForce.value = o.force;
      }
      for (let i = 0; i < walls.length; i++) {
        const z = frame.no_fly_zones[i];
        const w = walls[i];
        w.mesh.visible = Boolean(z);
        if (!z) {
          w.tall = 0;
          continue;
        }
        const active = z.status === 'ACTIVE';
        w.tall += ((active ? WALL : 15) - w.tall) * ease;
        w.uniforms.uActive.value = active ? 1 : 0;
        w.uniforms.uRadius.value = z.radius;
        w.uniforms.uTall.value = w.tall;
        w.mesh.position.set(z.x, 0, z.y);
        w.mesh.scale.set(z.radius, w.tall, z.radius);
      }
      drift.x += (frame.wind.vx * dt * 5) / 1200;
      drift.y += (frame.wind.vy * dt * 5) / 1200;
    },
    dispose() {
      trash.forEach((o) => o.dispose());
    },
  };
}
