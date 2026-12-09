import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadEnemyGltf } from './enemyAssets';
import { addInstanceTint } from './tripoHorde';
import { SKITTER_SLAM_PERIOD, skitterGaitState, skitterSlamCurves } from './tripoSkitterLogic';

/**
 * SKITTER (Tripo) — robotic spider from the OBSIDIAN bible (2.8 × 2.4 × 1.6 m, 30 HP).
 * Tripo PBR mesh + hexapod auto-rig, procedural locomotion: analytical 2-bone IK on 6 legs,
 * alternating tripod gait, terrain-adaptive body, eye flare, mandibles.
 *
 * Ported from `protocole-aegis/src/entities/SkitterModel.ts` (asset lab). Differences:
 *  - the game ENGINE drives it (`syncExternalPose`, same signature as the procedural
 *    `SkitterModel`): position, velocity and heading come from the simulation, the model
 *    only animates (gait cadence from the real ground speed, body, IK, FX);
 *  - the GLB comes from the shared cache (`enemyAssets.ts`);
 *  - the asset also bakes a static horde mesh (bind pose, -Z forward, ground pivot) for the
 *    instanced swarm layer, with a material where the instance colour is an emissive tint
 *    (hit flash / EMP / FLIR) instead of a multiplier on the albedo.
 *
 * World convention: 1 unit = 1 m, forward = +Z, up = +Y, pivot = ground contact.
 */

export type GroundHeightFn = (x: number, z: number) => number;
export type SkitterVisualMode = 'full' | 'skip-heavy' | 'hidden';

/** Bible bounds (metres). */
export const TRIPO_SKITTER_BOUNDS = { length: 2.8, width: 2.4, height: 1.6 } as const;

// Rig map (Tripo hexapod auto-rig, established from bind-pose joint positions).
type LegId = 'L1' | 'R1' | 'L2' | 'R2' | 'L3' | 'R3';
interface LegDef {
  id: LegId;
  chain: readonly [string, string, string];
  group: 0 | 1;
  side: -1 | 1;
  palp: boolean;
  front: boolean;
}
const LEG_DEFS: readonly LegDef[] = [
  { id: 'L1', chain: ['tripo::2_Right_Limb_0', 'tripo::2_Right_Limb_1', 'tripo::2_Right_Limb_2'], group: 0, side: -1, palp: true, front: true },
  { id: 'R1', chain: ['tripo::Spine_0', 'bone_12', 'bone_13'], group: 1, side: 1, palp: true, front: true },
  { id: 'L2', chain: ['tripo::0_Left_Limb_0', 'tripo::0_Left_Limb_1', 'tripo::0_Left_Limb_2'], group: 1, side: -1, palp: false, front: true },
  { id: 'R2', chain: ['tripo::2_Left_Limb_0', 'tripo::2_Left_Limb_1', 'tripo::2_Left_Limb_2'], group: 0, side: 1, palp: false, front: true },
  { id: 'L3', chain: ['tripo::0_Right_Limb_0', 'tripo::0_Right_Limb_1', 'tripo::0_Right_Limb_2'], group: 0, side: -1, palp: false, front: false },
  { id: 'R3', chain: ['tripo::1_Left_Limb_0', 'tripo::1_Left_Limb_1', 'tripo::1_Left_Limb_2'], group: 1, side: 1, palp: false, front: false },
];
const BONE_HEAD = 'tripo::1_Right_Limb_0';
const BONE_MANDIBLE_L = 'bone_22';
const BONE_MANDIBLE_R = 'bone_23';

const sanitize = (n: string): string => THREE.PropertyBinding.sanitizeNodeName(n);

export interface TripoSkitterAsset {
  readonly template: THREE.Object3D;
  /** Uniform scale that fits the mesh inside the bible bounds. */
  readonly fitScale: number;
  readonly tipLocal: ReadonlyMap<LegId, THREE.Vector3>;
  /** Main optical eye in head-bone local space (weak point). */
  readonly eyeLocal: THREE.Vector3;
  readonly emissiveMap: THREE.Texture | null;
  readonly flareTexture: THREE.Texture;
  /** Static bind-pose mesh for the instanced horde: metres, -Z forward, feet on y = 0. */
  readonly hordeGeometry: THREE.BufferGeometry;
  readonly hordeMaterial: THREE.MeshStandardMaterial;
  /** Eye height above the ground in the horde pose (m): weak point of unpooled Skitters. */
  readonly eyeHeight: number;
}

