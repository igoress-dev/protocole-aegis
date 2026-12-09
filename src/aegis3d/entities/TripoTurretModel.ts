import * as THREE from 'three';
import type { TurretType } from '../game/types';
import { createTurretRangeRing, TURRET_PAD_RADIUS, type TurretVisual } from '../gameplay/Models3D';
import { ALLY_MODELS_BASE_URL, loadAllyGltf, type TripoAllyId } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';
import { TURRET_GAME_HEIGHT } from './allyRenderMode';

/**
 * Tripo Gatling and Plasma Mortar (tranche F3), implementing `TurretVisual`
 * exactly like the procedural turrets: the engine yaws `head`, tilts it on EMP, spins
 * `barrelSpinGroup` about its local Z and fires from `muzzle`.
 *
 * The game keeps the ORIGINAL single-mesh GLB (one 2K texture). Tripo's segmentation (69 /
 * 85 parts, each with its own textures) only served to bake one block label per triangle
 * (`tools/bake-turret-parts.mjs` → `<id>.parts.bin`): 0 base, 1 head, 2 / 3 barrel clusters.
 * At load time the mesh is cut into those blocks as index-only sub-geometries that share
 * the vertices and the AEGIS material: 2 draws per Mortar, 4 per Gatling (+ the pad ring).
 *
 * Frames: raw Tripo front is +X; the engine's turret front is -Z (yaw 90°). Height = the
 * in-game size (CEO: sizes already in the game win over the bible).
 */

/** Land turrets cut from Tripo parts files (the TRIDENT has its own loader, P1c-3e). */
type LandTurretType = Exclude<TurretType, 'trident' | 'emp_pylon' | 'repair_beacon'>;

interface TurretAsset {
  glb: TripoAllyId;
  parts: string;
}
const TURRET_ASSETS: Record<LandTurretType, TurretAsset> = {
  gatling: { glb: 'gatling', parts: 'gatling.parts.bin' },
  mortar: { glb: 'plasma_mortar', parts: 'plasma_mortar.parts.bin' },
};

const BLOCK_BASE = 0;
const BLOCK_HEAD = 1;
const BLOCK_BARREL_A = 2;
const BLOCK_BARREL_B = 3;
/** Clearance (m) added around the swept footprint. */
const FOOTPRINT_MARGIN = 0.5;
/** Raw +X (Tripo front) → engine -Z. */
const FRONT_YAW = Math.PI / 2;

interface Block {
  geometry: THREE.BufferGeometry;
  min: THREE.Vector3;
  max: THREE.Vector3;
}

interface TurretTemplate {
  material: THREE.Material;
  /** Mesh transform inside the GLB scene (raw space = after it). */
  meshMatrix: THREE.Matrix4;
  base: Block;
  head: Block;
  barrels: Block[];
  /** raw → turret group: scale, yaw axis and ground. */
  s: number;
  axisX: number;
  axisZ: number;
  groundY: number;
  /** Head pivot height (m, group frame): the turntable. */
  headY: number;
  /** Muzzle in head-local metres. */
  muzzle: THREE.Vector3;
  /** Ground radius swept by the turret (legs and turning head), metres. */
  footprint: number;
}

