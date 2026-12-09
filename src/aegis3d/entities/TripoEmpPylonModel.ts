import * as THREE from 'three';
import { animatePylon, createPylonArcs, createPylonAura, TURRET_PAD_RADIUS, type PylonVisual } from '../gameplay/Models3D';
import { EMP_PYLON } from '../game/empPylon';
import { loadAllyGltf } from './allyAssets';
import { applyAegisFinish, tickAegisFinish } from './aegisFinish';

/**
 * F4c — EMP Pylon (bible #06) from its Tripo GLB (`emp_pylon.glb`, lot A2, 46 k faces, one
 * mesh; raw box 0.48 × 1 × 0.49, `protocole-aegis/docs/MODELES-3D.md`). In game: bible 11 m
 * × 3.5 = 38.5 m high (ground units share the × 3.5 rule), front yaw 0° (measured in the lab).
 *
 * The two levitating rings near the top are cut out of the mesh at load time (triangles above
 * 70 % of the height and well outside the column), then split in two by height, so they can
 * counter-rotate and bob round the column (bible). Everything shares the vertices and the AEGIS
 * material: 3 draws per pylon. Arcs between the rings, the aura and the pulse flash are drawn
 * in code (`animatePylon`, shared with the procedural stand-in).
 */

interface PylonTemplate {
  material: THREE.Material;
  body: THREE.BufferGeometry;
  /** Lower then upper ring, each centred on the column axis at y = 0 (its own height below). */
  rings: THREE.BufferGeometry[];
  ringY: number[];
  ringRadius: number;
  /** Ground radius swept by the model (feet, rings) + 0.5 m: placement spacing. */
  footprint: number;
}

function onlyMesh(root: THREE.Object3D): THREE.Mesh {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  if (meshes.length !== 1) throw new Error(`Tripo EMP pylon: expected 1 mesh, got ${meshes.length}`);
  return meshes[0]!;
}

async function buildTemplate(): Promise<PylonTemplate> {
  const gltf = await loadAllyGltf('emp_pylon');
  const scene = gltf.scene.clone(true);
  const mesh = onlyMesh(scene);
  scene.updateMatrixWorld(true);
  const raw = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  raw.computeBoundingBox();
  const box = raw.boundingBox!;
  const height = box.max.y - box.min.y;
  if (!(height > 0)) throw new Error('Tripo EMP pylon: empty mesh');
  const pos = raw.getAttribute('position');

  // Column axis and radius from the middle of the shaft (40-60 % of the height)
  let n = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < pos.count; i++) {
    const f = (pos.getY(i) - box.min.y) / height;
    if (f < 0.4 || f > 0.6) continue;
    cx += pos.getX(i);
    cz += pos.getZ(i);
    n++;
  }
  if (n === 0) throw new Error('Tripo EMP pylon: no shaft vertices');
  cx /= n;
  cz /= n;
  const s = EMP_PYLON.gameHeight / height;
  raw.translate(-cx, -box.min.y, -cz);
  raw.scale(s, s, s);
  let colR = 0;
  let reach = 0;
  const H = EMP_PYLON.gameHeight;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    reach = Math.max(reach, r);
    const f = pos.getY(i) / H;
    if (f >= 0.4 && f <= 0.6) colR = Math.max(colR, r);
  }

  // Ring triangles: high up and well outside the column
  const index = raw.getIndex();
  const tri = index ? index.count / 3 : pos.count / 3;
  const bodyIdx: number[] = [];
  const ringTris: Array<{ ids: [number, number, number]; y: number }> = [];
  for (let t = 0; t < tri; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const y = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
    const r =
      (Math.hypot(pos.getX(a), pos.getZ(a)) + Math.hypot(pos.getX(b), pos.getZ(b)) + Math.hypot(pos.getX(c), pos.getZ(c))) / 3;
    if (y > 0.7 * H && r > colR * 1.2) ringTris.push({ ids: [a, b, c], y });
    else bodyIdx.push(a, b, c);
  }

  // Two rings: split at the widest gap in height between the ring triangles
  const ys = ringTris.map((r) => r.y).sort((p, q) => p - q);
  let cut = ys.length > 0 ? (ys[0]! + ys[ys.length - 1]!) / 2 : H;
  let gap = 0;
  for (let i = 1; i < ys.length; i++) {
    if (ys[i]! - ys[i - 1]! > gap) {
      gap = ys[i]! - ys[i - 1]!;
      cut = (ys[i]! + ys[i - 1]!) / 2;
    }
  }
  const lowIdx: number[] = [];
  const highIdx: number[] = [];
  let lowY = 0;
  let highY = 0;
  for (const r of ringTris) {
    if (r.y < cut) {
      lowIdx.push(...r.ids);
      lowY += r.y;
    } else {
      highIdx.push(...r.ids);
      highY += r.y;
    }
  }
  const ringY = [lowIdx.length ? (lowY * 3) / lowIdx.length : 0.8 * H, highIdx.length ? (highY * 3) / highIdx.length : 0.9 * H];

  const finished = new THREE.Mesh(raw, mesh.material);
  const report = applyAegisFinish(finished, { worldScale: s });
  const material = report.materials[0] ?? (finished.material as THREE.Material);
  /** Sub-geometry sharing the vertices; `dy` moves it so its own pivot sits at y = 0. */
  const part = (ids: number[], dy: number) => {
    const g = new THREE.BufferGeometry();
    if (dy === 0) {
      for (const [name, attr] of Object.entries(raw.attributes)) g.setAttribute(name, attr);
    } else {
      for (const [name, attr] of Object.entries(raw.attributes)) g.setAttribute(name, name === 'position' ? attr.clone() : attr);
      g.getAttribute('position').applyMatrix4(new THREE.Matrix4().makeTranslation(0, -dy, 0));
    }
    g.setIndex(ids);
    g.computeBoundingSphere();
    return g;
  };
  const rings: THREE.BufferGeometry[] = [];
  if (lowIdx.length) rings.push(part(lowIdx, ringY[0]!));
  if (highIdx.length) rings.push(part(highIdx, ringY[1]!));
  return {
    material,
    body: part(bodyIdx, 0),
    rings,
    ringY: ringY.slice(0, rings.length),
    ringRadius: Math.max(colR * 1.6, reach * 0.9),
    footprint: reach + 0.5,
  };
}

