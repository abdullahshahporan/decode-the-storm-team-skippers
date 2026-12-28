// Uniforms and GLSL shared by every material that receives ground zones.
import * as THREE from 'three';
import { random } from '../terrain.js';

export const MAX_ZONES = 24;
export const Z = { NFZ_WARN: 1, NFZ: 2, STORM: 3, SURGE: 4, RECON: 5, SELECT: 6, SENSOR: 7, DARK: 8 };

// Lattice of random values. One smooth-stepped fetch replaces four hashes per noise call.
export function noiseTexture() {
  const n = 256;
  const data = new Uint8Array(n * n);
  const rng = random(7);
  for (let i = 0; i < data.length; i++) data[i] = rng() * 256;
  const t = new THREE.DataTexture(data, n, n, THREE.RedFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export function makeShared(biome) {
  return {
    uNoise: { value: noiseTexture() },
    uTime: { value: 0 },
    uZones: { value: Array.from({ length: MAX_ZONES }, () => new THREE.Vector4()) },
    uZoneCount: { value: 0 },
    uWind: { value: new THREE.Vector2() },
    uSun: { value: new THREE.Vector3(...biome.sun.dir).normalize() },
    uFogCol: { value: new THREE.Vector3(...srgb(biome.fog.color)) },
    uFogRange: { value: new THREE.Vector2(biome.fog.near, biome.fog.far) },
    uNight: { value: biome.night },
  };
}

// Custom shaders here write display colours directly, so they take sRGB values.
export function srgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

export const NOISE = /* glsl */ `
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
uniform sampler2D uNoise;
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return texture2D(uNoise, (i + f + 0.5) / 256.0).r; }
float fb(vec2 p){ return vn(p)*0.53 + vn(p*2.07+7.1)*0.28 + vn(p*4.3+3.7)*0.19; }
`;

// Zone edges are drawn on whatever surface is there, so they follow the ground and stay sharp.
export const ZONES = /* glsl */ `
#define MAX_ZONES ${MAX_ZONES}
uniform vec4 uZones[MAX_ZONES];
uniform int uZoneCount;
uniform float uTime;
float zoneLine(float d, float px, float w){ float h = clamp(w, px * 1.6, px * 3.4) * 0.5; return 1.0 - smoothstep(h - px * 0.6, h + px * 0.6, abs(d)); }
float powerAt(vec2 p){
  float on = 1.0;
  for (int i = 0; i < MAX_ZONES; i++) { if (i >= uZoneCount) break;
    if (uZones[i].w == 8.0) on *= smoothstep(0.72, 1.0, distance(p, uZones[i].xy) / uZones[i].z); }
  return on;
}
vec3 paintZones(vec3 c, vec3 p){
  float px = max(length(dFdx(p.xz)), length(dFdy(p.xz)));
  float fade = 1.0 - smoothstep(3.0, 9.0, px);
  // Map edge with a mark every 100 units.
  vec2 bd = abs(p.xz - 500.0) - 500.0; float bo = max(bd.x, bd.y);
  if (abs(bo) < 12.0) {
    float along = bd.x > bd.y ? p.z : p.x;
    float tick = zoneLine(abs(fract(along / 100.0 + 0.5) - 0.5) * 100.0, px, 1.6) * step(0.0, bo) * step(bo, 8.0);
    c = mix(c, vec3(0.97, 0.98, 0.95), max(zoneLine(bo, px, 1.6) * 0.8, tick * 0.7));
  }
  for (int i = 0; i < MAX_ZONES; i++) {
    if (i >= uZoneCount) break;
    vec4 z = uZones[i];
    if (z.w == 8.0) continue;
    vec2 d = p.xz - z.xy;
    float r = length(d), e = r - z.z;
    if (e > 6.0) continue;
    float inside = 1.0 - smoothstep(-px, px, e);
    float a = atan(d.y, d.x);
    float dash = step(0.42, fract(a * z.z / 15.0));
    if (z.w == 1.0) {
      float hatch = smoothstep(0.80, 0.86, fract((p.x + p.z) / 15.0)) * fade;
      c = mix(c, vec3(1.0, 0.62, 0.2), inside * (0.05 + hatch * 0.24));
      c = mix(c, vec3(1.0, 0.68, 0.26), zoneLine(e + 1.5, px, 3.0) * dash);
    } else if (z.w == 2.0) {
      float hatch = smoothstep(0.52, 0.58, fract((p.x + p.z) / 13.0)) * fade;
      c = mix(c, vec3(0.93, 0.18, 0.15), inside * (0.17 + hatch * 0.24));
      c = mix(c, vec3(1.0, 0.33, 0.27), zoneLine(e + 1.8, px, 3.6));
    } else if (z.w == 3.0) {
      c = mix(c, c * vec3(0.44, 0.5, 0.56), inside * (0.45 + 0.4 * smoothstep(0.0, z.z, r)));
      c = mix(c, vec3(0.86, 0.94, 0.98), zoneLine(e + 1.2, px, 2.4));
    } else if (z.w == 4.0) {
      c = mix(c, vec3(0.86, 0.94, 0.98), zoneLine(e + 1.0, px, 2.0) * dash * 0.9);
    } else if (z.w == 5.0) {
      float ring = smoothstep(0.90, 0.95, fract(r / 14.0 - uTime * 0.25)) * fade;
      c = mix(c, vec3(0.36, 0.86, 0.74), inside * (0.07 + ring * 0.16));
      c = mix(c, vec3(0.5, 0.95, 0.82), zoneLine(e + 1.0, px, 2.0) * step(0.55, fract(a * z.z / 7.0)));
    } else if (z.w == 6.0) {
      c = mix(c, vec3(1.0, 0.82, 0.25), zoneLine(e + 0.8, px, 1.7));
    } else if (z.w == 7.0) {
      c = mix(c, vec3(1.0, 0.82, 0.25), zoneLine(e + 0.6, px, 1.1) * 0.55 + inside * 0.03);
    }
  }
  return c;
}
`;

export const FOG = /* glsl */ `
uniform vec3 uFogCol; uniform vec2 uFogRange;
vec3 haze(vec3 c, float dist){ return mix(c, uFogCol, smoothstep(uFogRange.x, uFogRange.y, dist)); }
`;

// Adds world position, zone painting and optional surface code to a built-in material.
export function patch(material, shared, { key, uniforms = {}, vertexPars = '', vertex = '', pars = '', color = '', emissive = '' }) {
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW;\nvarying vec3 vWN;\nuniform float uTime;\nuniform vec2 uWind;\n${vertexPars}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertex}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 wPos = vec4(transformed, 1.0); vec3 wN = normal;
        #ifdef USE_INSTANCING
          wPos = instanceMatrix * wPos; wN = mat3(instanceMatrix) * wN;
        #endif
        vW = (modelMatrix * wPos).xyz; vWN = normalize(mat3(modelMatrix) * wN);`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW;\nvarying vec3 vWN;\nuniform float uNight;\n${NOISE}\n${ZONES}\n${pars}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${color}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${emissive}`)
      .replace('#include <colorspace_fragment>', '#include <colorspace_fragment>\ngl_FragColor.rgb = paintZones(gl_FragColor.rgb, vW);');
  };
  material.customProgramCacheKey = () => key;
  return material;
}
