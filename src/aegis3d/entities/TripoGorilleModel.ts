import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGltfFile } from './enemyAssets';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import {
  applyPole,
  findBone as findRigBone,
  findSkinnedMesh as findRigMesh,
  isDescendantOrSelf,
  radialTexture,
  rotateBoneWorld,
  setBoneWorldQuat,
  solveTwoBone,
  worldQuat,
} from './bipedRig';
import {
  BREATH_BLOW_END,
  BREATH_BLOW_START,
  CHEST3_BEATS,
  GRAB_LAND_T,
  LEAP_LAND_T,
  boxCurves,
  breathCurves,
  buttCurves,
  celebrationAt,
  chaseCurves,
  chestBeatTimes,
  chestCurves,
  gallopCurves,
  grabCurves,
  hammerCurves,
  kickCurves,
  leapCurves,
  swipeCurves,
  type BoxStep,
  type GorilleCelebration,
  type GorilleDrive,
} from './gorilleLogic';

/**
 * GORILLE TITAN — hyperactive mechanical silverback, level-4 boss of the African land sectors
 * (CEO, 2026-12-02). Tripo PBR mesh (image → model HD v3.1, 100 k faces) + Tripo biped rig,
 * animated by procedural IK, like the Goliath.
 *
 * The engine owns every timing, position and hit (`src/game/bossRules.ts`, `stepGorille`): it
 * moves the pivot (bounds, rump slam) and calls `syncGorille` each frame with the current
 * action; this model only poses the body:
 * - idle: hunched on its knuckles, bouncing, head jerking (it is never still);
 * - leap: crouch, flight arms first, legs tucked, landing squash with the fists on the ground;
 * - hammer: both fists raised above the head, slammed down on the target;
 * - kick (« savate »): knee chambered, foot snapped out at the target;
 * - breath: rears back and swells its chest, then blows a gust cone at the target;
 * - chest: rears up and drums its chest reactor with alternating fists (reactor flashes);
 * - butt: jumps onto the dome turning its back to it, lands seated, bounces, hops off;
 * - punch: jab at the drone.
 *
 * World convention: 1 unit = 1 m, forward = +Z, up = +Y, pivot = bottom-centre between the feet
 * (the rump when seated). The source GLB faces +X; the wrapper rotates it to face +Z.
 */

export type GroundHeightFn = (x: number, z: number) => number;
type Side = 'L' | 'R';
const SIDES: readonly Side[] = ['L', 'R'];

export const GORILLE_GLB = 'gorille_titan_rigged.glb';
/** Bible height (m) the FX sizes are tuned at. */
export const GORILLE_HEIGHT = 16;

const findBone = (root: THREE.Object3D, name: string): THREE.Bone => findRigBone(root, name, 'GorilleModel');
const findSkinnedMesh = (root: THREE.Object3D): THREE.SkinnedMesh => findRigMesh(root, 'GorilleModel');

// ---------------------------------------------------------------------------
// Shared asset
// ---------------------------------------------------------------------------

export interface GorilleAsset {
  readonly template: THREE.Object3D;
  readonly box: THREE.Box3;
  /** Front of each fist (knuckles), in hand-bone local space. */
  readonly fistLocal: Record<Side, THREE.Vector3>;
  /** Centre of the chest reactor (weak point), in Spine02 local space. */
  readonly reactorLocal: THREE.Vector3;
  /** Tip of the muzzle (mouth), in Head local space. */
  readonly mouthLocal: THREE.Vector3;
  /** Ankle joint height above the sole, model units. */
  readonly ankleHeight: number;
  readonly softTexture: THREE.Texture;
}

function analyseRig(template: THREE.Object3D): Omit<GorilleAsset, 'template' | 'softTexture'> {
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
    world.set([v.x, v.y, v.z], i * 3);
    box.expandByPoint(v);
  }
  const P = (i: number, out: THREE.Vector3) => out.set(world[i * 3]!, world[i * 3 + 1]!, world[i * 3 + 2]!);
  const subtree = (root: THREE.Bone): Set<number> => {
    const s = new Set<number>();
    skeleton.bones.forEach((b, i) => {
      if (isDescendantOrSelf(b, root)) s.add(i);
    });
    return s;
  };
  const size = box.getSize(new THREE.Vector3());

  // Fist: furthest forearm/hand vertex along the elbow → hand direction
  const fistLocal = {} as Record<Side, THREE.Vector3>;
  for (const side of SIDES) {
    const fore = findBone(template, `${side}_Forearm`);
    const hand = findBone(template, `${side}_Hand`);
    const owned = subtree(fore);
    const e = fore.getWorldPosition(new THREE.Vector3());
    const dir = hand.getWorldPosition(new THREE.Vector3()).sub(e).normalize();
    let best = -Infinity;
    const tip = hand.getWorldPosition(new THREE.Vector3());
    for (let i = 0; i < pos.count; i++) {
      if (!owned.has(dominant[i] ?? -1)) continue;
      P(i, v);
      const d = v.clone().sub(e).dot(dir);
      if (d > best) {
        best = d;
        tip.copy(v);
      }
    }
    fistLocal[side] = hand.worldToLocal(tip);
  }

  // Reactor: front-most (source +X) chest vertex near the midline, measured on the reference
  // image at ~67 % of the height
  const spine = findBone(template, 'Spine02');
  const chestLo = box.min.y + size.y * 0.58;
  const chestHi = box.min.y + size.y * 0.76;
  let bestX = -Infinity;
  const reactor = new THREE.Vector3(box.max.x, (chestLo + chestHi) / 2, 0);
  for (let i = 0; i < pos.count; i++) {
    P(i, v);
    if (Math.abs(v.z) > size.z * 0.04 || v.y < chestLo || v.y > chestHi) continue;
    if (v.x > bestX) {
      bestX = v.x;
      reactor.copy(v);
    }
  }
  const reactorLocal = spine.worldToLocal(reactor.clone());

  // Mouth: front-most vertex of the head near the midline
  const head = findBone(template, 'Head');
  const headSet = subtree(head);
  let bestH = -Infinity;
  const mouth = head.getWorldPosition(new THREE.Vector3());
  for (let i = 0; i < pos.count; i++) {
    if (!headSet.has(dominant[i] ?? -1)) continue;
    P(i, v);
    if (Math.abs(v.z) > size.z * 0.05) continue;
    if (v.x > bestH) {
      bestH = v.x;
      mouth.copy(v);
    }
  }
  const mouthLocal = head.worldToLocal(mouth);

  // Ankle height above the sole
  const footL = findBone(template, 'L_Foot');
  const ankleY = footL.getWorldPosition(new THREE.Vector3()).y;
  const footSet = subtree(footL);
  let sole = Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (!footSet.has(dominant[i] ?? -1)) continue;
    P(i, v);
    sole = Math.min(sole, v.y);
  }
  const ankleHeight = Number.isFinite(sole) ? ankleY - sole : ankleY - box.min.y;
  return { box, fistLocal, reactorLocal, mouthLocal, ankleHeight };
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