export interface EmpPylonFactory {
  footprint: number;
  create(range: number): PylonVisual;
}

let templatePromise: Promise<PylonTemplate> | null = null;

/** Loads the pylon model once per session (can be asked again after a failure). */
export async function loadEmpPylonFactory(): Promise<EmpPylonFactory> {
  if (!templatePromise) {
    templatePromise = buildTemplate();
    templatePromise.catch(() => {
      templatePromise = null;
    });
  }
  const tpl = await templatePromise;
  const tick = () => tickAegisFinish(performance.now() / 1000);
  return {
    footprint: tpl.footprint,
    create(range) {
      const group = new THREE.Group();
      group.name = 'TripoEmpPylon';
      const { ring, fill } = createPylonAura(range, false, Math.max(TURRET_PAD_RADIUS, tpl.footprint));
      group.add(ring);
      group.add(fill);
      const body = new THREE.Mesh(tpl.body, tpl.material);
      body.castShadow = false;
      body.receiveShadow = false;
      body.onBeforeRender = tick;
      group.add(body);
      // The rings hang on the head (the engine tilts it while the pylon is EMP-disabled)
      const head = new THREE.Group();
      group.add(head);
      const rings = tpl.rings.map((g, i) => {
        const holder = new THREE.Group();
        holder.position.y = tpl.ringY[i]!;
        const m = new THREE.Mesh(g, tpl.material);
        m.castShadow = false;
        m.receiveShadow = false;
        m.onBeforeRender = tick;
        holder.add(m);
        head.add(holder);
        return holder;
      });
      const arcs = createPylonArcs();
      head.add(arcs);
      const muzzle = new THREE.Object3D();
      muzzle.position.y = ((tpl.ringY[0] ?? 30) + (tpl.ringY[1] ?? 36)) / 2;
      head.add(muzzle);
      const anim = animatePylon({ rings, ringY: tpl.ringY, arcs, arcRadius: tpl.ringRadius * 0.92, fill, ring });
      return { group, head, muzzle, rangeRing: ring, ...anim };
    },
  };
}
