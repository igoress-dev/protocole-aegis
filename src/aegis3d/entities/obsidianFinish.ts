import * as THREE from 'three';

/**
 * OBSIDIAN finish — gives every Tripo enemy mesh the premium look of the Skitter
 * without regenerating it:
 *  1. Albedo regrade: non-glowing texels are pulled towards a cool carbon-black /
 *     gunmetal range (removes the warm daylight cast baked by the reference photos),
 *     local contrast is kept so panel detail survives.
 *  2. Emissive mask: texels painted in the unit's signal colour (crimson, violet or
 *     orange) become a real emissive map, so they bloom like the Skitter's eye.
 *  3. Clear-coat physical material + a procedural carbon-fibre twill projected
 *     triplanarly in object space (anti-aliased, fades out at distance).
 *
 * Regraded textures are cached per source texture, so instancing a swarm costs nothing extra.
 */

export type Accent = 'crimson' | 'violet' | 'orange';

export interface ObsidianFinishOptions {
  accent?: Accent;
  /** Uniform scale applied to the model in the world (model units → metres). */
  worldScale?: number;
  /** Carbon twill cell size in metres (default: auto from model height). */
  weaveMeters?: number;
  /** Model height in metres, used for the automatic weave size. */
  heightMeters?: number;
  /** 0 = keep the source colours, 1 = full obsidian regrade (default 0.85). */
  regrade?: number;
  emissiveIntensity?: number;
  /** 0 = steady glow, 1 = full plasma shimmer of the lit areas (default 0.6). */
  shimmer?: number;
}

const ACCENT_RGB: Record<Accent, [number, number, number]> = {
  crimson: [255, 30, 66],
  violet: [168, 85, 247],
  orange: [255, 107, 0],
};

interface Graded {
  map: THREE.Texture;
  emissive: THREE.Texture;
}
const cache = new Map<string, Graded>();

/** Hue in degrees, saturation 0-1 (HSV) of an sRGB byte triple. */
function hueSat(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return [h, max === 0 ? 0 : d / max, max];
}

/**
 * Candidate glow score 0-1 of a texel (0 = not the signal colour). The final mask keeps
 * only the best-scoring texels of each texture (adaptive threshold, see gradeTexture),
 * so pale painted strips are caught while copper / rust / warm daylight are not flooded.
 */
function glowScore(accent: Accent, r: number, g: number, b: number): number {
  const [h, s, v] = hueSat(r, g, b);
  if (s < 0.3 || v < 90) return 0;
  let w: number;
  if (accent === 'violet') w = h >= 250 && h <= 325 ? 1 : 0;
  else if (accent === 'orange') w = h >= 8 && h <= 45 ? 1 : 0;
  else w = h >= 330 || h <= 14 ? 1 : h <= 42 ? 0.75 : 0; // crimson + hot orange/amber lights
  return w * s * (v / 255);
}

/** Max share of a texture that may glow, and the minimum score to glow at all. */
const GLOW_BUDGET = 0.045;
const GLOW_FLOOR = 0.3;

