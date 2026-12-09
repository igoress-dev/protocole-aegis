import * as THREE from 'three';
import { createTurretRangeRing, TURRET_PAD_RADIUS, type TurretVisual } from '../gameplay/Models3D';
import { NAVAL_ARSENAL } from '../game/navalArsenal';
import { loadAllyGltf } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';

/**
 * P1c-3e — 3D models of the AEGIS naval arsenal (ADDENDUM-NAUTIQUE #15, #16, #20), from their
 * Tripo GLBs (HD v3.1, 50 k faces, generated 2026-12-01, `protocole-aegis/docs/MODELES-3D.md`).
 * Loaded only when the Tower stands on the water (dynamic import, like the pontoon).
 *
 * Raw meshes (measured 2026-12-01, one mesh each):
 * - TRIDENT buoy: X 1 × Y 0.712 × Z 0.698, rail-guns toward +X; hull Ø 0.697 round
 *   (x -0.155, z 0); turntable at ~56 % of the height. Cut at load time by triangle height into
 *   a hull (bobs on the swell) and a head (yaws), sharing vertices and the AEGIS material.
 * - ORCA trimaran: X 0.616 × Y 0.314 × Z 1, bow (pointed) toward +Z, keel y -0.13, outriggers
 *   y -0.157; autocannon on the fore deck. Waterline at the keel: the outriggers float half out.
 * - In game (2026-12-01): the buoy sat on the water showing its bottom: its lower fifth is now
 *   under the waterline.
 * - TURSIOPS dolphin: X 0.454 × Y 0.418 × Z 1, snout toward +Z (pectoral fins at +0.1..+0.17,
 *   horizontal fluke at -0.44). Drawn as one instanced mesh for the pack, the fluke beats up
 *   and down in the vertex shader (no skeleton, no per-dolphin cost).
 */

/** Share of the buoy's height where the turntable sits: above = the turning head. */
const TRIDENT_HEAD_CUT = 0.56;
/** Raw +X (rail-guns) → engine turret front -Z (yaw 90°, like the land turrets). */
const FRONT_YAW = Math.PI / 2;
/** ORCA waterline in raw units (keel and outriggers below it). */
const ORCA_RAW_WATERLINE = -0.13;
/** Shared swim clock of the dolphin material (seconds); the engine advances it. */
export const tursiopsSwim = { uSwimTime: { value: 0 } };

function onlyMesh(root: THREE.Object3D, what: string): THREE.Mesh {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  if (meshes.length !== 1) throw new Error(`Tripo ${what}: expected 1 mesh, got ${meshes.length}`);
  return meshes[0]!;
}

function noShadows(mesh: THREE.Mesh): void {
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
}

// ---------------------------------------------------------------- TRIDENT

interface TridentTemplate {
  material: THREE.Material;
  hull: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  /** Turntable height above the water (m). */
  headY: number;
  muzzle: THREE.Vector3;
  footprint: number;
}