export interface GorilleOptions {
  getGroundHeight?: GroundHeightFn;
  /** Total height in metres (default 16 m, the bible size). */
  height?: number;
  castShadow?: boolean;
  seed?: number;
}

interface LegRuntime {
  side: Side;
  thigh: THREE.Bone;
  calf: THREE.Bone;
  foot: THREE.Bone;
  rest: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
  /** Foot orientation relative to the object (kept flat). */
  footRel: THREE.Quaternion;
  /** Neutral foot point, object space (y = 0). */
  home: THREE.Vector3;
}

interface ArmRuntime {
  side: Side;
  upper: THREE.Bone;
  fore: THREE.Bone;
  hand: THREE.Bone;
  rest: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
  fistLocal: THREE.Vector3;
  /**
   * The V of victory: two mechanical fingers that slide out of the closed fist (the Tripo mesh
   * is modelled with closed fists, whose skin tears if its fingers are unbent).
   */
  vFingers: THREE.Group;
}

/** Pose of one frame, built from the action curves then solved on the rig. */
interface PoseGoals {
  /** Body: drop (m), rise (m), forward lean (rad, + = forward), seated 0..1, legs tucked 0..1. */
  crouch: number;
  rise: number;
  lean: number;
  seated: number;
  tuck: number;
  /** Lateral body shift (m, + = its left) and roll (rad): weaving, dancing. */
  sway: number;
  roll: number;
  /** Extra waist twist (rad, + = to its left): blows thrown from the hips. */
  twist: number;
  /** Chest swell (spine bent back, rad). */
  swell: number;
  /** Fist goals (object space) and their weight; null = hang. */
  hand: Record<Side, THREE.Vector3 | null>;
  handW: Record<Side, number>;
  /** Foot goals (object space, sole) and their weight: kick, gallop, dance steps. */
  foot: Record<Side, THREE.Vector3 | null>;
  footW: Record<Side, number>;
  /** Head pitch bias (rad, + = up) and yaw bias (rad) on top of the look-at. */
  headUp: number;
  headTurn: number;
  /** 0..1: index and middle fingers straightened and spread in a V. */
  vSign: number;
}

const DUST = 8;
const GUSTS = 56;

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _goal = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

/** Drive of the neutral pose (hit-frame measurement). */
const IDLE_DRIVE: GorilleDrive = {
  action: null,
  actionT: 0,
  target: null,
  side: 'R',
  combo: [],
  lift: 0,
  rage: 0,
  celebration: null,
  drone: null,
};

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const damp = (cur: number, target: number, lambda: number, dt: number): number => THREE.MathUtils.damp(cur, target, lambda, dt);
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const bump = (x: number, width: number): number => Math.max(0, 1 - Math.abs(x) / width);

export class GorilleModel {
  readonly object = new THREE.Group();
  readonly height: number;
  readonly scale: number;
  /** Fist radius around the drone for a blow to connect (m). */
  readonly punchHitRadius: number;

  private readonly body = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly legs: LegRuntime[] = [];
  private readonly arms: ArmRuntime[] = [];
  private readonly waist: THREE.Bone;
  private readonly spine: THREE.Bone;
  private readonly head: THREE.Bone;
  private readonly waistRest = new THREE.Quaternion();
  private readonly spineRest = new THREE.Quaternion();
  private readonly headRest = new THREE.Quaternion();
  private readonly reactorLocal: THREE.Vector3;
  private readonly mouthLocal: THREE.Vector3;
  private ground: GroundHeightFn;
  private readonly bodyHeight: number;
  private readonly ankleHeight: number;
  private readonly armReach: number;
  private readonly legReach: number;
  /** Metres per bible metre (FX sizes). */
  private readonly k: number;
  private readonly rand: () => number;

  // fx (world space, in fxRoot)
  private readonly fxRoot = new THREE.Group();
  private readonly dust: { s: THREE.Sprite; t: number; vel: THREE.Vector3 }[] = [];
  private readonly gusts: { s: THREE.Sprite; t: number; life: number; vel: THREE.Vector3 }[] = [];
  private readonly reactorFlare: THREE.Sprite;
  private readonly disposables: { dispose(): void }[] = [];
  private gustAcc = 0;
  private lastStride = 0;

  private readonly goals: PoseGoals = {
    crouch: 0,
    rise: 0,
    lean: 0,
    seated: 0,
    tuck: 0,
    sway: 0,
    roll: 0,
    twist: 0,
    swell: 0,
    hand: { L: null, R: null },
    handW: { L: 0, R: 0 },
    foot: { L: null, R: null },
    footW: { L: 0, R: 0 },
    headUp: 0,
    headTurn: 0,
    vSign: 0,
  };
  private readonly handGoal: Record<Side, THREE.Vector3> = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private readonly footGoal: Record<Side, THREE.Vector3> = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private heading = 0;
  private time = 0;
  /** Smoothed body values (the action curves are already smooth; these absorb the switches). */
  private sCrouch = 0;
  private sLean = 0.3;
  private sRise = 0;
  private sSwell = 0;
  private sSway = 0;
  private sRoll = 0;
  private sTwist = 0;
  private sV = 0;
  private torsoYaw = 0;
  private headYaw = 0;
  private headPitch = 0;
  private scanTarget = 0;
  private scanTimer = 0;
  private glow = 2.4;
  private flash = 0;
  private hitFlash = 0;
  private lastAction: GorilleDrive['action'] = null;
  private lastT = 0;
  private lastShow = -1;
  private readonly lookAt = new THREE.Vector3();
  private hasLook = false;

  static async load(): Promise<GorilleAsset> {
    const gltf = await loadGltfFile(GORILLE_GLB);
    return {
      template: gltf.scene,
      ...analyseRig(gltf.scene),
      softTexture: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.35, 'rgba(255,255,255,0.45)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
    };
  }

