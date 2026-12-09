import * as THREE from 'three';

/**
 * AEGIS finish — the player-side counterpart of the OBSIDIAN finish, applied to the Tripo
 * arsenal meshes at load time without regenerating them:
 *  1. Albedo regrade: non-glowing texels are pulled toward the bible's palette — tactical
 *     ceramic white #DCE3EB over dark slate-titanium #232931 — removing the warm daylight
 *     cast baked by the reference photos while keeping panel detail.
 *  2. Emissive mask: texels painted in the unit's signal colour (electric cyan #00F0FF,
 *     emerald-cyan #00FFD1 for the Repair Beacon, optional amber-gold #FFB800 for the
 *     Valkyrie gyro) become a real emissive map, so they bloom at night.
 *  3. Satin ceramic clear-coat physical material, and the lit areas shimmer like plasma
 *     (CEO: glowing parts must live, never flat solid bands).
 *
 * Regraded textures are cached per source texture, so many turrets cost nothing extra.
 */

export type AegisAccent = 'cyan' | 'emerald' | 'amber';

export interface AegisFinishOptions {
  /** Signal colours that glow (default: cyan). */
  accents?: AegisAccent[];
  /** 0 = keep the source colours, 1 = full AEGIS regrade (default 0.55). */
  regrade?: number;
  emissiveIntensity?: number;
  /** 0 = steady glow, 1 = full plasma shimmer (default 0.45). */
  shimmer?: number;
  /** Uniform scale applied to the model in the world (model units → metres), for the shimmer scale. */
  worldScale?: number;
}

const ACCENT_RGB: Record<AegisAccent, [number, number, number]> = {
  cyan: [0, 240, 255],
  emerald: [0, 255, 209],
  amber: [255, 184, 0],
};
/** Hue windows (degrees) and weight of each accent. */
const ACCENT_HUE: Record<AegisAccent, { from: number; to: number; w: number }> = {
  cyan: { from: 168, to: 206, w: 1 },
  emerald: { from: 150, to: 182, w: 1 },
  amber: { from: 34, to: 52, w: 0.7 },
};

interface Graded {
  map: THREE.Texture;
  emissive: THREE.Texture;
  /** Share of texels that glow (0-1), for diagnostics. */
  glowShare: number;
}
const cache = new Map<string, Graded>();