async function buildTrident(): Promise<TridentTemplate> {
  const gltf = await loadAllyGltf('buoy_trident');
  const scene = gltf.scene.clone(true);
  const mesh = onlyMesh(scene, 'TRIDENT');
  scene.updateMatrixWorld(true);
  // Baked raw frame, then measured
  const raw = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  raw.computeBoundingBox();
  const box = raw.boundingBox!;
  const pos = raw.getAttribute('position');
  const minY = box.min.y;
  const height = box.max.y - minY;
  // Hull axis and diameter from the lower half (the rail-guns stick out only above)
  let n = 0;
  let cx = 0;
  let cz = 0;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const fy = (pos.getY(i) - minY) / height;
    if (fy > 0.45) continue;
    cx += pos.getX(i);
    cz += pos.getZ(i);
    zMin = Math.min(zMin, pos.getZ(i));
    zMax = Math.max(zMax, pos.getZ(i));
    n++;
  }
  if (n === 0) throw new Error('Tripo TRIDENT: no hull vertices');
  cx /= n;
  cz /= n;
  const s = NAVAL_ARSENAL.trident.hullDiameter / (zMax - zMin);
  // Waterline: the weighted bottom (under the fender belt) sits in the water
  const submerged = height * s * NAVAL_ARSENAL.trident.waterlineShare;
  raw.translate(-cx, -minY, -cz);
  raw.scale(s, s, s);
  raw.translate(0, -submerged, 0);
  raw.rotateY(FRONT_YAW);
  const headY = TRIDENT_HEAD_CUT * height * s - submerged;

  // Split by triangle centroid height: hull below the turntable, head above
  const index = raw.getIndex();
  const tri = index ? index.count / 3 : pos.count / 3;
  const hullIdx: number[] = [];
  const headIdx: number[] = [];
  let reach = 0;
  const tipFront = { z: Infinity, y: 0, n: 0 };
  for (let t = 0; t < tri; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
    (cy > headY ? headIdx : hullIdx).push(a, b, c);
  }
  for (let i = 0; i < pos.count; i++) {
    reach = Math.max(reach, Math.hypot(pos.getX(i), pos.getZ(i)));
    if (pos.getY(i) > headY) tipFront.z = Math.min(tipFront.z, pos.getZ(i));
  }
  // Muzzle: centre of the barrel mouths (front-most head vertices, within 3 % of the length)
  const cut = tipFront.z + height * s * 0.04;
  const muzzle = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > headY && pos.getZ(i) <= cut) {
      muzzle.x += pos.getX(i);
      muzzle.y += pos.getY(i);
      muzzle.z += pos.getZ(i);
      tipFront.n++;
    }
  }
  if (tipFront.n > 0) muzzle.divideScalar(tipFront.n);
  else muzzle.set(0, headY + 3, tipFront.z);
  muzzle.y -= headY; // head-local

  const finished = new THREE.Mesh(raw, mesh.material);
  const report = applyAegisFinish(finished, { worldScale: s });
  const material = report.materials[0] ?? (finished.material as THREE.Material);
  const part = (ids: number[], dy: number) => {
    const g = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(raw.attributes)) g.setAttribute(name, attr);
    g.setIndex(ids);
    if (dy !== 0) {
      // Head geometry in head-local frame: a shifted copy of the positions (the head has its own)
      const p = (raw.getAttribute('position') as THREE.BufferAttribute).clone();
      for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) - dy);
      g.setAttribute('position', p);
    }
    g.computeBoundingSphere();
    return g;
  };
  return {
    material,
    hull: part(hullIdx, 0),
    head: part(headIdx, headY),
    headY,
    muzzle,
    footprint: reach + 0.5,
  };
}

// ---------------------------------------------------------------- ORCA

export interface OrcaVisual {
  group: THREE.Group;
  /** Bow autocannon muzzle, flames start there too (boat frame). */
  muzzle: THREE.Object3D;
  /** Stern (spray, torpedo launch), boat frame. */
  stern: THREE.Object3D;
  dispose(): void;
}

interface OrcaTemplate {
  scene: THREE.Object3D;
  muzzle: THREE.Vector3;
  stern: THREE.Vector3;
}

async function buildOrca(): Promise<OrcaTemplate> {
  const gltf = await loadAllyGltf('boat_orca');
  const scene = gltf.scene.clone(true);
  const mesh = onlyMesh(scene, 'ORCA');
  scene.updateMatrixWorld(true);
  const raw = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  raw.computeBoundingBox();
  const box = raw.boundingBox!;
  const len = box.max.z - box.min.z;
  const s = NAVAL_ARSENAL.orca.length / len;
  const cz = (box.min.z + box.max.z) / 2;
  const cx = (box.min.x + box.max.x) / 2;
  raw.translate(-cx, -ORCA_RAW_WATERLINE, -cz);
  raw.scale(s, s, s);
  raw.computeBoundingSphere();
  const finished = new THREE.Mesh(raw, mesh.material);
  finished.name = 'TripoOrca';
  applyAegisFinish(finished, { worldScale: s });
  noShadows(finished);
  // Autocannon on the fore deck (image: a third of the length from the bow), barrel forward
  const halfLen = NAVAL_ARSENAL.orca.length / 2;
  return {
    scene: finished,
    muzzle: new THREE.Vector3(0, (0.11 - ORCA_RAW_WATERLINE) * s, halfLen * 0.62),
    stern: new THREE.Vector3(0, 0.6, -halfLen),
  };
}

// ---------------------------------------------------------------- TURSIOPS

