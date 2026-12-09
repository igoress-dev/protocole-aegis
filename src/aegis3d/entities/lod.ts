import * as THREE from 'three';
import { MeshoptSimplifier } from 'meshoptimizer/meshopt_simplifier.module.js';
import { addReadabilityRim } from './obsidianFinish';

/**
 * Level of detail for hordes. At load time every mesh of a template gets simplified versions
 * that SHARE its vertex attributes and only carry a smaller index buffer (meshoptimizer), so
 * they work for skinned meshes too (same skin weights, same bones) and cost almost no memory.
 * UV seams are kept (LockBorder) so textures do not tear.
 *
 * At runtime `LodSwitcher` picks a level per instance from the camera distance (in multiples
 * of the unit size, with hysteresis), swaps the geometry only when the level changes, swaps
 * the OBSIDIAN physical material (clear-coat + carbon weave shader) for a plain standard one
 * sharing the same textures from level 1, and turns shadow casting off at level 2.
 * The far twin keeps the clear-coat sheen, the normal map and the readability rim (only the
 * carbon weave + plasma shimmer go): units must not get darker at the gameplay distance.
 */

const cheap = new WeakMap<THREE.Material, THREE.Material>();
/** Lighter twin of an OBSIDIAN material (same maps, no weave shader), created once. */
function cheapOf(m: THREE.Material): THREE.Material {
  const src = m as THREE.MeshPhysicalMaterial;
  if (!src.isMeshStandardMaterial) return m;
  let c = cheap.get(src);
  if (!c) {
    const p = new THREE.MeshPhysicalMaterial({
      map: src.map,
      normalMap: src.normalMap,
      normalScale: src.normalScale.clone(),
      emissiveMap: src.emissiveMap,
      emissive: src.emissive.clone(),
      emissiveIntensity: src.emissiveIntensity,
      roughness: src.roughness,
      metalness: src.metalness,
      roughnessMap: src.roughnessMap,
      metalnessMap: src.metalnessMap,
      clearcoat: src.isMeshPhysicalMaterial ? src.clearcoat : 0,
      clearcoatRoughness: src.isMeshPhysicalMaterial ? src.clearcoatRoughness : 0,
      envMapIntensity: src.envMapIntensity,
      side: src.side,
      transparent: src.transparent,
      opacity: src.opacity,
    });
    p.name = `${src.name}_lod`;
    addReadabilityRim(p);
    c = p;
    cheap.set(src, c);
  }
  return c;
}

/** Index-count ratios of the simplified levels (level 0 = original). */
export const LOD_RATIOS = [0.35, 0.12] as const;
/** Level switch distances in multiples of the unit size (level 1, level 2). */
export const LOD_DISTANCES = [7, 16] as const;

const lods = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry[]>();

/** Level for a distance / size ratio, with 10 % hysteresis around the current level. */
export function lodLevel(distOverSize: number, current: number): number {
  const up = (i: number) => LOD_DISTANCES[i]! * (current > i ? 0.9 : 1);
  if (distOverSize < up(0)) return 0;
  if (distOverSize < up(1)) return 1;
  return 2;
}

function positions(geo: THREE.BufferGeometry): Float32Array {
  const pos = geo.getAttribute('position');
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    out[i * 3] = pos.getX(i);
    out[i * 3 + 1] = pos.getY(i);
    out[i * 3 + 2] = pos.getZ(i);
  }
  return out;
}

/** Builds (once per geometry) the simplified levels of every mesh under `template`. */
export async function buildLods(template: THREE.Object3D): Promise<void> {
  await MeshoptSimplifier.ready;
  const meshes: THREE.Mesh[] = [];
  template.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry.getIndex() && !lods.has(m.geometry)) meshes.push(m);
  });
  for (const m of meshes) {
    const geo = m.geometry;
    const index = geo.getIndex()!;
    if (index.count < 600) continue; // tiny parts: not worth it
    const src = new Uint32Array(index.count);
    for (let i = 0; i < index.count; i++) src[i] = index.getX(i);
    const pos = positions(geo);
    const levels: THREE.BufferGeometry[] = [geo];
    for (const ratio of LOD_RATIOS) {
      const target = Math.max(3, Math.floor((index.count * ratio) / 3) * 3);
      const [idx] = MeshoptSimplifier.simplify(src, pos, 3, target, 0.05, ['LockBorder']);
      const g = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, a);
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.boundingBox = geo.boundingBox;
      g.boundingSphere = geo.boundingSphere;
      for (const grp of geo.groups) g.addGroup(0, idx.length, grp.materialIndex);
      levels.push(g);
    }
    lods.set(geo, levels);
  }
}

const hordeLods = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/**
 * Position-only welded copy of a mesh: one vertex per distinct position (to 1e-4 model units),
 * the index remapped onto it, and for each welded vertex the first original vertex it stands
 * for. The simplifier treats co-located duplicates as seams it must keep, so it can only
 * collapse a mesh whose duplicates are really gone.
 */
