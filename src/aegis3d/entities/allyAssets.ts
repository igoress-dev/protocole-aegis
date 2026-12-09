import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { GltfCache } from './enemyAssets';

/**
 * Tripo AEGIS arsenal assets (tranche F). Same contract as `enemyAssets.ts`: one promise per
 * file, the returned scene is a TEMPLATE (clone before use, never mutate it in place).
 * Loaded only through a dynamic import (the main bundle never pulls the GLTF loader in).
 */

/** GLB file of each arsenal unit wired into the game so far. */
export const ALLY_GLB = {
  kestrel: 'kestrel.glb',
  /** Player drones of F4e (one slot, chosen in the Armory). */
  specter: 'specter.glb',
  valkyrie: 'valkyrie.glb',
  relay_tower: 'relay_tower.glb',
  /** Floating platform of the Tour on water (lot P1c). */
  relay_pontoon: 'relay_pontoon.glb',
  /** + `gatling.parts.bin` / `plasma_mortar.parts.bin` (block labels, tranche F3). */
  gatling: 'gatling.glb',
  plasma_mortar: 'plasma_mortar.glb',
  /** Robot dogs (tranche F4a): segmented GLBs rebuilt into rigid-part rigs (`dogRig.ts`). */
  fenrir_rotor_seg_detailed: 'fenrir_rotor_seg_detailed.glb',
  lynx_gun_seg: 'lynx_gun_seg.glb',
  /** Naval arsenal (P1c-3e): TRIDENT buoy-turret, ORCA boat, TURSIOPS dolphin. */
  buoy_trident: 'buoy_trident.glb',
  boat_orca: 'boat_orca.glb',
  dauphin_tursiops: 'dauphin_tursiops.glb',
  /** EMP Pylon (F4c): one mesh, rings cut out at load time. */
  emp_pylon: 'emp_pylon.glb',
  /** Repair Beacon (F4d): one mesh, pod on spider legs. */
  repair_beacon: 'repair_beacon.glb',
  /** Convoy (lot M1): the Atlas hauler and the Relay Tower cut into rigid parts (`AtlasModel`, `relayTowerRig`). */
  atlas_hauler_seg: 'atlas_hauler_seg.glb',
  relay_tower_seg: 'relay_tower_seg.glb',
  /** Convoy bases (lot M): departure A (launch arch), arrival B (deployment pad); `ConvoyBases.ts`. */
  base_a_lancement: 'base_a_lancement.glb',
  base_b_deploiement: 'base_b_deploiement.glb',
  /** Convoy escort (lot M): the Bastion 6×6, cut into rigid parts (`BastionModel`). */
  bastion_escort_seg: 'bastion_escort_seg.glb',
} as const;

export type TripoAllyId = keyof typeof ALLY_GLB;

export const ALLY_MODELS_BASE_URL =
  'https://igoress-dev.github.io/protocole-aegis/public/models/allies/';

export function allyGlbUrl(id: TripoAllyId): string {
  return `${ALLY_MODELS_BASE_URL}${ALLY_GLB[id]}`;
}

const allyCache = new GltfCache();

/** Shared parsed GLTF of an arsenal unit (template: clone before use). */
export function loadAllyGltf(id: TripoAllyId): Promise<GLTF> {
  return allyCache.load(allyGlbUrl(id));
}