function addFlukeBeat<M extends THREE.Material>(mat: M, length: number): M {
  const base = mat.onBeforeCompile.bind(mat);
  const baseKey = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.uniforms.uSwimTime = tursiopsSwim.uSwimTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uSwimTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
float tuPhase = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.23;
#else
float tuPhase = 0.0;
#endif
// A dolphin beats its fluke up and down: the rear body bends more and more toward the tail
float tuTail = smoothstep(${(length * 0.05).toFixed(3)}, ${(length * 0.5).toFixed(3)}, -transformed.z);
transformed.y += sin(uSwimTime * 7.0 + tuPhase - transformed.z * ${(3 / length).toFixed(3)}) * ${(length * 0.07).toFixed(3)} * tuTail * tuTail;`
      );
  };
  mat.customProgramCacheKey = () => `${baseKey()}|tursiops-beat`;
  return mat;
}

interface TursiopsTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

async function buildTursiops(): Promise<TursiopsTemplate> {
  const gltf = await loadAllyGltf('dauphin_tursiops');
  const scene = gltf.scene.clone(true);
  const mesh = onlyMesh(scene, 'TURSIOPS');
  scene.updateMatrixWorld(true);
  const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  geo.computeBoundingBox();
  const box = geo.boundingBox!.clone();
  const c = box.getCenter(new THREE.Vector3());
  const s = NAVAL_ARSENAL.tursiops.length / (box.max.z - box.min.z);
  geo.translate(-c.x, -c.y, -c.z);
  geo.scale(s, s, s);
  geo.computeBoundingSphere();
  const finished = new THREE.Mesh(geo, mesh.material);
  const report = applyAegisFinish(finished, { worldScale: s });
  const mat = report.materials[0] ?? (finished.material as THREE.Material);
  return { geometry: geo, material: addFlukeBeat(mat, NAVAL_ARSENAL.tursiops.length) };
}

// ---------------------------------------------------------------- factory

export interface NavalArsenalModels {
  /** Swept radius of the TRIDENT (m): placement keeps turrets from overlapping. */
  tridentFootprint: number;
  createTrident(range: number): TurretVisual;
  createOrca(): OrcaVisual;
  /** The pack's instanced mesh (count set by the engine), dolphin centre at the instance origin. */
  createTursiopsMesh(max: number): THREE.InstancedMesh;
  setFlirMode(isFlir: boolean): void;
}

let modelsPromise: Promise<NavalArsenalModels> | null = null;

/** Loads the three naval models once per session (rejects if any fails; can be asked again). */
export function loadNavalArsenalModels(): Promise<NavalArsenalModels> {
  if (!modelsPromise) {
    modelsPromise = Promise.all([buildTrident(), buildOrca(), buildTursiops()]).then(([tri, orca, tur]) =>
      makeFactory(tri, orca, tur)
    );
    modelsPromise.catch(() => {
      modelsPromise = null;
    });
  }
  return modelsPromise;
}

function makeFactory(tri: TridentTemplate, orca: OrcaTemplate, tur: TursiopsTemplate): NavalArsenalModels {
  const flirMats = new Set<THREE.Material>([tri.material, tur.material]);
  orca.scene.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (m) flirMats.add(m as THREE.Material);
  });
  return {
    tridentFootprint: tri.footprint,
    createTrident(range) {
      const group = new THREE.Group();
      group.name = 'TripoTrident';
      const rangeRing = createTurretRangeRing('trident', range, false, Math.max(TURRET_PAD_RADIUS, tri.footprint));
      group.add(rangeRing);
      // Hull and head bob together (the engine moves `float`); the ring stays on the water
      const float = new THREE.Group();
      float.name = 'TridentFloat';
      group.add(float);
      const hull = new THREE.Mesh(tri.hull, tri.material);
      noShadows(hull);
      float.add(hull);
      const head = new THREE.Group();
      head.position.y = tri.headY;
      float.add(head);
      const headMesh = new THREE.Mesh(tri.head, tri.material);
      noShadows(headMesh);
      head.add(headMesh);
      const muzzle = new THREE.Object3D();
      muzzle.position.copy(tri.muzzle);
      head.add(muzzle);
      return { group, head, muzzle, rangeRing };
    },
    createOrca() {
      const group = new THREE.Group();
      group.name = 'TripoOrca';
      const body = orca.scene.clone(true);
      group.add(body);
      const muzzle = new THREE.Object3D();
      muzzle.position.copy(orca.muzzle);
      group.add(muzzle);
      const stern = new THREE.Object3D();
      stern.position.copy(orca.stern);
      group.add(stern);
      return { group, muzzle, stern, dispose: () => group.removeFromParent() };
    },
    createTursiopsMesh(max) {
      const mesh = new THREE.InstancedMesh(tur.geometry, tur.material, max);
      mesh.name = 'TursiopsPack';
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.onBeforeRender = () => tickAegisFinish(performance.now() / 1000);
      return mesh;
    },
    setFlirMode(isFlir) {
      for (const m of flirMats) {
        const mat = m as THREE.MeshStandardMaterial;
        if (mat.color) mat.color.setHex(isFlir ? 0xfff0d4 : 0xffffff);
      }
    },
  };
}
