import * as THREE from 'three';
import { loadAllyGltf, type TripoAllyId } from './allyAssets';
import { applyAegisFinish } from './aegisFinish';
import { DOG_GAME_HEIGHT } from './allyRenderMode';
import { DogModel, type DogKind } from './DogModel';
import { buildDogRig, FENRIR_RIG, LYNX_RIG, type DogRigSpec } from './dogRig';
import { MERGE, mergeRigidParts, type MergedParts, type MergedPartsCache } from './mergedParts';

/**
 * AEGIS robot dogs (Fenrir, Lynx) from their segmented Tripo GLBs (tranche F4a), ported
 * from the arsenal lab (`protocole-aegis`: `dogRig.ts`, `DogModel.ts`, `dogLogic.ts`, copied
 * unchanged). Each instance clones the cached scene, rebuilds the rigid-part rig on the
 * clone, then scales it like the lab: bible height × 3.5 (11.9 m: taller than the Skitter
 * and the Sapper, never taller than their mothers — CEO, 2026-11-30).
 *
 * F4a brought the models in (load, rig, finish, animation); F4b plugs them into the game
 * (`dogArsenal.ts` for the rules, the engine drives the holder and the `DogModel` states).
 */

interface DogAsset {
  glb: TripoAllyId;
  rig: DogRigSpec;
  /** Lab yaw (degrees) that turns the raw mesh so its nose faces +Z (`arsenal-lab.html`). */
  yawDeg: number;
}
const DOG_ASSETS: Record<DogKind, DogAsset> = {
  fenrir: { glb: 'fenrir_rotor_seg_detailed', rig: FENRIR_RIG, yawDeg: 270 },
  lynx: { glb: 'lynx_gun_seg', rig: LYNX_RIG, yawDeg: 180 },
};

export interface TripoDog {
  /** Placed and turned by the caller; nose toward its local +Z, feet at y = 0. */
  holder: THREE.Group;
  dog: DogModel;
  /**
   * PERF step 2: the rigid parts of each pivot group drawn as one mesh (Fenrir: 38 draw calls a
   * dog before); `show(false)` draws the original parts again, to compare.
   */
  merged: MergedParts;
}

/** Merged meshes of each dog kind, built by the first dog (`preloadTripoDogs`) and reused. */
const MERGE_CACHE: Record<DogKind, MergedPartsCache> = { fenrir: new Map(), lynx: new Map() };

export async function createTripoDog(kind: DogKind): Promise<TripoDog> {
  const asset = DOG_ASSETS[kind];
  const gltf = await loadAllyGltf(asset.glb);
  // The rig restructures the scene: always work on a clone of the cached template.
  const model = gltf.scene.clone(true);
  const rig = buildDogRig(model, asset.rig);

  // Same preparation as the lab: yaw to +Z, scale to the game height, feet on the ground.
  const holder = new THREE.Group();
  holder.name = `TripoDog_${kind}`;
  model.rotation.y = THREE.MathUtils.degToRad(asset.yawDeg);
  holder.add(model);
  const box = new THREE.Box3().setFromObject(holder);
  const height = box.max.y - box.min.y;
  if (!(height > 0)) throw new Error(`Tripo ${kind}: empty mesh`);
  const s = DOG_GAME_HEIGHT / height;
  const centre = box.getCenter(new THREE.Vector3());
  model.position.set(-centre.x, -box.min.y, -centre.z);
  holder.scale.setScalar(s);
  applyAegisFinish(model, { worldScale: s });
  holder.updateMatrixWorld(true);
  // Rig built and measured: the parts that share a pivot no longer move apart
  const merged = mergeRigidParts(model, MERGE.maxAtlas, MERGE_CACHE[kind]);

  return { holder, dog: new DogModel(model, rig, kind), merged };
}

/**
 * Loads (and caches) the GLB of each dog kind, so that `createTripoDog` resolves at once, and
 * builds one dog of each kind: its merged meshes are made here, during the briefing, not when
 * the player lets a dog loose. Returns the merged textures, to upload before the fight.
 */
export async function preloadTripoDogs(kinds: readonly DogKind[]): Promise<THREE.Texture[]> {
  await Promise.all(kinds.map((k) => loadAllyGltf(DOG_ASSETS[k].glb)));
  const textures = new Set<THREE.Texture>();
  for (const k of kinds) {
    if (MERGE_CACHE[k].size === 0) await createTripoDog(k);
    for (const { material } of MERGE_CACHE[k].values()) {
      for (const t of [material.map, material.emissiveMap, material.normalMap, material.roughnessMap, material.metalnessMap]) {
        if (t) textures.add(t);
      }
    }
  }
  return [...textures];
}
