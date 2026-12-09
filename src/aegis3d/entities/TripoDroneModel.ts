import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { KestrelDroneVisuals } from '../gameplay/Models3D';
import { type DroneId, droneGameSpan } from '../game/droneArsenal';
import { loadAllyGltf } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';

/**
 * The player's three drones from their Tripo GLBs (F1 Kestrel, F4e Specter and Valkyrie).
 *
 * Each one implements exactly `KestrelDroneVisuals`, the interface of the procedural drone: the
 * engine flies, aims and fires it without knowing which model it drives. A drone is one rigid
 * mesh, turned so that its nose faces -Z (like the procedural one), centred on the drone
 * position and scaled to its in-game span (bible span × the Kestrel ratio, `droneArsenal.ts`).
 *
 * Anchors are measured on the raw meshes (2026-11-30 and 2026-12-01) in "yawed raw" units:
 * the mesh turned by `yawDeg` so its nose faces +Z, then centred on its bounding box.
 */
interface DroneModelSpec {
  /** Turn (degrees) that puts the raw mesh's nose on +Z. Specter and Valkyrie come out of
   * Tripo askew: measured by mirror symmetry of the top view (the lab's 251° / 330° left the
   * wings 8° and 6° off). */
  yawDeg: number;
  /** Gun tip, and the half-gap between the two muzzles the engine alternates. */
  gun: readonly [number, number, number];
  gunSpread: number;
  /** Exhaust plumes (mirrored on ±x), stretched backward by the engine. */
  nozzle?: { x: number; y: number; z: number; r: number };
  /** Glowing intake discs facing forward (mirrored on ±x): the Valkyrie's turbines. */
  turbine?: { x: number; y: number; z: number; r: number };
  /** Weapon origin under the hull: Specter laser lens, Valkyrie orbital gyro pod. */
  emitter?: readonly [number, number, number];
  accents?: Array<'cyan' | 'amber' | 'emerald'>;
}

const SPECS: Readonly<Record<DroneId, DroneModelSpec>> = {
  kestrel: {
    yawDeg: 0,
    // 20 mm rotary autocannon under the belly; twin rear nozzles (F1, 2026-11-30)
    gun: [0, -0.119, 0.241],
    gunSpread: 0.0066,
    nozzle: { x: 0.066, y: 0.028, z: -0.377, r: 0.043 },
  },
  specter: {
    yawDeg: 242.5,
    // Flush laser lens at the lowest point of the belly; two small ion exhausts at the tail
    gun: [0, -0.058, 0],
    gunSpread: 0,
    emitter: [0, -0.058, 0],
    nozzle: { x: 0.07, y: -0.03, z: -0.214, r: 0.018 },
  },
  valkyrie: {
    yawDeg: 323.5,
    // Nose guns (howitzer and barrage), wing-root turbines, gyro pods under the belly
    gun: [0, -0.062, 0.52],
    gunSpread: 0.04,
    turbine: { x: 0.208, y: 0.04, z: 0.153, r: 0.05 },
    emitter: [0, -0.15, 0.11],
    accents: ['cyan', 'amber'],
  },
};

/** Anisotropic filtering of the drones' maps (GLTF default 1, AEGIS regrade 4). */
const DRONE_TEXTURE_ANISOTROPY = 16;
/** Normal-map strength of the drones' hulls: panel seams read better from the game camera. */
const DRONE_PANEL_RELIEF = 1.6;

/** Procedural plume shapes, sized for a 0.98 m nozzle (`createKestrelDroneGroup`). */
const PROC_NOZZLE_RADIUS = 0.98;

/** What a Tripo drone adds to the procedural interface. */
export interface TripoDroneVisuals extends KestrelDroneVisuals {
  id: DroneId;
  /** Weapon origin under the hull (Specter laser lens, Valkyrie gyro pod), if any. */
  emitter: THREE.Object3D | null;
  /** In-game span (m) as shown. */
  span: number;
}

/**
 * Builds a Tripo drone. `reticle` is the procedural drone's ground reticle (reused as is: its
 * owner's FLIR switch still recolours it).
 */
