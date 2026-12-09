import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGltfFile } from './enemyAssets';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { BROOD, SLAM_IMPACT_T, SLAM_PERIOD, clutchCycle, hatchOpening, slamCurves } from './couveuseLogic';

/**
 * COUVEUSE — Skitter Queen, Level-1 boss (Tripo PBR mesh + hexapod rig, violet signals).
 *
 * - Locomotion: hip yaw + analytical 2-bone IK on 6 legs, heavy alternating tripod gait,
 *   terrain-adaptive body, footstep callback (camera stomp shake, dust).
 * - SPAWN: braces wide, lifts the abdomen, opens the rear clam-shell brood bay (violet
 *   light + mist), releases a clutch of Skitters through `onSpawn`, closes.
 * - ATTACK (Tower Assault Slam): rears the front carapace high, overcharges the violet eye
 *   and reactors, slams the front legs + mandibles down → violet shockwave ring + `onSlam`.
 * - Height 8.3 m by default (bible: 1/3 of the 25 m Goliath, CEO decision 2026-11-29).
 *
 * World convention: 1 unit = 1 m, forward = +Z, up = +Y, pivot = bottom-centre ground contact.
 * The source GLB faces +X; the wrapper rotates it so the public object faces +Z.
 *
 * Game port (tranche B1): copy of the lab model (`protocole-aegis`) + an "engine interface"
 * section. In the game the engine walks the boss, times its clutches and slams
 * (`src/game/bossRules.ts`) and calls `syncExternalPose`; no point light (`castLight: false`).
 */

export type CouveuseState = 'IDLE' | 'WALK' | 'SWARM_RUN' | 'ATTACK' | 'FOLLOW_CURSOR' | 'SPAWN';
export type GroundHeightFn = (x: number, z: number) => number;

export const COUVEUSE_GLB = 'couveuse_rigged.glb';
/** Bible: L 13.0 × l 10.5 × H 8.3 m — exactly 1/3 of the 25 m Goliath. */
export const COUVEUSE_HEIGHT = 25 / 3;
export const COUVEUSE_VIOLET = 0xa855f7;

// ---------------------------------------------------------------------------
// Rig map (Tripo hexapod auto-rig, names are not anatomical). Established from the
// bind-pose joint positions. Model space: +X forward, +Y up, +Z = creature's right.
// ---------------------------------------------------------------------------

type LegId = 'L1' | 'L2' | 'L3' | 'R1' | 'R2' | 'R3';

interface LegDef {
  id: LegId;
  /** coxa (hip yaw), femur (IK upper), tibia (IK lower). Deeper bones ride along rigidly. */
  chain: readonly [string, string, string];
  /** Tripod group: 0 = L1 R2 L3, 1 = R1 L2 R3. */
  group: 0 | 1;
  side: -1 | 1;
  /** 0 front, 1 middle, 2 rear. */
  row: 0 | 1 | 2;
}

const LEG_DEFS: readonly LegDef[] = [
  { id: 'L1', chain: ['bone_9', 'tripo::1_Left_Limb_0', 'tripo::1_Left_Limb_1'], group: 0, side: -1, row: 0 },
  { id: 'L2', chain: ['bone_5', 'tripo::1_Right_Limb_0', 'tripo::1_Right_Limb_1'], group: 1, side: -1, row: 1 },
  { id: 'L3', chain: ['bone_1', 'bone_2', 'tripo::2_Left_Limb_0'], group: 0, side: -1, row: 2 },
  { id: 'R1', chain: ['bone_21', 'tripo::0_Left_Limb_0', 'tripo::0_Left_Limb_1'], group: 1, side: 1, row: 0 },
  { id: 'R2', chain: ['bone_17', 'tripo::0_Right_Limb_0', 'tripo::0_Right_Limb_1'], group: 0, side: 1, row: 1 },
  { id: 'R3', chain: ['bone_13', 'bone_14', 'bone_15'], group: 1, side: 1, row: 2 },
];

const BONE_HEAD = 'tripo::Spine_0';
const BONE_MANDIBLE_L = 'bone_26';
const BONE_MANDIBLE_R = 'bone_27';

const sanitize = (n: string): string => THREE.PropertyBinding.sanitizeNodeName(n);

function findBone(root: THREE.Object3D, name: string): THREE.Bone {
  const wanted = sanitize(name);
  let found: THREE.Bone | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.Bone).isBone && o.name === wanted) found = o as THREE.Bone;
  });
  if (!found) throw new Error(`[CouveuseModel] bone not found: ${name}`);
  return found;
}

function findSkinnedMesh(root: THREE.Object3D): THREE.SkinnedMesh {
  let mesh: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error('[CouveuseModel] no skinned mesh in asset');
  return mesh;
}

