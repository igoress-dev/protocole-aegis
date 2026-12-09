import { relayDomeColor } from './relayLights';
import * as THREE from 'three';
import { loadAllyGltf } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';
import { HexShield } from './hexShield';
import { RELAY_TOWER_GAME_HEIGHT } from './allyRenderMode';

/**
 * Tour Relais Énergétique QG from its Tripo GLB (tranche F2).
 *
 * A static structure that stands at the centre of the procedural HQ (sky beacon, ground
 * grid, rings and perimeter pylons are kept). It replaces the procedural central reactor
 * and, since F2b, the procedural dome too: the tower raises its own hex shield dome (same
 * radius, the look of the Vanguard / Bastion shield), recoloured with the HQ's integrity.
 *
 * Raw Tripo mesh (measured 2026-11-30): one mesh, X and Z span 1, height 0.83; the four
 * legs lie along ±X and ±Z and reach 0.50 from the axis, the lattice column ~0.09.
 * At the game height (bible 14.5 m × 3.5 = 50.75 m) the legs reach 30.6 m from the
 * centre (dome radius 38 m) and the column is ~5.7 m in radius.
 */

/** Legs turned onto the diagonals (lab yaw, `arsenal-lab.html`). */
const TOWER_YAW = Math.PI / 4;

/** Deploy time of the tower's shield (s). */
const DOME_DEPLOY_SECONDS = 2.4;
/** Hex cells across the dome: an integer count around (N / 2π) so the grid has no seam. */
const DOME_CELLS = 64 / (Math.PI * 2);


export interface TripoRelayTower {
  group: THREE.Group;
  /**
   * The tower's own shield dome (tranche F2b, CEO: same 3D look as the Vanguard / Bastion
   * hex shield, not its resistance). Unscaled, in the HQ frame: the engine adds
   * `dome.object` to the HQ group in place of the procedural dome.
   */
  dome: HexShield;
  setFlirMode: (isFlir: boolean) => void;
  /** The tower raises its dome (mission start). */
  deployDome: () => void;
  /**
   * In-game height (m), proportions kept (P1a: never taller than the building it stands in).
   * The dome keeps its radius: it covers the house.
   */
  setHeight: (height: number) => void;
  /**
   * Hologram of the Tour shown while the player drags it (P1b): same geometry (no new GPU
   * buffers), one additive see-through material, plus the dome's footprint on the ground.
   */
  ghost: TowerGhost;
  /** Per frame: HQ integrity colour (cyan → crimson), FLIR, ripples. */
  update: (dt: number, hpRatio: number, isFlir: boolean) => void;
}

export interface TowerGhost {
  /** Feet at the group's origin; hidden until shown. */
  group: THREE.Group;
  /** Cyan when the drop is valid, crimson when it is refused. */
  setValid: (valid: boolean) => void;
  setHeight: (height: number) => void;
}

const GHOST_VALID = 0x00f0ff;
const GHOST_REFUSED = 0xff2a4b;

function createTowerGhost(body: THREE.Object3D, s: number, domeRadius: number): TowerGhost {
  const material = new THREE.MeshBasicMaterial({
    color: GHOST_VALID,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shape = body.clone(true);
  shape.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.material = material;
      mesh.onBeforeRender = () => {};
      mesh.renderOrder = 11;
    }
  });
  const tower = new THREE.Group();
  tower.add(shape);
  tower.scale.setScalar(s);
  tower.rotation.y = TOWER_YAW;

  const ringMaterial = new THREE.MeshBasicMaterial({
    color: GHOST_VALID,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(domeRadius - 1.6, domeRadius, 96), ringMaterial);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.6;
  ring.renderOrder = 11;

  const group = new THREE.Group();
  group.name = 'TripoRelayTowerGhost';
  group.visible = false;
  group.add(tower, ring);
  return {
    group,
    setValid(valid) {
      const hex = valid ? GHOST_VALID : GHOST_REFUSED;
      material.color.setHex(hex);
      ringMaterial.color.setHex(hex);
    },
    setHeight(height) {
      if (height > 0) tower.scale.setScalar((s * height) / RELAY_TOWER_GAME_HEIGHT);
    },
  };
}

export async function createTripoRelayTower(domeRadius: number): Promise<TripoRelayTower> {
  const gltf = await loadAllyGltf('relay_tower');
  // The cached scene is a template: the clone gets its own materials from the AEGIS finish.
  const body = gltf.scene.clone(true);
  const box = new THREE.Box3().setFromObject(body);
  const rawHeight = box.max.y - box.min.y;
  if (!(rawHeight > 0)) throw new Error('Tripo Relay Tower: empty mesh');
  const s = RELAY_TOWER_GAME_HEIGHT / rawHeight;
  const centre = box.getCenter(new THREE.Vector3());

  // Centred on the HQ axis, feet on the ground (y = 0).
  body.position.set(-centre.x, -box.min.y, -centre.z);
  const group = new THREE.Group();
  group.name = 'TripoRelayTower';
  group.add(body);
  group.scale.setScalar(s);
  group.rotation.y = TOWER_YAW;

  const finish = applyAegisFinish(body, { worldScale: s });
  body.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Like the procedural reactor it replaces (no shadow pass cost).
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
  });

  const dome = new HexShield({
    radii: new THREE.Vector3(domeRadius, domeRadius, domeRadius),
    color: relayDomeColor(1, false),
    thetaMax: Math.PI / 2,
    phiLength: Math.PI * 2,
    cells: DOME_CELLS,
  });
  dome.object.name = 'TripoRelayTowerDome';
  dome.object.renderOrder = 10; // like the procedural dome it replaces
  // Shares the body's geometry; its own see-through material replaces the AEGIS finish
  const ghost = createTowerGhost(body, s, domeRadius);

  return {
    group,
    dome,
    ghost,
    setFlirMode(isFlir: boolean) {
      // Warm structure under FLIR, like the Kestrel and the Tripo enemies.
      for (const m of finish.materials) m.color.setHex(isFlir ? 0xfff0d4 : 0xffffff);
    },
    deployDome() {
      dome.deploy(DOME_DEPLOY_SECONDS);
    },
    setHeight(height: number) {
      if (!(height > 0)) return;
      group.scale.setScalar((s * height) / RELAY_TOWER_GAME_HEIGHT);
    },
    update(dt, hpRatio, isFlir) {
      dome.setColor(relayDomeColor(hpRatio, isFlir));
      dome.update(dt);
    },
  };
}