  constructor(asset: GorilleAsset, options: GorilleOptions = {}) {
    this.ground = options.getGroundHeight ?? (() => 0);
    this.height = options.height ?? GORILLE_HEIGHT;
    this.k = this.height / GORILLE_HEIGHT;
    this.scale = this.height / asset.box.getSize(_v0).y;
    this.punchHitRadius = this.height * 0.1;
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
    this.materials = applyObsidianFinish(model, { accent: 'crimson', worldScale: this.scale, heightMeters: this.height });

    model.updateMatrixWorld(true);
    const hipY = findBone(model, 'Hip').getWorldPosition(_v0).y;
    this.bodyHeight = (hipY - asset.box.min.y) * this.scale;
    this.ankleHeight = asset.ankleHeight * this.scale;
    const sh = findBone(model, 'R_Upperarm').getWorldPosition(new THREE.Vector3());
    const el = findBone(model, 'R_Forearm').getWorldPosition(new THREE.Vector3());
    const fist = findBone(model, 'R_Hand').localToWorld(asset.fistLocal.R.clone());
    this.armReach = (sh.distanceTo(el) + el.distanceTo(fist)) * this.scale;
    const th = findBone(model, 'R_Thigh').getWorldPosition(new THREE.Vector3());
    const kn = findBone(model, 'R_Calf').getWorldPosition(new THREE.Vector3());
    const an = findBone(model, 'R_Foot').getWorldPosition(new THREE.Vector3());
    this.legReach = (th.distanceTo(kn) + kn.distanceTo(an)) * this.scale;

    this.inner.rotation.y = -Math.PI / 2; // +X (source forward) → +Z
    this.inner.scale.setScalar(this.scale);
    this.inner.position.y = -asset.box.min.y * this.scale - this.bodyHeight;
    this.inner.add(model);
    this.body.position.y = this.bodyHeight;
    this.body.add(this.inner);
    this.object.add(this.body);
    this.object.name = 'GorilleTitan';
    this.object.updateMatrixWorld(true);
    const objQ = worldQuat(this.object, new THREE.Quaternion());

    // Victory fingers: capsules in the armour's own material, in hand-bone units (the bones sit
    // under the scaled wrapper), along the hand's axis (+Y), spread in the plane of the palm
    const fingerLen = (0.15 * this.height) / this.scale;
    const fingerGeo = new THREE.CapsuleGeometry(fingerLen * 0.17, fingerLen, 4, 10);
    fingerGeo.translate(0, fingerLen * 0.5, 0);
    this.disposables.push(fingerGeo);
    const fingerMat = this.materials[0] ?? new THREE.MeshStandardMaterial({ color: 0x16191f, metalness: 0.74, roughness: 0.44 });
    for (const side of SIDES) {
      const thigh = findBone(model, `${side}_Thigh`);
      const calf = findBone(model, `${side}_Calf`);
      const foot = findBone(model, `${side}_Foot`);
      const home = this.object.worldToLocal(foot.getWorldPosition(new THREE.Vector3()));
      home.y = 0;
      this.legs.push({
        side,
        thigh,
        calf,
        foot,
        rest: [thigh.quaternion.clone(), calf.quaternion.clone(), foot.quaternion.clone()],
        footRel: objQ.clone().invert().multiply(worldQuat(foot, new THREE.Quaternion())),
        home,
      });
      const upper = findBone(model, `${side}_Upperarm`);
      const fore = findBone(model, `${side}_Forearm`);
      const hand = findBone(model, `${side}_Hand`);
      this.arms.push({
        side,
        upper,
        fore,
        hand,
        rest: [upper.quaternion.clone(), fore.quaternion.clone(), hand.quaternion.clone()],
        fistLocal: asset.fistLocal[side].clone(),
        vFingers: (() => {
          const v = new THREE.Group();
          for (const spread of [-0.28, 0.28]) {
            const m = new THREE.Mesh(fingerGeo, fingerMat);
            m.rotation.z = spread;
            m.castShadow = true;
            v.add(m);
          }
          v.position.copy(asset.fistLocal[side]).multiplyScalar(0.8);
          v.visible = false;
          hand.add(v);
          return v;
        })(),
      });
    }
    // Wide, symmetric stance (a silverback stands with its feet apart)
    const homeL = this.legs[0]!.home;
    homeL.x *= 1.15;
    this.legs[1]!.home.set(-homeL.x, 0, homeL.z);

    this.waist = findBone(model, 'Waist');
    this.spine = findBone(model, 'Spine02');
    this.head = findBone(model, 'Head');
    this.waistRest.copy(this.waist.quaternion);
    this.spineRest.copy(this.spine.quaternion);
    this.headRest.copy(this.head.quaternion);
    this.reactorLocal = asset.reactorLocal.clone();
    this.mouthLocal = asset.mouthLocal.clone();

    // FX: landing dust, breath gusts, reactor flare
    for (let i = 0; i < DUST; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: asset.softTexture, color: 0x8f8678, transparent: true, depthWrite: false, opacity: 0 })
      );
      s.visible = false;
      this.disposables.push(s.material);
      this.dust.push({ s, t: -1, vel: new THREE.Vector3() });
    }
    for (let i = 0; i < GUSTS; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: asset.softTexture,
          color: i % 3 === 0 ? 0xffd2c8 : 0xdfeeff,
          transparent: true,
          depthWrite: false,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
        })
      );
      s.visible = false;
      this.disposables.push(s.material);
      this.gusts.push({ s, t: -1, life: 1, vel: new THREE.Vector3() });
    }
    this.reactorFlare = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: asset.softTexture,
        color: new THREE.Color(0xff1e42).multiplyScalar(3),
        transparent: true,
        depthWrite: false,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      })
    );
    this.reactorFlare.visible = false;
    this.disposables.push(this.reactorFlare.material);
    this.object.add(this.reactorFlare);

    this.placeAt(0, 0, 0);
  }

  // ---------------------------------------------------------------- engine interface

  get group(): THREE.Group {
    return this.object;
  }
  /** World-space FX (dust, breath gusts): added next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  /** Fist reach from the shoulder (m). */
  get reach(): number {
    return this.armReach;
  }

  setGroundHeight(fn: GroundHeightFn): void {
    this.ground = fn;
  }
  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  /** World position of the chest reactor (weak point), from the last solved pose. */
  getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.spine.localToWorld(out.copy(this.reactorLocal));
  }
  /** Front of one fist (world), from the last solved pose. */
  getFistWorldPosition(side: Side, out: THREE.Vector3): THREE.Vector3 {
    const arm = side === 'L' ? this.arms[0]! : this.arms[1]!;
    return arm.hand.localToWorld(out.copy(arm.fistLocal));
  }
  /** Tip of the muzzle (world): the breath leaves from there. */
  getMouthWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.head.localToWorld(out.copy(this.mouthLocal));
  }
  /** The arm on the side of `p` (object +X = creature's left). */
  armToward(p: { x: number; y: number; z: number }): Side {
    this.object.worldToLocal(_v1.set(p.x, p.y, p.z));
    return _v1.x > 0 ? 'L' : 'R';
  }
  /** A fist can reach a drone at `p` from its shoulder now. */
  canPunch(p: { x: number; y: number; z: number }): boolean {
    const side = this.armToward(p);
    const arm = side === 'L' ? this.arms[0]! : this.arms[1]!;
    const d = arm.upper.getWorldPosition(_v0).distanceTo(_v1.set(p.x, p.y, p.z));
    return d < this.armReach * 1.15 && d > this.armReach * 0.25;
  }
  /** Chest reactor relative to the ground pivot, at rest facing +Z (engine hit volumes). */
  measureHitFrame(): { reactor: THREE.Vector3 } {
    this.placeAt(0, 0, 0);
    this.buildGoals(IDLE_DRIVE);
    this.sCrouch = this.goals.crouch;
    this.sLean = this.goals.lean;
    this.sRise = this.goals.rise;
    this.sSwell = 0;
    this.solvePose(0, 0);
    return { reactor: this.getWeakPointWorldPosition(new THREE.Vector3()) };
  }
  placeAt(x: number, z: number, heading = this.heading): void {
    this.heading = heading;
    this.object.position.set(x, this.ground(x, z), z);
    this.object.rotation.set(0, heading, 0);
    this.object.updateMatrixWorld(true);
  }
  /** Clears every transient effect (new boss). */
  resetFx(): void {
    this.hitFlash = 0;
    this.flash = 0;
    this.lastAction = null;
    this.lastT = 0;
    this.lastShow = -1;
    this.gustAcc = 0;
    for (const d of this.dust) {
      d.t = -1;
      d.s.visible = false;
    }
    for (const g of this.gusts) {
      g.t = -1;
      g.s.visible = false;
    }
    this.reactorFlare.visible = false;
  }
  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  /**
   * Driven mode: the engine moves the pivot (x, z, heading; `drive.lift` above the ground for
   * the bounds, the catch-jump and the rump slam) and gives the action and its time, or the
   * victory show; the model poses the body and plays its FX.
   */
  syncGorille(x: number, z: number, yaw: number, dt: number, drive: GorilleDrive): void {
    dt = Math.min(dt, 1 / 20);
    if (dt <= 0) return;
    this.time += dt * (1 + drive.rage * 0.6);
    tickObsidianFinish(performance.now() / 1000);
    if (!this.fxRoot.parent && this.object.parent) this.object.parent.add(this.fxRoot);
    if (this.dust[0]!.s.parent !== this.fxRoot) {
      for (const d of this.dust) this.fxRoot.add(d.s);
      for (const g of this.gusts) this.fxRoot.add(g.s);
    }
    this.heading = wrapAngle(yaw);
    this.object.position.set(x, this.ground(x, z) + drive.lift, z);
    this.object.rotation.set(0, this.heading, 0);

    // Who it looks at: its target, else the drone, else it scans around (jerky, hyperactive)
    this.hasLook = !drive.celebration;
    if (drive.celebration) this.hasLook = false;
    else if (drive.target) this.lookAt.set(drive.target.x, drive.target.y, drive.target.z);
    else if (drive.drone) this.lookAt.set(drive.drone.x, drive.drone.y, drive.drone.z);
    else this.hasLook = false;

    this.buildGoals(drive);
    // Hard switches (start of an action) are absorbed here, the curves themselves are smooth
    const a = drive.action;
    const fast = a === 'hammer' || a === 'kick' || a === 'swipe' || a === 'box' || a === 'leap' || a === 'grab';
    const rate = fast ? 22 : 12;
    this.sCrouch = damp(this.sCrouch, this.goals.crouch, rate, dt);
    this.sLean = damp(this.sLean, this.goals.lean, rate, dt);
    this.sRise = damp(this.sRise, this.goals.rise, rate, dt);
    this.sSwell = damp(this.sSwell, this.goals.swell, 10, dt);
    this.sSway = damp(this.sSway, this.goals.sway, 14, dt);
    this.sRoll = damp(this.sRoll, this.goals.roll, 14, dt);
    this.sTwist = damp(this.sTwist, this.goals.twist, 16, dt);
    this.sV = damp(this.sV, this.goals.vSign, 10, dt);
    this.solvePose(dt, drive.rage);
    this.updateFx(dt, drive);
    this.lastAction = drive.action;
    this.lastT = drive.actionT;
  }

  // ---------------------------------------------------------------- pose goals

  /** Object-space point: x = creature's left, y = up from the pivot, z = forward (m). */
  private local(out: THREE.Vector3, x: number, y: number, z: number): THREE.Vector3 {
    return out.set(x, y, z);
  }

  /** On all fours at a run (gallop across the arena, chase): rotary gallop of fists and feet. */
  private fourLegged(g: PoseGoals, fours: number, stride: number, w: number): void {
    const H = this.height;
    const bh = this.bodyHeight;
    g.crouch = lerp(g.crouch, 0.32 * bh, fours);
    g.lean = lerp(g.lean, 1.0, fours);
    g.rise = lerp(g.rise, Math.abs(Math.sin(stride * Math.PI * 2)) * 0.05 * H, fours);
    g.headUp = lerp(g.headUp, 0.75, fours);
    // Fists together, feet half a stride later; each limb: stance (back on the ground), swing
    const limb = (phase: number, reach: number, lift: number): { z: number; y: number } => {
      const p = (stride + phase + 1) % 1;
      if (p < 0.4) {
        const s = p / 0.4;
        return { z: lerp(-reach, reach, s), y: Math.sin(s * Math.PI) * lift };
      }
      return { z: lerp(reach, -reach, (p - 0.4) / 0.6), y: 0 };
    };
    for (const s of SIDES) {
      const o = s === 'L' ? 1 : -1;
      const h = limb(s === 'L' ? 0 : 0.08, 0.14 * H * w, 0.14 * H);
      this.local(this.handGoal[s], o * 0.24 * H, h.y, 0.4 * H + h.z);
      g.hand[s] = this.handGoal[s];
      g.handW[s] = Math.max(g.handW[s], fours);
      const leg = s === 'L' ? this.legs[0]! : this.legs[1]!;
      const f = limb(s === 'L' ? 0.5 : 0.58, 0.12 * this.legReach * w, 0.22 * bh);
      this.local(this.footGoal[s], leg.home.x * 0.9, f.y, leg.home.z - 0.05 * H + f.z);
      g.foot[s] = this.footGoal[s];
      g.footW[s] = fours;
    }
  }

  private buildGoals(drive: GorilleDrive): void {
    const { action, actionT: t, target, side, rage } = drive;
    const g = this.goals;
    const H = this.height;
    const bh = this.bodyHeight;
    const hop = this.time * 6.5;
    // Hyperactive idle: hunched forward on its knuckles, bouncing, pounding the ground
    const bounce = Math.abs(Math.sin(hop)) * 0.035 * bh * (1 + rage * 0.6);
    g.crouch = 0.1 * bh;
    g.rise = bounce;
    g.lean = 0.32;
    g.seated = 0;
    g.tuck = 0;
    g.sway = 0;
    g.roll = 0;
    g.twist = 0;
    g.swell = 0;
    g.headUp = 0;
    g.headTurn = 0;
    g.vSign = 0;
    for (const s of SIDES) {
      const out = s === 'L' ? 1 : -1;
      const ph = this.time * 3.3 + (s === 'L' ? 0 : Math.PI);
      const pound = Math.max(0, Math.sin(ph)) ** 3;
      this.local(this.handGoal[s], out * 0.26 * H, 0.03 * H + pound * 0.12 * H, 0.3 * H);
      g.hand[s] = this.handGoal[s];
      g.handW[s] = 0.85;
      g.foot[s] = null;
      g.footW[s] = 0;
    }
    if (drive.celebration) {
      this.celebrationGoals(g, drive.celebration.scenes, drive.celebration.t);
      return;
    }
    // Target in object space (for blows aimed at a point)
    const tgt = target ? this.object.worldToLocal(_v2.set(target.x, target.y, target.z)) : null;

    switch (action) {
      case 'leap': {
        const c = leapCurves(t);
        g.crouch = 0.1 * bh + c.crouch * 0.32 * bh;
        g.rise = 0;
        g.lean = 0.32 + c.crouch * 0.25 - (c.airborne ? 0.25 : 0);
        g.tuck = c.airborne ? Math.sin(c.progress * Math.PI) : 0;
        for (const s of SIDES) {
          const out = s === 'L' ? 1 : -1;
          if (c.airborne) {
            // Arms thrown forward in flight, coming down for the landing
            const down = c.progress;
            this.local(this.handGoal[s], out * 0.3 * H, lerp(0.75, 0.1, down) * H, lerp(0.35, 0.42, down) * H);
          } else if (c.progress <= 0) {
            // Gathering: arms swung back
            this.local(this.handGoal[s], out * 0.3 * H, 0.25 * H, lerp(0.3, -0.25, c.crouch) * H);
          } else {
            // Landing: fists slammed on the ground ahead
            this.local(this.handGoal[s], out * 0.3 * H, 0, 0.36 * H);
          }
          g.handW[s] = 1;
        }
        break;
      }
      case 'grab': {
        // Springs up at the drone, both arms stretched up to it, legs tucked
        const c = grabCurves(t);
        g.crouch = 0.1 * bh + c.crouch * 0.35 * bh;
        g.lean = lerp(0.32 + c.crouch * 0.2, -0.25, c.reach);
        g.tuck = c.progress > 0 && c.progress < 1 ? Math.sin(c.progress * Math.PI) * 0.7 : 0;
        g.headUp = c.reach * 0.6;
        for (const s of SIDES) {
          const o = s === 'L' ? 1 : -1;
          const up = this.local(_v0, o * 0.22 * H, 1.15 * H, 0.15 * H);
          if (tgt) _v1.set(tgt.x + o * 0.06 * H, tgt.y, tgt.z);
          this.handGoal[s].copy(up);
          if (tgt) this.handGoal[s].lerp(_v1, 0.7);
          g.handW[s] = Math.max(0.85, c.reach);
        }
        break;
      }
      case 'hammer': {
        const c = hammerCurves(t);
        g.crouch = 0.1 * bh + c.slam * 0.22 * bh;
        g.lean = lerp(0.32, -0.12, c.raise) + c.slam * 0.35;
        g.headUp = c.raise * 0.25;
        for (const s of SIDES) {
          const out = s === 'L' ? 1 : -1;
          // Both fists joined high above the head...
          const hi = this.local(_v0, out * 0.06 * H, 1.1 * H, -0.02 * H);
          // ...then down on the target (or the ground in front)
          const lo = tgt
            ? _v1.set(tgt.x + out * 0.05 * H, Math.max(0, tgt.y + 0.02 * H), tgt.z)
            : this.local(_v1, out * 0.06 * H, 0, 0.45 * H);
          this.handGoal[s].copy(hi).lerp(lo, c.slam);
          g.handW[s] = Math.max(c.weight, 0.85);
        }
        break;
      }
      case 'swipe': {
        // Backhand: arm cocked out on its side, swept low across the front
        const c = swipeCurves(t);
        const o = side === 'L' ? 1 : -1;
        g.lean = 0.32 + c.weight * 0.2;
        g.crouch = 0.1 * bh + c.weight * 0.12 * bh;
        const a = lerp(o * 1.5, -o * 0.9, c.sweep);
        const R = 0.55 * H;
        const cocked = this.local(_v0, o * 0.55 * H, 0.4 * H, -0.1 * H);
        const arc = this.local(_v1, Math.sin(a) * R, 0.1 * H, Math.cos(a) * R);
        // From the guard to the cocked arm, then along the arc
        if (c.sweep > 0) this.handGoal[side].copy(arc);
        else this.handGoal[side].lerp(cocked, c.cock);
        g.handW[side] = Math.max(0.85, c.weight);
        g.twist = o * (c.cock * 0.45 - c.sweep * 0.8) * c.weight;
        break;
      }
      case 'kick': {
        const c = kickCurves(t);
        g.lean = lerp(0.32, -0.15, c.weight);
        g.crouch = 0.08 * bh;
        const leg = side === 'L' ? this.legs[0]! : this.legs[1]!;
        const chamber = this.local(_v0, leg.home.x * 0.8, 0.5 * bh, 0.22 * this.legReach);
        const fz = tgt ? clamp(Math.hypot(tgt.x, tgt.z), 0.5 * this.legReach, 1.05 * this.legReach) : this.legReach;
        const out = this.local(_v1, leg.home.x * 0.3, 0.28 * bh, fz);
        this.footGoal[side].copy(chamber).lerp(out, c.extend);
        g.foot[side] = this.footGoal[side];
        g.footW[side] = c.weight;
        // Arms out for balance
        for (const s of SIDES) {
          const o = s === 'L' ? 1 : -1;
          this.local(this.handGoal[s], o * 0.45 * H, 0.45 * H, 0.05 * H);
          g.handW[s] = lerp(0.85, 1, c.weight);
        }
        break;
      }
      case 'breath': {
        const c = breathCurves(t);
        const blowing = t >= BREATH_BLOW_START && t < BREATH_BLOW_END ? 1 : c.blow;
        g.lean = 0.32 - c.inhale * 0.55 + blowing * 0.12;
        g.swell = c.inhale * 0.28 - blowing * 0.05;
        g.headUp = c.inhale * 0.55 - blowing * 0.1;
        g.crouch = 0.1 * bh + blowing * 0.12 * bh;
        for (const s of SIDES) {
          const o = s === 'L' ? 1 : -1;
          // Inhale: arms spread wide; blow: braced on the ground in front
          const wide = this.local(_v0, o * 0.55 * H, 0.55 * H, -0.05 * H);
          const brace = this.local(_v1, o * 0.32 * H, 0.02 * H, 0.32 * H);
          this.handGoal[s].copy(wide).lerp(brace, blowing);
          g.handW[s] = 1;
        }
        break;
      }
      case 'chest': {
        const c = chestCurves(t);
        this.drum(g, c.upright, c.side, c.beat, 0.2);
        break;
      }
      case 'butt': {
        const c = buttCurves(t);
        g.seated = c.seated;
        g.crouch = 0.1 * bh + c.crouch * 0.3 * bh + c.squash * 0.12 * bh;
        g.lean = lerp(0.32, -0.3, c.seated) + c.squash * 0.15;
        g.tuck = c.back > 0 ? Math.sin(c.back * Math.PI) : c.seated < 1 ? c.arc * 0.6 : 0;
        g.headUp = c.seated * 0.35;
        for (const s of SIDES) {
          const o = s === 'L' ? 1 : -1;
          // Arms flung up in the jump, slammed down on the dome at the impact
          const up = this.local(_v0, o * 0.45 * H, 0.75 * H, 0.05 * H);
          const slam = this.local(_v1, o * 0.42 * H, -0.05 * H, 0.12 * H);
          this.handGoal[s].copy(up).lerp(slam, c.seated >= 1 ? Math.max(c.squash, 1 - c.arc * 4) : 0);
          // Full control from the take-off on; the crouch blends in from the guard
          g.handW[s] = c.progress > 0 || c.back > 0 ? 1 : Math.max(0.85, c.crouch);
        }
        break;
      }
      case 'gallop': {
        const c = gallopCurves(t);
        this.fourLegged(g, c.fours, c.stride, 1);
        break;
      }
      case 'chase': {
        const c = chaseCurves(t);
        this.fourLegged(g, c.fours, c.stride, Math.max(0.3, c.speed));
        break;
      }
      case 'box':
        this.boxGoals(g, t, drive.combo, tgt);
        break;
      default:
        break;
    }
  }

  /** Rears up and drums its chest (chest beat, victory `chest3`); `out` = how far the fists swing. */
  private drum(g: PoseGoals, upright: number, side: Side, beat: number, out: number): void {
    const H = this.height;
    const bh = this.bodyHeight;
    g.lean = lerp(0.32, -0.16, upright);
    g.crouch = lerp(0.1, 0, upright) * bh;
    g.rise = upright * 0.04 * H;
    g.headUp = upright * 0.5;
    g.swell = upright * 0.12;
    // The chest point, a little in front of the reactor
    const chest = this.object.worldToLocal(this.getWeakPointWorldPosition(_v3));
    for (const s of SIDES) {
      const o = s === 'L' ? 1 : -1;
      const hitting = side === s ? beat : 0;
      const away = this.local(_v0, chest.x + o * out * H, chest.y - 0.05 * H, chest.z + (out + 0.02) * H);
      const on = this.local(_v1, chest.x + o * 0.07 * H, chest.y, chest.z + 0.05 * H);
      this.handGoal[s].copy(away).lerp(on, hitting);
      g.hand[s] = this.handGoal[s];
      g.handW[s] = Math.max(upright, 0.85);
    }
  }

  /**
   * Boxing (« pugilat »): guard up in front of the face, bobbing and weaving; jabs and crosses
   * straight at the drone, hooks round the side, uppercuts from low up, thrown from the hips.
   */
  private boxGoals(g: PoseGoals, t: number, combo: readonly BoxStep[], tgt: THREE.Vector3 | null): void {
    const H = this.height;
    const bh = this.bodyHeight;
    const c = boxCurves(t, Math.max(1, combo.length));
    g.lean = lerp(0.32, 0.12, c.guard);
    g.crouch = lerp(0.1 * bh, 0.12 * bh + Math.abs(c.bob) * 0.05 * bh, c.guard);
    g.sway = c.bob * 0.06 * H;
    g.roll = c.bob * 0.08;
    g.headTurn = -c.bob * 0.15;
    for (const s of SIDES) {
      const o = s === 'L' ? 1 : -1;
      // Guard: fists up by the chin, the lead (left) a little further out
      this.local(this.handGoal[s], o * 0.12 * H, 0.8 * H, (s === 'L' ? 0.26 : 0.2) * H);
      g.handW[s] = Math.max(0.85, c.guard);
    }
    const step = c.blow >= 0 ? combo[c.blow] : undefined;
    if (!step) return;
    const s = step.side;
    const o = s === 'L' ? 1 : -1;
    const aim = tgt ? _v4.copy(tgt) : this.local(_v4, 0, 0.9 * H, 0.6 * H);
    const from = this.handGoal[s];
    const e = c.extend;
    switch (step.blow) {
      case 'jab':
      case 'cross':
        from.lerp(aim, e);
        g.twist = -o * (step.blow === 'cross' ? 0.45 : 0.2) * e;
        break;
      case 'hook': {
        from.lerp(aim, e);
        // Round the side, elbow up
        from.x += o * 0.28 * H * Math.sin(e * Math.PI);
        g.twist = -o * 0.6 * e;
        g.roll -= o * 0.08 * e;
        break;
      }
      case 'uppercut': {
        // Dips, then drives up from the hip
        const low = this.local(_v0, o * 0.12 * H, 0.5 * H, 0.28 * H);
        from.copy(low).lerp(aim, e);
        g.crouch += (1 - e) * 0.1 * bh;
        g.rise += e * 0.05 * H;
        g.twist = -o * 0.3 * e;
        break;
      }
    }
  }

  /** The victory show after the Tower's fall: chest beats, laughter, V signs, dance. */
  private celebrationGoals(g: PoseGoals, scenes: readonly GorilleCelebration[], t: number): void {
    const now = celebrationAt(scenes, t);
    if (!now) return;
    const H = this.height;
    const bh = this.bodyHeight;
    const w = now.weight;
    const u = now.local;
    switch (now.scene) {
      case 'chest3': {
        // Rears right up, three huge blows (right, left, right), roaring at the sky
        let beat = 0;
        let side: Side = 'R';
        CHEST3_BEATS.forEach((at, i) => {
          const b = bump(u - at, 0.2);
          if (b > beat) {
            beat = b;
            side = i % 2 === 0 ? 'R' : 'L';
          }
        });
        this.drum(g, w, side, beat, 0.32);
        g.lean = lerp(0.32, -0.28, w);
        g.headUp = w * 0.85;
        g.rise = w * 0.07 * H;
        break;
      }
      case 'laugh': {
        // Head thrown back, shoulders shaking with laughter, a fist on its belly, slapping its thigh
        const shake = Math.sin(u * 30) * 0.5 + Math.sin(u * 17) * 0.5;
        g.lean = lerp(0.32, -0.3 + 0.06 * Math.sin(u * 13), w);
        g.headUp = w * (0.85 + 0.12 * shake);
        g.rise = w * (0.015 * H * Math.abs(shake));
        g.crouch = lerp(0.1 * bh, 0.06 * bh, w);
        g.swell = w * 0.1;
        const belly = this.object.worldToLocal(this.getWeakPointWorldPosition(_v3));
        this.local(this.handGoal.R, belly.x - 0.06 * H, belly.y - 0.18 * H, belly.z + 0.08 * H);
        const slap = Math.max(0, Math.sin(u * 9)) ** 2;
        this.local(this.handGoal.L, 0.28 * H, (0.36 + slap * 0.15) * H, 0.12 * H);
        g.handW.L = g.handW.R = Math.max(0.85, w);
        g.hand.L = this.handGoal.L;
        g.hand.R = this.handGoal.R;
        break;
      }
      case 'victory': {
        // Both arms up and out, two fingers spread in a V on each hand, bouncing on its feet
        g.lean = lerp(0.32, -0.12, w);
        g.crouch = lerp(0.1 * bh, 0.04 * bh, w);
        g.rise = w * Math.abs(Math.sin(u * 5)) * 0.03 * H;
        g.headUp = w * 0.45;
        g.vSign = w;
        for (const s of SIDES) {
          const o = s === 'L' ? 1 : -1;
          this.local(this.handGoal[s], o * 0.42 * H, 1.12 * H + Math.sin(u * 5 + o) * 0.03 * H, 0.12 * H);
          g.hand[s] = this.handGoal[s];
          g.handW[s] = Math.max(0.85, w);
        }
        break;
      }
      case 'dance': {
        // Hips swaying, arms pumping in turn, stepping side to side, head nodding to the beat
        const beat = u * Math.PI * 2 * 1.6;
        g.lean = lerp(0.32, 0.05, w);
        g.crouch = lerp(0.1 * bh, (0.12 + 0.05 * Math.abs(Math.sin(beat))) * bh, w);
        g.sway = w * Math.sin(beat * 0.5) * 0.07 * H;
        g.roll = w * Math.sin(beat * 0.5) * 0.12;
        g.twist = w * Math.sin(beat * 0.5) * 0.35;
        g.headUp = w * (0.2 + 0.15 * Math.sin(beat));
        for (const s of SIDES) {
          const o = s === 'L' ? 1 : -1;
          const pump = Math.sin(beat + (s === 'L' ? 0 : Math.PI));
          this.local(this.handGoal[s], o * 0.34 * H, (0.7 + 0.3 * pump) * H, (0.18 + 0.08 * pump) * H);
          g.hand[s] = this.handGoal[s];
          g.handW[s] = Math.max(0.85, w);
          const leg = s === 'L' ? this.legs[0]! : this.legs[1]!;
          const lift = Math.max(0, Math.sin(beat * 0.5 + (s === 'L' ? 0 : Math.PI))) * 0.18 * bh * w;
          this.local(this.footGoal[s], leg.home.x + g.sway * 0.6, lift, leg.home.z);
          g.foot[s] = this.footGoal[s];
          g.footW[s] = w;
        }
        break;
      }
    }
  }

  // ---------------------------------------------------------------- solve

  private solvePose(dt: number, rage: number): void {
    const g = this.goals;
    for (const leg of this.legs) {
      leg.thigh.quaternion.copy(leg.rest[0]);
      leg.calf.quaternion.copy(leg.rest[1]);
      leg.foot.quaternion.copy(leg.rest[2]);
    }
    for (const arm of this.arms) {
      arm.upper.quaternion.copy(arm.rest[0]);
      arm.fore.quaternion.copy(arm.rest[1]);
      arm.hand.quaternion.copy(arm.rest[2]);
    }
    this.waist.quaternion.copy(this.waistRest);
    this.spine.quaternion.copy(this.spineRest);
    this.head.quaternion.copy(this.headRest);

    // Body: crouch / rise, seated (pelvis down to the pivot), lean, sway and roll
    const bh = this.bodyHeight;
    const seatedY = 0.12 * bh;
    const standY = bh - this.sCrouch + this.sRise;
    this.body.position.set(this.sSway, lerp(standY, seatedY, g.seated), 0);
    this.body.rotation.set(this.sLean, 0, this.sRoll, 'YXZ');
    this.object.updateMatrixWorld(true);
    const objQ = worldQuat(this.object, _q2);
    const lateral = _v3.set(1, 0, 0).applyQuaternion(objQ).normalize().clone();
    const airborne = this.object.position.y - this.ground(this.object.position.x, this.object.position.z) > 0.6 * this.k;

    // Legs: feet planted flat; tucked in the air; forward when seated; driven feet (kick,
    // gallop, dance) blended over their default
    for (const leg of this.legs) {
      const out = leg.side === 'L' ? 1 : -1;
      const tuckY = g.tuck * 0.35 * bh;
      _goal.set(leg.home.x, tuckY, leg.home.z + g.tuck * 0.1 * bh);
      if (g.seated > 0) {
        // Seated on the dome: legs forward and down its slope
        _v0.set(leg.home.x * 1.25, -0.2 * bh, 0.75 * this.legReach);
        _goal.lerp(_v0, g.seated);
      }
      const driven = g.foot[leg.side];
      const fw = g.footW[leg.side];
      if (driven && fw > 0) _goal.lerp(driven, fw);
      this.object.localToWorld(_goal);
      if (!airborne && g.seated <= 0) {
        const floor = this.ground(_goal.x, _goal.z);
        // Planted feet sit on the ground; a lifted foot (kick, stride, dance step) keeps its height
        _goal.y = driven && fw > 0 ? Math.max(floor, _goal.y) : floor;
      }
      _goal.y += this.ankleHeight;
      solveTwoBone(leg.thigh, leg.calf, (o) => leg.foot.getWorldPosition(o), _goal, _up);
      // Knees forward and slightly out (up when seated)
      _v0.set(out * 0.2, g.seated * 0.8, 1).applyQuaternion(objQ);
      applyPole(leg.thigh, leg.calf, _goal, _v0);
      setBoneWorldQuat(leg.foot, _q0.copy(objQ).multiply(leg.footRel));
    }

    // Torso twist towards what it looks at, plus the blows' twist; chest swell; head
    let yawGoal = 0;
    if (this.hasLook) {
      const bearing = Math.atan2(this.lookAt.x - this.object.position.x, this.lookAt.z - this.object.position.z);
      yawGoal = clamp(wrapAngle(bearing - this.heading), -0.8, 0.8);
    }
    this.torsoYaw = damp(this.torsoYaw, yawGoal * 0.6, 8, dt);
    rotateBoneWorld(this.waist, _q0.setFromAxisAngle(_up, this.torsoYaw + this.sTwist));
    if (Math.abs(this.sSwell) > 1e-4) rotateBoneWorld(this.spine, _q0.setFromAxisAngle(lateral, -this.sSwell));
    this.scanTimer -= dt * (1 + rage);
    if (this.scanTimer <= 0) {
      this.scanTimer = 0.35 + this.rand() * 0.6;
      this.scanTarget = (this.rand() - 0.5) * 1.2;
    }
    const headYawGoal = (this.hasLook ? clamp(yawGoal - this.torsoYaw, -0.6, 0.6) : g.vSign > 0 || g.headUp > 0.4 ? 0 : this.scanTarget) + g.headTurn - this.sTwist * 0.5;
    this.headYaw = damp(this.headYaw, headYawGoal, this.hasLook ? 6 : 14, dt);
    // Keep the head level-ish whatever the lean (a gorilla looks ahead while hunched)
    let pitchGoal = g.headUp - this.sLean * 0.8 + this.sSwell;
    if (this.hasLook) {
      this.head.getWorldPosition(_v0);
      pitchGoal += clamp(Math.atan2(this.lookAt.y - _v0.y, Math.hypot(this.lookAt.x - _v0.x, this.lookAt.z - _v0.z)), -0.4, 0.5);
    }
    this.headPitch = damp(this.headPitch, pitchGoal, 7, dt);
    rotateBoneWorld(this.head, _q0.setFromAxisAngle(_up, this.headYaw));
    if (Math.abs(this.headPitch) > 1e-4) rotateBoneWorld(this.head, _q0.setFromAxisAngle(lateral, -this.headPitch));

    // Arms: fist goals by IK, elbows out and back
    for (const arm of this.arms) {
      const s = arm.side;
      const w = g.handW[s];
      const goalLocal = g.hand[s];
      if (!goalLocal || w <= 0.001) continue;
      const fist = (o: THREE.Vector3) => arm.hand.localToWorld(o.copy(arm.fistLocal));
      fist(_v1);
      _goal.copy(goalLocal);
      this.object.localToWorld(_goal);
      _goal.lerp(_v1, 1 - w);
      solveTwoBone(arm.upper, arm.fore, fist, _goal, _up);
      const out = s === 'L' ? 1 : -1;
      _v0.set(out * 0.8, -0.2, -0.6).applyQuaternion(objQ);
      applyPole(arm.upper, arm.fore, _goal, _v0);
    }
    // The V of victory: the fingers slide out of the fists
    for (const arm of this.arms) {
      arm.vFingers.visible = this.sV > 0.02;
      arm.vFingers.scale.setScalar(Math.max(0.02, this.sV));
    }
  }




  // ---------------------------------------------------------------- FX

  private updateFx(dt: number, drive: GorilleDrive): void {
    const k = this.k;
    // Landing dust (bounds and rump slam)
    const crossedAt = (a: GorilleDrive['action'], at: number) =>
      drive.action === a && this.lastAction === a && this.lastT < at && drive.actionT >= at;
    const landed =
      crossedAt('leap', LEAP_LAND_T) ||
      crossedAt('grab', GRAB_LAND_T) ||
      (drive.action === 'butt' && buttCurves(drive.actionT).squash > 0.95 && buttCurves(this.lastT).squash <= 0.95);
    if (landed) this.puffDust(drive.action === 'butt' ? 2 : 1.3);
    // Running on all fours: a puff of dust at each stride
    if (drive.action === 'gallop' || drive.action === 'chase') {
      const stride = drive.action === 'gallop' ? gallopCurves(drive.actionT).stride : chaseCurves(drive.actionT).stride;
      if (stride < this.lastStride) this.puffDust(0.6);
      this.lastStride = stride;
    }
    // Victory show: a reactor flash on each of the three huge chest blows
    const show = drive.celebration;
    if (show) {
      const now = celebrationAt(show.scenes, show.t);
      const prevT = this.lastShow;
      if (now?.scene === 'chest3' && prevT >= 0) {
        const before = celebrationAt(show.scenes, prevT);
        if (before?.scene === 'chest3') for (const at of CHEST3_BEATS) if (before.local < at && now.local >= at) this.flash = 1;
      }
      this.lastShow = show.t;
    }

    // Chest beat: reactor flash on every blow
    if (drive.action === 'chest' && this.lastAction === 'chest') {
      for (const at of chestBeatTimes()) if (this.lastT < at && drive.actionT >= at) this.flash = 1;
    }
    this.flash = Math.max(0, this.flash - dt * 5);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * (1.5 + drive.rage * 5));
    const bare = drive.action === 'chest' ? 1.5 : 0;
    this.glow = damp(this.glow, 2.2 + pulse * 0.8 + drive.rage * 1.6 + bare, 6, dt);
    for (const m of this.materials) m.emissiveIntensity = this.glow + this.flash * 5 + (this.hitFlash > 0 ? 6 : 0);
    // Reactor flare (the bare weak point while it drums, a pulse otherwise)
    const flare = Math.max(this.flash, bare * 0.35, drive.rage * 0.15);
    this.reactorFlare.visible = flare > 0.02;
    if (this.reactorFlare.visible) {
      this.object.worldToLocal(this.getWeakPointWorldPosition(_v0));
      this.reactorFlare.position.copy(_v0);
      const sz = (2.4 + flare * 4) * k;
      this.reactorFlare.scale.set(sz, sz, 1);
      this.reactorFlare.material.opacity = Math.min(1, flare);
    }

    // Breath: a gust cone from the muzzle towards the target
    const blowing = drive.action === 'breath' && drive.actionT >= BREATH_BLOW_START && drive.actionT < BREATH_BLOW_END;
    if (blowing) {
      const strength = breathCurves(drive.actionT).blow;
      this.getMouthWorldPosition(_v0);
      if (drive.target) _v1.set(drive.target.x, drive.target.y, drive.target.z).sub(_v0).normalize();
      else _v1.set(Math.sin(this.heading), -0.25, Math.cos(this.heading)).normalize();
      this.gustAcc += dt * 70 * strength;
      while (this.gustAcc >= 1) {
        this.gustAcc -= 1;
        this.spawnGust(_v0, _v1);
      }
    } else {
      this.gustAcc = 0;
    }
    for (const gu of this.gusts) {
      if (gu.t < 0) continue;
      gu.t += dt;
      const u = gu.t / gu.life;
      if (u >= 1) {
        gu.t = -1;
        gu.s.visible = false;
        continue;
      }
      gu.s.position.addScaledVector(gu.vel, dt);
      gu.vel.multiplyScalar(1 - dt * 0.6);
      const sz = (1.5 + u * 9) * k;
      gu.s.scale.set(sz, sz, 1);
      gu.s.material.opacity = 0.55 * (1 - u) * Math.min(1, u * 6);
    }
    for (const d of this.dust) {
      if (d.t < 0) continue;
      d.t += dt;
      const u = d.t / 1.6;
      if (u >= 1) {
        d.t = -1;
        d.s.visible = false;
        continue;
      }
      d.s.position.addScaledVector(d.vel, dt);
      d.vel.multiplyScalar(1 - dt * 1.5);
      const sz = (3 + u * 8) * k;
      d.s.scale.set(sz, sz * 0.6, 1);
      d.s.material.opacity = 0.45 * (1 - u);
    }
  }

  private spawnGust(from: THREE.Vector3, dir: THREE.Vector3): void {
    let slot = this.gusts[0]!;
    for (const g of this.gusts) if (g.t < 0) {
      slot = g;
      break;
    }
    const spread = 0.45;
    slot.vel
      .set(dir.x + (this.rand() - 0.5) * spread, dir.y + (this.rand() - 0.5) * spread * 0.5, dir.z + (this.rand() - 0.5) * spread)
      .normalize()
      .multiplyScalar((22 + this.rand() * 12) * this.k);
    slot.s.position.copy(from);
    slot.t = 0;
    slot.life = 0.9 + this.rand() * 0.4;
    slot.s.visible = true;
  }

  private puffDust(strength: number): void {
    const p = this.object.position;
    const y = this.ground(p.x, p.z) + 0.8 * this.k;
    for (const d of this.dust) {
      const a = this.rand() * Math.PI * 2;
      d.t = 0;
      d.s.position.set(p.x + Math.cos(a) * 2 * this.k, y, p.z + Math.sin(a) * 2 * this.k);
      d.vel.set(Math.cos(a), 0.15, Math.sin(a)).multiplyScalar((5 + this.rand() * 4) * this.k * strength);
      d.s.visible = true;
    }
  }
}

let sharedAsset: Promise<GorilleAsset> | null = null;
/** Shared asset, decoded once per session (a failed load is retried on the next call). */
export function loadTripoGorilleAsset(): Promise<GorilleAsset> {
  sharedAsset ??= GorilleModel.load().catch((err: unknown) => {
    sharedAsset = null;
    throw err;
  });
  return sharedAsset;
}