function hsv(r: number, g: number, b: number): [number, number, number] {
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

/** Glow candidate score 0-1 of a texel, and the accent it matched. */
function glowScore(accents: AegisAccent[], r: number, g: number, b: number): [number, number] {
  const [h, s, v] = hsv(r, g, b);
  // Painted lights are often pale (cyan close to white): lower saturation floor than OBSIDIAN.
  if (s < 0.22 || v < 95) return [0, -1];
  let best = 0;
  let which = -1;
  accents.forEach((a, i) => {
    const w = ACCENT_HUE[a];
    if (h >= w.from && h <= w.to) {
      const sc = w.w * Math.min(1, s * 1.4) * (v / 255);
      if (sc > best) {
        best = sc;
        which = i;
      }
    }
  });
  return [best, which];
}

/** Max share of a texture that may glow, and the minimum score to glow at all. */
const GLOW_BUDGET = 0.05;
const GLOW_FLOOR = 0.24;

function gradeTexture(src: THREE.Texture, accents: AegisAccent[], regrade: number): Graded | null {
  const key = `${src.uuid}|${accents.join(',')}|${regrade}`;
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
  // AEGIS palette: slate-titanium #232931 → mid steel #7C8590 → ceramic white #DCE3EB.
  const lo = [35, 41, 49];
  const mid = [124, 133, 144];
  const hi = [220, 227, 235];
  const n = px.length / 4;
  const scores = new Float32Array(n);
  const which = new Int8Array(n);
  const hist = new Uint32Array(101);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const [sc, w] = glowScore(accents, px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0);
    scores[j] = sc;
    which[j] = w;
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
  let glowing = 0;
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const r = px[i] ?? 0;
    const g = px[i + 1] ?? 0;
    const b = px[i + 2] ?? 0;
    const sc = scores[j]!;
    const glow = sc <= 0 ? 0 : THREE.MathUtils.smoothstep(sc, thr, thr + 0.1);
    if (glow > 0.5) glowing++;
    const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const t = Math.pow(L, 0.95);
    const ramp = (c: number) =>
      t < 0.5 ? lo[c]! + (mid[c]! - lo[c]!) * (t / 0.5) : mid[c]! + (hi[c]! - mid[c]!) * ((t - 0.5) / 0.5);
    const k = regrade * (1 - glow);
    px[i] = r + (ramp(0) - r) * k;
    px[i + 1] = g + (ramp(1) - g) * k;
    px[i + 2] = b + (ramp(2) - b) * k;
    const e = glow * Math.min(1, 0.4 + L);
    const a = ACCENT_RGB[accents[Math.max(0, which[j]!)] ?? 'cyan'];
    const mx = Math.max(r, g, b, 1);
    // Mostly the bible signal colour (one clear identity), a little of the painted hue.
    ep[i] = (0.82 * a[0] + (0.18 * 255 * r) / mx) * e;
    ep[i + 1] = (0.82 * a[1] + (0.18 * 255 * g) / mx) * e;
    ep[i + 2] = (0.82 * a[2] + (0.18 * 255 * b) / mx) * e;
    ep[i + 3] = 255;
  }
  ctx.putImageData(data, 0, 0);
  ectx.putImageData(em, 0, 0);
  const wrap = (c: HTMLCanvasElement) => {
    const tex = new THREE.CanvasTexture(c);
    tex.flipY = src.flipY;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = src.wrapS;
    tex.wrapT = src.wrapT;
    tex.channel = src.channel;
    tex.anisotropy = 4;
    return tex;
  };
  const out = { map: wrap(cMap), emissive: wrap(cEm), glowShare: glowing / n };
  cache.set(key, out);
  return out;
}

/** Shared clock for the plasma shimmer of every AEGIS material (call once per frame). */
const aegisTime = { value: 0 };
export function tickAegisFinish(seconds: number): void {
  aegisTime.value = seconds;
}

function addPlasmaShimmer(mat: THREE.MeshPhysicalMaterial, cellsPerUnit: number, shimmer: number): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCells = { value: cellsPerUnit };
    shader.uniforms.uTime = aegisTime;
    shader.uniforms.uShimmer = { value: shimmer };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\n#ifdef PART_POSITION\nattribute vec3 partPosition;\n#endif')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef PART_POSITION\nvObjPos = partPosition;\n#else\nvObjPos = position;\n#endif');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vObjPos;