function isDescendantOrSelf(o: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Shared asset
// ---------------------------------------------------------------------------

export interface CouveuseAsset {
  readonly template: THREE.Object3D;
  /** Bind-pose bounds of the mesh, model space. */
  readonly box: THREE.Box3;
  readonly tipLocal: ReadonlyMap<LegId, THREE.Vector3>;
  /** Main optical eye in head-bone local space. */
  readonly eyeLocal: THREE.Vector3;
  /** Rear brood-bay frame, model space: centre of the opening + half sizes (y, z). */
  readonly hatch: { center: THREE.Vector3; ry: number; rz: number };
  readonly flareTexture: THREE.Texture;
  readonly softTexture: THREE.Texture;
}

function radialTexture(stops: [number, string][], size = 128): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [o, col] of stops) g.addColorStop(o, col);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function flareTexture(): THREE.Texture {
  const w = 256;
  const h = 64;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    const streak = ctx.createLinearGradient(0, 0, w, 0);
    streak.addColorStop(0, 'rgba(168,85,247,0)');
    streak.addColorStop(0.5, 'rgba(225,190,255,1)');
    streak.addColorStop(1, 'rgba(168,85,247,0)');
    ctx.fillStyle = streak;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(0, h / 2 - 2, w, 4);
    const core = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, h / 2);
    core.addColorStop(0, 'rgba(245,230,255,1)');
    core.addColorStop(0.25, 'rgba(192,38,211,0.8)');
    core.addColorStop(1, 'rgba(168,85,247,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = core;
    ctx.fillRect(w / 2 - h / 2, 0, h, h);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Strip of uneven violet-white sparks (u runs along the bay seal ring). */
function sparkStripTexture(): THREE.Texture {
  const w = 512;
  const h = 8;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = 'rgb(70,30,110)'; // dim base glow so the ring never fully disappears
    ctx.fillRect(0, 0, w, h);
    let s = 7;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 38; i++) {
      const x = rnd() * w;
      const len = 3 + rnd() * 22;
      const g = ctx.createLinearGradient(x - len, 0, x + len, 0);
      const a = 0.4 + rnd() * 0.6;
      g.addColorStop(0, 'rgba(200,140,255,0)');
      g.addColorStop(0.5, `rgba(245,225,255,${a})`);
      g.addColorStop(1, 'rgba(200,140,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - len, 0, len * 2, h);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Claw tips, eye and rear-bay frame from the skinned bind pose. */
function analyseRig(template: THREE.Object3D): Pick<CouveuseAsset, 'box' | 'tipLocal' | 'eyeLocal' | 'hatch'> {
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
    let bestW = -1;
    for (let c = 0; c < 4; c++) {
      const w = skinWeight.getComponent(i, c);
      if (w > bestW) {
        bestW = w;
        best = skinIndex.getComponent(i, c);
      }
    }
    dominant[i] = best;
    v.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    world[i * 3] = v.x;
    world[i * 3 + 1] = v.y;
    world[i * 3 + 2] = v.z;
    box.expandByPoint(v);
  }
  const P = (i: number, out: THREE.Vector3) => out.set(world[i * 3]!, world[i * 3 + 1]!, world[i * 3 + 2]!);

  // Leg claw tips: lowest vertex skinned to the tibia subtree.
  const tipLocal = new Map<LegId, THREE.Vector3>();
  for (const def of LEG_DEFS) {
    const tibia = findBone(template, def.chain[2]);
    const owned = new Set<number>();
    skeleton.bones.forEach((b, i) => {
      if (isDescendantOrSelf(b, tibia)) owned.add(i);
    });
    let lowest: THREE.Vector3 | null = null;
    for (let i = 0; i < pos.count; i++) {
      if (!owned.has(dominant[i] ?? -1)) continue;
      P(i, v);
      if (!lowest || v.y < lowest.y) lowest = v.clone();
    }
    if (!lowest) throw new Error(`[CouveuseModel] no vertices for leg ${def.id}`);
    tipLocal.set(def.id, tibia.worldToLocal(lowest));
  }

  // Body vertices = not skinned to any leg (femur/tibia subtrees).
  const legBones = new Set<number>();
  for (const def of LEG_DEFS) {
    const femur = findBone(template, def.chain[1]);
    skeleton.bones.forEach((b, i) => {
      if (isDescendantOrSelf(b, femur)) legBones.add(i);
    });
  }
  const size = box.getSize(new THREE.Vector3());

  // Eye: front-most body vertex near the midline, upper half of the body.
  const midY = box.min.y + size.y * 0.35;
  const eye = new THREE.Vector3(box.max.x, box.min.y + size.y * 0.55, 0);
  let bestX = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (legBones.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (Math.abs(v.z) > size.z * 0.03 || v.y < midY) continue;
    if (v.x > bestX) {
      bestX = v.x;
      eye.copy(v);
    }
  }
  const head = findBone(template, BONE_HEAD);
  const eyeLocal = head.worldToLocal(eye.clone());

  // Rear brood bay: rear-most body vertices near the midline, then the cross-section a
  // little forward of the tip gives the opening size.
  let rearX = Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (legBones.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (Math.abs(v.z) < size.z * 0.06 && v.y > midY * 0.8) rearX = Math.min(rearX, v.x);
  }
  const slice = size.x * 0.09;
  let ymin = Infinity;
  let ymax = -Infinity;
  let zmax = 0;
  for (let i = 0; i < pos.count; i++) {
    if (legBones.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (v.x > rearX + slice) continue;
    ymin = Math.min(ymin, v.y);
    ymax = Math.max(ymax, v.y);
    zmax = Math.max(zmax, Math.abs(v.z));
  }
  if (!Number.isFinite(rearX) || !Number.isFinite(ymin)) {
    rearX = box.min.x;
    ymin = box.min.y + size.y * 0.35;
    ymax = box.max.y * 0.9;
    zmax = size.z * 0.15;
  }
  const hatch = {
    center: new THREE.Vector3(rearX + slice * 0.18, (ymin + ymax) / 2, 0),
    // Doors cover most of the violet-painted rim, leaving a thin glowing seal around them.
    ry: ((ymax - ymin) / 2) * 0.87,
    rz: zmax * 0.83,
  };
  return { box, tipLocal, eyeLocal, hatch };
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

export interface CouveuseOptions {
  getGroundHeight?: GroundHeightFn;
  /** Total height in metres (default: bible 8.3 m). */
  height?: number;
  castShadow?: boolean;
  /** Eye and bay point lights (lab: on; the game lights through `cityLights`). */
  castLight?: boolean;
  seed?: number;
  /** Clutch released from the rear bay (SPAWN state). */
  onSpawn?: (count: number, couveuse: CouveuseModel) => void;
  /** A heavy foot hit the ground (strength 0..1) — camera stomp shake, dust. */
  onFootstep?: (position: THREE.Vector3, strength: number) => void;
  /** Tower-assault slam impact (world position of the strike). */
  onSlam?: (position: THREE.Vector3) => void;
}

export interface CouveuseParams {
  speedMultiplier: number;
  /** Peak foot lift as a fraction of the default (1 = 11 % of the height). */
  stepHeightScale: number;
  /** Skitters per clutch (bible: 10–15). */
  clutchSize: number;
  /** Seconds between clutches in SPAWN state. */
  clutchInterval: number;
}

interface LegRuntime {
  def: LegDef;
  coxa: THREE.Bone;
  femur: THREE.Bone;
  tibia: THREE.Bone;
  rest: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
  tipLocal: THREE.Vector3;
  home: THREE.Vector3;
  planted: THREE.Vector3;
  swingFrom: THREE.Vector3;
  swinging: boolean;
  foot: THREE.Vector3;
}

/** Speeds in metres / second at the default 8.3 m height (scaled with height). */
const SPEED: Record<CouveuseState, number> = {
  IDLE: 0,
  WALK: 1.7,
  SWARM_RUN: 4.2,
  ATTACK: 2.6,
  FOLLOW_CURSOR: 4.4,
  SPAWN: 0,
};
const SWING_FRACTION = 0.4;
const DUST_POOL = 8;

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _t = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _up = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _pos = new THREE.Vector3();

const clamp = THREE.MathUtils.clamp;
const damp = (cur: number, target: number, lambda: number, dt: number): number => THREE.MathUtils.damp(cur, target, lambda, dt);
const smooth = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

function worldQuat(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
  o.matrixWorld.decompose(_pos, out, _scale);
  return out;
}

function rotateBoneWorld(bone: THREE.Object3D, qWorld: THREE.Quaternion): void {
  const parent = bone.parent;
  if (!parent) return;
  worldQuat(parent, _qp);
  _q1.copy(_qp).invert().multiply(qWorld).multiply(_qp);
  bone.quaternion.premultiply(_q1);
  bone.updateMatrixWorld(true);
}

/** Engine-owned timers of one frame (driven mode, `syncExternalPose`). */
export interface CouveuseDrive {
  /** Time inside the clutch cycle (−1 = bay shut). */
  spawnT: number;
  /** Time inside the slam cycle (−1 = none). */
  slamT: number;
  /** The slam hits the ground this frame (ring + dust). */
  slamHit: boolean;
}

let sharedAsset: Promise<CouveuseAsset> | null = null;
/** Shared asset, decoded once per session (a failed load is retried on the next call). */
export function loadTripoCouveuseAsset(): Promise<CouveuseAsset> {
  sharedAsset ??= CouveuseModel.load().catch((err: unknown) => {
    sharedAsset = null;
    throw err;
  });
  return sharedAsset;
}

export class CouveuseModel {
  readonly object = new THREE.Group();
  readonly params: CouveuseParams = { speedMultiplier: 1, stepHeightScale: 1, clutchSize: 12, clutchInterval: 7 };
  readonly height: number;
  /** Uniform scale applied to the source mesh (model units → metres). */
  readonly scale: number;

  private readonly body = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly legs: LegRuntime[] = [];
  private readonly head: THREE.Bone;
  private readonly headRest = new THREE.Quaternion();
  private readonly mandibles: [THREE.Bone, THREE.Bone];
  private readonly mandibleRest: [THREE.Quaternion, THREE.Quaternion] = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly eyeLocal: THREE.Vector3;
  private readonly flare: THREE.Sprite;
  private readonly eyeLight: THREE.PointLight | null;
  private readonly bayLight: THREE.PointLight | null;
  private ground: GroundHeightFn;
  private readonly bodyHeight: number;
  private readonly strideMax: number;
  private readonly k: number; // height / 8.3 m
  private readonly onSpawn: CouveuseOptions['onSpawn'];
  private readonly onFootstep: CouveuseOptions['onFootstep'];
  private readonly onSlam: CouveuseOptions['onSlam'];
  private readonly rand: () => number;

  // brood bay
  private readonly bay = new THREE.Group();
  private readonly doorUpper = new THREE.Group();
  private readonly doorLower = new THREE.Group();
  private readonly portal: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private readonly portalRings: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly mist: THREE.Sprite[] = [];
  private readonly hatchCenter: THREE.Vector3;
  private readonly hatchR: number;
  private readonly bayGeometries: THREE.BufferGeometry[] = [];
  private trimMat: THREE.MeshBasicMaterial | null = null;
  private trimTex: THREE.Texture | null = null;
  private readonly bayMaterials: THREE.Material[] = [];

  // fx
  private readonly shock: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly dust: { s: THREE.Sprite; t: number }[] = [];
  private shockT = -1;
  /** World-space ground FX (slam ring, dust). */
  private readonly fxRoot = new THREE.Group();

  private target: THREE.Vector3 | null = null;
  private heading = 0;
  private speed = 0;
  private prevSpeed = 0;
  private yawRate = 0;
  private phase = 0;
  private time = 0;
  private slamT = -1;
  private inStrikeRange = true;
  private spawnT = -1;
  private hatchOpen = 0;
  private brace = 0;
  private pitch = 0;
  private roll = 0;
  private lift = 0;
  private groundY = 0;
  private terrainPitch = 0;
  private terrainRoll = 0;
  private glow = 2.4;
  private flareLevel = 0;
  private scanYaw = 0;
  private scanTarget = 0;
  private scanTimer = 0;
  private mandibleOpen = 0;
  private twitch = 0;
  private twitchTimer = 1;
  private hitFlash = 0;

  static async load(): Promise<CouveuseAsset> {
    const gltf = await loadGltfFile(COUVEUSE_GLB);
    const template = gltf.scene;
    return {
      template,
      ...analyseRig(template),
      flareTexture: flareTexture(),
      softTexture: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.35, 'rgba(255,255,255,0.45)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
    };
  }

  constructor(asset: CouveuseAsset, options: CouveuseOptions = {}) {
    this.ground = options.getGroundHeight ?? (() => 0);
    this.height = options.height ?? COUVEUSE_HEIGHT;
    this.k = this.height / COUVEUSE_HEIGHT;
    const size = asset.box.getSize(new THREE.Vector3());
    this.scale = this.height / size.y;
    this.onSpawn = options.onSpawn;
    this.onFootstep = options.onFootstep;
    this.onSlam = options.onSlam;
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
    mesh.receiveShadow = false;
    this.materials = applyObsidianFinish(model, { accent: 'violet', worldScale: this.scale, heightMeters: this.height });

    // Body pivot at the hip ring (centre of the coxa joints), so pitch / roll look natural.
    // Measured in model space, i.e. before the model is parented to the scaled group.
    model.updateMatrixWorld(true);
    let hipY = 0;
    for (const def of LEG_DEFS) hipY += findBone(model, def.chain[0]).getWorldPosition(_v0).y;
    hipY /= LEG_DEFS.length;
    this.bodyHeight = (hipY - asset.box.min.y) * this.scale;

    // object (ground pivot, heading) → body (bob/pitch/roll) → inner (orientation + scale) → model
    this.inner.rotation.y = -Math.PI / 2; // +X (source forward) → +Z
    this.inner.scale.setScalar(this.scale);
    this.inner.position.y = -asset.box.min.y * this.scale;
    this.inner.add(model);
    this.inner.position.y -= this.bodyHeight;
    this.body.position.y = this.bodyHeight;
    this.body.add(this.inner);
    this.object.add(this.body);
    this.object.name = 'Couveuse';
    this.object.updateMatrixWorld(true);

    for (const def of LEG_DEFS) {
      const coxa = findBone(model, def.chain[0]);
      const femur = findBone(model, def.chain[1]);
      const tibia = findBone(model, def.chain[2]);
      const tipLocal = asset.tipLocal.get(def.id)?.clone() ?? new THREE.Vector3();
      const home = this.object.worldToLocal(tibia.localToWorld(tipLocal.clone()));
      home.y = 0;
      home.x *= 1.05;
      this.legs.push({
        def,
        coxa,
        femur,
        tibia,
        rest: [coxa.quaternion.clone(), femur.quaternion.clone(), tibia.quaternion.clone()],
        tipLocal,
        home,
        planted: new THREE.Vector3(),
        swingFrom: new THREE.Vector3(),
        swinging: false,
        foot: new THREE.Vector3(),
      });
    }
    const reach = Math.max(...this.legs.map((l) => Math.hypot(l.home.x, l.home.z)));
    this.strideMax = reach * 0.42;

    this.head = findBone(model, BONE_HEAD);
    this.headRest.copy(this.head.quaternion);
    this.mandibles = [findBone(model, BONE_MANDIBLE_L), findBone(model, BONE_MANDIBLE_R)];
    this.mandibleRest[0].copy(this.mandibles[0].quaternion);
    this.mandibleRest[1].copy(this.mandibles[1].quaternion);
    this.eyeLocal = asset.eyeLocal.clone();

    // Eye flare + light
    this.flare = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: asset.flareTexture,
        color: COUVEUSE_VIOLET,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        opacity: 0.5,
      }),
    );
    this.flare.renderOrder = 10;
    this.object.add(this.flare);
    const castLight = options.castLight ?? true;
    this.eyeLight = castLight ? new THREE.PointLight(COUVEUSE_VIOLET, 0, 16 * this.k, 2) : null;
    if (this.eyeLight) this.object.add(this.eyeLight);

    // Brood bay (built in model space, rides with the body)
    this.hatchCenter = asset.hatch.center.clone();
    this.hatchR = Math.max(asset.hatch.ry, asset.hatch.rz);
    this.portal = this.buildBay(asset);
    this.bayLight = castLight ? new THREE.PointLight(COUVEUSE_VIOLET, 0, 22 * this.k, 2) : null;
    if (this.bayLight) {
      // Outside the opening, low: lights the ramp and the street behind, not the doors.
      this.bayLight.position.copy(this.hatchCenter).add(_v0.set(-this.hatchR * 3.2, -this.hatchR * 1.2, 0));
      this.inner.add(this.bayLight);
    }

    // Slam shockwave ring (world-space child of object, flat on the ground)
    const ringGeo = new THREE.RingGeometry(0.82, 1, 96);
    ringGeo.rotateX(-Math.PI / 2);
    this.shock = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xc026d3).multiplyScalar(3),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    this.shock.visible = false;
    this.shock.renderOrder = 5;

    // Footstep dust puffs
    for (let i = 0; i < DUST_POOL; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: asset.softTexture, color: 0x8d86a0, transparent: true, opacity: 0, depthWrite: false }),
      );
      s.visible = false;
      this.dust.push({ s, t: -1 });
    }

    this.placeAt(0, 0, 0);
  }

  /** Builds the rear clam-shell doors, the violet portal and the mist. */
  private buildBay(asset: CouveuseAsset): THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial> {
    const { center, ry, rz } = asset.hatch;
    const depth = ry * 0.32;
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0x15181f,
      metalness: 0.78,
      roughness: 0.34,
      clearcoat: 0.45,
      clearcoatRoughness: 0.28,
      emissive: COUVEUSE_VIOLET,
      emissiveIntensity: 0,
      side: THREE.DoubleSide,
    });
    // Seal trim: thin ring of drifting violet sparks (scrolling texture + flicker), not a flat band.
    const sparkTex = sparkStripTexture();
    sparkTex.wrapS = THREE.RepeatWrapping;
    sparkTex.repeat.set(3, 1);
    const trimMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(COUVEUSE_VIOLET).multiplyScalar(0.6),
      map: sparkTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.trimMat = trimMat;
    this.trimTex = sparkTex;
    this.bayMaterials.push(shellMat, trimMat);

    // Half-dome shells bulging towards -X: upper half (y ≥ 0) and lower half (y ≤ 0).
    const half = (upper: boolean) => {
      const g = new THREE.SphereGeometry(1, 28, 10, upper ? 0 : Math.PI, Math.PI, 0, Math.PI / 2);
      g.rotateX(-Math.PI / 2).rotateY(Math.PI / 2);
      g.scale(depth, ry, rz);
      this.bayGeometries.push(g);
      return g;
    };
    // Round tube ≈ 0.25 m thick at 8.3 m (the former band was ~0.9 m seen at an angle).
    const trimGeo = new THREE.TorusGeometry(1, 0.075, 8, 64, Math.PI);
    trimGeo.rotateY(Math.PI / 2);
    // Scale the depth too, otherwise the tube becomes a thick band seen at an angle.
    trimGeo.scale(Math.min(ry, rz), ry, rz);
    this.bayGeometries.push(trimGeo);

    // Upper door hinges at the top edge, lower door (ramp) at the bottom edge.
    const up = new THREE.Mesh(half(true), shellMat);
    up.position.y = -ry;
    const upTrim = new THREE.Mesh(trimGeo, trimMat);
    upTrim.position.y = -ry;
    upTrim.rotation.x = 0;
    this.doorUpper.add(up, upTrim);
    this.doorUpper.position.set(center.x, center.y + ry, 0);

    const lo = new THREE.Mesh(half(false), shellMat);
    lo.position.y = ry;
    const loTrim = new THREE.Mesh(trimGeo, trimMat);
    loTrim.position.y = ry;
    loTrim.rotation.x = Math.PI;
    this.doorLower.add(lo, loTrim);
    this.doorLower.position.set(center.x, center.y - ry, 0);

    // Violet portal (interior glow) + concentric containment ribs, flush with the rear.
    const portalGeo = new THREE.CircleGeometry(1, 40);
    portalGeo.rotateY(-Math.PI / 2);
    this.bayGeometries.push(portalGeo);
    const portal = new THREE.Mesh(
      portalGeo,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x7c2bd6).multiplyScalar(1.6),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    portal.scale.set(1, ry * 0.95, rz * 0.95);
    portal.position.set(center.x - depth * 0.08, center.y, 0);
    this.bayMaterials.push(portal.material);
    for (let i = 0; i < 3; i++) {
      const rg = new THREE.RingGeometry(0.9, 1, 40);
      rg.rotateY(-Math.PI / 2);
      this.bayGeometries.push(rg);
      const ring = new THREE.Mesh(
        rg,
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(0xe9d5ff).multiplyScalar(2.5),
          transparent: true,
          opacity: 0,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      const f = 0.75 - i * 0.22;
      ring.scale.set(1, ry * f, rz * f);
      ring.position.set(center.x - depth * (0.1 + i * 0.02), center.y, 0);
      this.bayMaterials.push(ring.material);
      this.portalRings.push(ring);
      this.bay.add(ring);
    }

    for (let i = 0; i < 7; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: asset.softTexture,
          color: 0xb57bff,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      this.bayMaterials.push(s.material);
      this.mist.push(s);
      this.bay.add(s);
    }

    this.bay.add(portal, this.doorUpper, this.doorLower);
    this.inner.add(this.bay);
    return portal;
  }

  // ---------------------------------------------------------------- API

  setTarget(point: THREE.Vector3 | null): void {
    if (point) (this.target ??= new THREE.Vector3()).copy(point);
    else this.target = null;
  }

  get position(): THREE.Vector3 {
    return this.object.position;
  }

  get currentHeading(): number {
    return this.heading;
  }

  /** Bay opening 0..1 (1 = doors wide open, ramp down). */
  get bayOpening(): number {
    return this.hatchOpen;
  }

  /** World position at the foot of the rear ramp, where Skitters land. */
  /**
   * E3b: terrain the legs plant on. A landing Couveuse walks on a virtual river bank (river
   * bed rising to the quay), so its own terrain following raises and tilts it out of the water.
   */
  setGroundHeight(fn: GroundHeightFn): void {
    this.ground = fn;
  }

  getSpawnPoint(out = new THREE.Vector3()): THREE.Vector3 {
    this.inner.localToWorld(out.copy(this.hatchCenter).add(_v3.set(-this.hatchR * 1.6, 0, 0)));
    out.y = this.ground(out.x, out.z);
    return out;
  }

  /** Teleports and re-plants every foot. */
  placeAt(x: number, z: number, heading = this.heading): void {
    this.heading = heading;
    this.speed = 0;
    this.prevSpeed = 0;
    this.groundY = this.ground(x, z);
    this.object.position.set(x, this.groundY, z);
    this.object.rotation.set(0, heading, 0);
    this.object.updateMatrixWorld(true);
    for (const leg of this.legs) {
      this.homeWorld(leg, leg.planted);
      leg.foot.copy(leg.planted);
      leg.swinging = false;
    }
  }

  update(dt: number, state: CouveuseState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    this.ensureFxParented();
    this.steer(dt, state);
    this.updateCycles(dt, state);
    this.updateGait(dt, state);
    this.updateBody(dt, state);
    this.solvePose();
    this.updateFx(dt, state);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const g of this.bayGeometries) g.dispose();
    for (const m of this.bayMaterials) m.dispose();
    this.trimTex?.dispose();
    this.flare.material.dispose();
    this.shock.geometry.dispose();
    this.shock.material.dispose();
    for (const d of this.dust) {
      d.s.material.dispose();
      d.s.removeFromParent();
    }
    this.shock.removeFromParent();
    this.eyeLight?.dispose();
    this.bayLight?.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  /** Ground FX live in world space: in `fxWorldGroup`, or next to the object in the lab. */
  private ensureFxParented(): void {
    if (this.shock.parent === this.fxRoot) return;
    this.fxRoot.add(this.shock);
    for (const d of this.dust) this.fxRoot.add(d.s);
    if (!this.fxRoot.parent) this.object.parent?.add(this.fxRoot);
  }

  // ---------------------------------------------------------------- engine interface

  get group(): THREE.Group {
    return this.object;
  }
  /** World-space ground FX (slam ring, dust): added to the scene next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  /** World position of the violet eye (bible weak point). */
  getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    return this.head.localToWorld(out.copy(this.eyeLocal));
  }
  /**
   * Body centre height above the ground pivot and eye position relative to the pivot,
   * measured at rest facing +Z (engine hit volumes, `bossHitVolumes`).
   */
  measureHitFrame(): { centerY: number; eye: THREE.Vector3 } {
    this.placeAt(0, 0, 0);
    this.solvePose();
    const eye = this.getWeakPointWorldPosition(new THREE.Vector3());
    // The pivot is the bottom-centre ground contact and `height` the mesh's full height
    return { centerY: this.height / 2, eye };
  }
  /** Clears every transient effect (new boss). */
  resetFx(): void {
    this.slamT = -1;
    this.spawnT = -1;
    this.hatchOpen = 0;
    this.brace = 0;
    this.lift = 0;
    this.hitFlash = 0;
    this.shockT = -1;
    this.shock.visible = false;
    for (const d of this.dust) {
      d.t = -1;
      d.s.visible = false;
    }
  }
  /**
   * Driven mode: the engine walks the boss (position, heading) and owns the clutch and slam
   * timers (`stepCouveuse`); the model derives its gait from the real motion, opens its
   * bay from `spawnT`, rears up from `slamT` and plays the slam ring on `slamHit`.
   */
  syncExternalPose(x: number, z: number, yaw: number, dt: number, drive: CouveuseDrive): void {
    dt = Math.min(dt, 1 / 20);
    if (dt <= 0) return;
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    this.ensureFxParented();
    const pos = this.object.position;
    const moved = Math.hypot(x - pos.x, z - pos.z);
    const turn = wrapAngle(yaw - this.heading);
    this.yawRate = damp(this.yawRate, turn / dt, 6, dt);
    this.heading = wrapAngle(yaw);
    this.prevSpeed = this.speed;
    this.speed = damp(this.speed, moved / dt, 8, dt);
    pos.x = x;
    pos.z = z;
    this.object.rotation.y = this.heading;

    const state: CouveuseState = drive.spawnT >= 0 ? 'SPAWN' : drive.slamT >= 0 ? 'ATTACK' : 'WALK';
    this.slamT = drive.slamT;
    if (drive.slamHit) this.slamImpact();
    this.spawnT = drive.spawnT;
    this.hatchOpen = drive.spawnT >= 0 ? hatchOpening(drive.spawnT) : damp(this.hatchOpen, 0, 3, dt);
    const bracing = state === 'SPAWN' || (this.slamT >= 0 && this.slamT < SLAM_IMPACT_T + 0.4);
    this.brace = damp(this.brace, bracing ? 1 : 0, 3, dt);

    this.updateGait(dt, state);
    this.updateBody(dt, state);
    this.solvePose();
    this.updateFx(dt, state);
  }

  // ---------------------------------------------------------------- locomotion

  private steer(dt: number, state: CouveuseState): void {
    let desiredSpeed = 0;
    let desiredHeading = this.heading;
    const pos = this.object.position;
    const arrive = 5 * this.k;
    const busy = state === 'SPAWN' || (this.slamT >= 0 && this.slamT < SLAM_IMPACT_T + 0.2);
    if (this.target) {
      const dx = this.target.x - pos.x;
      const dz = this.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.1) desiredHeading = Math.atan2(dx, dz);
      if (state === 'WALK' || state === 'SWARM_RUN') desiredSpeed = SPEED[state] * clamp((dist - arrive * 0.3) / arrive, 0, 1);
      else if (state === 'FOLLOW_CURSOR') desiredSpeed = clamp((dist - arrive) * 0.7, 0, SPEED.FOLLOW_CURSOR);
      else if (state === 'ATTACK') desiredSpeed = SPEED.ATTACK * clamp((dist - arrive * 1.1) / arrive, 0, 1);
      if (dist < arrive * 0.3 && state !== 'ATTACK') desiredHeading = this.heading;
      // Strike range: the front claws reach ~1.4× the arrive radius ahead; must also face it.
      this.inStrikeRange = dist < arrive * 1.6 && Math.abs(wrapAngle(desiredHeading - this.heading)) < 0.35;
    } else {
      this.inStrikeRange = true;
    }
    if (busy) desiredSpeed = 0;
    desiredSpeed *= this.params.speedMultiplier * this.k;

    const turnRate = state === 'SWARM_RUN' ? 1.1 : 0.8;
    const err = wrapAngle(desiredHeading - this.heading);
    const turn = clamp(err, -turnRate * dt, turnRate * dt) * (busy && state === 'SPAWN' ? 0 : 1);
    this.heading = wrapAngle(this.heading + turn);
    this.yawRate = damp(this.yawRate, turn / Math.max(dt, 1e-4), 6, dt);

    desiredSpeed *= clamp(Math.cos(err) * 1.25, 0.1, 1);
    const accel = 2.2 * this.k;
    this.prevSpeed = this.speed;
    this.speed = Math.max(0, this.speed + clamp(desiredSpeed - this.speed, -accel * 1.6 * dt, accel * dt));

    pos.x += Math.sin(this.heading) * this.speed * dt;
    pos.z += Math.cos(this.heading) * this.speed * dt;
    this.object.rotation.y = this.heading;
  }

  private homeWorld(leg: LegRuntime, out: THREE.Vector3): THREE.Vector3 {
    // Braced stance (SPAWN / slam) spreads the legs outward.
    const spread = 1 + this.brace * 0.14;
    out.set(leg.home.x * spread, 0, leg.home.z * (1 + this.brace * 0.06));
    this.object.localToWorld(out);
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private updateGait(dt: number, state: CouveuseState): void {
    const v = this.speed;
    const stride = clamp(0.55 * this.k + v * 0.32, 0.4 * this.k, this.strideMax);

    let worst = 0;
    let airborne = false;
    for (const leg of this.legs) {
      this.homeWorld(leg, _v0);
      worst = Math.max(worst, Math.hypot(leg.planted.x - _v0.x, leg.planted.z - _v0.z));
      airborne ||= leg.swinging;
    }
    const settle = worst > 0.35 * this.k || Math.abs(this.yawRate) > 0.08;
    const cycleRate = v > 0.05 ? Math.max(v / (stride * 2), 0.55) : settle || airborne ? 0.7 : 0;
    this.phase = (this.phase + cycleRate * dt) % 1;

    const cycle = cycleRate > 0 ? 1 / cycleRate : 1.4;
    const swingTime = cycle * SWING_FRACTION;
    const vx = Math.sin(this.heading) * v;
    const vz = Math.cos(this.heading) * v;
    const lift =
      0.11 * this.height * this.params.stepHeightScale * (state === 'SWARM_RUN' ? 0.8 : 1) * (0.35 + 0.65 * Math.min(1, v / (1.5 * this.k) + (settle ? 0.4 : 0)));
    const strength = clamp(0.35 + v / (4 * this.k), 0.35, 1);

    for (const leg of this.legs) {
      const local = (this.phase - leg.def.group * 0.5 + 4) % 1;
      const inSwing = local < SWING_FRACTION && (cycleRate > 0 || leg.swinging);
      if (inSwing && !leg.swinging) {
        leg.swinging = true;
        leg.swingFrom.copy(leg.planted);
      }
      if (leg.swinging && !inSwing) {
        leg.swinging = false;
        this.landingTarget(leg, 0, vx, vz, cycle, leg.planted);
        leg.foot.copy(leg.planted);
        this.footstep(leg.planted, strength * (leg.def.row === 1 ? 0.8 : 1));
        continue;
      }
      if (leg.swinging) {
        const sp = clamp(local / SWING_FRACTION, 0, 1);
        this.landingTarget(leg, (1 - sp) * swingTime, vx, vz, cycle, _v1);
        // Heavy feel: slow lift, quick stab down at the end of the swing.
        const e = smooth(Math.pow(sp, 1.15));
        leg.foot.lerpVectors(leg.swingFrom, _v1, e);
        leg.foot.y = THREE.MathUtils.lerp(leg.swingFrom.y, _v1.y, e) + Math.sin(Math.pow(sp, 0.8) * Math.PI) * lift;
      } else {
        leg.foot.copy(leg.planted);
      }
    }
  }

  private landingTarget(leg: LegRuntime, remaining: number, vx: number, vz: number, cycle: number, out: THREE.Vector3): THREE.Vector3 {
    this.homeWorld(leg, out);
    const lead = remaining + cycle * (1 - SWING_FRACTION) * 0.5;
    out.x += vx * lead;
    out.z += vz * lead;
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private footstep(p: THREE.Vector3, strength: number): void {
    this.onFootstep?.(p, strength);
    // recycle the oldest dust puff
    let slot = this.dust[0]!;
    for (const d of this.dust) if (d.t < 0 || d.t > slot.t) slot = d;
    slot.t = 0;
    slot.s.position.copy(p);
    slot.s.position.y += 0.3 * this.k;
    slot.s.visible = true;
    (slot.s.material as THREE.SpriteMaterial).opacity = 0.32 * strength;
  }

  // ---------------------------------------------------------------- cycles (slam, brood)

  private updateCycles(dt: number, state: CouveuseState): void {
    // Tower-assault slam: loops while ATTACK, finishes its current cycle otherwise.
    const before = this.slamT;
    if (state === 'ATTACK' && (this.slamT >= 0 || this.inStrikeRange)) {
      // Charge first; once in range, slam repeatedly (each cycle runs to its end).
      if (this.slamT < 0) this.slamT = 0;
      else if (this.slamT + dt >= SLAM_PERIOD && !this.inStrikeRange) this.slamT = -1;
      else this.slamT = (this.slamT + dt) % SLAM_PERIOD;
    } else if (this.slamT >= 0) {
      this.slamT += dt;
      if (this.slamT >= SLAM_PERIOD) this.slamT = -1;
    }
    const wrapped = before >= 0 && this.slamT >= 0 && this.slamT < before;
    if (before >= 0 && this.slamT >= 0 && ((before < SLAM_IMPACT_T && this.slamT >= SLAM_IMPACT_T) || (wrapped && SLAM_IMPACT_T <= this.slamT))) {
      this.slamImpact();
    }

    // Brood bay: clutch cycle while SPAWN; doors close when leaving it.
    const cycle = clutchCycle(this.params.clutchInterval);
    if (state === 'SPAWN') {
      const prev = this.spawnT;
      this.spawnT = prev < 0 ? 0 : (prev + dt) % cycle;
      const crossed = prev >= 0 && ((prev < BROOD.open && this.spawnT >= BROOD.open) || (this.spawnT < prev && this.spawnT >= BROOD.open));
      if (crossed || (prev < 0 && BROOD.open <= 0)) this.onSpawn?.(Math.max(1, Math.round(this.params.clutchSize)), this);
      this.hatchOpen = hatchOpening(this.spawnT);
    } else {
      this.spawnT = -1;
      this.hatchOpen = damp(this.hatchOpen, 0, 3, dt);
    }
    const bracing = state === 'SPAWN' || (this.slamT >= 0 && this.slamT < SLAM_IMPACT_T + 0.4);
    this.brace = damp(this.brace, bracing ? 1 : 0, 3, dt);
  }

  private slamImpact(): void {
    // Strike point: between the two front feet, just ahead of the head.
    _v0.set(0, 0, 0);
    let n = 0;
    for (const leg of this.legs) {
      if (leg.def.row !== 0) continue;
      _v0.add(leg.foot);
      n++;
    }
    _v0.divideScalar(Math.max(1, n));
    _v0.y = this.ground(_v0.x, _v0.z);
    this.shockT = 0;
    this.shock.position.copy(_v0);
    this.shock.position.y += 0.08;
    this.shock.visible = true;
    this.onSlam?.(_v0.clone());
    for (const leg of this.legs) if (leg.def.row === 0) this.footstep(leg.foot, 1);
  }

  // ---------------------------------------------------------------- body

  private updateBody(dt: number, state: CouveuseState): void {
    const k = this.k;
    const accel = (this.speed - this.prevSpeed) / Math.max(dt, 1e-4);
    const { rear, strike } = slamCurves(this.slamT);

    let sum = 0;
    let front = 0;
    let back = 0;
    let left = 0;
    let right = 0;
    let nf = 0;
    let nb = 0;
    let nl = 0;
    let nr = 0;
    for (const leg of this.legs) {
      const y = leg.planted.y;
      sum += y;
      if (leg.def.row === 0) {
        front += y;
        nf++;
      } else if (leg.def.row === 2) {
        back += y;
        nb++;
      }
      if (leg.def.side < 0) {
        left += y;
        nl++;
      } else {
        right += y;
        nr++;
      }
    }
    const center = this.ground(this.object.position.x, this.object.position.z);
    this.groundY = damp(this.groundY, (sum / this.legs.length) * 0.6 + center * 0.4, 5, dt);
    this.object.position.y = this.groundY;
    const spanZ = 6 * k;
    const spanX = 7 * k;
    this.terrainPitch = damp(this.terrainPitch, Math.atan2(back / Math.max(1, nb) - front / Math.max(1, nf), spanZ), 4, dt);
    this.terrainRoll = damp(this.terrainRoll, Math.atan2(left / nl - right / nr, spanX), 4, dt);

    const moving = clamp(this.speed / (1.5 * k), 0, 1);
    const running = state === 'SWARM_RUN';
    // Heavy bob: one dip per tripod landing, breathing at rest.
    const bob = -Math.abs(Math.sin(this.phase * Math.PI * 2)) * 0.09 * k * moving * (running ? 1.3 : 1);
    const breathe = Math.sin(this.time * 0.9) * 0.05 * k * (1 - moving) * (1 - this.brace * 0.5);
    const crouch = -this.brace * 0.55 * k - (running ? 0.25 * k : 0);
    this.lift = damp(this.lift, crouch + rear * 1.6 * k - strike * 0.7 * k, rear > 0 || strike > 0 ? 7 : 4, dt);

    const accelPitch = clamp(accel * 0.03, -0.08, 0.08);
    const bank = clamp(-this.yawRate * this.speed * 0.05, -0.12, 0.12);
    // SPAWN: abdomen lifts (nose slightly down). Slam: front rears up, then crashes down.
    const spawnTilt = state === 'SPAWN' ? 0.09 * smooth(this.hatchOpen * 2) : 0;
    this.pitch = damp(this.pitch, accelPitch + spawnTilt - rear * 0.5 + strike * 0.16 + this.terrainPitch, rear > 0 || strike > 0 ? 9 : 4, dt);
    this.roll = damp(this.roll, bank + this.terrainRoll, 4, dt);

    this.body.position.set(0, this.bodyHeight + this.lift + bob + breathe, (-rear * 0.6 + strike * 0.9) * k);
    this.body.rotation.set(this.pitch, 0, this.roll);
  }

  // ---------------------------------------------------------------- IK

  private solvePose(): void {
    for (const leg of this.legs) {
      leg.coxa.quaternion.copy(leg.rest[0]);
      leg.femur.quaternion.copy(leg.rest[1]);
      leg.tibia.quaternion.copy(leg.rest[2]);
    }
    this.head.quaternion.copy(this.headRest);
    this.mandibles[0].quaternion.copy(this.mandibleRest[0]);
    this.mandibles[1].quaternion.copy(this.mandibleRest[1]);
    this.object.updateMatrixWorld(true);

    _up.set(0, 1, 0).applyQuaternion(worldQuat(this.body, _q0));
    const { rear, strike } = slamCurves(this.slamT);
    const k = this.k;

    for (const leg of this.legs) {
      _t.copy(leg.foot);
      if (leg.def.row === 0 && (rear > 0 || strike > 0)) {
        // Front legs: lifted high and forward during the rear-up, stabbed down on the slam.
        _v2.set(leg.home.x * 0.7, (3.4 * rear) * k, leg.home.z + (1.2 * rear + 2.2 * strike) * k);
        this.object.localToWorld(_v2);
        if (strike > 0 && rear === 0) _v2.y = THREE.MathUtils.lerp(this.ground(_v2.x, _v2.z), _v2.y, 1 - strike);
        _t.lerp(_v2, Math.max(rear, strike * 0.9));
      }
      this.solveLeg(leg, _t);
    }

    _q0.setFromAxisAngle(_up, this.scanYaw);
    rotateBoneWorld(this.head, _q0);
    const open = this.mandibleOpen + this.twitch;
    _q0.setFromAxisAngle(_up, open * 0.5);
    rotateBoneWorld(this.mandibles[0], _q0);
    _q0.setFromAxisAngle(_up, -open * 0.5);
    rotateBoneWorld(this.mandibles[1], _q0);
  }

  private solveLeg(leg: LegRuntime, target: THREE.Vector3): void {
    leg.coxa.getWorldPosition(_a);
    leg.tibia.localToWorld(_c.copy(leg.tipLocal));
    _v0.subVectors(_c, _a).projectOnPlane(_up);
    _v1.subVectors(target, _a).projectOnPlane(_up);
    if (_v0.lengthSq() > 1e-8 && _v1.lengthSq() > 1e-8) {
      _v0.normalize();
      _v1.normalize();
      let yaw = Math.acos(clamp(_v0.dot(_v1), -1, 1));
      if (_v3.crossVectors(_v0, _v1).dot(_up) < 0) yaw = -yaw;
      rotateBoneWorld(leg.coxa, _q0.setFromAxisAngle(_up, clamp(yaw, -0.9, 0.9)));
    }

    leg.femur.getWorldPosition(_a);
    leg.tibia.getWorldPosition(_b);
    leg.tibia.localToWorld(_c.copy(leg.tipLocal));
    const lab = _a.distanceTo(_b);
    const lcb = _b.distanceTo(_c);
    const lat = clamp(_a.distanceTo(target), 0.01, lab + lcb - 1e-3);

    _v0.subVectors(_c, _a).normalize();
    _v1.subVectors(_b, _a).normalize();
    _v2.subVectors(_a, _b).normalize();
    _v3.subVectors(_c, _b).normalize();
    const acab0 = Math.acos(clamp(_v0.dot(_v1), -1, 1));
    const babc0 = Math.acos(clamp(_v2.dot(_v3), -1, 1));
    const acab1 = Math.acos(clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
    const babc1 = Math.acos(clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb), -1, 1));

    _axis.crossVectors(_v0, _v1);
    if (_axis.lengthSq() < 1e-10) _axis.crossVectors(_v0, _up);
    _axis.normalize();
    rotateBoneWorld(leg.femur, _q0.setFromAxisAngle(_axis, acab1 - acab0));
    rotateBoneWorld(leg.tibia, _q0.setFromAxisAngle(_axis, babc1 - babc0));

    leg.femur.getWorldPosition(_a);
    leg.tibia.localToWorld(_c.copy(leg.tipLocal));
    _v0.subVectors(_c, _a).normalize();
    _v1.subVectors(target, _a).normalize();
    rotateBoneWorld(leg.femur, _q0.setFromUnitVectors(_v0, _v1));
  }

  // ---------------------------------------------------------------- FX

  private updateFx(dt: number, state: CouveuseState): void {
    const { rear, strike } = slamCurves(this.slamT);
    const charge = Math.max(rear, strike * 0.8);
    const k = this.k;

    // Violet seams and side reactors: slow brooding pulse, overcharge on the slam.
    const pulse = 0.5 + 0.5 * Math.sin(this.time * (state === 'IDLE' ? 1.1 : 2.4 + this.speed * 0.4));
    const base = state === 'SWARM_RUN' ? 3.6 : 2.6;
    this.glow = damp(this.glow, base + pulse * 0.9 + charge * 5 + this.hatchOpen * 1.2, 8, dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    for (const m of this.materials) m.emissiveIntensity = this.glow + (this.hitFlash > 0 ? 6 : 0);

    // Eye scan.
    this.scanTimer -= dt;
    if (this.scanTimer <= 0) {
      this.scanTimer = 1 + this.rand() * 2.2;
      this.scanTarget = state === 'IDLE' || state === 'SPAWN' ? (this.rand() - 0.5) * 0.5 : (this.rand() - 0.5) * 0.12;
    }
    this.scanYaw = damp(this.scanYaw, charge > 0 ? 0 : this.scanTarget, 4, dt);

    // Mandibles: spread wide on the slam, slow twitches otherwise.
    this.mandibleOpen = damp(this.mandibleOpen, rear * 0.8 + strike * 1.1, 8, dt);
    this.twitchTimer -= dt;
    if (this.twitchTimer <= 0) {
      this.twitchTimer = 0.5 + this.rand() * (state === 'IDLE' ? 2.4 : 1.2);
      this.twitch = (this.rand() - 0.3) * 0.22;
    }
    this.twitch = damp(this.twitch, 0, 5, dt);

    // Eye flare + light.
    this.flareLevel = damp(this.flareLevel, 0.4 + charge * 1.4 + this.hatchOpen * 0.2, 10, dt);
    this.head.localToWorld(_v0.copy(this.eyeLocal));
    this.object.worldToLocal(_v0);
    this.flare.position.copy(_v0);
    this.flare.position.z += 0.06 * k;
    const fw = (2.6 + this.flareLevel * 3.5) * k;
    this.flare.scale.set(fw, fw * 0.24, 1);
    this.flare.material.opacity = clamp(this.flareLevel, 0, 1);
    if (this.eyeLight) {
      this.eyeLight.position.set(_v0.x, _v0.y * 0.6, _v0.z + 1.2 * k);
      this.eyeLight.intensity = (30 + charge * 220) * k * k;
    }

    // Brood bay.
    const o = this.hatchOpen;
    this.doorUpper.rotation.z = -o * 1.75;
    this.doorLower.rotation.z = o * 2.35;
    this.portal.material.opacity = smooth(o * 1.6);
    this.portal.visible = o > 0.001;
    this.portalRings.forEach((r, i) => {
      r.material.opacity = smooth(o * 1.6) * (0.55 + 0.45 * Math.sin(this.time * 5 - i * 1.3));
      r.visible = o > 0.001;
    });
    if (this.bayLight) this.bayLight.intensity = o * 140 * k * k * (0.85 + 0.15 * Math.sin(this.time * 9));
    // Bay seal: sparks drift along the ring and flicker; brighter when the doors are open.
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 17.3) * Math.sin(this.time * 7.1 + 1.3);
    this.trimMat?.color.set(COUVEUSE_VIOLET).multiplyScalar((0.7 + 0.3 * pulse + o * 1.4) * flicker);
    if (this.trimTex) this.trimTex.offset.x = (this.time * 0.11) % 1;
    this.mist.forEach((s, i) => {
      const t = (this.time * 0.45 + i / this.mist.length) % 1;
      s.visible = o > 0.02;
      s.position.copy(this.hatchCenter);
      s.position.x -= this.hatchR * (0.2 + t * 1.6);
      s.position.y += this.hatchR * (t * 0.9 + 0.2 * Math.sin(i * 2.1));
      s.position.z += this.hatchR * 0.6 * Math.sin(i * 1.7 + this.time * 0.3);
      const sz = this.hatchR * (0.8 + t * 2.2);
      s.scale.set(sz, sz, 1);
      s.material.opacity = o * 0.22 * Math.sin(t * Math.PI);
    });

    // Shockwave ring.
    if (this.shockT >= 0) {
      this.shockT += dt;
      const t = this.shockT / 1.1;
      if (t >= 1) {
        this.shockT = -1;
        this.shock.visible = false;
      } else {
        const r = (2 + 26 * smooth(Math.pow(t, 0.6))) * k;
        this.shock.scale.setScalar(r);
        this.shock.material.opacity = 1 - t;
      }
    }

    // Dust puffs.
    for (const d of this.dust) {
      if (d.t < 0) continue;
      d.t += dt;
      const t = d.t / 1.3;
      if (t >= 1) {
        d.t = -1;
        d.s.visible = false;
        continue;
      }
      const sz = (1.2 + t * 3.2) * k;
      d.s.scale.set(sz, sz * 0.6, 1);
      d.s.position.y += dt * 0.6 * k;
      const mat = d.s.material as THREE.SpriteMaterial;
      mat.opacity = Math.max(0, mat.opacity - dt * 0.3);
    }
  }
}