function findBone(root: THREE.Object3D, name: string): THREE.Bone {
  const wanted = sanitize(name);
  let found: THREE.Bone | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.Bone).isBone && o.name === wanted) found = o as THREE.Bone;
  });
  if (!found) throw new Error(`[TripoSkitter] bone not found: ${name}`);
  return found;
}

function findSkinnedMesh(root: THREE.Object3D): THREE.SkinnedMesh {
  let mesh: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error('[TripoSkitter] no skinned mesh in asset');
  return mesh;
}

function isDescendantOrSelf(o: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

interface EmissiveMask {
  texture: THREE.Texture;
  lit: (u: number, v: number) => boolean;
}

/** Emissive mask from the albedo: saturated red (eye, plasma core) and orange (seams). */
function buildEmissiveMap(map: THREE.Texture | null): EmissiveMask | null {
  const img = map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!img || typeof document === 'undefined') return null;
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] ?? 0;
    const g = px[i + 1] ?? 0;
    const b = px[i + 2] ?? 0;
    const red = r > 100 && r > g * 1.6 && r > b * 1.22;
    const orange = r > 130 && g > 35 && g < r * 0.78 && b < r * 0.42;
    if (red || orange) {
      const k = Math.min(1, (r - Math.max(g, b)) / 110);
      px[i] = Math.min(255, r * (0.55 + 0.6 * k));
      px[i + 1] = orange && !red ? g * 0.55 : g * 0.22;
      px[i + 2] = orange && !red ? b * 0.2 : b * 0.32;
    } else {
      px[i] = 0;
      px[i + 1] = 0;
      px[i + 2] = 0;
    }
  }
  ctx.putImageData(data, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (map) {
    tex.wrapS = map.wrapS;
    tex.wrapT = map.wrapT;
    tex.channel = map.channel;
  }
  const lit = (u: number, v: number): boolean => {
    const x = Math.min(size - 1, Math.max(0, Math.floor((u - Math.floor(u)) * size)));
    const y = Math.min(size - 1, Math.max(0, Math.floor((v - Math.floor(v)) * size)));
    return (px[(y * size + x) * 4] ?? 0) > 60;
  };
  return { texture: tex, lit };
}

/** Horizontal anamorphic streak + soft core, for the eye lens flare. */
function buildFlareTexture(): THREE.Texture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const streak = ctx.createLinearGradient(0, 0, w, 0);
    streak.addColorStop(0, 'rgba(255,40,60,0)');
    streak.addColorStop(0.5, 'rgba(255,120,130,1)');
    streak.addColorStop(1, 'rgba(255,40,60,0)');
    ctx.fillStyle = streak;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(0, h / 2 - 2, w, 4);
    const core = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, h / 2);
    core.addColorStop(0, 'rgba(255,220,220,1)');
    core.addColorStop(0.25, 'rgba(255,60,80,0.8)');
    core.addColorStop(1, 'rgba(255,0,40,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = core;
    ctx.fillRect(w / 2 - h / 2, 0, h, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface RigAnalysis {
  tipLocal: Map<LegId, THREE.Vector3>;
  eyeLocal: THREE.Vector3;
  eyeWorld: THREE.Vector3;
  box: THREE.Box3;
  /** Skinned bind-pose position of every vertex (template world space). */
  posed: Float32Array;
}

/** Claw tips, eye and posed vertices from the skinned bind pose. */
function analyseRig(template: THREE.Object3D, glow: ((u: number, v: number) => boolean) | null): RigAnalysis {
  template.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(template);
  const skeleton = mesh.skeleton;
  skeleton.update();
  const pos = mesh.geometry.getAttribute('position');
  const skinIndex = mesh.geometry.getAttribute('skinIndex');
  const skinWeight = mesh.geometry.getAttribute('skinWeight');

  const dominant = new Int16Array(pos.count);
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
  }
  const boneIndex = new Map<THREE.Bone, number>();
  skeleton.bones.forEach((b, i) => boneIndex.set(b, i));

  const posed = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    posed[i * 3] = v.x;
    posed[i * 3 + 1] = v.y;
    posed[i * 3 + 2] = v.z;
    box.expandByPoint(v);
  }
  const at = (i: number, out: THREE.Vector3) => out.set(posed[i * 3]!, posed[i * 3 + 1]!, posed[i * 3 + 2]!);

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
      at(i, v);
      if (!lowest || v.y < lowest.y) lowest = v.clone();
    }
    if (!lowest) throw new Error(`[TripoSkitter] no vertices for leg ${def.id}`);
    tipLocal.set(def.id, tibia.worldToLocal(lowest));
  }

  const head = findBone(template, BONE_HEAD);
  const headIdx = boneIndex.get(head) ?? -1;
  const uv = mesh.geometry.getAttribute('uv');
  const centroid = new THREE.Vector3();
  let lit = 0;
  let frontX = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (dominant[i] !== headIdx) continue;
    at(i, v);
    frontX = Math.max(frontX, v.x);
    if (glow && uv && glow(uv.getX(i), uv.getY(i))) {
      centroid.add(v);
      lit++;
    }
  }
  const eye = lit > 0 ? centroid.divideScalar(lit) : new THREE.Vector3(box.max.x, box.max.y * 0.55, 0);
  if (Number.isFinite(frontX)) eye.x = Math.max(eye.x, frontX - 0.01);
  const eyeWorld = eye.clone();
  const eyeLocal = head.worldToLocal(eye);
  return { tipLocal, eyeLocal, eyeWorld, box, posed };
}

