import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGltfFile } from './enemyAssets';
import { addInstanceTint } from './tripoHorde';
import { applyObsidianFinish, tickObsidianFinish, type Accent } from './obsidianFinish';
import { EMP_PERIOD, EMP_RELEASE_T, LEAP, LEAP_LAND_T, LEAP_PERIOD, RAMP, deployCycle, empCurves, leapPose, rampOpening } from './sapperLogic';
import { EmpDome, GIANT_SAPPER_ARCS, SAPPER_ARCS, TeslaArcs, type ArcPalette } from './teslaFx';

/**
 * SAPPER family — Tripo PBR meshes + Tripo quadruped rigs, one class, two variants:
 *  - 'sapper'  : EMP anti-turret unit (3.2 m). IDLE, WALK, EMP (brace → 1.2 s overcharge →
 *                EM dome that disables a turret 6 s, see `onEmp`), SHORT_CIRCUIT, FOLLOW_CURSOR.
 *  - 'giant'   : Giant Sapper, level-2 boss (8.3 m). IDLE, WALK, LEAP (seismic leap slam,
 *                `onSeismic`), DEPLOY (rear ramp, `onDeploy`), ATTACK (tower assault: leaps in
 *                front of the target, then repeated EMP slams), FOLLOW_CURSOR.
 * Locomotion: hip yaw + analytical 2-bone IK on 4 legs, diagonal quadruped gait, weighty
 * body sway carrying the dorsal Tesla sphere, terrain-adaptive. Live Tesla arcs on the cage.
 *
 * World convention: 1 unit = 1 m, forward = +Z, up = +Y, pivot = bottom-centre ground contact.
 *
 * Ported from `protocole-aegis/src/entities/SapperModel.ts` (asset lab), unchanged except:
 *  - GLBs come from the shared cache (`enemyAssets.ts`), one analysed asset per variant;
 *  - the asset bakes a static horde mesh (bind pose, -Z forward, feet on y = 0) and a shared
 *    OBSIDIAN material whose instance colour is an emissive tint;
 *  - an ENGINE-DRIVEN mode (`syncExternalPose`, same signature as the procedural
 *    `SapperModel`): the game owns position, heading, the ballistic hop and the EMP timing;
 *    the model animates gait, body, IK, the EMP charge / dome and the eye.
 */

export type SapperVariant = 'sapper' | 'giant';
export type SapperState = 'IDLE' | 'WALK' | 'EMP' | 'SHORT_CIRCUIT' | 'LEAP' | 'DEPLOY' | 'ATTACK' | 'FOLLOW_CURSOR';
export type GroundHeightFn = (x: number, z: number) => number;

interface VariantSpec {
  /** GLB file in /models/enemies/. */
  url: string;
  height: number;
  /** Sign of the model-space X axis the creature faces. */
  forwardX: 1 | -1;
  accent: Accent;
  arcs: ArcPalette;
  bolts: number;
  coreColor: number;
  /** Replace a badly generated foot by the mirror of its twin (Tripo mesh asymmetry). */
  mirrorFoot?: { from: string; to: string };
}

export const SAPPER_VARIANTS: Record<SapperVariant, VariantSpec> = {
  sapper: { url: 'sapper_rigged.glb', height: 3.2, forwardX: -1, accent: 'crimson', arcs: SAPPER_ARCS, bolts: 9, coreColor: 0xff2a4b },
  giant: {
    url: 'giant_sapper_rigged.glb',
    height: 25 / 3,
    forwardX: 1,
    accent: 'orange',
    arcs: GIANT_SAPPER_ARCS,
    bolts: 13,
    coreColor: 0xff6b00,
    // Rear-left claw is crumpled in the Tripo mesh: rebuilt from the rear-right one.
    mirrorFoot: { from: 'tripo0_Left', to: 'tripo0_Right' },
  },
};

const sanitize = (n: string): string => THREE.PropertyBinding.sanitizeNodeName(n);
function findBone(root: THREE.Object3D, name: string): THREE.Bone {
  const wanted = sanitize(name);
  let found: THREE.Bone | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.Bone).isBone && o.name === wanted) found = o as THREE.Bone;
  });
  if (!found) throw new Error(`[SapperModel] bone not found: ${name}`);
  return found;
}
function findSkinnedMesh(root: THREE.Object3D): THREE.SkinnedMesh {
  let mesh: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error('[SapperModel] no skinned mesh');
  return mesh;
}
function isDescendantOrSelf(o: THREE.Object3D, a: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === a) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Asset analysis (automatic: leg chains = Tripo "N_Side_Limb_k" bones)
// ---------------------------------------------------------------------------

interface LegSpec {
  /** Bone names: coxa (Limb_0), femur (Limb_1), tibia (Limb_2). */
  chain: [string, string, string];
  /** Foot bone (Limb_3), kept flat after IK. */
  foot: string | null;
  /** Claw tip (farthest foot vertex from the ankle), in foot-bone local space. */
  footTip: THREE.Vector3 | null;
  tipLocal: THREE.Vector3;
  /** +1 front pair, -1 rear pair; +1 right, -1 left (creature frame). */
  front: 1 | -1;
  side: 1 | -1;
}

export interface SapperAsset {
  readonly variant: SapperVariant;
  readonly template: THREE.Object3D;
  readonly box: THREE.Box3;
  readonly legs: LegSpec[];
  /** Tesla cage centre + radius, model space. */
  readonly cage: { center: THREE.Vector3; radius: number };
  /** Rear bay opening (giant only), model space. */
  readonly bay: { center: THREE.Vector3; halfW: number; halfH: number };
  /** Weak point (target) in the middle of the face, model space + model-unit radius. */
  readonly face: { point: THREE.Vector3; radius: number };
  readonly softTexture: THREE.Texture;
  /** Static horde mesh at bible size: metres, -Z forward (engine adds yaw + PI), feet on y = 0. */
  readonly hordeGeometry: THREE.BufferGeometry;
  readonly hordeMaterial: THREE.Material;
  /** Eye (weak point) height above the ground in the horde pose (m, bible size). */
  readonly eyeHeight: number;
}

/** Horizontal anamorphic streak + soft hot core (same recipe as the Skitter's eye flare). */
function eyeFlareTexture(): THREE.Texture {
  const w = 256;
  const h = 64;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    const streak = ctx.createLinearGradient(0, 0, w, 0);
    streak.addColorStop(0, 'rgba(255,255,255,0)');
    streak.addColorStop(0.5, 'rgba(255,235,225,1)');
    streak.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = streak;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(0, h / 2 - 2, w, 4);
    const core = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, h / 2);
    core.addColorStop(0, 'rgba(255,245,240,1)');
    core.addColorStop(0.25, 'rgba(255,200,190,0.8)');
    core.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = core;
    ctx.fillRect(w / 2 - h / 2, 0, h, h);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Lit lens: white-hot centre, signal-colour iris, dark rim (tinted by the material colour). */