uniform float uCells;
uniform float uTime;
uniform float uShimmer;
float ahash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float anoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(ahash(i), ahash(i + vec3(1, 0, 0)), f.x), mix(ahash(i + vec3(0, 1, 0)), ahash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(ahash(i + vec3(0, 0, 1)), ahash(i + vec3(1, 0, 1)), f.x), mix(ahash(i + vec3(0, 1, 1)), ahash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
/** Energy flow: slow drifting glow + quick bright flickers, around 1.0. */
float aegisPlasma() {
  vec3 p = vObjPos * uCells;
  float slow = anoise(p + vec3(0.0, uTime * 1.2, uTime * 0.7));
  float fast = anoise(p * 3.3 + vec3(uTime * 3.6, -uTime * 2.4, 0.0));
  return 0.7 + 0.45 * slow + 0.6 * smoothstep(0.7, 0.97, fast);
}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance *= mix(1.0, aegisPlasma(), uShimmer);`,
      );
  };
  mat.customProgramCacheKey = () => 'aegis-plasma';
}

/** What the plasma shimmer of an AEGIS material was made with (kept in its `userData.aegis`). */
interface AegisShimmer {
  cells: number;
  strength: number;
}

/** True for a material made by `applyAegisFinish`. */
export function isAegisMaterial(m: THREE.Material): m is THREE.MeshPhysicalMaterial {
  return (m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true && !!m.userData.aegis;
}

/** The texture slots of an AEGIS material that differ from one part to the next. */
export const AEGIS_MAPS = ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap'] as const;
export type AegisMaps = Record<(typeof AEGIS_MAPS)[number], THREE.Texture | null>;

/**
 * The material of several AEGIS parts drawn as one mesh (see `mergedParts.ts`): `src`'s own
 * settings on the parts' textures gathered in `maps`. Its shimmer reads each vertex's place in
 * its own part (the `partPosition` attribute of the merged geometry), so the lit areas live
 * exactly as they did part by part.
 */
export function mergedAegisMaterial(src: THREE.MeshPhysicalMaterial, maps: AegisMaps): THREE.MeshPhysicalMaterial {
  const shimmer = src.userData.aegis as AegisShimmer | undefined;
  if (!shimmer) throw new Error(`[aegisFinish] not an AEGIS material: ${src.name}`);
  const mat = src.clone();
  Object.assign(mat, maps);
  mat.name = `${src.name}_merged`;
  mat.defines = { ...mat.defines, PART_POSITION: '' };
  addPlasmaShimmer(mat, shimmer.cells, shimmer.strength);
  return mat;
}

export interface AegisFinishReport {
  materials: THREE.MeshPhysicalMaterial[];
  /** Mean share of glowing texels over the graded textures (0-1). */
  glowShare: number;
}

/** Replaces every standard material under `root` with the AEGIS physical material. */
export function applyAegisFinish(root: THREE.Object3D, opts: AegisFinishOptions = {}): AegisFinishReport {
  const accents = opts.accents ?? ['cyan'];
  const regrade = opts.regrade ?? 0.55;
  const box = new THREE.Box3().setFromObject(root);
  const sizeUnits = Math.max(1e-3, box.max.y - box.min.y, box.max.x - box.min.x, box.max.z - box.min.z);
  // ~25 shimmer cells across the model, whatever its raw size.
  const cellsPerUnit = 25 / sizeUnits;
  const made = new Map<THREE.Material, THREE.MeshPhysicalMaterial>();
  const out: THREE.MeshPhysicalMaterial[] = [];
  let share = 0;
  let graded = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const swap = (m: THREE.Material): THREE.Material => {
      const src = m as THREE.MeshStandardMaterial;
      if (!src.isMeshStandardMaterial || (src as THREE.MeshPhysicalMaterial).name.endsWith('_aegis')) return m;
      const done = made.get(src);
      if (done) return done;
      const g = src.map ? gradeTexture(src.map, accents, regrade) : null;
      if (g) {
        share += g.glowShare;
        graded++;
      }
      const mat = new THREE.MeshPhysicalMaterial({
        map: g?.map ?? src.map,
        normalMap: src.normalMap,
        normalScale: src.normalScale.clone(),
        roughnessMap: src.roughnessMap,
        metalnessMap: src.metalnessMap,
        roughness: src.roughness,
        metalness: src.metalness,
        emissiveMap: g?.emissive ?? null,
        emissive: new THREE.Color(g ? 0xffffff : 0x000000),
        emissiveIntensity: opts.emissiveIntensity ?? 3.4,
        clearcoat: 0.25,
        clearcoatRoughness: 0.38,
        envMapIntensity: 1.0,
        side: src.side,
        transparent: src.transparent,
        opacity: src.opacity,
      });
      mat.name = `${src.name || 'tripo'}_aegis`;
      const shimmer: AegisShimmer = { cells: cellsPerUnit, strength: opts.shimmer ?? 0.45 };
      mat.userData.aegis = shimmer;
      addPlasmaShimmer(mat, shimmer.cells, shimmer.strength);
      made.set(src, mat);
      out.push(mat);
      return mat;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });
  return { materials: out, glowShare: graded ? share / graded : 0 };
}