export async function createTripoDroneVisuals(
  id: DroneId,
  reticle: Pick<KestrelDroneVisuals, 'groundReticle' | 'setFlirMode'>
): Promise<TripoDroneVisuals> {
  const spec = SPECS[id];
  const gltf = await loadAllyGltf(id);
  // The cached scene is a template: the clone gets its own materials from the AEGIS finish
  const body = gltf.scene.clone(true);

  // Turn the nose to +Z, then measure the exact vertex box (a loose box grows when turned)
  const yawed = new THREE.Group();
  yawed.add(body);
  yawed.rotation.y = THREE.MathUtils.degToRad(spec.yawDeg);
  yawed.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(yawed, true);
  const rawSpan = box.max.x - box.min.x;
  if (!(rawSpan > 0)) throw new Error(`Tripo ${id}: empty mesh`);
  const s = droneGameSpan(id) / rawSpan;
  const centre = box.getCenter(new THREE.Vector3());
  yawed.position.copy(centre).multiplyScalar(-1);

  // Nose to -Z (yaw 180°), scaled to the game
  const hull = new THREE.Group();
  hull.name = `Tripo${id}Hull`;
  hull.add(yawed);
  hull.scale.setScalar(s);
  hull.rotation.y = Math.PI;

  const finish = applyAegisFinish(body, { worldScale: s, accents: spec.accents });
  // Sharper hull plating at the game camera (CEO, 2026-12-02: « la tôlerie n'est pas nette »):
  // full anisotropic filtering on every map (the hull is seen at a grazing angle from ~180 m;
  // the renderer clamps to what the GPU allows) and stronger panel relief from the normal map
  for (const m of finish.materials) {
    for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) {
      if (t) t.anisotropy = DRONE_TEXTURE_ANISOTROPY;
    }
    m.normalScale.multiplyScalar(DRONE_PANEL_RELIEF);
  }
  body.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false; // like the procedural drone
    mesh.receiveShadow = false;
    // Plasma shimmer clock of the AEGIS finish, once per frame the drone is drawn
    mesh.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
  });

  const group = new THREE.Group();
  group.name = `Aegis${id}Tripo`;
  group.add(hull);

  // Yawed raw anchor (nose +Z, centred) → drone frame (nose -Z): (x, y, z) → (-x, y, -z) × s
  const toDrone = (x: number, y: number, z: number) => new THREE.Vector3(-x * s, y * s, -z * s);
  const anchor = (name: string, p: THREE.Vector3) => {
    const o = new THREE.Object3D();
    o.name = name;
    o.position.copy(p);
    group.add(o);
    return o;
  };
  const [gx, gy, gz] = spec.gun;
  const muzzleLeft = anchor('MuzzleLeft', toDrone(gx + spec.gunSpread, gy, gz));
  const muzzleRight = anchor('MuzzleRight', toDrone(gx - spec.gunSpread, gy, gz));
  const emitter = spec.emitter ? anchor('Emitter', toDrone(...spec.emitter)) : null;

  const cyanGlowMat = new THREE.MeshBasicMaterial({ color: 0x00f0ff });
  const hotCoreMat = new THREE.MeshBasicMaterial({ color: 0xc8fbff });
  const glowMats = [cyanGlowMat, hotCoreMat];
  const thrusterMeshes: THREE.Mesh[] = [];

  if (spec.nozzle) {
    // Twin plumes, same shapes and materials as the procedural drone, pivoted at the nozzle
    // exits so the engine's `scale.z` stretches them backward (+Z)
    const n = spec.nozzle;
    const nozzle = toDrone(n.x, n.y, n.z);
    const k = (n.r * s) / PROC_NOZZLE_RADIUS;
    const outerParts: THREE.BufferGeometry[] = [];
    const innerParts: THREE.BufferGeometry[] = [];
    for (const tx of [-Math.abs(nozzle.x), Math.abs(nozzle.x)]) {
      const outer = new THREE.ConeGeometry(1.05 * k, 4.6 * k, 10);
      outer.rotateX(Math.PI / 2);
      outer.translate(tx, 0, 2.2 * k);
      outerParts.push(outer);
      const inner = new THREE.ConeGeometry(0.55 * k, 2.8 * k, 8);
      inner.rotateX(Math.PI / 2);
      inner.translate(tx, 0, 1.3 * k);
      innerParts.push(inner);
    }
    const outerPlumes = new THREE.Mesh(mergeGeometries(outerParts, false), cyanGlowMat);
    const innerPlumes = new THREE.Mesh(mergeGeometries(innerParts, false), hotCoreMat);
    for (const g of [...outerParts, ...innerParts]) g.dispose();
    for (const plume of [outerPlumes, innerPlumes]) {
      plume.position.set(0, nozzle.y, nozzle.z);
      group.add(plume);
      thrusterMeshes.push(plume);
    }
  }

  if (spec.turbine) {
    // Glowing fan faces in the turbine intakes (bible: intense electric cyan), just ahead of
    // the fans, facing forward; additive so they bloom at night
    const t = spec.turbine;
    const face = toDrone(t.x, t.y, t.z + 0.004);
    const parts: THREE.BufferGeometry[] = [];
    for (const tx of [-Math.abs(face.x), Math.abs(face.x)]) {
      const disc = new THREE.CircleGeometry(t.r * s * 0.92, 24);
      disc.rotateY(Math.PI); // faces -Z, the drone's front
      disc.translate(tx, face.y, face.z);
      parts.push(disc);
    }
    const discMat = new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    glowMats.push(discMat);
    const discs = new THREE.Mesh(mergeGeometries(parts, false), discMat);
    for (const g of parts) g.dispose();
    discs.name = 'TurbineGlow';
    group.add(discs);
    thrusterMeshes.push(discs);
  }

  // Shown span, measured on the drawn hull
  group.updateMatrixWorld(true);
  const shown = new THREE.Box3().setFromObject(hull, true);
  const span = shown.max.x - shown.min.x;

  return {
    id,
    group,
    muzzleLeft,
    muzzleRight,
    emitter,
    span,
    thrusterMeshes,
    groundReticle: reticle.groundReticle,
    setFlirMode(isFlir: boolean) {
      reticle.setFlirMode(isFlir); // ground reticle colour
      // Warm hull under FLIR, like the procedural drone and the Tripo enemies
      for (const m of finish.materials) m.color.setHex(isFlir ? 0xfff0d4 : 0xffffff);
      cyanGlowMat.color.setHex(isFlir ? 0xffffff : 0x00f0ff);
      hotCoreMat.color.setHex(isFlir ? 0xffffff : 0xc8fbff);
      for (const m of glowMats.slice(2)) m.color.setHex(isFlir ? 0xffffff : 0x00f0ff);
    },
  };
}

/** Frees the GPU resources of a procedural drone hull replaced by a Tripo one. */
export function disposeDroneHull(group: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) mats.add(m);
  });
  for (const m of mats) m.dispose();
}