function lensGlowTexture(): THREE.Texture {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(s * 0.46, s * 0.44, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,235,230,0.95)');
    g.addColorStop(0.45, 'rgba(255,160,150,0.75)');
    g.addColorStop(0.8, 'rgba(160,40,40,0.35)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function softTexture(): THREE.Texture {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}


/**
 * Mesh surgery: removes the foot of leg `to` and replaces it with a mirrored copy (across the
 * sagittal plane, model z) of the foot of leg `from`, skinned to the `to` leg bones. Both legs
 * have mirror-symmetric joints in the Tripo rig, only the claw geometry differs.
 */
function mirrorFoot(template: THREE.Object3D, from: string, to: string): void {
  template.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(template);
  const geo = mesh.geometry;
  const index = geo.getIndex();
  if (!index) return;
  const bones = mesh.skeleton.bones;
  const pos = geo.getAttribute('position');
  const skinIndex = geo.getAttribute('skinIndex');
  const skinWeight = geo.getAttribute('skinWeight');
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const dominant = new Int16Array(pos.count);
  const model = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    let best = 0;
    let bw = -1;
    for (let c = 0; c < 4; c++) {
      const w = skinWeight.getComponent(i, c);
      if (w > bw) {
        bw = w;
        best = skinIndex.getComponent(i, c);
      }
    }
    dominant[i] = best;
    v.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    model.set([v.x, v.y, v.z], i * 3);
    box.expandByPoint(v);
  }
  const radius = (box.max.y - box.min.y) * 0.2;
  const footSet = (prefix: string): Set<number> => {
    const foot = bones.find((b) => b.name === `${prefix}_Limb_3`);
    const out = new Set<number>();
    if (!foot) return out;
    const owned = new Set<number>();
    bones.forEach((b, i) => {
      if (isDescendantOrSelf(b, foot)) owned.add(i);
    });
    const ankle = foot.getWorldPosition(new THREE.Vector3());
    for (let i = 0; i < pos.count; i++) {
      if (!owned.has(dominant[i] ?? -1)) continue;
      v.set(model[i * 3]!, model[i * 3 + 1]!, model[i * 3 + 2]!);
      if (v.distanceTo(ankle) <= radius) out.add(i);
    }
    return out;
  };
  const good = footSet(from);
  const bad = footSet(to);
  if (good.size === 0 || bad.size === 0) return;

  // Bone remap: every bone of the `from` leg → same-suffix bone of the `to` leg.
  const remap = new Map<number, number>();
  bones.forEach((b, i) => {
    if (!b.name.startsWith(`${from}_`)) return;
    const j = bones.findIndex((x) => x.name === b.name.replace(`${from}_`, `${to}_`));
    if (j >= 0) remap.set(i, j);
  });

  // Triangles: drop the bad foot, duplicate the good one mirrored.
  const idx = index.array;
  const keep: number[] = [];
  const copy: number[] = [];
  for (let t = 0; t < index.count; t += 3) {
    const a = idx[t]!;
    const b = idx[t + 1]!;
    const c = idx[t + 2]!;
    if (bad.has(a) && bad.has(b) && bad.has(c)) continue;
    keep.push(a, b, c);
    if (good.has(a) && good.has(b) && good.has(c)) copy.push(a, b, c);
  }
  const newOf = new Map<number, number>();
  for (const i of copy) if (!newOf.has(i)) newOf.set(i, pos.count + newOf.size);
  const total = pos.count + newOf.size;

  const toModel = mesh.matrixWorld.clone();
  const toLocal = toModel.clone().invert();
  const nModel = new THREE.Matrix3().getNormalMatrix(toModel);
  const nLocal = new THREE.Matrix3().getNormalMatrix(toLocal);
  const n = new THREE.Vector3();

  const rebuilt: Record<string, THREE.BufferAttribute> = {};
  for (const name of Object.keys(geo.attributes)) {
    const src = geo.getAttribute(name) as THREE.BufferAttribute;
    const size = src.itemSize;
    const isIdx = name === 'skinIndex';
    const arr = isIdx ? new Uint16Array(total * size) : new Float32Array(total * size);
    for (let i = 0; i < src.count; i++) for (let k = 0; k < size; k++) arr[i * size + k] = src.getComponent(i, k);
    for (const [i, j] of newOf) {
      for (let k = 0; k < size; k++) arr[j * size + k] = src.getComponent(i, k);
      if (name === 'position') {
        v.fromBufferAttribute(src, i).applyMatrix4(toModel);
        v.z = -v.z;
        v.applyMatrix4(toLocal);
        arr.set([v.x, v.y, v.z], j * size);
      } else if (name === 'normal' || name === 'tangent') {
        n.set(src.getX(i), src.getY(i), src.getZ(i)).applyMatrix3(nModel);
        n.z = -n.z;
        n.applyMatrix3(nLocal).normalize();
        arr.set([n.x, n.y, n.z], j * size);
        if (name === 'tangent' && size === 4) arr[j * size + 3] = -src.getW(i);
      } else if (isIdx) {
        for (let k = 0; k < size; k++) arr[j * size + k] = remap.get(src.getComponent(i, k)) ?? src.getComponent(i, k);
      }
    }
    rebuilt[name] = new THREE.BufferAttribute(arr, size, false);
  }
  for (const [name, attr] of Object.entries(rebuilt)) geo.setAttribute(name, attr);
  // Mirrored triangles need the reversed winding.
  for (let t = 0; t < copy.length; t += 3) keep.push(newOf.get(copy[t]!)!, newOf.get(copy[t + 2]!)!, newOf.get(copy[t + 1]!)!);
  geo.setIndex(total > 65535 ? new THREE.Uint32BufferAttribute(keep, 1) : new THREE.Uint16BufferAttribute(keep, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

function analyse(template: THREE.Object3D, spec: VariantSpec): Omit<SapperAsset, 'variant' | 'template' | 'softTexture' | 'hordeGeometry' | 'hordeMaterial' | 'eyeHeight'> {
  template.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(template);
  const skeleton = mesh.skeleton;
  skeleton.update();
  const pos = mesh.geometry.getAttribute('position');
  const skinIndex = mesh.geometry.getAttribute('skinIndex');
  const skinWeight = mesh.geometry.getAttribute('skinWeight');
  const dominant = new Int16Array(pos.count);
  const world = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  for (let i = 0; i < pos.count; i++) {
    let best = 0;
    let bw = -1;
    for (let c = 0; c < 4; c++) {
      const w = skinWeight.getComponent(i, c);
      if (w > bw) {
        bw = w;
        best = skinIndex.getComponent(i, c);
      }
    }
    dominant[i] = best;
    v.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    world.set([v.x, v.y, v.z], i * 3);
    box.expandByPoint(v);
  }
  const P = (i: number, out: THREE.Vector3) => out.set(world[i * 3]!, world[i * 3 + 1]!, world[i * 3 + 2]!);
  const size = box.getSize(new THREE.Vector3());

  // Legs: every bone named "*_Limb_0" starts a chain.
  const legs: LegSpec[] = [];
  const legBones = new Set<number>();
  for (const b of skeleton.bones) {
    // GLTFLoader sanitizes "tripo::0_Left_Limb_0" to "tripo0_Left_Limb_0".
    if (!/_Limb_0$/.test(b.name)) continue;
    const prefix = b.name.replace(/_Limb_0$/, '');
    const name = (k: number) => `${prefix}_Limb_${k}`;
    const coxa = b;
    const tibia = skeleton.bones.find((x) => x.name === name(2));
    const femur = skeleton.bones.find((x) => x.name === name(1));
    if (!tibia || !femur) continue;
    skeleton.bones.forEach((x, i) => {
      if (isDescendantOrSelf(x, femur)) legBones.add(i);
    });
    const owned = new Set<number>();
    skeleton.bones.forEach((x, i) => {
      if (isDescendantOrSelf(x, tibia)) owned.add(i);
    });
    let low: THREE.Vector3 | null = null;
    for (let i = 0; i < pos.count; i++) {
      if (!owned.has(dominant[i] ?? -1)) continue;
      P(i, v);
      if (!low || v.y < low.y) low = v.clone();
    }
    if (!low) continue;
    const front = Math.sign(low.x * spec.forwardX) >= 0 ? 1 : -1;
    // Creature right = forward × up; forward = (forwardX, 0, 0) → right = (0, 0, forwardX).
    const side = Math.sign(low.z * spec.forwardX) >= 0 ? 1 : -1;
    const foot = skeleton.bones.find((x) => x.name === name(3));
    let footTip: THREE.Vector3 | null = null;
    if (foot) {
      const fset = new Set<number>();
      skeleton.bones.forEach((x, i) => {
        if (isDescendantOrSelf(x, foot)) fset.add(i);
      });
      const ankle = foot.getWorldPosition(new THREE.Vector3());
      let far = -1;
      for (let i = 0; i < pos.count; i++) {
        if (!fset.has(dominant[i] ?? -1)) continue;
        P(i, v);
        const d = v.distanceToSquared(ankle);
        // Ignore body vertices wrongly skinned to the foot (Tripo weights bleed): a claw is short.
        if (d > (size.y * 0.2) ** 2) continue;
        if (d > far) {
          far = d;
          footTip = foot.worldToLocal(v.clone());
        }
      }
    }
    legs.push({ chain: [coxa.name, femur.name, tibia.name], foot: foot?.name ?? null, footTip, tipLocal: tibia.worldToLocal(low.clone()), front, side });
  }
  if (legs.length !== 4) throw new Error(`[SapperModel] expected 4 legs, found ${legs.length}`);

  // Tesla cage: the upper 40 % of the non-leg geometry.
  const yCut = box.min.y + size.y * 0.6;
  const cb = new THREE.Box3();
  for (let i = 0; i < pos.count; i++) {
    if (legBones.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (v.y >= yCut) cb.expandByPoint(v);
  }
  const cs = cb.getSize(new THREE.Vector3());
  const center = cb.getCenter(new THREE.Vector3());
  const radius = Math.max(cs.x, cs.z) / 2;
  center.y = cb.max.y - radius;

  // Rear bay: rear-most body vertices between 25 % and 50 % of the height, near the midline.
  let rear = spec.forwardX > 0 ? Infinity : -Infinity;
  const yLo = box.min.y + size.y * 0.25;
  const yHi = box.min.y + size.y * 0.5;
  for (let i = 0; i < pos.count; i++) {
    if (legBones.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (v.y < yLo || v.y > yHi || Math.abs(v.z) > size.z * 0.12) continue;
    rear = spec.forwardX > 0 ? Math.min(rear, v.x) : Math.max(rear, v.x);
  }
  if (!Number.isFinite(rear)) rear = spec.forwardX > 0 ? box.min.x : box.max.x;
  const bay = { center: new THREE.Vector3(rear, (yLo + yHi) / 2, 0), halfW: size.z * 0.14, halfH: (yHi - yLo) * 0.42 };
  // Face weak point: front-most chassis vertex near the midline, mid-height of the body.
  const fLo = box.min.y + size.y * 0.38;
  const fHi = box.min.y + size.y * 0.72;
  let best = -Infinity;
  const facePoint = new THREE.Vector3(spec.forwardX > 0 ? box.max.x : box.min.x, (fLo + fHi) / 2, 0);
  for (let i = 0; i < pos.count; i++) {
    if (legBones.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (v.y < fLo || v.y > fHi || Math.abs(v.z) > size.z * 0.07) continue;
    const f = v.x * spec.forwardX;
    if (f > best) {
      best = f;
      facePoint.set(v.x, v.y, 0);
    }
  }
  // Centre it on the face height band of the chassis.
  facePoint.y = THREE.MathUtils.clamp(facePoint.y, fLo + size.y * 0.06, fHi - size.y * 0.06);

  return { box, legs, cage: { center, radius }, bay, face: { point: facePoint, radius: size.y * 0.05 } };
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

export interface SapperOptions {
  getGroundHeight?: GroundHeightFn;
  height?: number;
  castShadow?: boolean;
  /** Dynamic core and bay lights (default: giant only — keep off in the game, it is costly). */
  castLight?: boolean;
  /** EM dome radius in metres (default: 3.2 × height for the giant, 4.5 × height otherwise). */
  empRadius?: number;
  seed?: number;
  /** EM dome released (bible: nearest turret disabled for 6 s). */
  onEmp?: (position: THREE.Vector3, radius: number) => void;
  /** Giant: seismic leap landing (camera earthquake, debris, EMP ring). */
  onSeismic?: (position: THREE.Vector3) => void;
  /** Giant: rear ramp is down — spawn `count` Sappers at `position` heading `heading`. */
  onDeploy?: (count: number, position: THREE.Vector3, heading: number) => void;
  onFootstep?: (position: THREE.Vector3, strength: number) => void;
}

export interface SapperParams {
  speedMultiplier: number;
  stepHeightScale: number;
  /** Giant: Sappers per deployment (bible 8-10). */
  deployCount: number;
  deployInterval: number;
}

interface LegRuntime {
  spec: LegSpec;
  coxa: THREE.Bone;
  femur: THREE.Bone;
  tibia: THREE.Bone;
  rest: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
  home: THREE.Vector3;
  planted: THREE.Vector3;
  swingFrom: THREE.Vector3;
  swinging: boolean;
  foot: THREE.Vector3;
  /** Diagonal pair: 0 = front-left + rear-right, 1 = front-right + rear-left. */
  group: 0 | 1;
  twitch: number;
  footBone: THREE.Bone | null;
  /** Foot orientation relative to the object (flat feet). */
  footRel: THREE.Quaternion;
  /** Claw tip minus ankle, object space (feet keep their rest orientation). */
  tipOffset: THREE.Vector3;
}

const SWING = 0.42;
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _t = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _qo = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _up = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const clamp = THREE.MathUtils.clamp;
const damp = (c: number, t: number, l: number, dt: number) => THREE.MathUtils.damp(c, t, l, dt);
const smooth = (x: number) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
function worldQuat(o: THREE.Object3D, out: THREE.Quaternion) {
  o.matrixWorld.decompose(_p, out, _s);
  return out;
}
function rotateBoneWorld(bone: THREE.Object3D, q: THREE.Quaternion): void {
  if (!bone.parent) return;
  worldQuat(bone.parent, _qp);
  _q1.copy(_qp).invert().multiply(q).multiply(_qp);
  bone.quaternion.premultiply(_q1);
  bone.updateMatrixWorld(true);
}

/** Engine-owned timers of one frame (Giant Sapper boss, `syncBossPose`). −1 = inactive. */
export interface GiantSapperDrive {
  leapT: number;
  /** Height of the body above the ground during the leap (m). */
  airY: number;
  /** The leap lands this frame (seismic ring, replanted feet). */
  landHit: boolean;
  deployT: number;
  empT: number;
  /** The EMP dome is released this frame. */
  empHit: boolean;
}

export class TripoSapperModel {
  readonly object = new THREE.Group();
  readonly variant: SapperVariant;
  readonly height: number;
  readonly scale: number;
  readonly params: SapperParams = { speedMultiplier: 1, stepHeightScale: 1, deployCount: 8, deployInterval: 8 };

  private readonly spec: VariantSpec;
  private readonly body = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly legs: LegRuntime[] = [];
  private readonly ground: GroundHeightFn;
  private readonly bodyHeight: number;
  private readonly strideMax: number;
  private readonly k: number;
  private readonly arcs: TeslaArcs;
  private readonly dome: EmpDome;
  private readonly coreLight: THREE.PointLight;
  private readonly cageCenter: THREE.Vector3;
  private readonly opts: SapperOptions;
  private readonly rand: () => number;
  // giant rear ramp
  private readonly ramp: THREE.Group | null = null;
  private readonly rampGlow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private readonly bayLight: THREE.PointLight | null = null;
  private readonly bayCenter: THREE.Vector3;
  private readonly bayHalfH: number;
  private restFoot: (THREE.Quaternion | null)[] = [];
  // weak point (target) in the face
  private readonly weak = new THREE.Group();
  private readonly weakFlare: THREE.Sprite;
  private readonly weakLens: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private blinkT = 2;
  private blinkLeft = 0;
  private blinkPhase = 0;
  private readonly weakBase: number;
  private flareLevel = 0.4;
  private readonly weakLocal: THREE.Vector3;
  private readonly weakR: number;
  private readonly disposables: { dispose(): void }[] = [];

  private target: THREE.Vector3 | null = null;
  private heading = 0;
  private speed = 0;
  private prevSpeed = 0;
  private yawRate = 0;
  private phase = 0;
  private time = 0;
  private empT = -1;
  private leapT = -1;
  private readonly leapFrom = new THREE.Vector3();
  private readonly leapTo = new THREE.Vector3();
  private deployT = -1;
  private ramp01 = 0;
  private shortT = 0;
  private pitch = 0;
  private roll = 0;
  private lift = 0;
  private glow = 2.4;
  private airY = 0;
  private hitFlash = 0;
  /** Engine-driven hop in progress (the engine owns the ballistic altitude). */
  private engineAir = false;
  private wasEngineAir = false;

  /** Loads and analyses a variant once per session (see `loadTripoSapperAsset`). */
  static load(variant: SapperVariant): Promise<SapperAsset> {
    return loadTripoSapperAsset(variant);
  }

  constructor(asset: SapperAsset, options: SapperOptions = {}) {
    this.variant = asset.variant;
    this.spec = SAPPER_VARIANTS[asset.variant];
    this.opts = options;
    this.ground = options.getGroundHeight ?? (() => 0);
    this.height = options.height ?? this.spec.height;
    this.k = this.height / this.spec.height;
    this.scale = this.height / asset.box.getSize(_v0).y;
    let seed = (options.seed ?? Math.floor(Math.random() * 1e9)) >>> 0;
    this.rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const model = cloneSkinned(asset.template);
    const mesh = findSkinnedMesh(model);
    mesh.frustumCulled = false;
    mesh.castShadow = options.castShadow ?? true;
    this.materials = applyObsidianFinish(model, { accent: this.spec.accent, worldScale: this.scale, heightMeters: this.height });

    model.updateMatrixWorld(true);
    let hipY = 0;
    for (const l of asset.legs) hipY += findBone(model, l.chain[0]).getWorldPosition(_v0).y;
    hipY /= asset.legs.length;
    this.bodyHeight = (hipY - asset.box.min.y) * this.scale;

    this.inner.rotation.y = this.spec.forwardX > 0 ? -Math.PI / 2 : Math.PI / 2;
    this.inner.scale.setScalar(this.scale);
    this.inner.position.y = -asset.box.min.y * this.scale - this.bodyHeight;
    this.inner.add(model);
    this.body.position.y = this.bodyHeight;
    this.body.add(this.inner);
    this.object.add(this.body);
    this.object.name = this.variant === 'giant' ? 'GiantSapper' : 'Sapper';
    this.object.updateMatrixWorld(true);

    for (const l of asset.legs) {
      const coxa = findBone(model, l.chain[0]);
      const femur = findBone(model, l.chain[1]);
      const tibia = findBone(model, l.chain[2]);
      const home = this.object.worldToLocal(tibia.localToWorld(l.tipLocal.clone()));
      home.y = 0;
      this.legs.push({
        spec: { ...l, tipLocal: l.tipLocal.clone() },
        coxa,
        femur,
        tibia,
        rest: [coxa.quaternion.clone(), femur.quaternion.clone(), tibia.quaternion.clone()],
        home,
        planted: new THREE.Vector3(),
        swingFrom: new THREE.Vector3(),
        swinging: false,
        foot: new THREE.Vector3(),
        group: l.front === l.side ? 1 : 0,
        twitch: 0,
        footBone: l.foot ? findBone(model, l.foot) : null,
        footRel: new THREE.Quaternion(),
        tipOffset: new THREE.Vector3(),
      });
    }
    const reach = Math.max(...this.legs.map((l) => Math.hypot(l.home.x, l.home.z)));
    this.strideMax = reach * 0.45;
    const objQ = worldQuat(this.object, new THREE.Quaternion()).invert();
    for (const l of this.legs) {
      if (!l.footBone) continue;
      l.footRel.copy(objQ).multiply(worldQuat(l.footBone, new THREE.Quaternion()));
      const tipW = l.spec.footTip ? l.footBone.localToWorld(l.spec.footTip.clone()) : l.tibia.localToWorld(l.spec.tipLocal.clone());
      const tip = this.object.worldToLocal(tipW);
      const ankle = this.object.worldToLocal(l.footBone.getWorldPosition(new THREE.Vector3()));
      l.tipOffset.subVectors(tip, ankle);
    }
    // Tripo rigs are not always symmetric (Giant Sapper rear-left claw): when a leg disagrees
    // with its mirror twin, it copies the twin's claw offset and stance, mirrored.
    for (const a of this.legs) {
      const b = this.legs.find((o) => o !== a && o.spec.front === a.spec.front && o.spec.side !== a.spec.side);
      if (!b || !a.footBone || !b.footBone) continue;
      // Compare claw directions (a vs mirrored b). A folded claw (rear-left foot of the Giant
      // Sapper) is rotated about the ankle so it points like its twin, then plants the same way.
      const dirA = a.tipOffset.clone().normalize();
      const dirB = new THREE.Vector3(-b.tipOffset.x, b.tipOffset.y, b.tipOffset.z).normalize();
      const dyA = -a.tipOffset.y;
      const dyB = -b.tipOffset.y;
      if (dirA.angleTo(dirB) > 0.3 && dyA < dyB) {
        const fix = new THREE.Quaternion().setFromUnitVectors(dirA, dirB);
        a.footRel.premultiply(fix);
        a.tipOffset.copy(dirB).multiplyScalar(a.tipOffset.length());
        a.home.set(-b.home.x, 0, b.home.z);
      }
    }
    this.restFoot = this.legs.map((l) => l.footBone?.quaternion.clone() ?? null);

    // Tesla arcs + core light, in model space so they ride with the body.
    this.cageCenter = asset.cage.center.clone();
    this.arcs = new TeslaArcs(asset.cage.radius, this.spec.bolts, this.spec.arcs, (options.seed ?? 7) + 1);
    this.arcs.object.position.copy(this.cageCenter);
    this.inner.add(this.arcs.object);
    this.coreLight = new THREE.PointLight(this.spec.coreColor, 0, 6 * this.height, 2);
    this.coreLight.position.copy(this.cageCenter);
    this.coreLight.visible = options.castLight ?? this.variant === 'giant';
    this.inner.add(this.coreLight);

    // EM dome (world space; parented lazily to the scene).
    this.dome = new EmpDome(
      options.empRadius ?? (this.variant === 'giant' ? 3.2 : 4.5) * this.height,
      this.variant === 'giant' ? 0xff6b00 : 0xe024ff,
    );

    // Giant: rear bay + hydraulic ramp.
    this.bayCenter = asset.bay.center.clone();
    this.bayHalfH = asset.bay.halfH;
    if (this.variant === 'giant') {
      const { center, halfW, halfH } = asset.bay;
      const back = this.spec.forwardX > 0 ? -1 : 1;
      const glowGeo = new THREE.PlaneGeometry(halfW * 2, halfH * 2);
      glowGeo.rotateY((back * Math.PI) / 2);
      // Bay interior: soft radial furnace glow (not a flat card).
      const gc = document.createElement('canvas');
      gc.width = gc.height = 128;
      const gx = gc.getContext('2d');
      if (gx) {
        const g = gx.createRadialGradient(64, 80, 4, 64, 64, 72);
        g.addColorStop(0, 'rgba(255,220,150,1)');
        g.addColorStop(0.35, 'rgba(255,120,20,0.85)');
        g.addColorStop(1, 'rgba(120,30,0,0.15)');
        gx.fillStyle = g;
        gx.fillRect(0, 0, 128, 128);
      }
      const glowTex = new THREE.CanvasTexture(gc);
      glowTex.colorSpace = THREE.SRGBColorSpace;
      this.disposables.push(glowTex);
      const glowMat = new THREE.MeshBasicMaterial({ map: glowTex, color: new THREE.Color(1.6, 1.2, 1), transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
      const glow = new THREE.Mesh(glowGeo, glowMat);
      glow.position.copy(center).add(_v0.set(back * 0.004, 0, 0));
      const rampGeo = new THREE.BoxGeometry(0.012, halfH * 2.2, halfW * 2);
      rampGeo.translate(back * 0.006, halfH * 1.1, 0);
      const rampMat = new THREE.MeshPhysicalMaterial({ color: 0x1e2229, metalness: 0.75, roughness: 0.45, clearcoat: 0.3, emissive: 0xff6b00, emissiveIntensity: 0 });
      const ramp = new THREE.Group();
      ramp.add(new THREE.Mesh(rampGeo, rampMat));
      ramp.position.set(center.x + back * 0.006, center.y - halfH, 0);
      this.inner.add(glow, ramp);
      const bayLight = new THREE.PointLight(0xff6b00, 0, 4 * this.height, 2);
      bayLight.position.copy(center).add(_v0.set(back * halfH * 2.5, -halfH, 0));
      bayLight.visible = options.castLight ?? true;
      this.inner.add(bayLight);
      this.ramp = ramp;
      this.rampGlow = glow;
      this.bayLight = bayLight;
      this.disposables.push(glowGeo, glowMat, rampGeo, rampMat);
    }
    // Weak point = the optical eye in the middle of the face, built like the Skitter's: a
    // glowing lens + a horizontal anamorphic lens-flare that intensifies when it attacks.
    const fwdSign = this.spec.forwardX;
    const r = asset.face.radius;
    const wc = new THREE.Color(this.spec.coreColor);
    // Lens glow decal, plated on the lens surface: white-hot centre → signal colour → dark rim.
    const lensTex = lensGlowTexture();
    const lensGeo = new THREE.CircleGeometry(r * 0.55, 32);
    lensGeo.rotateY((fwdSign * Math.PI) / 2); // faces forward (model ±X)
    const lensMat = new THREE.MeshBasicMaterial({
      map: lensTex,
      color: wc.clone().multiplyScalar(2.4),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.weakLens = new THREE.Mesh(lensGeo, lensMat);
    this.weakLens.renderOrder = 9;
    this.disposables.push(lensTex, lensGeo, lensMat);
    const flareTex = eyeFlareTexture();
    const flareMat = new THREE.SpriteMaterial({
      map: flareTex,
      color: this.spec.coreColor,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
      opacity: 0.45,
    });
    this.weakFlare = new THREE.Sprite(flareMat);
    this.weakFlare.renderOrder = 10;
    this.weakFlare.position.x = fwdSign * r * 0.15;
    this.weak.add(this.weakLens, this.weakFlare);
    this.weakLocal = asset.face.point.clone().add(_v0.set(fwdSign * r * 0.04, 0, 0));
    this.weak.position.copy(this.weakLocal);
    this.weakR = r * this.scale;
    this.weakBase = r;
    this.inner.add(this.weak);
    this.disposables.push(flareTex, flareMat);

    this.placeAt(0, 0, 0);
  }

  // ---------------------------------------------------------------- API

  /** World position of the face weak point (the target to shoot). */
  getWeakPoint(out = new THREE.Vector3()): THREE.Vector3 {
    return this.inner.localToWorld(out.copy(this.weakLocal));
  }
  /** Weak point hit radius, metres. */
  get weakPointRadius(): number {
    return this.weakR * 1.15;
  }

  setTarget(p: THREE.Vector3 | null): void {
    if (p) (this.target ??= new THREE.Vector3()).copy(p);
    else this.target = null;
  }
  get position(): THREE.Vector3 {
    return this.object.position;
  }
  get currentHeading(): number {
    return this.heading;
  }
  /** Current EM dome radius in metres (0 when idle) — gameplay overlap tests. */
  get empRadius(): number {
    return this.dome.radius;
  }

  placeAt(x: number, z: number, heading = this.heading): void {
    this.heading = heading;
    this.speed = 0;
    this.object.position.set(x, this.ground(x, z), z);
    this.object.rotation.set(0, heading, 0);
    this.object.updateMatrixWorld(true);
    for (const l of this.legs) {
      this.homeWorld(l, l.planted, 0);
      l.foot.copy(l.planted);
      l.swinging = false;
    }
  }

  update(dt: number, state: SapperState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    if (this.object.parent && this.dome.object.parent !== this.object.parent) this.object.parent.add(this.dome.object);
    this.updateAbilities(dt, state);
    this.steer(dt, state);
    this.updateGait(dt, state);
    this.updateBody(dt, state);
    this.solvePose(state);
    this.updateFx(dt, state);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    this.arcs.dispose();
    this.dome.dispose();
    this.coreLight.dispose();
    this.bayLight?.dispose();
    this.object.removeFromParent();
  }

  // ---------------------------------------------------------------- engine interface
  // (same members the engine uses on the procedural SapperModel)

  /** Body root (its scale is the death-shrink factor, 1 = alive). */
  get group(): THREE.Group {
    return this.object;
  }
  /** World-space EM dome: added to the scene next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.dome.object;
  }
  get yaw(): number {
    return this.heading;
  }
  set yaw(value: number) {
    this.heading = value;
    this.object.rotation.set(0, value, 0);
  }
  /** Re-plants every foot under the body at the current position (no step animation). */
  resetLegPlanting(): void {
    this.placeAt(this.object.position.x, this.object.position.z, this.heading);
    this.engineAir = false;
    this.wasEngineAir = false;
  }
  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.getWeakPoint(out);
  }
  /** True while the EM dome is still expanding / fading (keep its group visible). */
  isEmpBlastVisible(): boolean {
    return this.dome.active;
  }

  /**
   * Engine-driven update. The engine moves the Sapper, owns its periodic ballistic hop
   * (`hopAltitude`) and the EMP timing (`empCharging` for 1.2 s, then `empDetonate`):
   * the lab's brace + overcharge timeline is stretched onto the engine's charge so the dome
   * fires exactly on the engine's discharge. `skip-heavy` / `hidden` only move the root.
   */
  syncExternalPose(
    x: number,
    _groundY: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    hopAltitude: number,
    empCharging: boolean,
    empDetonate: boolean,
    dt: number,
    _getGroundHeight?: GroundHeightFn,
    _target?: THREE.Vector3 | null,
    visualMode: 'full' | 'skip-heavy' | 'hidden' = 'full',
    heavyDt?: number,
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const turn = wrap(yaw - this.heading);
    this.heading = yaw;
    this.object.position.x = x;
    this.object.position.z = z;
    this.object.rotation.set(0, yaw, 0);
    if (empDetonate) {
      this.empT = EMP_RELEASE_T;
      this.dome.object.position.copy(this.object.position);
      this.dome.trigger();
    }
    if (visualMode !== 'full') {
      this.object.position.y = this.ground(x, z);
      this.speed = Math.hypot(vx, vz);
      this.dome.update(safeDt);
      return;
    }
    const hDt = heavyDt !== undefined ? Math.min(0.1, Math.max(0.001, heavyDt)) : safeDt;
    this.time += hDt;
    tickObsidianFinish(performance.now() / 1000);
    this.prevSpeed = this.speed;
    this.speed = Math.hypot(vx, vz);
    this.yawRate = damp(this.yawRate, turn / Math.max(safeDt, 1e-4), 6, hDt);
    // EMP: brace + overcharge (EMP_RELEASE_T) mapped onto the engine's 1.2 s charge.
    if (empCharging && !empDetonate) {
      this.empT = this.empT < 0 ? 0 : Math.min(this.empT + hDt * (EMP_RELEASE_T / 1.2), EMP_RELEASE_T - 1e-3);
    } else if (!empDetonate && this.empT >= 0) {
      this.empT += hDt;
      if (this.empT >= EMP_PERIOD) this.empT = -1;
    }
    this.airY = Math.max(0, hopAltitude);
    this.engineAir = this.airY > 0.04 * this.height;
    const state: SapperState = this.empT >= 0 ? 'EMP' : 'WALK';
    this.updateGait(hDt, state);
    this.updateBody(hDt, state);
    this.solvePose(state);
    this.updateFx(hDt, state);
  }

  /**
   * Giant Sapper boss, engine-driven (tranche B2). The engine walks it, flies the seismic
   * leap (`airY` above the ground, position interpolated by the engine) and owns the leap,
   * ramp and EMP timers (`stepGiantSapper`); the model animates crouch / tuck, the rear ramp
   * and the EMP charge, and plays the landing ring (`landHit`) and the dome (`empHit`).
   */
  syncBossPose(x: number, z: number, yaw: number, dt: number, drive: GiantSapperDrive): void {
    dt = Math.min(dt, 1 / 20);
    if (dt <= 0) return;
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    if (this.object.parent && this.dome.object.parent !== this.object.parent) this.object.parent.add(this.dome.object);
    const pos = this.object.position;
    const moved = Math.hypot(x - pos.x, z - pos.z);
    const turn = wrap(yaw - this.heading);
    this.yawRate = damp(this.yawRate, turn / dt, 6, dt);
    this.heading = wrap(yaw);
    this.prevSpeed = this.speed;
    this.speed = drive.leapT >= 0 ? 0 : damp(this.speed, moved / dt, 8, dt);
    pos.x = x;
    pos.z = z;
    this.object.rotation.set(0, this.heading, 0);

    this.leapT = drive.leapT;
    this.airY = Math.max(0, drive.airY);
    if (drive.leapT >= 0 && leapPose(drive.leapT).airborne) pos.y = this.ground(x, z);
    if (drive.landHit) {
      for (const l of this.legs) {
        this.homeWorld(l, l.planted, 0.4);
        l.foot.copy(l.planted);
        l.swinging = false;
        this.opts.onFootstep?.(l.planted, 1);
      }
      this.dome.object.position.copy(pos);
      this.dome.trigger();
    }
    this.deployT = drive.deployT;
    this.ramp01 = drive.deployT >= 0 ? rampOpening(drive.deployT) : damp(this.ramp01, 0, 3, dt);
    this.empT = drive.empT;
    if (drive.empHit) {
      this.dome.object.position.copy(pos);
      this.dome.trigger();
    }
    const state: SapperState =
      drive.empT >= 0 ? 'ATTACK' : drive.deployT >= 0 ? 'DEPLOY' : drive.leapT >= 0 ? 'LEAP' : 'WALK';
    this.updateGait(dt, state);
    this.updateBody(dt, state);
    this.solvePose(state);
    this.updateFx(dt, state);
  }

  /** Giant: world position at the foot of the rear ramp, where its Sappers come out. */
  getDeployPoint(out: THREE.Vector3): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    const back = this.spec.forwardX > 0 ? -1 : 1;
    this.inner.localToWorld(out.copy(this.bayCenter).add(_v1.set(back * this.bayHalfH * 3, -this.bayHalfH, 0)));
    out.y = this.ground(out.x, out.z);
    return out;
  }

  /** Clears the boss timers and effects (new boss). */
  resetFx(): void {
    this.empT = -1;
    this.leapT = -1;
    this.deployT = -1;
    this.ramp01 = 0;
    this.airY = 0;
    this.hitFlash = 0;
    this.engineAir = false;
    this.wasEngineAir = false;
  }

  // ---------------------------------------------------------------- abilities

  private updateAbilities(dt: number, state: SapperState): void {
    const giant = this.variant === 'giant';
    // EMP: SAPPER 'EMP' state, or GIANT tower assault once landed.
    const wantsEmp = (!giant && state === 'EMP') || (giant && state === 'ATTACK' && this.leapT < 0 && this.inRange(1.6));
    const prev = this.empT;
    if (wantsEmp) this.empT = this.empT < 0 ? 0 : (this.empT + dt) % EMP_PERIOD;
    else if (this.empT >= 0) {
      this.empT += dt;
      if (this.empT >= EMP_PERIOD) this.empT = -1;
    }
    if (prev >= 0 && prev < EMP_RELEASE_T && this.empT >= EMP_RELEASE_T) {
      this.dome.object.position.copy(this.object.position);
      this.dome.trigger();
      this.opts.onEmp?.(this.object.position.clone(), (giant ? 3.2 : 4.5) * this.height);
    }

    // Seismic leap (giant): LEAP state, or ATTACK when the target is far away.
    if (giant && this.leapT < 0 && this.empT < 0 && this.target) {
      const far = !this.inRange(2.2);
      if ((state === 'LEAP' && !this.inRange(0.8)) || (state === 'ATTACK' && far)) this.startLeap(state === 'ATTACK');
    }
    if (this.leapT >= 0) {
      const before = this.leapT;
      this.leapT += dt;
      if (before < LEAP_LAND_T && this.leapT >= LEAP_LAND_T) this.land();
      if (this.leapT >= LEAP_PERIOD) this.leapT = -1;
    }

    // Rear ramp deployment (giant).
    if (giant && state === 'DEPLOY') {
      const cycle = deployCycle(this.params.deployInterval);
      const p = this.deployT;
      this.deployT = p < 0 ? 0 : (p + dt) % cycle;
      if (p >= 0 && p < RAMP.open && this.deployT >= RAMP.open) {
        const back = this.spec.forwardX > 0 ? -1 : 1;
        const at = this.inner.localToWorld(_v0.copy(this.bayCenter).add(_v1.set(back * this.bayHalfH * 3, -this.bayHalfH, 0)));
        at.y = this.ground(at.x, at.z);
        this.opts.onDeploy?.(Math.round(this.params.deployCount), at.clone(), this.heading + Math.PI);
      }
      this.ramp01 = rampOpening(this.deployT);
    } else {
      this.deployT = -1;
      this.ramp01 = damp(this.ramp01, 0, 3, dt);
    }

    // Short circuit: random twitch impulses.
    if (state === 'SHORT_CIRCUIT') {
      this.shortT -= dt;
      if (this.shortT <= 0) {
        this.shortT = 0.06 + this.rand() * 0.18;
        const l = this.legs[Math.floor(this.rand() * this.legs.length)]!;
        l.twitch = (this.rand() - 0.3) * 1.2;
      }
    }
    for (const l of this.legs) l.twitch = damp(l.twitch, 0, 9, dt);
  }

  private inRange(mul: number): boolean {
    if (!this.target) return true;
    return Math.hypot(this.target.x - this.object.position.x, this.target.z - this.object.position.z) < mul * this.height;
  }

  private startLeap(stopShort: boolean): void {
    if (!this.target) return;
    this.leapT = 0;
    this.leapFrom.copy(this.object.position);
    const dx = this.target.x - this.leapFrom.x;
    const dz = this.target.z - this.leapFrom.z;
    const d = Math.hypot(dx, dz);
    const maxD = 3.4 * this.height;
    const want = Math.min(maxD, Math.max(0, d - (stopShort ? 1.3 * this.height : 0)));
    this.leapTo.set(this.leapFrom.x + (dx / (d || 1)) * want, 0, this.leapFrom.z + (dz / (d || 1)) * want);
    this.leapTo.y = this.ground(this.leapTo.x, this.leapTo.z);
    if (d > 0.1) this.heading = Math.atan2(dx, dz);
  }

  private land(): void {
    this.object.position.copy(this.leapTo);
    this.object.updateMatrixWorld(true);
    for (const l of this.legs) {
      this.homeWorld(l, l.planted, 0.4);
      l.foot.copy(l.planted);
      l.swinging = false;
      this.opts.onFootstep?.(l.planted, 1);
    }
    this.dome.object.position.copy(this.object.position);
    this.dome.trigger();
    this.opts.onSeismic?.(this.object.position.clone());
  }

  // ---------------------------------------------------------------- locomotion

  private steer(dt: number, state: SapperState): void {
    const pos = this.object.position;
    if (this.leapT >= 0) {
      // Ballistic leap: position follows the arc, heading locked.
      const lp = leapPose(this.leapT);
      _v0.lerpVectors(this.leapFrom, this.leapTo, smooth(lp.travel));
      this.airY = lp.height * 12 * this.k * (this.height / 8.33);
      pos.set(_v0.x, THREE.MathUtils.lerp(this.leapFrom.y, this.leapTo.y, lp.travel), _v0.z);
      this.speed = 0;
      this.object.rotation.y = this.heading;
      return;
    }
    this.airY = 0;
    let desired = 0;
    let head = this.heading;
    const arrive = 0.6 * this.height;
    const busy = this.empT >= 0 || state === 'DEPLOY' || state === 'SHORT_CIRCUIT';
    if (this.target) {
      const dx = this.target.x - pos.x;
      const dz = this.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05) head = Math.atan2(dx, dz);
      const base = (this.variant === 'giant' ? 1.6 : 1.4) * this.k;
      if (state === 'WALK' || state === 'ATTACK') desired = base * clamp((dist - arrive * (state === 'ATTACK' ? 1.6 : 0.3)) / arrive, 0, 1);
      else if (state === 'FOLLOW_CURSOR') desired = clamp((dist - arrive) * 0.8, 0, base * 1.8);
      if (dist < arrive * 0.3) head = this.heading;
    }
    if (busy) desired = 0;
    desired *= this.params.speedMultiplier;
    const turnRate = this.variant === 'giant' ? 0.8 : 1.5;
    const err = wrap(head - this.heading);
    const turn = clamp(err, -turnRate * dt, turnRate * dt) * (this.empT >= 0 ? 0 : 1);
    this.heading = wrap(this.heading + turn);
    this.yawRate = damp(this.yawRate, turn / Math.max(dt, 1e-4), 6, dt);
    desired *= clamp(Math.cos(err) * 1.25, 0.1, 1);
    this.prevSpeed = this.speed;
    const acc = 2 * this.k;
    this.speed = Math.max(0, this.speed + clamp(desired - this.speed, -acc * 1.5 * dt, acc * dt));
    pos.x += Math.sin(this.heading) * this.speed * dt;
    pos.z += Math.cos(this.heading) * this.speed * dt;
    this.object.rotation.y = this.heading;
  }

  private braceAmount(): number {
    const e = empCurves(this.empT).brace;
    const l = this.leapT >= 0 ? Math.max(leapPose(this.leapT).crouch * 0.6, 0) : 0;
    return Math.max(e, l, this.ramp01 * 0.6);
  }

  private homeWorld(l: LegRuntime, out: THREE.Vector3, spread: number): THREE.Vector3 {
    const w = 1 + spread * 0.18;
    out.set(l.home.x * w, 0, l.home.z * (1 + spread * 0.06));
    this.object.localToWorld(out);
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private updateGait(dt: number, state: SapperState): void {
    if (this.engineAir) {
      for (const l of this.legs) {
        this.homeWorld(l, l.foot, 0);
        l.foot.y = this.object.position.y + this.airY + this.bodyHeight * 0.3;
        l.planted.copy(l.foot);
      }
      this.wasEngineAir = true;
      return;
    }
    if (this.wasEngineAir) {
      this.wasEngineAir = false;
      for (const l of this.legs) {
        this.homeWorld(l, l.planted, 0.4);
        l.foot.copy(l.planted);
        l.swinging = false;
      }
    }
    if (this.leapT >= 0) {
      // In the air: feet follow the body (tucked by the pose solver); on landing they replant.
      const lp = leapPose(this.leapT);
      for (const l of this.legs) {
        if (lp.airborne) {
          this.homeWorld(l, l.foot, 0);
          l.foot.y = this.object.position.y + this.airY + this.bodyHeight * (0.15 + 0.35 * lp.tuck);
          l.planted.copy(l.foot);
        }
      }
      if (lp.airborne) return;
    }
    const v = this.speed;
    const brace = this.braceAmount();
    const stride = clamp(0.18 * this.height + v * 0.35, 0.12 * this.height, this.strideMax);
    let worst = 0;
    let airborne = false;
    for (const l of this.legs) {
      this.homeWorld(l, _v0, brace);
      worst = Math.max(worst, Math.hypot(l.planted.x - _v0.x, l.planted.z - _v0.z));
      airborne ||= l.swinging;
    }
    const settle = worst > 0.06 * this.height || Math.abs(this.yawRate) > 0.1;
    const cycleRate = v > 0.03 ? Math.max(v / (stride * 2), 0.6) : settle || airborne ? 0.9 : 0;
    this.phase = (this.phase + cycleRate * dt) % 1;
    const cycle = cycleRate > 0 ? 1 / cycleRate : 1.2;
    const vx = Math.sin(this.heading) * v;
    const vz = Math.cos(this.heading) * v;
    const lift = 0.12 * this.height * this.params.stepHeightScale * (0.4 + 0.6 * Math.min(1, v / (1.2 * this.k) + (settle ? 0.4 : 0)));
    for (const l of this.legs) {
      const local = (this.phase - l.group * 0.5 + 4) % 1;
      const inSwing = local < SWING && (cycleRate > 0 || l.swinging);
      if (inSwing && !l.swinging) {
        l.swinging = true;
        l.swingFrom.copy(l.planted);
      }
      if (l.swinging && !inSwing) {
        l.swinging = false;
        this.landing(l, 0, vx, vz, cycle, brace, l.planted);
        l.foot.copy(l.planted);
        this.opts.onFootstep?.(l.planted, clamp(0.4 + v / (2 * this.k), 0.4, 1));
        continue;
      }
      if (l.swinging) {
        const sp = clamp(local / SWING, 0, 1);
        this.landing(l, (1 - sp) * cycle * SWING, vx, vz, cycle, brace, _v1);
        const e = smooth(sp);
        l.foot.lerpVectors(l.swingFrom, _v1, e);
        l.foot.y = THREE.MathUtils.lerp(l.swingFrom.y, _v1.y, e) + Math.sin(sp * Math.PI) * lift;
      } else l.foot.copy(l.planted);
      void state;
    }
  }

  private landing(l: LegRuntime, rem: number, vx: number, vz: number, cycle: number, brace: number, out: THREE.Vector3) {
    this.homeWorld(l, out, brace);
    const lead = rem + cycle * (1 - SWING) * 0.5;
    out.x += vx * lead;
    out.z += vz * lead;
    out.y = this.ground(out.x, out.z);
    return out;
  }

  // ---------------------------------------------------------------- body

  private updateBody(dt: number, state: SapperState): void {
    const h = this.height;
    const e = empCurves(this.empT);
    const lp = leapPose(this.leapT);
    let sum = 0;
    let fr = 0;
    let bk = 0;
    let lf = 0;
    let rt = 0;
    for (const l of this.legs) {
      const y = l.planted.y;
      sum += y;
      if (l.spec.front > 0) fr += y;
      else bk += y;
      if (l.spec.side < 0) lf += y;
      else rt += y;
    }
    if (this.engineAir) this.object.position.y = this.ground(this.object.position.x, this.object.position.z);
    else if (this.leapT < 0 || !lp.airborne) this.object.position.y = damp(this.object.position.y, (sum / 4) * 0.6 + this.ground(this.object.position.x, this.object.position.z) * 0.4, 8, dt);
    const tp = Math.atan2(bk / 2 - fr / 2, 0.9 * h);
    const tr = Math.atan2(lf / 2 - rt / 2, 0.8 * h);
    const moving = clamp(this.speed / (1.2 * this.k), 0, 1);
    // Weighty sway carrying the heavy dorsal coil: lags the diagonal gait.
    const sway = Math.sin(this.phase * Math.PI * 2) * 0.03 * h * moving;
    const bob = -Math.abs(Math.sin(this.phase * Math.PI * 2)) * 0.025 * h * moving;
    const breathe = Math.sin(this.time * 1.3) * 0.006 * h * (1 - moving);
    const crouch = -0.16 * h * this.braceAmount() - 0.2 * h * lp.crouch;
    // EMP charge: violent chassis vibration. Short circuit: erratic jerks.
    const vib = (e.charge * 0.012 + (state === 'SHORT_CIRCUIT' ? 0.01 : 0)) * h;
    const jx = (this.rand() - 0.5) * vib;
    const jy = (this.rand() - 0.5) * vib;
    this.lift = damp(this.lift, crouch, 10, dt);
    this.pitch = damp(this.pitch, tp + clamp(((this.speed - this.prevSpeed) / Math.max(dt, 1e-4)) * 0.02, -0.08, 0.08) - (lp.airborne ? 0.12 * (1 - lp.travel * 2) : 0), 6, dt);
    this.roll = damp(this.roll, tr + clamp(-this.yawRate * this.speed * 0.05, -0.12, 0.12) + sway / h * 0.6, 6, dt);
    this.body.position.set(sway + jx, this.bodyHeight + this.lift + bob + breathe + this.airY + jy, 0);
    this.body.rotation.set(this.pitch, 0, this.roll);
  }

  // ---------------------------------------------------------------- pose

  private solvePose(state: SapperState): void {
    for (const l of this.legs) {
      l.coxa.quaternion.copy(l.rest[0]);
      l.femur.quaternion.copy(l.rest[1]);
      l.tibia.quaternion.copy(l.rest[2]);
    }
    this.legs.forEach((l, i) => {
      const r = this.restFoot[i];
      if (l.footBone && r) l.footBone.quaternion.copy(r);
    });
    this.object.updateMatrixWorld(true);
    _up.set(0, 1, 0).applyQuaternion(worldQuat(this.body, _q0));
    for (const l of this.legs) {
      _t.copy(l.foot);
      if (state === 'SHORT_CIRCUIT' && Math.abs(l.twitch) > 0.01) _t.y += Math.abs(l.twitch) * 0.12 * this.height;
      this.solveLeg(l, _t);
      // Flat foot: keep the foot's rest orientation relative to the body heading (the Tripo
      // rig's rear-left foot bone points outward and twisted with the tibia otherwise).
      if (l.footBone) {
        l.footBone.parent?.updateMatrixWorld(true);
        worldQuat(l.footBone.parent!, _qp);
        _q0.copy(worldQuat(this.object, _q1)).multiply(l.footRel);
        l.footBone.quaternion.copy(_qp.invert().multiply(_q0));
        l.footBone.updateMatrixWorld(true);
      }
      if (Math.abs(l.twitch) > 0.01) rotateBoneWorld(l.tibia, _q0.setFromAxisAngle(_up, l.twitch * 0.5));
    }
  }

  private solveLeg(l: LegRuntime, target: THREE.Vector3): void {
    // End effector: the ankle, aimed so that the (rigid, flat) foot puts its claw on `target`.
    const useAnkle = l.footBone !== null;
    const effector = (out: THREE.Vector3): THREE.Vector3 =>
      useAnkle ? l.footBone!.getWorldPosition(out) : l.tibia.localToWorld(out.copy(l.spec.tipLocal));
    if (useAnkle) {
      target = _t2.copy(l.tipOffset).applyQuaternion(worldQuat(this.object, _qo)).negate().add(target);
    }
    l.coxa.getWorldPosition(_a);
    effector(_c);
    _v0.subVectors(_c, _a).projectOnPlane(_up);
    _v1.subVectors(target, _a).projectOnPlane(_up);
    if (_v0.lengthSq() > 1e-10 && _v1.lengthSq() > 1e-10) {
      _v0.normalize();
      _v1.normalize();
      let yaw = Math.acos(clamp(_v0.dot(_v1), -1, 1));
      if (_v3.crossVectors(_v0, _v1).dot(_up) < 0) yaw = -yaw;
      rotateBoneWorld(l.coxa, _q0.setFromAxisAngle(_up, clamp(yaw, -0.9, 0.9)));
    }
    l.femur.getWorldPosition(_a);
    l.tibia.getWorldPosition(_b);
    effector(_c);
    const lab = _a.distanceTo(_b);
    const lcb = _b.distanceTo(_c);
    const lat = clamp(_a.distanceTo(target), 0.001, lab + lcb - 1e-4);
    _v0.subVectors(_c, _a).normalize();
    _v1.subVectors(_b, _a).normalize();
    _v2.subVectors(_a, _b).normalize();
    _v3.subVectors(_c, _b).normalize();
    const acab0 = Math.acos(clamp(_v0.dot(_v1), -1, 1));
    const babc0 = Math.acos(clamp(_v2.dot(_v3), -1, 1));
    const acab1 = Math.acos(clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
    const babc1 = Math.acos(clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb), -1, 1));
    _axis.crossVectors(_v0, _v1);
    if (_axis.lengthSq() < 1e-12) _axis.crossVectors(_v0, _up);
    _axis.normalize();
    rotateBoneWorld(l.femur, _q0.setFromAxisAngle(_axis, acab1 - acab0));
    rotateBoneWorld(l.tibia, _q0.setFromAxisAngle(_axis, babc1 - babc0));
    l.femur.getWorldPosition(_a);
    effector(_c);
    _v0.subVectors(_c, _a).normalize();
    _v1.subVectors(target, _a).normalize();
    rotateBoneWorld(l.femur, _q0.setFromUnitVectors(_v0, _v1));
  }

  // ---------------------------------------------------------------- FX

  private updateFx(dt: number, state: SapperState): void {
    const e = empCurves(this.empT);
    const lp = leapPose(this.leapT);
    const short = state === 'SHORT_CIRCUIT';
    const flick = short ? (this.rand() < 0.35 ? 0.2 : 1.4) : 1;
    const base = 0.45 + clamp(this.speed / (2 * this.k), 0, 0.25);
    this.arcs.intensity = clamp(base + e.charge * 0.6 + e.burst * 0.5 + lp.crouch * 0.4 + (short ? 0.3 : 0), 0, 1);
    this.arcs.update(dt);
    this.arcs.object.visible = !short || this.rand() > 0.3;
    const pulse = 0.5 + 0.5 * Math.sin(this.time * (3 + e.charge * 18));
    this.glow = damp(this.glow, (2.2 + pulse * 0.8 + e.charge * 5 + e.burst * 3) * flick, 10, dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    for (const m of this.materials) m.emissiveIntensity = this.glow + (this.hitFlash > 0 ? 6 : 0);
    const h2 = this.height * this.height;
    this.coreLight.intensity = (2 + pulse * 1.5 + e.charge * 14 + e.burst * 10) * h2 * flick;
    this.dome.update(dt);
    // Eye (weak point): slow breathing glow, flare widens and brightens with the EMP charge.
    const wp = 0.5 + 0.5 * Math.sin(this.time * 2.3);
    // Sensor blink (like the Skitter's eye): short "winks" every 2-5 s (sometimes double),
    // fast alarm blinking while the EMP charges.
    this.blinkT -= dt;
    if (this.blinkT <= 0 && this.blinkLeft <= 0) {
      this.blinkLeft = this.rand() < 0.3 ? 2 : 1;
      this.blinkPhase = 0;
      this.blinkT = 1.6 + this.rand() * 2.6;
    }
    let lid = 1;
    if (this.blinkLeft > 0) {
      this.blinkPhase += dt;
      const t = this.blinkPhase / 0.2;
      lid = t < 1 ? 0.04 + 0.96 * Math.pow(Math.abs(Math.cos(t * Math.PI)), 0.6) : 1;
      if (t >= 1) {
        this.blinkLeft--;
        this.blinkPhase = -0.12; // gap before a second wink
      }
    }
    if (e.charge > 0.05) lid *= 0.35 + 0.65 * (Math.sin(this.time * (14 + e.charge * 26)) > 0 ? 1 : 0.15);
    const eye = (0.75 + 0.25 * wp) * lid * flick + e.burst * 0.8;
    this.weakLens.material.color.set(this.spec.coreColor).multiplyScalar(2.4 * eye + e.charge * 1.5);
    this.flareLevel = damp(this.flareLevel, 0.35 + e.charge * 0.9 + e.burst * 0.6 + lp.crouch * 0.3, 14, dt);
    const fw = this.weakBase * (6 + this.flareLevel * 9);
    this.weakFlare.scale.set(fw, fw * 0.25, 1);
    this.weakFlare.material.opacity = clamp(this.flareLevel, 0, 1) * Math.min(1, eye) * (short ? flick * 0.7 : 1);

    if (this.ramp && this.rampGlow && this.bayLight) {
      // Hinged at its bottom edge, lowers backwards to 50° (bible).
      const back = this.spec.forwardX > 0 ? -1 : 1;
      this.ramp.rotation.z = -back * this.ramp01 * ((50 * Math.PI) / 180);
      this.rampGlow.material.opacity = smooth(this.ramp01 * 1.5) * (0.8 + 0.2 * Math.sin(this.time * 7));
      this.bayLight.intensity = this.ramp01 * 6 * h2;
      const rm = (this.ramp.children[0] as THREE.Mesh).material as THREE.MeshPhysicalMaterial;
      rm.emissiveIntensity = this.ramp01 * 0.35;
    }
  }
}

/** Bind pose → static horde mesh at bible size (metres, -Z forward, feet on y = 0). */
function bakeHorde(template: THREE.Object3D, spec: VariantSpec, face: THREE.Vector3): { geometry: THREE.BufferGeometry; eyeHeight: number } {
  template.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(template);
  mesh.skeleton.update();
  const src = mesh.geometry;
  const pos = src.getAttribute('position');
  const out = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out.set([v.x, v.y, v.z], i * 3);
    box.expandByPoint(v);
  }
  const s = spec.height / (box.max.y - box.min.y);
  // Model forward ±X → -Z (the engine adds yaw + PI to instanced enemies).
  const f = spec.forwardX;
  for (let i = 0; i < pos.count; i++) {
    const x = out[i * 3]!;
    const y = out[i * 3 + 1]!;
    const z = out[i * 3 + 2]!;
    out[i * 3] = f * z * s;
    out[i * 3 + 1] = (y - box.min.y) * s;
    out[i * 3 + 2] = -f * x * s;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  const uv = src.getAttribute('uv');
  if (uv) g.setAttribute('uv', uv);
  const index = src.getIndex();
  if (index) g.setIndex(index);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return { geometry: g, eyeHeight: (face.y - box.min.y) * s };
}

const assets = new Map<SapperVariant, Promise<SapperAsset>>();

/** Loads and analyses a Sapper variant once per session (shared by the pool and the horde). */
export function loadTripoSapperAsset(variant: SapperVariant): Promise<SapperAsset> {
  let p = assets.get(variant);
  if (!p) {
    const spec = SAPPER_VARIANTS[variant];
    p = loadGltfFile(spec.url)
      .then((gltf) => {
        // The analysis mutates the template (foot surgery): it runs once on the cached scene.
        const template = gltf.scene;
        if (spec.mirrorFoot) mirrorFoot(template, spec.mirrorFoot.from, spec.mirrorFoot.to);
        const analysis = analyse(template, spec);
        const horde = bakeHorde(template, spec, analysis.face.point);
        const finished = cloneSkinned(template);
        const s = spec.height / analysis.box.getSize(new THREE.Vector3()).y;
        const [mat] = applyObsidianFinish(finished, { accent: spec.accent, worldScale: s, heightMeters: spec.height });
        return {
          variant,
          template,
          ...analysis,
          softTexture: softTexture(),
          hordeGeometry: horde.geometry,
          hordeMaterial: addInstanceTint(mat ?? new THREE.MeshStandardMaterial()),
          eyeHeight: horde.eyeHeight,
        };
      })
      .catch((err: unknown) => {
        assets.delete(variant); // allow a retry
        throw err;
      });
    assets.set(variant, p);
  }
  return p;
}

/** Helper for games: true while an EM dome centred at `center` covers `point`. */
export function insideEmp(center: THREE.Vector3, radius: number, point: THREE.Vector3): boolean {
  return radius > 0 && center.distanceTo(point) <= radius;
}
export { LEAP };