function gradeTexture(src: THREE.Texture, accent: Accent, regrade: number): Graded | null {
  const key = `${src.uuid}|${accent}|${regrade}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const img = src.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!img || typeof document === 'undefined') return null;
  const size = Math.min(2048, img.width || 1024);
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    return c;
  };
  const cMap = mk();
  const cEm = mk();
  const ctx = cMap.getContext('2d', { willReadFrequently: true });
  const ectx = cEm.getContext('2d');
  if (!ctx || !ectx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size);
  const em = ectx.createImageData(size, size);
  const px = data.data;
  const ep = em.data;
  const [ar, ag, ab] = ACCENT_RGB[accent];
  // Obsidian palette: carbon black #14171D → gunmetal #4A525E → steel highlight #9AA3AF.
  const lo = [20, 23, 29];
  const mid = [74, 82, 94];
  const hi = [154, 163, 175];
  // Pass 1: score histogram → adaptive threshold (top GLOW_BUDGET of the texture).
  const n = px.length / 4;
  const scores = new Float32Array(n);
  const hist = new Uint32Array(101);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const sc = glowScore(accent, px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0);
    scores[j] = sc;
    if (sc > 0) hist[Math.min(100, Math.floor(sc * 100))]!++;
  }
  let acc = 0;
  let thr = 1;
  for (let k = 100; k >= 0; k--) {
    acc += hist[k]!;
    if (acc > n * GLOW_BUDGET) break;
    thr = k / 100;
  }
  thr = Math.max(GLOW_FLOOR, thr);
  // Pass 2: regrade + emissive.
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const r = px[i] ?? 0;
    const g = px[i + 1] ?? 0;
    const b = px[i + 2] ?? 0;
    const sc = scores[j]!;
    const glow = sc <= 0 ? 0 : THREE.MathUtils.smoothstep(sc, thr, thr + 0.12);
    // Luminance → obsidian ramp (keeps detail, kills the colour cast).
    const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const t = Math.pow(L, 1.15);
    const ramp = (j: number) =>
      t < 0.5 ? lo[j]! + (mid[j]! - lo[j]!) * (t / 0.5) : mid[j]! + (hi[j]! - mid[j]!) * ((t - 0.5) / 0.5);
    const k = regrade * (1 - glow);
    px[i] = r + (ramp(0) - r) * k;
    px[i + 1] = g + (ramp(1) - g) * k;
    px[i + 2] = b + (ramp(2) - b) * k;
    // Emissive: keep the painted hue (amber lights stay amber), pushed towards the
    // unit's signal colour so every unit reads with one clear identity.
    const e = glow * Math.min(1, 0.35 + L);
    const mx = Math.max(r, g, b, 1);
    ep[i] = (0.5 * ar + 0.5 * (255 * r) / mx) * e;
    ep[i + 1] = (0.5 * ag + 0.5 * (255 * g) / mx) * e;
    ep[i + 2] = (0.5 * ab + 0.5 * (255 * b) / mx) * e;
    ep[i + 3] = 255;
  }
  ctx.putImageData(data, 0, 0);
  ectx.putImageData(em, 0, 0);
  const wrap = (c: HTMLCanvasElement) => {
    const t = new THREE.CanvasTexture(c);
    t.flipY = src.flipY;
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = src.wrapS;
    t.wrapT = src.wrapT;
    t.channel = src.channel;
    t.anisotropy = 4;
    return t;
  };
  const out = { map: wrap(cMap), emissive: wrap(cEm) };
  cache.set(key, out);
  return out;
}

/**
 * Shared clock for the plasma shimmer of every OBSIDIAN material. Call
 * `tickObsidianFinish(seconds)` once per frame (models do it in their update).
 */
const obsidianTime = { value: 0 };

/**
 * Readability rim for the gameplay camera (player drone at 30-40 m): a thin cool steel
 * Fresnel edge on every OBSIDIAN surface, faded in with the view distance (absent up close,
 * so the premium look is unchanged in close-ups), so dark hulls keep a clear silhouette
 * against dark ground at night. Neutral steel-blue: never the player's cyan.
 */
const rimUniforms = {
  uRim: { value: 0.85 },
  uRimColor: { value: new THREE.Color(0x9fb4d8) },
  uRimNear: { value: 18 },
  uRimFar: { value: 70 },
};
/** Strength of the readability rim (0 = off). Shared by every enemy material. */
export function setReadabilityRim(strength: number): void {
  rimUniforms.uRim.value = strength;
}
const RIM_PARS = 'uniform float uRim;\nuniform vec3 uRimColor;\nuniform float uRimNear;\nuniform float uRimFar;';
const RIM_CODE = `
{
  float rimDist = length(vViewPosition);
  float rimNdv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  totalEmissiveRadiance += uRimColor * pow(1.0 - rimNdv, 1.8) * smoothstep(uRimNear, uRimFar, rimDist) * uRim;
}`;

/** Adds only the readability rim to a plain standard / physical material (far LOD twins). */
export function addReadabilityRim(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, rimUniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${RIM_PARS}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${RIM_CODE}`);
  };
  mat.customProgramCacheKey = () => 'obsidian-rim-lite';
}

export function tickObsidianFinish(seconds: number): void {
  obsidianTime.value = seconds;
}

