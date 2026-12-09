import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/**
 * Tripo enemy assets (tranche E, ADR-003 / ADR-006).
 *
 * One shared GLTFLoader (Meshopt-compressed GLBs, produced by gltfpack) and one promise
 * per file: every pool / model asking for the same unit gets the same parsed GLTF, so a
 * file is fetched and decoded once per session. The returned scene is a TEMPLATE: callers
 * must clone it (SkeletonUtils.clone for rigged units) and never mutate it in place.
 *
 * Loaded only through a dynamic import (the main bundle never pulls the GLTF loader in).
 */

/** GLB file of each ordinary unit (tranche E2). Bosses join in tranche E4. */
export const ENEMY_GLB = {
  skitter: 'skitter_rigged.glb',
  vanguard: 'vanguard_seg.glb',
  wasp: 'wasp.glb',
  sapper: 'sapper_rigged.glb',
  manta: 'manta.glb',
  leviathan: 'leviathan_seg.glb',
  // P1c-3b: naval horde (ADDENDUM-NAUTIQUE #19), loaded only when the Tower stands on the water
  espadon: 'espadon.glb',
} as const;

export type TripoEnemyId = keyof typeof ENEMY_GLB;

export const TRIPO_ENEMY_IDS = Object.keys(ENEMY_GLB) as TripoEnemyId[];

/** Units loaded on demand only (P1c-3b: the Espadons, when the Tower stands on the water). */
export const ON_DEMAND_ENEMY_IDS: readonly TripoEnemyId[] = ['espadon'];

/** Units preloaded at start-up (every mission needs them). */
export const PRELOAD_ENEMY_IDS: readonly TripoEnemyId[] = TRIPO_ENEMY_IDS.filter((id) => !ON_DEMAND_ENEMY_IDS.includes(id));

export const ENEMY_MODELS_BASE_URL =
  'https://igoress-dev.github.io/protocole-aegis/public/models/enemies/';

export function enemyGlbUrl(id: TripoEnemyId): string {
  return `${ENEMY_MODELS_BASE_URL}${ENEMY_GLB[id]}`;
}

export type GltfFetcher = (url: string) => Promise<GLTF>;

let sharedLoader: GLTFLoader | null = null;
/** Created on first use (keeps this module importable in Node tests). */
const defaultFetcher: GltfFetcher = (url) => {
  sharedLoader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return sharedLoader.loadAsync(url);
};

/**
 * Promise cache keyed by URL. Concurrent calls share one request; a failed load is
 * evicted so the next call retries instead of replaying the error forever.
 */
export class GltfCache {
  private readonly entries = new Map<string, Promise<GLTF>>();

  constructor(private readonly fetcher: GltfFetcher = defaultFetcher) {}

  load(url: string): Promise<GLTF> {
    const hit = this.entries.get(url);
    if (hit) return hit;
    const p = this.fetcher(url);
    this.entries.set(url, p);
    p.catch(() => {
      if (this.entries.get(url) === p) this.entries.delete(url);
    });
    return p;
  }

  has(url: string): boolean {
    return this.entries.has(url);
  }

  get size(): number {
    return this.entries.size;
  }
}

const enemyCache = new GltfCache();

/** Shared parsed GLTF of a unit (template: clone before use). */
export function loadEnemyGltf(id: TripoEnemyId): Promise<GLTF> {
  return enemyCache.load(enemyGlbUrl(id));
}

/** Shared parsed GLTF of any file in /models/enemies/ (variants and bosses use this). */
export function loadGltfFile(file: string): Promise<GLTF> {
  return enemyCache.load(`${ENEMY_MODELS_BASE_URL}${file}`);
}

export interface GltfStats {
  meshes: number;
  skinnedMeshes: number;
  triangles: number;
  bones: number;
  materials: number;
}

/** Geometry counts of a loaded scene (load report, budgets in tests). */
export function gltfStats(root: THREE.Object3D): GltfStats {
  const materials = new Set<THREE.Material>();
  const bones = new Set<THREE.Bone>();
  let meshes = 0;
  let skinnedMeshes = 0;
  let triangles = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshes++;
    const index = mesh.geometry.getIndex();
    const position = mesh.geometry.getAttribute('position');
    triangles += Math.floor((index ? index.count : position ? position.count : 0) / 3);
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(m);
    const skinned = o as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh) {
      skinnedMeshes++;
      for (const b of skinned.skeleton.bones) bones.add(b);
    }
  });
  return { meshes, skinnedMeshes, triangles, bones: bones.size, materials: materials.size };
}

export interface EnemyPreloadEntry extends GltfStats {
  id: TripoEnemyId;
  ms: number;
}

export interface EnemyPreloadReport {
  loaded: EnemyPreloadEntry[];
  failed: { id: TripoEnemyId; error: string }[];
  totalMs: number;
}

/**
 * Fetches and decodes every unit in parallel. Never rejects: a missing or broken file
 * is reported in `failed` so the caller can stay on the procedural models.
 */
export async function preloadEnemyGlbs(
  ids: readonly TripoEnemyId[] = PRELOAD_ENEMY_IDS,
  load: (id: TripoEnemyId) => Promise<GLTF> = loadEnemyGltf,
): Promise<EnemyPreloadReport> {
  const t0 = performance.now();
  const results = await Promise.all(
    ids.map(async (id) => {
      const t = performance.now();
      try {
        const gltf = await load(id);
        return { ok: true as const, entry: { id, ms: Math.round(performance.now() - t), ...gltfStats(gltf.scene) } };
      } catch (err) {
        return { ok: false as const, fail: { id, error: err instanceof Error ? err.message : String(err) } };
      }
    }),
  );
  const report: EnemyPreloadReport = { loaded: [], failed: [], totalMs: Math.round(performance.now() - t0) };
  for (const r of results) {
    if (r.ok) report.loaded.push(r.entry);
    else report.failed.push(r.fail);
  }
  return report;
}
