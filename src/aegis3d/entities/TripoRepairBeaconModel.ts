import * as THREE from 'three';
import { createBeaconAura, createBeaconFx, TURRET_PAD_RADIUS, type BeaconVisual } from '../gameplay/Models3D';
import { REPAIR_BEACON } from '../game/repairBeacon';
import { loadAllyGltf } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';

/**
 * F4d — Repair Beacon (bible #07) from its Tripo GLB (`repair_beacon.glb`, lot A2, 48 k
 * faces, one mesh; raw box 0.94 × 0.37 × 1: a pod on four spider legs with two power cables
 * lying on the ground, cut at the edge of the frame). In game: bible pod 3.2 m × 3.5 = 11.2 m
 * high (ground units share the × 3.5 rule), front yaw 0° (symmetric).
 *
 * One mesh, one draw. The cables lie on the ground: the placement footprint only counts what
 * stands above 8 % of the height (pod and legs), so the cables never push other turrets away.
 * The light column, rings, nanite vortex and streams are drawn in code (`createBeaconFx`).
 */

interface BeaconTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** Top of the pod (emitter aperture), metres. */
  podTop: number;
  footprint: number;
}

function onlyMesh(root: THREE.Object3D): THREE.Mesh {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  if (meshes.length !== 1) throw new Error(`Tripo repair beacon: expected 1 mesh, got ${meshes.length}`);
  return meshes[0]!;
}

async function buildTemplate(): Promise<BeaconTemplate> {
  const gltf = await loadAllyGltf('repair_beacon');
  const scene = gltf.scene.clone(true);
  const mesh = onlyMesh(scene);
  scene.updateMatrixWorld(true);
  const raw = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  raw.computeBoundingBox();
  const box = raw.boundingBox!;
  const height = box.max.y - box.min.y;
  if (!(height > 0)) throw new Error('Tripo repair beacon: empty mesh');
  const pos = raw.getAttribute('position');
  // Pod axis: centre of the upper half (the cables and legs splay out below)
  let n = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < pos.count; i++) {
    if ((pos.getY(i) - box.min.y) / height < 0.6) continue;
    cx += pos.getX(i);
    cz += pos.getZ(i);
    n++;
  }
  if (n === 0) throw new Error('Tripo repair beacon: no pod vertices');
  cx /= n;
  cz /= n;
  const s = REPAIR_BEACON.gameHeight / height;
  raw.translate(-cx, -box.min.y, -cz);
  raw.scale(s, s, s);
  raw.computeBoundingSphere();
  let reach = 0;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) < REPAIR_BEACON.gameHeight * 0.08) continue;
    reach = Math.max(reach, Math.hypot(pos.getX(i), pos.getZ(i)));
  }
  const finished = new THREE.Mesh(raw, mesh.material);
  const report = applyAegisFinish(finished, { worldScale: s });
  const material = report.materials[0] ?? (finished.material as THREE.Material);
  return { geometry: raw, material, podTop: REPAIR_BEACON.gameHeight * 0.95, footprint: reach + 0.5 };
}

export interface RepairBeaconFactory {
  footprint: number;
  create(range: number): BeaconVisual;
}

let templatePromise: Promise<BeaconTemplate> | null = null;

/** Loads the beacon model once per session (can be asked again after a failure). */
export async function loadRepairBeaconFactory(): Promise<RepairBeaconFactory> {
  if (!templatePromise) {
    templatePromise = buildTemplate();
    templatePromise.catch(() => {
      templatePromise = null;
    });
  }
  const tpl = await templatePromise;
  return {
    footprint: tpl.footprint,
    create(range) {
      const group = new THREE.Group();
      group.name = 'TripoRepairBeacon';
      const ring = createBeaconAura(range, false, Math.max(TURRET_PAD_RADIUS, tpl.footprint));
      group.add(ring);
      const body = new THREE.Mesh(tpl.geometry, tpl.material);
      body.castShadow = false;
      body.receiveShadow = false;
      body.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
      group.add(body);
      const head = new THREE.Group();
      group.add(head);
      const muzzle = new THREE.Object3D();
      muzzle.position.y = tpl.podTop;
      head.add(muzzle);
      const fx = createBeaconFx(tpl.podTop, REPAIR_BEACON.columnHeight);
      fx.attach(group);
      group.add(fx.group);
      return { group, head, muzzle, rangeRing: ring, tick: fx.tick };
    },
  };
}