/** Injects the triplanar carbon twill (albedo + roughness) and the plasma shimmer (emissive). */
function addCarbonWeave(mat: THREE.MeshPhysicalMaterial, cellsPerUnit: number, shimmer: number): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWeave = { value: cellsPerUnit };
    shader.uniforms.uTime = obsidianTime;
    shader.uniforms.uShimmer = { value: shimmer };
    Object.assign(shader.uniforms, rimUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\nvObjN = objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${RIM_PARS}
varying vec3 vObjPos;
varying vec3 vObjN;
uniform float uWeave;
uniform float uTime;
uniform float uShimmer;
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
/** Plasma shimmer: slow drifting glow + fine twinkling sparks, around 1.0. */
float plasma() {
  vec3 p = vObjPos * uWeave * 0.08;
  float slow = vnoise(p * 1.0 + vec3(0.0, uTime * 0.9, uTime * 0.6));
  float fast = vnoise(p * 3.7 + vec3(uTime * 3.1, -uTime * 2.3, 0.0));
  float spark = smoothstep(0.72, 0.98, fast);
  return 0.62 + 0.55 * slow + 0.9 * spark;
}
float twill(vec2 p) {
  vec2 c = floor(p);
  vec2 f = fract(p);
  float a = mod(c.x + c.y, 2.0) < 1.0 ? f.x : f.y;
  float yarn = sin(a * 3.14159);
  float gap = smoothstep(0.0, 0.1, min(f.x, f.y)) * smoothstep(0.0, 0.1, 1.0 - max(f.x, f.y));
  return yarn * gap;
}
float carbon() {
  vec3 p = vObjPos * uWeave;
  vec3 w = pow(abs(normalize(vObjN)), vec3(4.0));
  w /= (w.x + w.y + w.z + 1e-5);
  float v = twill(p.yz) * w.x + twill(p.xz) * w.y + twill(p.xy) * w.z;
  float fw = max(fwidth(p.x), max(fwidth(p.y), fwidth(p.z)));
  float fade = 1.0 - smoothstep(0.35, 0.9, fw);
  return mix(0.5, v, fade);
}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float cw = carbon();
diffuseColor.rgb *= 0.88 + 0.24 * cw;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance *= mix(1.0, plasma(), uShimmer);${RIM_CODE}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor * (0.85 + 0.3 * (1.0 - cw)), 0.12, 1.0);`,
      );
  };
  mat.customProgramCacheKey = () => `obsidian-weave-shimmer`;
}

/**
 * Replaces every standard material under `root` with the OBSIDIAN physical material.
 * Returns the created materials (to drive emissiveIntensity for pulses / damage flashes).
 */
export function applyObsidianFinish(root: THREE.Object3D, opts: ObsidianFinishOptions = {}): THREE.MeshPhysicalMaterial[] {
  const accent = opts.accent ?? 'crimson';
  const regrade = opts.regrade ?? 0.85;
  const worldScale = opts.worldScale ?? 1;
  const box = new THREE.Box3().setFromObject(root);
  const heightUnits = Math.max(1e-3, box.max.y - box.min.y);
  const heightM = opts.heightMeters ?? heightUnits * worldScale;
  const weaveM = opts.weaveMeters ?? THREE.MathUtils.clamp(heightM / 45, 0.05, 0.45);
  const cellsPerUnit = worldScale / weaveM;
  const made = new Map<THREE.Material, THREE.MeshPhysicalMaterial>();
  const out: THREE.MeshPhysicalMaterial[] = [];

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const swap = (m: THREE.Material): THREE.Material => {
      const src = m as THREE.MeshStandardMaterial;
      if (!src.isMeshStandardMaterial) return m;
      const done = made.get(src);
      if (done) return done;
      const graded = src.map ? gradeTexture(src.map, accent, regrade) : null;
      const mat = new THREE.MeshPhysicalMaterial({
        map: graded?.map ?? src.map,
        normalMap: src.normalMap,
        normalScale: src.normalScale.clone(),
        roughnessMap: src.roughnessMap,
        metalnessMap: src.metalnessMap,
        roughness: Math.min(1, src.roughness * 0.9),
        metalness: src.metalness,
        emissiveMap: graded?.emissive ?? null,
        emissive: new THREE.Color(graded ? 0xffffff : 0x000000),
        emissiveIntensity: opts.emissiveIntensity ?? 3.2,
        clearcoat: 0.35,
        clearcoatRoughness: 0.32,
        envMapIntensity: 1.0,
        side: src.side,
        transparent: src.transparent,
        opacity: src.opacity,
      });
      mat.name = `${src.name || 'tripo'}_obsidian`;
      addCarbonWeave(mat, cellsPerUnit, opts.shimmer ?? 0.6);
      made.set(src, mat);
      out.push(mat);
      return mat;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });
  return out;
}