/**
 * Horde material: the engine writes a per-instance colour every frame (hit flash, EMP,
 * FLIR). On a textured Tripo mesh a multiplier would black the hull out, so the instance
 * colour is added to the emissive radiance instead (black = untouched look).
 */
function makeHordeMaterial(src: THREE.MeshStandardMaterial, emissiveMap: THREE.Texture | null): THREE.MeshStandardMaterial {
  const mat = src.clone();
  mat.emissiveMap = emissiveMap;
  mat.emissive.set(emissiveMap ? 0xffffff : 0x000000);
  mat.emissiveIntensity = 2.6;
  mat.envMapIntensity = 1;
  mat.name = 'TripoSkitterHorde';
  return addInstanceTint(mat);
}

/** Bakes the bind pose into a static mesh: metres, -Z forward (engine adds yaw + PI), feet on y = 0. */
function bakeHordeGeometry(mesh: THREE.SkinnedMesh, rig: RigAnalysis, fitScale: number): { geometry: THREE.BufferGeometry; eyeHeight: number } {
  const src = mesh.geometry;
  const n = src.getAttribute('position').count;
  const out = new Float32Array(n * 3);
  // Source forward = +X. Rotate +X → -Z: (x, y, z) → (z, y, x)·(-1 on the new z), i.e. yaw +90°.
  const minY = rig.box.min.y;
  for (let i = 0; i < n; i++) {
    const x = rig.posed[i * 3]!;
    const y = rig.posed[i * 3 + 1]!;
    const z = rig.posed[i * 3 + 2]!;
    out[i * 3] = z * fitScale;
    out[i * 3 + 1] = (y - minY) * fitScale;
    out[i * 3 + 2] = -x * fitScale;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  const uv = src.getAttribute('uv');
  if (uv) g.setAttribute('uv', uv);
  const index = src.getIndex();
  if (index) g.setIndex(index);
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return { geometry: g, eyeHeight: (rig.eyeWorld.y - minY) * fitScale };
}

let assetPromise: Promise<TripoSkitterAsset> | null = null;

/** Loads and analyses the Skitter once per session (shared by the pool and the horde). */
export function loadTripoSkitterAsset(): Promise<TripoSkitterAsset> {
  assetPromise ??= loadEnemyGltf('skitter')
    .then((gltf) => {
      const template = gltf.scene;
      const mesh = findSkinnedMesh(template);
      const src = mesh.material as THREE.MeshStandardMaterial;
      const mask = buildEmissiveMap(src.map);
      const rig = analyseRig(template, mask?.lit ?? null);
      const size = rig.box.getSize(new THREE.Vector3());
      const b = TRIPO_SKITTER_BOUNDS;
      // Source mesh faces +X: X extent = length, Z = width.
      const fitScale = Math.min(b.length / size.x, b.width / size.z, b.height / size.y);
      const horde = bakeHordeGeometry(mesh, rig, fitScale);
      const emissiveMap = mask?.texture ?? null;
      return {
        template,
        fitScale,
        tipLocal: rig.tipLocal,
        eyeLocal: rig.eyeLocal,
        emissiveMap,
        flareTexture: buildFlareTexture(),
        hordeGeometry: horde.geometry,
        hordeMaterial: makeHordeMaterial(src, emissiveMap),
        eyeHeight: horde.eyeHeight,
      };
    })
    .catch((err: unknown) => {
      assetPromise = null; // allow a retry
      throw err;
    });
  return assetPromise;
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

const ATTACK_PERIOD = SKITTER_SLAM_PERIOD;
const SWING_FRACTION = 0.46;
const STEP_HEIGHT = 0.32;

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
const smooth = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (cur: number, target: number, lambda: number, dt: number): number => THREE.MathUtils.damp(cur, target, lambda, dt);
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

export interface TripoSkitterOptions {
  /** Readability scale over the bible size (decision 15). Scales the gait too. */
  gameScale?: number;
  castShadow?: boolean;
  seed?: number;
}

export class TripoSkitterModel {
  /** Root added to the scene. Its scale is the death-shrink factor (1 = alive). */
  readonly group = new THREE.Group();
  readonly scale: number;
  /** Readability scale over the bible size (1 = 1.6 m tall). */
  readonly gameScale: number;

  private readonly body = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly mesh: THREE.SkinnedMesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly legs: LegRuntime[] = [];
  private readonly head: THREE.Bone;
  private readonly mandibles: [THREE.Bone, THREE.Bone];
  private readonly headRest = new THREE.Quaternion();
  private readonly mandibleRest: [THREE.Quaternion, THREE.Quaternion] = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly eyeLocal: THREE.Vector3;
  private readonly flare: THREE.Sprite;
  private readonly bodyHeight: number;
  private readonly strideMax: number;
  private readonly rand: () => number;
  private ground: GroundHeightFn = () => 0;

  private heading = 0;
  private speed = 0;
  private yawRate = 0;
  private prevSpeed = 0;
  private phase = 0;
  private time = 0;
  private attackT = -1;
  private pitch = 0;
  private roll = 0;
  private lift = 0;
  private groundY = 0;
  private terrainPitch = 0;
  private terrainRoll = 0;
  private glow = 2.2;
  private flareLevel = 0;
  private scanYaw = 0;
  private scanTarget = 0;
  private scanTimer = 0;
  private mandibleOpen = 0;
  private twitch = 0;
  private twitchTimer = 1;
  private hitFlash = 0;
  private flir = false;
  private legsPlanted = false;

  constructor(asset: TripoSkitterAsset, options: TripoSkitterOptions = {}) {
    this.gameScale = options.gameScale ?? 1;
    this.scale = asset.fitScale * this.gameScale;
    let seed = (options.seed ?? Math.floor(Math.random() * 1e9)) >>> 0;
    this.rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const model = cloneSkinned(asset.template);
    this.mesh = findSkinnedMesh(model);
    const srcMat = this.mesh.material as THREE.MeshStandardMaterial;
    this.material = srcMat.clone();
    this.material.emissiveMap = asset.emissiveMap;
    this.material.emissive.set(asset.emissiveMap ? 0xffffff : 0x000000);
    this.material.emissiveIntensity = this.glow;
    this.material.envMapIntensity = 1;
    this.mesh.material = this.material;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = options.castShadow ?? true;
    this.mesh.receiveShadow = false;

    // group (ground pivot, heading, death scale) → body (bob/pitch/roll) → inner (orientation + fit scale)
    this.inner.rotation.y = -Math.PI / 2; // +X (source forward) → +Z
    this.inner.scale.setScalar(this.scale);
    this.inner.add(model);
    model.updateMatrixWorld(true);

    const rootBone = findBone(model, 'tripo::Root');
    this.bodyHeight = rootBone.getWorldPosition(_v0).y * this.scale;
    this.inner.position.y = -this.bodyHeight;
    this.body.position.y = this.bodyHeight;
    this.body.add(this.inner);
    this.group.add(this.body);
    this.group.name = 'TripoSkitter';
    this.group.updateMatrixWorld(true);

    for (const def of LEG_DEFS) {
      const coxa = findBone(model, def.chain[0]);
      const femur = findBone(model, def.chain[1]);
      const tibia = findBone(model, def.chain[2]);
      const tipLocal = asset.tipLocal.get(def.id)?.clone() ?? new THREE.Vector3();
      const tipWorld = tibia.localToWorld(tipLocal.clone());
      const home = this.group.worldToLocal(tipWorld);
      home.y = 0;
      home.x *= 1.04;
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
    this.strideMax = reach * 0.62;

    this.head = findBone(model, BONE_HEAD);
    this.headRest.copy(this.head.quaternion);
    this.mandibles = [findBone(model, BONE_MANDIBLE_L), findBone(model, BONE_MANDIBLE_R)];
    this.mandibleRest[0].copy(this.mandibles[0].quaternion);
    this.mandibleRest[1].copy(this.mandibles[1].quaternion);
    this.eyeLocal = asset.eyeLocal.clone();

    this.flare = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: asset.flareTexture,
        color: 0xff1e42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        opacity: 0.4,
      }),
    );
    this.flare.renderOrder = 10;
    this.group.add(this.flare);
  }

  // ------------------------------------------------------------ engine interface
  // (same members the engine uses on the procedural SkitterModel)

  get position(): THREE.Vector3 {
    return this.group.position;
  }

  get yaw(): number {
    return this.heading;
  }

  set yaw(value: number) {
    this.heading = value;
    this.group.rotation.set(0, value, 0);
  }

  /** Re-plants every foot under the body at the current position (no step animation). */
  resetLegPlanting(getGroundHeight?: GroundHeightFn): void {
    if (getGroundHeight) this.ground = getGroundHeight;
    const pos = this.group.position;
    this.speed = 0;
    this.prevSpeed = 0;
    this.yawRate = 0;
    this.groundY = this.ground(pos.x, pos.z);
    pos.y = this.groundY;
    this.group.rotation.set(0, this.heading, 0);
    this.group.updateMatrixWorld(true);
    for (const leg of this.legs) {
      this.homeWorld(leg, leg.planted);
      leg.foot.copy(leg.planted);
      leg.swinging = false;
    }
    this.legsPlanted = true;
  }

  setFlirMode(enabled: boolean): void {
    this.flir = enabled;
  }

  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }

  /** World position of the crimson eye (weak point). */
  getWeakPointWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return this.head.localToWorld(target.copy(this.eyeLocal));
  }

  /**
   * Engine-driven update: position, velocity and heading come from the simulation.
   * `skip-heavy` / `hidden` only move the root (IK, body and FX are skipped).
   */
  syncExternalPose(
    x: number,
    groundY: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    isAttacking: boolean,
    dt: number,
    getGroundHeight?: GroundHeightFn,
    visualMode: SkitterVisualMode = 'full',
    heavyDt?: number,
  ): void {
    if (getGroundHeight) this.ground = getGroundHeight;
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const yawDelta = wrapAngle(yaw - this.heading);
    this.heading = yaw;
    this.group.position.set(x, groundY, z);
    this.group.rotation.set(0, yaw, 0);
    if (visualMode !== 'full') {
      this.speed = Math.hypot(vx, vz);
      return;
    }
    if (!this.legsPlanted) this.resetLegPlanting();

    const hDt = heavyDt !== undefined ? Math.min(0.1, Math.max(0.001, heavyDt)) : safeDt;
    this.time += hDt;
    this.prevSpeed = this.speed;
    this.speed = Math.hypot(vx, vz);
    this.yawRate = damp(this.yawRate, yawDelta / Math.max(safeDt, 1e-4), 10, hDt);
    const state = skitterGaitState(this.speed, isAttacking);

    this.updateAttack(hDt, state === 'ATTACK');
    this.updateGait(hDt, state === 'SWARM_RUN');
    this.updateBody(hDt, state === 'SWARM_RUN');
    this.solvePose();
    this.updateFx(hDt, state);
  }

  dispose(): void {
    this.material.dispose();
    this.flare.material.dispose();
    this.group.removeFromParent();
  }

  // ------------------------------------------------------------ locomotion

  private homeWorld(leg: LegRuntime, out: THREE.Vector3): THREE.Vector3 {
    out.copy(leg.home);
    this.group.localToWorld(out);
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private updateGait(dt: number, sprint: boolean): void {
    const v = this.speed;
    const stride = clamp(0.38 * this.scale * 0.42 + v * 0.12, 0.25, this.strideMax);
    let worst = 0;
    let airborne = false;
    for (const leg of this.legs) {
      this.homeWorld(leg, _v0);
      worst = Math.max(worst, Math.hypot(leg.planted.x - _v0.x, leg.planted.z - _v0.z));
      airborne ||= leg.swinging;
    }
    const settle = worst > 0.12 * (this.scale / 2.4) || Math.abs(this.yawRate) > 0.15;
    const cycleRate = v > 0.05 ? Math.max(v / (stride * 2), 1.2) : settle || airborne ? 1.6 : 0;
    this.phase = (this.phase + cycleRate * dt) % 1;

    const cycle = cycleRate > 0 ? 1 / cycleRate : 0.6;
    const swingTime = cycle * SWING_FRACTION;
    const vx = Math.sin(this.heading) * v;
    const vz = Math.cos(this.heading) * v;
    const lift = STEP_HEIGHT * this.gameScale * (sprint ? 0.75 : 1) * (0.4 + 0.6 * Math.min(1, v / 1.5 + (settle ? 0.4 : 0)));
    const palpRate = v > 3 ? 3 : 2;

    for (const leg of this.legs) {
      const m = leg.def.palp ? palpRate : 1;
      const local = (this.phase * m - leg.def.group * 0.5 + 4) % 1;
      const legCycle = cycle / m;
      const inSwing = local < SWING_FRACTION && (cycleRate > 0 || leg.swinging);
      if (inSwing && !leg.swinging) {
        leg.swinging = true;
        leg.swingFrom.copy(leg.planted);
      }
      if (leg.swinging && !inSwing) {
        leg.swinging = false;
        this.landingTarget(leg, 0, vx, vz, legCycle, leg.planted);
        leg.foot.copy(leg.planted);
        continue;
      }
      if (leg.swinging) {
        const sp = clamp(local / SWING_FRACTION, 0, 1);
        const remaining = (1 - sp) * (swingTime / m);
        this.landingTarget(leg, remaining, vx, vz, legCycle, _v1);
        const e = smooth(sp);
        leg.foot.lerpVectors(leg.swingFrom, _v1, e);
        leg.foot.y = THREE.MathUtils.lerp(leg.swingFrom.y, _v1.y, e) + Math.sin(sp * Math.PI) * lift * (leg.def.palp ? 0.6 : 1);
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

  // ------------------------------------------------------------ body & attack

  private updateAttack(dt: number, attacking: boolean): void {
    if (attacking) {
      if (this.attackT < 0) this.attackT = 0;
      this.attackT = (this.attackT + dt) % ATTACK_PERIOD;
    } else if (this.attackT >= 0) {
      this.attackT += dt;
      if (this.attackT >= ATTACK_PERIOD) this.attackT = -1;
    }
  }

  /** The Couveuse's slam on the Skitter's scale: `rear` up, then `lunge` down onto the target. */
  private attackCurves(): { rear: number; lunge: number } {
    const { rear, strike } = skitterSlamCurves(this.attackT);
    return { rear, lunge: strike };
  }

  private updateBody(dt: number, sprint: boolean): void {
    const s = this.scale / 2.4;
    const accel = (this.speed - this.prevSpeed) / Math.max(dt, 1e-4);
    const { rear, lunge } = this.attackCurves();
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
      if (leg.def.front) {
        front += y;
        nf++;
      } else {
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
    const center = this.ground(this.group.position.x, this.group.position.z);
    this.groundY = damp(this.groundY, (sum / this.legs.length) * 0.6 + center * 0.4, 8, dt);
    this.group.position.y = this.groundY;
    const span = 1.1 * this.scale * 0.42;
    this.terrainPitch = damp(this.terrainPitch, Math.atan2(back / nb - front / nf, span), 6, dt);
    this.terrainRoll = damp(this.terrainRoll, Math.atan2(left / nl - right / nr, span * 1.4), 6, dt);

    const running = sprint || this.speed > 3;
    const moving = clamp(this.speed / 1.5, 0, 1);
    const bob = -Math.abs(Math.sin(this.phase * Math.PI * 2)) * 0.035 * s * moving * (running ? 1.4 : 1);
    const breathe = Math.sin(this.time * 1.7) * 0.012 * s * (1 - moving);
    const crouch = running ? -0.08 * s : 0;
    // The slam: front reared high (Couveuse), then thrown down and forward onto the target
    const slamming = rear > 0 || lunge > 0;
    this.lift = damp(this.lift, crouch + rear * 0.42 * s - lunge * 0.12 * s, slamming ? 18 : 12, dt);

    const accelPitch = clamp(accel * 0.02, -0.12, 0.12);
    const bank = clamp(-this.yawRate * this.speed * 0.045, -0.2, 0.2);
    this.pitch = damp(this.pitch, accelPitch - rear * 0.75 + lunge * 0.3 + this.terrainPitch, slamming ? 16 : 9, dt);
    this.roll = damp(this.roll, bank + this.terrainRoll, 7, dt);

    this.body.position.set(0, this.bodyHeight + this.lift + bob + breathe, (-rear * 0.2 + lunge * 0.6) * s);
    this.body.rotation.set(this.pitch, 0, this.roll);
  }

  // ------------------------------------------------------------ IK

  private solvePose(): void {
    for (const leg of this.legs) {
      leg.coxa.quaternion.copy(leg.rest[0]);
      leg.femur.quaternion.copy(leg.rest[1]);
      leg.tibia.quaternion.copy(leg.rest[2]);
    }
    this.head.quaternion.copy(this.headRest);
    this.mandibles[0].quaternion.copy(this.mandibleRest[0]);
    this.mandibles[1].quaternion.copy(this.mandibleRest[1]);
    this.group.updateMatrixWorld(true);

    _up.set(0, 1, 0).applyQuaternion(worldQuat(this.body, _q0));
    const { rear, lunge } = this.attackCurves();
    const s = this.scale / 2.4;
    for (const leg of this.legs) {
      _t.copy(leg.foot);
      if (leg.def.palp && (rear > 0 || lunge > 0)) {
        // Front legs raised high over the head, then slammed to the ground ahead
        _v2.set(leg.home.x * 0.6, 1.5 * rear * s, leg.home.z + (0.45 * rear + 1.0 * lunge) * s);
        this.group.localToWorld(_v2);
        _t.lerp(_v2, Math.max(rear, lunge));
      }
      this.solveLeg(leg, _t);
    }
    _q0.setFromAxisAngle(_up, this.scanYaw);
    rotateBoneWorld(this.head, _q0);
    const open = this.mandibleOpen + this.twitch;
    _q0.setFromAxisAngle(_up, open * 0.45);
    rotateBoneWorld(this.mandibles[0], _q0);
    _q0.setFromAxisAngle(_up, -open * 0.45);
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
      yaw = clamp(yaw, -1.1, 1.1);
      rotateBoneWorld(leg.coxa, _q0.setFromAxisAngle(_up, yaw));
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

  // ------------------------------------------------------------ FX

  private updateFx(dt: number, state: ReturnType<typeof skitterGaitState>): void {
    const { rear, lunge } = this.attackCurves();
    const attack = Math.max(rear * 0.6, lunge);
    const speedK = clamp(this.speed / 5, 0, 1);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * (2.2 + speedK * 14));
    const base = state === 'SWARM_RUN' ? 3.5 : 2.2 + speedK * 1.3;
    this.glow = damp(this.glow, base + pulse * (0.4 + speedK * 1.6) + attack * 2, 10, dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    this.material.emissiveIntensity = this.glow + (this.hitFlash > 0 ? 6 : 0);
    // FLIR: the hull reads hot (warm emissive floor) like the procedural Skitter.
    this.material.color.setHex(this.flir ? 0xffd9a0 : 0xffffff);

    this.scanTimer -= dt;
    if (this.scanTimer <= 0) {
      this.scanTimer = 0.6 + this.rand() * 1.8;
      this.scanTarget = state === 'IDLE' ? (this.rand() - 0.5) * 0.35 : (this.rand() - 0.5) * 0.08;
    }
    this.scanYaw = damp(this.scanYaw, attack > 0 ? 0 : this.scanTarget, 14, dt);
    this.mandibleOpen = damp(this.mandibleOpen, rear * 0.5 + lunge * 1.0, 16, dt);
    this.twitchTimer -= dt;
    if (this.twitchTimer <= 0) {
      this.twitchTimer = 0.25 + this.rand() * (state === 'IDLE' ? 1.6 : 0.8);
      this.twitch = (this.rand() - 0.3) * 0.18;
    }
    this.twitch = damp(this.twitch, 0, 9, dt);

    this.flareLevel = damp(this.flareLevel, 0.35 + attack * 0.9 + speedK * 0.15, 14, dt);
    this.head.localToWorld(_v0.copy(this.eyeLocal));
    this.group.worldToLocal(_v0);
    this.flare.position.copy(_v0);
    this.flare.position.z += 0.04 * this.scale;
    const fw = (0.9 + this.flareLevel * 1.4) * (this.scale / 2.4);
    this.flare.scale.set(fw, fw * 0.25, 1);
    this.flare.material.opacity = clamp(this.flareLevel, 0, 1);
  }
}