async function loadParts(file: string): Promise<Uint8Array> {
  const res = await fetch(`${ALLY_MODELS_BASE_URL}${file}`);
  if (!res.ok) throw new Error(`Tripo turret parts ${file}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function buildTemplate(type: LandTurretType): Promise<TurretTemplate> {
  const asset = TURRET_ASSETS[type];
  const [gltf, labels] = await Promise.all([loadAllyGltf(asset.glb), loadParts(asset.parts)]);
  // The cached scene is a template: the clone gets its own material from the AEGIS finish.
  const scene = gltf.scene.clone(true);
  const meshes: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  if (meshes.length !== 1) throw new Error(`Tripo ${type}: expected 1 mesh, got ${meshes.length}`);
  const mesh = meshes[0]!;
  applyAegisFinish(scene);
  const material = mesh.material as THREE.Material;
  scene.updateMatrixWorld(true);
  const meshMatrix = mesh.matrixWorld.clone();

  const src = mesh.geometry;
  const index = src.getIndex();
  const position = src.getAttribute('position');
  const triCount = index ? index.count / 3 : position.count / 3;
  if (labels.length !== triCount) {
    throw new Error(`Tripo ${type}: ${labels.length} part labels for ${triCount} triangles`);
  }

  // Split the index by block; measure each block in raw space.
  const lists: number[][] = [[], [], [], []];
  const mins = lists.map(() => new THREE.Vector3(Infinity, Infinity, Infinity));
  const maxs = lists.map(() => new THREE.Vector3(-Infinity, -Infinity, -Infinity));
  const v = new THREE.Vector3();
  const vertexBlock = new Int8Array(position.count).fill(-1);
  for (let t = 0; t < triCount; t++) {
    const b = labels[t]!;
    if (b > BLOCK_BARREL_B) throw new Error(`Tripo ${type}: bad label ${b}`);
    for (let c = 0; c < 3; c++) {
      const vi = index ? index.getX(t * 3 + c) : t * 3 + c;
      lists[b]!.push(vi);
      if (vertexBlock[vi] === b) continue;
      vertexBlock[vi] = b;
      v.fromBufferAttribute(position, vi).applyMatrix4(meshMatrix);
      mins[b]!.min(v);
      maxs[b]!.max(v);
    }
  }
  const block = (b: number): Block | null => {
    if (lists[b]!.length === 0) return null;
    const geometry = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(src.attributes)) geometry.setAttribute(name, attr);
    geometry.setIndex(lists[b]!);
    geometry.boundingSphere = src.boundingSphere?.clone() ?? null;
    return { geometry, min: mins[b]!, max: maxs[b]! };
  };
  const base = block(BLOCK_BASE);
  const head = block(BLOCK_HEAD);
  if (!base || !head) throw new Error(`Tripo ${type}: base or head block missing`);
  const barrels = [block(BLOCK_BARREL_A), block(BLOCK_BARREL_B)].filter((b): b is Block => b !== null);

  const groundY = Math.min(base.min.y, head.min.y);
  const topY = Math.max(base.max.y, head.max.y, ...barrels.map((b) => b.max.y));
  const s = TURRET_GAME_HEIGHT[type] / (topY - groundY);
  // Yaw axis: centre of the base (legs, turntable ring) seen from above.
  const axisX = (base.min.x + base.max.x) / 2;
  const axisZ = (base.min.z + base.max.z) / 2;
  const headY = (head.min.y - groundY) * s;

  // Swept footprint: farthest vertex from the yaw axis, legs and turning head alike.
  let reach = 0;
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i).applyMatrix4(meshMatrix);
    reach = Math.max(reach, Math.hypot(v.x - axisX, v.z - axisZ));
  }

  const tpl: TurretTemplate = {
    material,
    meshMatrix,
    base,
    head,
    barrels,
    s,
    axisX,
    axisZ,
    groundY,
    headY,
    muzzle: new THREE.Vector3(),
    footprint: reach * s + FOOTPRINT_MARGIN,
  };
  // Muzzle: tip of the barrels (between the two miniguns), else the front of the head.
  const front = barrels.length > 0 ? barrels : [head];
  const tipX = Math.max(...front.map((b) => b.max.x));
  const midY = front.reduce((a, b) => a + (b.min.y + b.max.y) / 2, 0) / front.length;
  const midZ = front.reduce((a, b) => a + (b.min.z + b.max.z) / 2, 0) / front.length;
  tpl.muzzle.copy(toGroup(tpl, tipX, midY, midZ)).y -= headY;
  if (barrels.length === 0) {
    // Mortar: centre of the head's front-most vertices (the tube mouth).
    const tip = new THREE.Vector3();
    let n = 0;
    const cut = tipX - (head.max.x - head.min.x) * 0.03;
    for (const vi of lists[BLOCK_HEAD]!) {
      v.fromBufferAttribute(position, vi).applyMatrix4(meshMatrix);
      if (v.x >= cut) {
        tip.add(v);
        n++;
      }
    }
    if (n > 0) {
      tip.divideScalar(n);
      tpl.muzzle.copy(toGroup(tpl, tipX, tip.y, tip.z)).y -= headY;
    }
  }
  return tpl;
}

/** Raw point (after the mesh transform) → turret group frame, metres. */
function toGroup(t: Pick<TurretTemplate, 's' | 'axisX' | 'axisZ' | 'groundY'>, x: number, y: number, z: number) {
  // Yaw 90° about Y maps raw (x, y, z) to (z, y, -x).
  return new THREE.Vector3((z - t.axisZ) * t.s, (y - t.groundY) * t.s, -(x - t.axisX) * t.s);
}

/**
 * Raw-space holder of a block's mesh, placed in a parent whose origin sits at `origin`
 * (group frame): scale, front yaw, axis and ground offsets, then the GLB mesh transform.
 */
function blockMesh(t: TurretTemplate, block: Block, origin: THREE.Vector3): THREE.Object3D {
  const frame = new THREE.Group();
  frame.scale.setScalar(t.s);
  frame.rotation.y = FRONT_YAW;
  frame.position.copy(toGroup(t, 0, 0, 0)).sub(origin);
  const raw = new THREE.Group();
  raw.matrixAutoUpdate = false;
  raw.matrix.copy(t.meshMatrix);
  const mesh = new THREE.Mesh(block.geometry, t.material);
  mesh.castShadow = false; // like the procedural turrets
  mesh.receiveShadow = false;
  mesh.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
  raw.add(mesh);
  frame.add(raw);
  return frame;
}

export interface TripoTurretFactory {
  /** A deployed turret: a new set of objects over the shared geometry and material. */
  create(type: LandTurretType, range: number): TurretVisual;
  /** Ground radius swept by each turret (m): placement keeps them from overlapping. */
  footprint: Record<LandTurretType, number>;
}

/** Loads and cuts both turrets. Rejects if either fails (the engine stays procedural). */
export async function loadTripoTurretFactory(): Promise<TripoTurretFactory> {
  const [gatling, mortar] = await Promise.all([buildTemplate('gatling'), buildTemplate('mortar')]);
  const templates: Record<LandTurretType, TurretTemplate> = { gatling, mortar };
  return {
    footprint: { gatling: gatling.footprint, mortar: mortar.footprint },
    create(type, range) {
      const t = templates[type];
      const group = new THREE.Group();
      group.name = `TripoTurret_${type}`;
      const rangeRing = createTurretRangeRing(type, range, false, Math.max(TURRET_PAD_RADIUS, t.footprint));
      group.add(rangeRing);
      group.add(blockMesh(t, t.base, new THREE.Vector3()));

      const head = new THREE.Group();
      head.position.y = t.headY;
      group.add(head);
      const headOrigin = new THREE.Vector3(0, t.headY, 0);
      head.add(blockMesh(t, t.head, headOrigin));

      // Each minigun spins about its own axis (raw X → group -Z); the second mirrors the first.
      let barrelSpinGroup: THREE.Group | undefined;
      for (const b of t.barrels) {
        const axis = toGroup(t, (b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
        const spin = new THREE.Group();
        spin.position.copy(axis).sub(headOrigin);
        head.add(spin);
        spin.add(blockMesh(t, b, axis));
        if (!barrelSpinGroup) {
          barrelSpinGroup = spin;
        } else {
          const lead = barrelSpinGroup;
          const follower = spin;
          // The engine spins only `barrelSpinGroup`: copy its angle just before drawing.
          const mesh = follower.children[0]!.children[0]!.children[0] as THREE.Mesh;
          const tick = mesh.onBeforeRender;
          mesh.onBeforeRender = (...args) => {
            follower.rotation.z = lead.rotation.z;
            tick.apply(mesh, args);
          };
        }
      }

      const muzzle = new THREE.Object3D();
      muzzle.position.copy(t.muzzle);
      head.add(muzzle);
      return { group, head, barrelSpinGroup, muzzle, rangeRing };
    },
  };
}
