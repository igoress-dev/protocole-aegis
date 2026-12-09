import * as THREE from 'three';
import { loadAllyGltf } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';
import {
  PONTOON_GAME_WIDTH,
  PONTOON_RAW_DECK,
} from './allyRenderMode';

/**
 * Floating platform of the Tour on water (lot P1c, AEGIS-HAVEN, `ADDENDUM-NAUTIQUE.md` #14),
 * from its Tripo GLB. In the HQ frame its deck top is at y = 0, where the Tour's feet stand;
 * the engine raises the HQ group to the deck above the water.
 *
 * Raw Tripo mesh (measured 2026-12-01): one mesh, 97.7 k triangles, X 0.994 × Y 0.288 × Z 1;
 * deck top y 0.102; float bottoms -0.06 / -0.08; the central square socket is open (the Tour's
 * column stands over it, its legs on the deck).
 */

/** Hexagon corners on ±X / ±Z, like the image: the Tour's legs (diagonals) fall on its deck. */
const PONTOON_YAW = 0;

export interface TripoRelayPontoon {
  group: THREE.Group;
  setFlirMode: (isFlir: boolean) => void;
}

export async function createTripoRelayPontoon(): Promise<TripoRelayPontoon> {
  const gltf = await loadAllyGltf('relay_pontoon');
  // The cached scene is a template: the clone gets its own materials from the AEGIS finish.
  const body = gltf.scene.clone(true);
  const box = new THREE.Box3().setFromObject(body);
  const rawWidth = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
  if (!(rawWidth > 0)) throw new Error('Tripo Relay Pontoon: empty mesh');
  const s = PONTOON_GAME_WIDTH / rawWidth;
  const centre = box.getCenter(new THREE.Vector3());

  // Centred on the HQ axis, deck top at y = 0.
  body.position.set(-centre.x, -PONTOON_RAW_DECK, -centre.z);
  const group = new THREE.Group();
  group.name = 'TripoRelayPontoon';
  group.add(body);
  group.scale.setScalar(s);
  group.rotation.y = PONTOON_YAW;

  const finish = applyAegisFinish(body, { worldScale: s });
  body.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Like the Tour it carries: no shadow pass cost
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
  });

  return {
    group,
    setFlirMode(isFlir: boolean) {
      for (const m of finish.materials) m.color.setHex(isFlir ? 0xfff0d4 : 0xffffff);
    },
  };
}