export function weldCompact(
  index: Uint32Array,
  pos: Float32Array
): { index: Uint32Array; positions: Float32Array; original: Uint32Array } {
  const byKey = new Map<string, number>();
  const toWelded = new Uint32Array(pos.length / 3);
  const compact: number[] = [];
  const original: number[] = [];
  for (let v = 0; v < toWelded.length; v++) {
    const x = pos[v * 3]!;
    const y = pos[v * 3 + 1]!;
    const z = pos[v * 3 + 2]!;
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let w = byKey.get(key);
    if (w === undefined) {
      w = original.length;
      byKey.set(key, w);
      compact.push(x, y, z);
      original.push(v);
    }
    toWelded[v] = w;
  }
  const out = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) out[i] = toWelded[index[i]!]!;
  return { index: out, positions: new Float32Array(compact), original: new Uint32Array(original) };
}

/**
 * Decision 16 (CEO): the instanced horde layer, always seen from afar, draws the simplified
 * level (~12 % of the triangles) of the unit's mesh, sharing its vertex attributes; the
 * detailed (pooled) models stay full HD. Built once per geometry. A geometry without an index
 * or with several material groups is returned as is.
 */
export async function hordeLodGeometry(
  geo: THREE.BufferGeometry,
  ratio: number = LOD_RATIOS[1]
): Promise<THREE.BufferGeometry> {
  const cached = hordeLods.get(geo);
  if (cached) return cached;
  const index = geo.getIndex();
  const count = index ? index.count : geo.getAttribute('position').count;
  if (geo.groups.length > 1 || count < 600) return geo;
  await MeshoptSimplifier.ready;
  // A mesh without an index (triangle soup) gets the trivial one: welding below gives it edges
  const src = new Uint32Array(count);
  for (let i = 0; i < count; i++) src[i] = index ? index.getX(i) : i;
  const pos = positions(geo);
  const target = Math.max(3, Math.floor((count * ratio) / 3) * 3);
  // Some meshes (many UV seams) stall under the cautious settings of the near levels: the
  // horde is only seen from afar, so the error bound and then the border lock are relaxed,
  // and finally vertices at the same position are welded (segmented GLBs split normals /
  // UVs, leaving no shared edge to collapse; the kept vertices' UVs are used across former
  // seams, invisible at horde distance). The smallest result wins.
  let best: Uint32Array = src;
  const consider = (idx: Uint32Array) => {
    if (idx.length >= 3 && idx.length < best.length) best = idx;
  };
  const attempts: Array<[number, Array<'LockBorder'>]> = [
    [0.05, ['LockBorder']],
    [0.2, ['LockBorder']],
    [0.2, []],
    [0.5, []],
  ];
  for (const [error, flags] of attempts) {
    consider(MeshoptSimplifier.simplify(src, pos, 3, target, error, flags)[0]);
    if (best.length <= target * 1.5) break;
  }
  if (best.length > target * 1.5) {
    const w = weldCompact(src, pos);
    for (const error of [0.2, 0.5]) {
      const [welded] = MeshoptSimplifier.simplify(w.index, w.positions, 3, target, error, []);
      // Back onto the original vertices (their normals and UVs)
      const mapped = new Uint32Array(welded.length);
      for (let i = 0; i < welded.length; i++) mapped[i] = w.original[welded[i]!]!;
      consider(mapped);
      if (best.length <= target * 1.5) break;
    }
  }
  if (best === src && !index) return geo;
  const idx = best;
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, a);
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  if (geo.groups.length === 1) g.addGroup(0, idx.length, geo.groups[0]!.materialIndex);
  g.boundingBox = geo.boundingBox;
  g.boundingSphere = geo.boundingSphere;
  hordeLods.set(geo, g);
  return g;
}

interface Entry {
  mesh: THREE.Mesh;
  levels: THREE.BufferGeometry[];
  shadow: boolean;
  full: THREE.Material;
  lite: THREE.Material;
}

export class LodSwitcher {
  private readonly entries: Entry[] = [];
  private level = 0;
  private forced: number | null = null;
  private readonly p = new THREE.Vector3();

  /** `size` = the unit's characteristic size (m), e.g. its length. */
  constructor(
    private readonly root: THREE.Object3D,
    private readonly size: number,
  ) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const levels = lods.get(m.geometry);
      if (levels && !Array.isArray(m.material)) this.entries.push({ mesh: m, levels, shadow: m.castShadow, full: m.material, lite: cheapOf(m.material) });
    });
  }

  get currentLevel(): number {
    return this.level;
  }

  /** Pins a level (comparisons / debugging); null = automatic. */
  setForced(level: number | null): void {
    this.forced = level;
  }

  /** Call once per frame with the active camera position. */
  update(camera: THREE.Vector3): void {
    if (this.entries.length === 0) return;
    this.root.getWorldPosition(this.p);
    const next = this.forced ?? lodLevel(this.p.distanceTo(camera) / this.size, this.level);
    if (next !== this.level) {
      this.level = next;
      for (const e of this.entries) {
        e.mesh.geometry = e.levels[Math.min(next, e.levels.length - 1)]!;
        e.mesh.castShadow = e.shadow && next < 2;
        e.mesh.material = next >= 1 ? e.lite : e.full;
      }
    }
    // Keep pulses / overcharge flashes driven by the model on its full materials.
    if (this.level >= 1)
      for (const e of this.entries) (e.lite as THREE.MeshStandardMaterial).emissiveIntensity = (e.full as THREE.MeshStandardMaterial).emissiveIntensity;
  }
}
