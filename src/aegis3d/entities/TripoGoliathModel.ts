import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGltfFile } from './enemyAssets';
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
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { GATLING_SPINUP, OVERDRIVE_PERIOD, OVERDRIVE_RELEASE_T, SWAT, SWAT_PERIOD, overdriveCurves, swatPose } from './goliathLogic';
import type { GoliathDrive, GoliathSide } from './goliathLogic';

/**
 * GOLIATH — 25 m bipedal war mech, level-5 final boss (Tripo PBR mesh + biped rig).
 *
 * - Colossus stomp gait: 2-bone IK legs with flat feet, lateral hip weight shift, torso
 *   counter-rotation, high knee lift, footstep callback (stomp shake, sparks, dust).
 * - GATLING: waist twists to the aim point, both arms aim, 0.5 s spin-up, alternating
 *   recoil, tracers + muzzle flashes.
 * - SWAT (anti-drone, CEO rule): whenever the player drone comes within reach the nearest
 *   arm cocks back and swings through it (2-bone arm IK). `onSwat(hit)` reports the result.
 *   Speed is progressive (`params.swatSpeed`, see swatSpeedFor()).
 * - OVERDRIVE (phase 2): feet wide, arms back, reactor + exhausts to max → shockwave ring
 *   and embers (`onOverdrive`).
 *
 * World convention: 1 unit = 1 m, forward = +Z, up = +Y, pivot = bottom-centre between the feet.
 * The source GLB faces +X; the wrapper rotates it so the public object faces +Z.
 *
 * Game port (tranche B4b): copy of the lab model (`protocole-aegis`) + an "engine interface"
 * section. In the game the engine walks the boss and owns its gatling bursts, overdrive and
 * swat timers (`src/game/bossRules.ts`), then calls `syncExternalPose`; no point light
 * (`castLight: false`), shockwave ring sized to the gameplay radius (`shockRadius`).
 */

export type GoliathState = 'IDLE' | 'WALK' | 'GATLING' | 'SWAT' | 'OVERDRIVE' | 'FOLLOW_CURSOR';
export type GroundHeightFn = (x: number, z: number) => number;

export const GOLIATH_GLB = 'goliath_rigged.glb';
export const GOLIATH_HEIGHT = 25;

const CRIMSON = 0xff1e42;

type Side = GoliathSide;
const SIDES: readonly Side[] = ['L', 'R'];

const findBone = (root: THREE.Object3D, name: string): THREE.Bone => findRigBone(root, name, 'GoliathModel');
const findSkinnedMesh = (root: THREE.Object3D): THREE.SkinnedMesh => findRigMesh(root, 'GoliathModel');

// ---------------------------------------------------------------------------
// Shared asset
// ---------------------------------------------------------------------------

export interface GoliathAsset {
  readonly template: THREE.Object3D;
  readonly box: THREE.Box3;
  /** Gun muzzle (tip of the rotary cannon) in hand-bone local space. */
  readonly muzzleLocal: Record<Side, THREE.Vector3>;
  /** Top of each dorsal exhaust stack, in Spine02 local space. */
  readonly exhaustLocal: Record<Side, THREE.Vector3>;
  /** Centre of the chest reactor, in Spine02 local space. */
  readonly reactorLocal: THREE.Vector3;
  /** Ankle joint height above the sole, model units. */
  readonly ankleHeight: number;
  readonly softTexture: THREE.Texture;
  readonly flameTexture: THREE.Texture;
}

/**
 * The Tripo auto-rig placed the right knee joint ~0.1 model units (≈ 2.7 m) behind the
 * visible knee, so the right leg bent around the wrong point (thigh wobbling inward).
 * Moves the right knee joints to the mirror of the left knee, keeps every other joint where
 * it was, then re-binds the skeleton at this rest pose (the mesh does not move at rest).
 */
function fixRightKnee(template: THREE.Object3D): void {
  template.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(template);
  const world = new Map<THREE.Bone, THREE.Vector3>();
  for (const b of mesh.skeleton.bones) world.set(b, b.getWorldPosition(new THREE.Vector3()));
  const lKnee = findBone(template, 'L_Calf').getWorldPosition(new THREE.Vector3());
  const knee = new THREE.Vector3(lKnee.x, lKnee.y, -lKnee.z); // mirror across the sagittal plane (z)
  const ankle = findBone(template, 'R_Foot').getWorldPosition(new THREE.Vector3());
  for (const name of ['R_Calf', 'R_KneeShareBone', 'R_ThighTwist02']) world.get(findBone(template, name))?.copy(knee);
  world.get(findBone(template, 'R_CalfTwist01'))?.copy(knee).lerp(ankle, 0.5);
  // Re-apply the world positions top-down (parents first: bones array is in hierarchy order
  // for this rig, but walk the tree to be safe).
  const visit = (o: THREE.Object3D) => {
    const b = o as THREE.Bone;
    const p = world.get(b);
    if (b.isBone && p && b.parent) {
      b.parent.updateMatrixWorld(true);
      b.position.copy(b.parent.worldToLocal(p.clone()));
      b.updateMatrixWorld(true);
    }
    for (const c of o.children) visit(c);
  };
  visit(template);
  template.updateMatrixWorld(true);
  mesh.skeleton.calculateInverses();
  mesh.bind(mesh.skeleton, mesh.matrixWorld);
}

function analyseRig(template: THREE.Object3D): Omit<GoliathAsset, 'template' | 'softTexture' | 'flameTexture'> {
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

  // Muzzle: furthest forearm/hand vertex along the elbow → hand direction.
  const muzzleLocal = {} as Record<Side, THREE.Vector3>;
  for (const side of SIDES) {
    const fore = findBone(template, `${side}_Forearm`);
    const hand = findBone(template, `${side}_Hand`);
    const owned = subtree(fore);
    const e = fore.getWorldPosition(new THREE.Vector3());
    const dir = hand.getWorldPosition(new THREE.Vector3()).sub(e).normalize();
    let best = -Infinity;
    const tip = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      if (!owned.has(dominant[i] ?? -1)) continue;
      P(i, v);
      const d = v.clone().sub(e).dot(dir);
      if (d > best) {
        best = d;
        tip.copy(v);
      }
    }
    muzzleLocal[side] = hand.worldToLocal(tip);
  }

  // Exhaust stacks: highest torso vertices on each side of the head.
  const spine = findBone(template, 'Spine02');
  const head = findBone(template, 'Head');
  const torso = subtree(spine);
  const headSet = subtree(head);
  const armSets = SIDES.map((s) => subtree(findBone(template, `${s}_Upperarm`)));
  const exhaustLocal = {} as Record<Side, THREE.Vector3>;
  for (const side of SIDES) {
    const sign = side === 'L' ? -1 : 1;
    let best = -Infinity;
    const top = new THREE.Vector3(box.min.x, box.max.y, sign * size.z * 0.15);
    for (let i = 0; i < pos.count; i++) {
      const d = dominant[i] ?? -1;
      if (!torso.has(d) || headSet.has(d) || armSets.some((s) => s.has(d))) continue;
      P(i, v);
      if (v.z * sign < size.z * 0.05) continue;
      if (v.y > best) {
        best = v.y;
        top.copy(v);
      }
    }
    exhaustLocal[side] = spine.worldToLocal(top);
  }

  // Reactor: front-most chest vertex near the midline, between waist and neck.
  const chestLo = box.min.y + size.y * 0.55;
  const chestHi = box.min.y + size.y * 0.78;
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

  // Ankle height above the sole.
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
  return { box, muzzleLocal, exhaustLocal, reactorLocal, ankleHeight };
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

export interface GoliathOptions {
  getGroundHeight?: GroundHeightFn;
  /** Total height in metres (default 25 m, bible 1:1). */
  height?: number;
  castShadow?: boolean;
  /** Reactor and muzzle point lights (lab: on; the game lights through `cityLights`). */
  castLight?: boolean;
  /** Overdrive ring radius at its widest (m). Default: the lab's 59 m at 25 m. */
  shockRadius?: number;
  seed?: number;
  onFootstep?: (position: THREE.Vector3, strength: number) => void;
  /** End of a swat: `hit` true if the fist went through the drone (once per swat). */
  onSwat?: (hit: boolean, fist: THREE.Vector3) => void;
  /** Overdrive shockwave released at the feet. */
  onOverdrive?: (position: THREE.Vector3) => void;
}

export interface GoliathParams {
  speedMultiplier: number;
  /** Swat speed multiplier (progressive difficulty, see swatSpeedFor()). */
  swatSpeed: number;
  /** Minimum seconds between two swats (at swatSpeed 1). */
  swatCooldown: number;
  /** Fist hit radius around the drone, metres. */
  swatHitRadius: number;
  /** Lateral foot spacing vs the (very wide) Tripo bind pose: 1 = bind pose. */
  stanceWidth: number;
}

interface LegRuntime {
  side: Side;
  thigh: THREE.Bone;
  calf: THREE.Bone;
  foot: THREE.Bone;
  rest: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
  /** Foot orientation relative to the object (kept flat while walking). */
  footRel: THREE.Quaternion;
  home: THREE.Vector3;
  planted: THREE.Vector3;
  swingFrom: THREE.Vector3;
  swinging: boolean;
  swingK: number;
  target: THREE.Vector3;
}

interface ArmRuntime {
  side: Side;
  upper: THREE.Bone;
  fore: THREE.Bone;
  hand: THREE.Bone;
  rest: [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion];
  muzzleLocal: THREE.Vector3;
  recoil: number;
  flash: THREE.Sprite;
}

/** m/s at 25 m. GATLING = slow advance while firing (march barrage). */
const SPEED: Record<GoliathState, number> = { IDLE: 0, WALK: 2.4, GATLING: 1.0, SWAT: 1.6, OVERDRIVE: 0, FOLLOW_CURSOR: 3.2 };
const SWING_FRACTION = 0.42;
const TRACERS = 28;
const EMBERS = 40;
const DUST = 6;

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _a = new THREE.Vector3();
const _c = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _up = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
/** IK goal scratch, never touched inside solveTwoBone(). */
const _goal = new THREE.Vector3();
const _id = new THREE.Quaternion();

const clamp = THREE.MathUtils.clamp;
const damp = (cur: number, target: number, lambda: number, dt: number): number => THREE.MathUtils.damp(cur, target, lambda, dt);
const smooth = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class GoliathModel {
  readonly object = new THREE.Group();
  readonly params: GoliathParams = { speedMultiplier: 1, swatSpeed: 1, swatCooldown: 2.6, swatHitRadius: 4.5, stanceWidth: 0.7 };
  readonly height: number;
  readonly scale: number;

  private readonly body = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly legs: LegRuntime[] = [];
  private readonly arms: ArmRuntime[] = [];
  private readonly waist: THREE.Bone;
  private readonly spine: THREE.Bone;
  private readonly head: THREE.Bone;
  private readonly waistRest = new THREE.Quaternion();
  private readonly headRest = new THREE.Quaternion();
  private readonly reactorLocal: THREE.Vector3;
  private readonly exhaustLocal: Record<Side, THREE.Vector3>;
  private ground: GroundHeightFn;
  private readonly bodyHeight: number;
  private readonly ankleHeight: number;
  private readonly armReach: number;
  private readonly k: number;
  private readonly rand: () => number;
  private readonly onFootstep: GoliathOptions['onFootstep'];
  private readonly onSwat: GoliathOptions['onSwat'];
  private readonly onOverdrive: GoliathOptions['onOverdrive'];

  // fx
  private readonly reactorLight: THREE.PointLight | null;
  private readonly muzzleLight: THREE.PointLight | null;
  private readonly flames: { side: Side; sprites: THREE.Sprite[] }[] = [];
  private readonly smoke: { s: THREE.Sprite; t: number; side: Side }[] = [];
  private readonly tracers: { m: THREE.Mesh; t: number; from: THREE.Vector3; to: THREE.Vector3 }[] = [];
  private readonly tracerGeo: THREE.BoxGeometry;
  private readonly tracerMat: THREE.MeshBasicMaterial;
  private readonly embers: { s: THREE.Sprite; t: number; vel: THREE.Vector3 }[] = [];
  private readonly dust: { s: THREE.Sprite; t: number }[] = [];
  private readonly shock: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly disposables: { dispose(): void }[] = [];
  private shockT = -1;
  private readonly shockMax: number;
  /** World-space FX (overdrive ring, embers, smoke, dust, tracers). */
  private readonly fxRoot = new THREE.Group();
  private hitFlash = 0;
  /** Driven mode (`syncExternalPose`): the engine owns the timers and the swat hit. */
  private driven = false;

  private target: THREE.Vector3 | null = null;
  private aim: THREE.Vector3 | null = null;
  private drone: THREE.Vector3 | null = null;
  private heading = 0;
  private speed = 0;
  private prevSpeed = 0;
  private yawRate = 0;
  private phase = 0;
  private time = 0;
  private sway = 0;
  private bob = 0;
  private lean = 0;
  private gaitW = 0;
  private hipYaw = 0;
  /** 0 = drone level with the shoulder, 1 = drone well above it (uppercut swat). */
  private swatHigh = 0;
  private headPitch = 0;
  private torsoYaw = 0;
  private headYaw = 0;
  private scanTarget = 0;
  private scanTimer = 0;
  private spin = 0;
  /** 0..1 gatling aim weight of the arms (eased). */
  private aimW = 0;
  private fireTimer = 0;
  private fireSide = 0;
  private swatT = -1;
  private swatSide: Side = 'R';
  private swatHit = false;
  private swatCooldown = 0;
  private readonly swatDrone = new THREE.Vector3();
  private overT = -1;
  private glow = 2.6;

  static async load(): Promise<GoliathAsset> {
    const gltf = await loadGltfFile(GOLIATH_GLB);
    fixRightKnee(gltf.scene);
    return {
      template: gltf.scene,
      ...analyseRig(gltf.scene),
      softTexture: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.35, 'rgba(255,255,255,0.45)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
      flameTexture: radialTexture([
        [0, 'rgba(255,250,230,1)'],
        [0.25, 'rgba(255,170,60,0.9)'],
        [0.6, 'rgba(255,60,20,0.35)'],
        [1, 'rgba(255,30,0,0)'],
      ]),
    };
  }

  constructor(asset: GoliathAsset, options: GoliathOptions = {}) {
    this.ground = options.getGroundHeight ?? (() => 0);
    this.height = options.height ?? GOLIATH_HEIGHT;
    this.k = this.height / GOLIATH_HEIGHT;
    this.scale = this.height / asset.box.getSize(_v0).y;
    this.onFootstep = options.onFootstep;
    this.onSwat = options.onSwat;
    this.onOverdrive = options.onOverdrive;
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

    // Pivot heights measured in model space, before parenting to the scaled group.
    model.updateMatrixWorld(true);
    const hipY = findBone(model, 'Hip').getWorldPosition(_v0).y;
    this.bodyHeight = (hipY - asset.box.min.y) * this.scale;
    this.ankleHeight = asset.ankleHeight * this.scale;
    const sh = findBone(model, 'R_Upperarm').getWorldPosition(new THREE.Vector3());
    const el = findBone(model, 'R_Forearm').getWorldPosition(new THREE.Vector3());
    const hd = findBone(model, 'R_Hand').localToWorld(asset.muzzleLocal.R.clone());
    this.armReach = (sh.distanceTo(el) + el.distanceTo(hd)) * this.scale;

    this.inner.rotation.y = -Math.PI / 2; // +X (source forward) → +Z
    this.inner.scale.setScalar(this.scale);
    this.inner.position.y = -asset.box.min.y * this.scale - this.bodyHeight;
    this.inner.add(model);
    this.body.position.y = this.bodyHeight;
    this.body.add(this.inner);
    this.object.add(this.body);
    this.object.name = 'Goliath';
    this.object.updateMatrixWorld(true);
    const objQ = worldQuat(this.object, new THREE.Quaternion());

    for (const side of SIDES) {
      const thigh = findBone(model, `${side}_Thigh`);
      const calf = findBone(model, `${side}_Calf`);
      const foot = findBone(model, `${side}_Foot`);
      const home = this.object.worldToLocal(foot.getWorldPosition(new THREE.Vector3()));
      home.y = 0;
      const footRel = objQ.clone().invert().multiply(worldQuat(foot, new THREE.Quaternion()));
      this.legs.push({
        side,
        thigh,
        calf,
        foot,
        rest: [thigh.quaternion.clone(), calf.quaternion.clone(), foot.quaternion.clone()],
        footRel,
        home,
        planted: new THREE.Vector3(),
        swingFrom: new THREE.Vector3(),
        swinging: false,
        swingK: 0,
        target: new THREE.Vector3(),
      });

      const upper = findBone(model, `${side}_Upperarm`);
      const fore = findBone(model, `${side}_Forearm`);
      const hand = findBone(model, `${side}_Hand`);
      const flash = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: asset.flameTexture,
          color: 0xffb070,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          transparent: true,
          toneMapped: false,
          opacity: 0,
        }),
      );
      flash.visible = false;
      this.object.add(flash);
      this.disposables.push(flash.material);
      this.arms.push({
        side,
        upper,
        fore,
        hand,
        rest: [upper.quaternion.clone(), fore.quaternion.clone(), hand.quaternion.clone()],
        muzzleLocal: asset.muzzleLocal[side].clone(),
        recoil: 0,
        flash,
      });
    }

    // The Tripo bind pose is not symmetric (right foot ~0.4 m further in than the left):
    // the right foot mirrors the left one, which reads better.
    const homeL = this.legs[0]!.home;
    this.legs[1]!.home.set(-homeL.x, 0, homeL.z);

    this.waist = findBone(model, 'Waist');
    this.spine = findBone(model, 'Spine02');
    this.head = findBone(model, 'Head');
    this.waistRest.copy(this.waist.quaternion);
    this.headRest.copy(this.head.quaternion);
    this.reactorLocal = asset.reactorLocal.clone();
    this.exhaustLocal = { L: asset.exhaustLocal.L.clone(), R: asset.exhaustLocal.R.clone() };

    // Lights
    const castLight = options.castLight ?? true;
    this.reactorLight = castLight ? new THREE.PointLight(CRIMSON, 0, 30 * this.k, 2) : null;
    this.muzzleLight = castLight ? new THREE.PointLight(0xffa050, 0, 40 * this.k, 2) : null;
    if (this.reactorLight && this.muzzleLight) this.object.add(this.reactorLight, this.muzzleLight);
    this.shockMax = options.shockRadius ?? 59 * this.k;

    // Exhaust flames (stacked additive sprites) + smoke
    for (const side of SIDES) {
      const sprites: THREE.Sprite[] = [];
      for (let i = 0; i < 4; i++) {
        const s = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: asset.flameTexture,
            color: i === 0 ? 0xfff0d0 : 0xff6a2a,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            transparent: true,
            toneMapped: false,
          }),
        );
        this.disposables.push(s.material);
        sprites.push(s);
        this.object.add(s);
      }
      this.flames.push({ side, sprites });
      for (let i = 0; i < 6; i++) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: asset.softTexture, color: 0x2a2a2e, transparent: true, depthWrite: false, opacity: 0 }));
        this.disposables.push(s.material);
        this.smoke.push({ s, t: i / 6, side });
      }
    }

    // Tracers
    this.tracerGeo = new THREE.BoxGeometry(0.18, 0.18, 1);
    this.tracerGeo.translate(0, 0, 0.5);
    this.tracerMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xff6a30).multiplyScalar(4),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.disposables.push(this.tracerGeo, this.tracerMat);
    for (let i = 0; i < TRACERS; i++) {
      const m = new THREE.Mesh(this.tracerGeo, this.tracerMat);
      m.visible = false;
      m.frustumCulled = false;
      this.tracers.push({ m, t: -1, from: new THREE.Vector3(), to: new THREE.Vector3() });
    }

    // Overdrive ring + embers, footstep dust
    const ringGeo = new THREE.RingGeometry(0.86, 1, 112);
    ringGeo.rotateX(-Math.PI / 2);
    this.shock = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xff3b1f).multiplyScalar(3),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    this.shock.visible = false;
    this.disposables.push(ringGeo, this.shock.material);
    for (let i = 0; i < EMBERS; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: asset.softTexture, color: 0xff8a3a, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false }),
      );
      s.visible = false;
      this.disposables.push(s.material);
      this.embers.push({ s, t: -1, vel: new THREE.Vector3() });
    }
    for (let i = 0; i < DUST; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: asset.softTexture, color: 0x8f8a86, transparent: true, depthWrite: false, opacity: 0 }));
      s.visible = false;
      this.disposables.push(s.material);
      this.dust.push({ s, t: -1 });
    }

    this.placeAt(0, 0, 0);
  }

  // ---------------------------------------------------------------- API

  setTarget(point: THREE.Vector3 | null): void {
    if (point) (this.target ??= new THREE.Vector3()).copy(point);
    else this.target = null;
  }

  /** Gatling / gaze target (world). */
  setAimTarget(point: THREE.Vector3 | null): void {
    if (point) (this.aim ??= new THREE.Vector3()).copy(point);
    else this.aim = null;
  }

  /** Player drone position (world) — the Goliath swats it whenever it comes within reach. */
  setDroneTarget(point: THREE.Vector3 | null): void {
    if (point) (this.drone ??= new THREE.Vector3()).copy(point);
    else this.drone = null;
  }

  get position(): THREE.Vector3 {
    return this.object.position;
  }

  get currentHeading(): number {
    return this.heading;
  }

  /** Arm reach from the shoulder to the cannon muzzle, metres. */
  get reach(): number {
    return this.armReach;
  }

  get isSwatting(): boolean {
    return this.swatT >= 0;
  }

  /** World position of the shoulder joint of one arm. */
  getShoulder(side: Side, out = new THREE.Vector3()): THREE.Vector3 {
    return (side === 'L' ? this.arms[0]! : this.arms[1]!).upper.getWorldPosition(out);
  }

  placeAt(x: number, z: number, heading = this.heading): void {
    this.heading = heading;
    this.speed = 0;
    this.prevSpeed = 0;
    this.object.position.set(x, this.ground(x, z), z);
    this.object.rotation.set(0, heading, 0);
    this.object.updateMatrixWorld(true);
    for (const leg of this.legs) {
      this.homeWorld(leg, leg.planted, 0);
      leg.target.copy(leg.planted);
      leg.swinging = false;
    }
  }

  update(dt: number, state: GoliathState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    this.ensureFxParented();
    this.updateCombat(dt, state);
    this.steer(dt, state);
    this.updateGait(dt, state);
    this.updateBody(dt);
    this.solvePose(dt, state);
    this.updateFx(dt, state);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    for (const s of this.smoke) s.s.removeFromParent();
    for (const e of this.embers) e.s.removeFromParent();
    for (const d of this.dust) d.s.removeFromParent();
    for (const t of this.tracers) t.m.removeFromParent();
    this.shock.removeFromParent();
    this.reactorLight?.dispose();
    this.muzzleLight?.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  /** World-space FX: in `fxWorldGroup`, or next to the object in the lab. */
  private ensureFxParented(): void {
    if (this.shock.parent === this.fxRoot) return;
    this.fxRoot.add(this.shock);
    for (const s of this.smoke) this.fxRoot.add(s.s);
    for (const e of this.embers) this.fxRoot.add(e.s);
    for (const d of this.dust) this.fxRoot.add(d.s);
    for (const t of this.tracers) this.fxRoot.add(t.m);
    if (!this.fxRoot.parent) this.object.parent?.add(this.fxRoot);
  }

  // ---------------------------------------------------------------- engine interface

  get group(): THREE.Group {
    return this.object;
  }
  /** World-space FX (overdrive ring, embers, smoke, dust, tracers): added next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  /** World position of the chest reactor (bible weak point), from the last solved pose. */
  getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.spine.localToWorld(out.copy(this.reactorLocal));
  }
  /** Cannon muzzle (the fist) of one arm, world, from the last solved pose (swat hit test). */
  getFistWorldPosition(side: Side, out: THREE.Vector3): THREE.Vector3 {
    const arm = side === 'L' ? this.arms[0]! : this.arms[1]!;
    return arm.hand.localToWorld(out.copy(arm.muzzleLocal));
  }
  /** The arm that can swat a drone at `p` now (the lab's reach test), or null. */
  swatArmFor(p: { x: number; y: number; z: number }): Side | null {
    _v3.set(p.x, p.y, p.z);
    const side = this.nearestArm(_v3);
    const d = this.getShoulder(side, _v0).distanceTo(_v3);
    return d < this.armReach * 1.12 && d > this.armReach * 0.25 ? side : null;
  }
  /** Chest reactor relative to the ground pivot, at rest facing +Z (engine hit volumes). */
  measureHitFrame(): { reactor: THREE.Vector3 } {
    this.placeAt(0, 0, 0);
    this.solvePose(0, 'IDLE');
    return { reactor: this.getWeakPointWorldPosition(new THREE.Vector3()) };
  }
  /** Clears every transient effect and timer (new boss). */
  resetFx(): void {
    this.overT = -1;
    this.swatT = -1;
    this.swatHit = false;
    this.swatCooldown = 0;
    this.swatHigh = 0;
    this.spin = 0;
    this.aimW = 0;
    this.fireTimer = 0;
    this.hitFlash = 0;
    this.shockT = -1;
    this.shock.visible = false;
    for (const a of this.arms) {
      a.recoil = 0;
      a.flash.visible = false;
    }
    for (const t of this.tracers) {
      t.t = -1;
      t.m.visible = false;
    }
    for (const e of this.embers) {
      e.t = -1;
      e.s.visible = false;
    }
    for (const d of this.dust) {
      d.t = -1;
      d.s.visible = false;
    }
  }
  /**
   * Driven mode: the engine walks the boss (position, heading) and owns the gatling bursts,
   * the overdrive cycle and the swat (`stepGoliath`); the model derives its stomp gait from
   * the real motion, aims at `aim`, throws the swat at the drone and plays the overdrive ring.
   */
  /**
   * E3b-3: terrain the feet plant on. Carried by two Titan Carriers, the Goliath stands on a
   * virtual floor in the air, lowered to the street as it is set down.
   */
  setGroundHeight(fn: GroundHeightFn): void {
    this.ground = fn;
  }

  /**
   * E3b-4 (CEO): carried under the Titans, the Goliath does not walk in the void: no gait
   * cycle, each foot hangs under its hip whatever the flight speed.
   */
  carried = false;

  /**
   * Flight on its dorsal thrusters (CEO, 2026-12-04), driven by the engine: height of its feet
   * (world, exact: no smoothing), thrust 0..1 (plume down and back, glow) and forward lean (rad).
   * Its legs hang under it. Null: on foot.
   */
  flight: { y: number; thrust: number; pitch: number } | null = null;

  private hangLegs(): void {
    for (const leg of this.legs) {
      this.homeWorld(leg, leg.planted, 0);
      // Feet hang a little below the hips' floor, toes down
      leg.planted.y -= 0.6 * this.k;
      leg.target.copy(leg.planted);
      leg.swinging = false;
      leg.swingK = 0;
    }
  }

  syncExternalPose(x: number, z: number, yaw: number, dt: number, drive: GoliathDrive): void {
    dt = Math.min(dt, 1 / 20);
    if (dt <= 0) return;
    this.driven = true;
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    this.ensureFxParented();
    const pos = this.object.position;
    const moved = Math.hypot(x - pos.x, z - pos.z);
    const turn = wrapAngle(yaw - this.heading);
    this.yawRate = damp(this.yawRate, turn / dt, 5, dt);
    this.heading = wrapAngle(yaw);
    this.prevSpeed = this.speed;
    this.speed = this.carried || this.flight ? 0 : damp(this.speed, moved / dt, 6, dt);
    pos.x = x;
    pos.z = z;
    this.object.rotation.y = this.heading;

    // The last aim point is kept while the arms ease back to their guard
    if (drive.aim) (this.aim ??= new THREE.Vector3()).set(drive.aim.x, drive.aim.y, drive.aim.z);
    if (drive.drone) (this.drone ??= new THREE.Vector3()).set(drive.drone.x, drive.drone.y, drive.drone.z);
    else this.drone = null;

    this.overT = drive.overT;
    if (drive.overdriveRelease) this.releaseOverdrive();
    this.spin = clamp(this.spin + (drive.gatling && drive.swatT < 0 ? dt / GATLING_SPINUP : -dt / 1.2), 0, 1);

    if (drive.swatT >= 0) {
      // A new swat: the fist starts on the drone, tracks it until the strike, then commits
      if (this.swatT < 0 || drive.swatT < this.swatT) {
        this.swatSide = drive.swatSide;
        if (this.drone) this.swatDrone.copy(this.drone);
      }
      this.swatT = drive.swatT;
      if (this.drone && this.swatT < SWAT.windup) this.swatDrone.lerp(this.drone, 1 - Math.exp(-dt * 8));
      const sh = this.getShoulder(this.swatSide, _v2);
      const el = Math.atan2(this.swatDrone.y - sh.y, Math.hypot(this.swatDrone.x - sh.x, this.swatDrone.z - sh.z));
      this.swatHigh = damp(this.swatHigh, smooth((el - 0.12) / 0.6), 6, dt);
    } else {
      this.swatT = -1;
      this.swatHigh = damp(this.swatHigh, 0, 2, dt);
    }

    // Aiming while it has a target (the bursts only spin the barrels: no arm snapping)
    const state: GoliathState = this.overT >= 0 ? 'OVERDRIVE' : drive.aim ? 'GATLING' : 'WALK';
    if (this.carried || this.flight) this.hangLegs();
    else this.updateGait(dt, state);
    this.updateBody(dt);
    this.solvePose(dt, state);
    this.updateFx(dt, state);
  }

  // ---------------------------------------------------------------- combat timelines

  private updateCombat(dt: number, state: GoliathState): void {
    // Overdrive (loops while OVERDRIVE, finishes its cycle otherwise).
    const prevOver = this.overT;
    if (state === 'OVERDRIVE') this.overT = this.overT < 0 ? 0 : (this.overT + dt) % OVERDRIVE_PERIOD;
    else if (this.overT >= 0) {
      this.overT += dt;
      if (this.overT >= OVERDRIVE_PERIOD) this.overT = -1;
    }
    if (prevOver >= 0 && this.overT >= OVERDRIVE_RELEASE_T && prevOver < OVERDRIVE_RELEASE_T) this.releaseOverdrive();

    // Gatling spin (spin-up 0.5 s, spin-down slower).
    const firing = state === 'GATLING' && this.swatT < 0;
    this.spin = clamp(this.spin + (firing ? dt / GATLING_SPINUP : -dt / 1.2), 0, 1);

    // Swat: triggered whenever the drone is within reach (not during overdrive).
    this.swatCooldown = Math.max(0, this.swatCooldown - dt * this.params.swatSpeed);
    if (this.swatT < 0 && this.drone && this.overT < 0 && this.swatCooldown <= 0) {
      const side = this.nearestArm(this.drone);
      const shoulder = this.getShoulder(side, _v0);
      const d = shoulder.distanceTo(this.drone);
      // Rising on its legs adds ~1 m of reach for drones overhead.
      if (d < this.armReach * 1.12 && d > this.armReach * 0.25) {
        this.swatT = 0;
        this.swatSide = side;
        this.swatHit = false;
        this.swatDrone.copy(this.drone);
      }
    }
    if (this.swatT >= 0) {
      this.swatT += dt * this.params.swatSpeed;
      // Track the drone until the strike starts, then commit to the swing.
      if (this.drone && this.swatT < SWAT.windup) this.swatDrone.lerp(this.drone, 1 - Math.exp(-dt * 8));
      // How far above the shoulder the drone is → uppercut instead of a sideways swing.
      const sh = this.getShoulder(this.swatSide, _v2);
      const dy = this.swatDrone.y - sh.y;
      const el = Math.atan2(dy, Math.hypot(this.swatDrone.x - sh.x, this.swatDrone.z - sh.z));
      this.swatHigh = damp(this.swatHigh, smooth((el - 0.12) / 0.6), 6, dt);
      if (this.swatT >= SWAT_PERIOD) {
        const arm = this.swatSide === 'L' ? this.arms[0]! : this.arms[1]!;
        if (!this.swatHit) this.onSwat?.(false, arm.hand.localToWorld(_v1.copy(arm.muzzleLocal)));
        this.swatT = -1;
        this.swatCooldown = this.params.swatCooldown;
      }
    } else {
      this.swatHigh = damp(this.swatHigh, 0, 2, dt);
    }
  }

  private nearestArm(p: THREE.Vector3): Side {
    this.object.worldToLocal(_v1.copy(p));
    return _v1.x > 0 ? 'L' : 'R'; // object +X = creature's left
  }

  private releaseOverdrive(): void {
    _v0.copy(this.object.position);
    this.shockT = 0;
    this.shock.position.set(_v0.x, this.ground(_v0.x, _v0.z) + 0.1, _v0.z);
    this.shock.visible = true;
    for (const e of this.embers) {
      e.t = 0;
      const a = this.rand() * Math.PI * 2;
      const r = (2 + this.rand() * 4) * this.k;
      e.s.position.set(_v0.x + Math.cos(a) * r, _v0.y + (8 + this.rand() * 10) * this.k, _v0.z + Math.sin(a) * r);
      e.vel.set(Math.cos(a) * (3 + this.rand() * 6), (12 + this.rand() * 16), Math.sin(a) * (3 + this.rand() * 6)).multiplyScalar(this.k);
      e.s.visible = true;
    }
    this.onOverdrive?.(_v0.clone());
  }

  // ---------------------------------------------------------------- locomotion

  private steer(dt: number, state: GoliathState): void {
    let desiredSpeed = 0;
    let desiredHeading = this.heading;
    const pos = this.object.position;
    const arrive = 6 * this.k;
    let goal: THREE.Vector3 | null = this.target;
    if (state === 'SWAT' && this.drone) goal = this.drone;
    if (goal) {
      const dx = goal.x - pos.x;
      const dz = goal.z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.2) desiredHeading = Math.atan2(dx, dz);
      if (state === 'WALK') desiredSpeed = SPEED.WALK * clamp((dist - arrive * 0.3) / arrive, 0, 1);
      else if (state === 'FOLLOW_CURSOR') desiredSpeed = clamp((dist - arrive) * 0.5, 0, SPEED.FOLLOW_CURSOR);
      else if (state === 'SWAT') desiredSpeed = SPEED.SWAT * clamp((dist - this.armReach * 0.6) / arrive, 0, 1);
      // March barrage: keeps firing at the aim point while advancing on its destination.
      else if (state === 'GATLING') desiredSpeed = SPEED.GATLING * clamp((dist - arrive * 2.5) / arrive, 0, 1);
      if (dist < arrive * 0.3) desiredHeading = this.heading;
    } else if (state === 'GATLING' && this.aim) {
      // Turn the whole body only when the aim leaves the waist's twist range.
      const err = wrapAngle(Math.atan2(this.aim.x - pos.x, this.aim.z - pos.z) - this.heading);
      if (Math.abs(err) > 0.9) desiredHeading = this.heading + err - Math.sign(err) * 0.9;
    }
    const planted = this.overT >= 0 || this.swatT >= 0;
    if (planted) desiredSpeed = 0;
    desiredSpeed *= this.params.speedMultiplier * this.k;

    const turnRate = 0.45;
    const err = wrapAngle(desiredHeading - this.heading);
    const turn = clamp(err, -turnRate * dt, turnRate * dt) * (this.overT >= 0 ? 0 : 1);
    this.heading = wrapAngle(this.heading + turn);
    this.yawRate = damp(this.yawRate, turn / Math.max(dt, 1e-4), 5, dt);
    desiredSpeed *= clamp(Math.cos(err) * 1.3, 0, 1);
    const accel = 1.4 * this.k;
    this.prevSpeed = this.speed;
    this.speed = Math.max(0, this.speed + clamp(desiredSpeed - this.speed, -accel * 1.5 * dt, accel * dt));
    pos.x += Math.sin(this.heading) * this.speed * dt;
    pos.z += Math.cos(this.heading) * this.speed * dt;
    this.object.rotation.y = this.heading;
  }

  /** Neutral ground point under a foot; `spread` widens the stance (overdrive brace). */
  private homeWorld(leg: LegRuntime, out: THREE.Vector3, spread: number): THREE.Vector3 {
    // Narrower than the bind pose when walking; the overdrive brace spreads back out wide.
    const width = THREE.MathUtils.lerp(this.params.stanceWidth, 1.45, spread);
    out.set(leg.home.x * width, 0, leg.home.z);
    this.object.localToWorld(out);
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private updateGait(dt: number, state: GoliathState): void {
    const v = this.speed;
    const { charge } = overdriveCurves(this.overT);
    const stride = clamp(2.2 * this.k + v * 0.9, 2 * this.k, 5.5 * this.k);
    let worst = 0;
    let airborne = false;
    for (const leg of this.legs) {
      this.homeWorld(leg, _v0, charge);
      worst = Math.max(worst, Math.hypot(leg.planted.x - _v0.x, leg.planted.z - _v0.z));
      airborne ||= leg.swinging;
    }
    const settle = worst > 0.8 * this.k || Math.abs(this.yawRate) > 0.05;
    const cycleRate = v > 0.05 ? Math.max(v / (stride * 2), 0.28) : settle || airborne ? 0.45 : 0;
    this.phase = (this.phase + cycleRate * dt) % 1;
    const cycle = cycleRate > 0 ? 1 / cycleRate : 2.2;
    const vx = Math.sin(this.heading) * v;
    const vz = Math.cos(this.heading) * v;
    // Knee lift ~7 % of the height at full march (a 25 m mech lifts its foot ~1.8 m).
    const lift = (1.0 + 0.8 * Math.min(1, v / (2 * this.k))) * this.k * (state === 'IDLE' && !settle ? 0.6 : 1);
    const strength = clamp(0.5 + v / (3 * this.k), 0.5, 1);

    this.legs.forEach((leg, i) => {
      const local = (this.phase - i * 0.5 + 4) % 1;
      const inSwing = local < SWING_FRACTION && (cycleRate > 0 || leg.swinging);
      if (inSwing && !leg.swinging) {
        leg.swinging = true;
        leg.swingFrom.copy(leg.planted);
      }
      if (leg.swinging && !inSwing) {
        leg.swinging = false;
        leg.swingK = 0;
        this.landing(leg, 0, vx, vz, cycle, charge, leg.planted);
        leg.target.copy(leg.planted);
        this.footstep(leg.planted, strength);
        return;
      }
      if (leg.swinging) {
        const sp = clamp(local / SWING_FRACTION, 0, 1);
        leg.swingK = sp;
        this.landing(leg, (1 - sp) * cycle * SWING_FRACTION, vx, vz, cycle, charge, _v1);
        // Heavy stomp: the foot peels off, travels forward high, then drops hard and flat.
        const e = smooth(sp);
        leg.target.lerpVectors(leg.swingFrom, _v1, e);
        const arc = sp < 0.75 ? Math.sin((sp / 0.75) * Math.PI * 0.5) : Math.cos(((sp - 0.75) / 0.25) * Math.PI * 0.5);
        leg.target.y = THREE.MathUtils.lerp(leg.swingFrom.y, _v1.y, e) + arc * lift;
      } else {
        leg.target.copy(leg.planted);
      }
    });
  }

  private landing(leg: LegRuntime, remaining: number, vx: number, vz: number, cycle: number, spread: number, out: THREE.Vector3): THREE.Vector3 {
    this.homeWorld(leg, out, spread);
    const lead = remaining + cycle * (1 - SWING_FRACTION) * 0.5;
    out.x += vx * lead;
    out.z += vz * lead;
    out.y = this.ground(out.x, out.z);
    return out;
  }

  private footstep(p: THREE.Vector3, strength: number): void {
    this.onFootstep?.(p, strength);
    let slot = this.dust[0]!;
    for (const d of this.dust) if (d.t < 0 || d.t > slot.t) slot = d;
    slot.t = 0;
    slot.s.position.set(p.x, p.y + 0.6 * this.k, p.z);
    slot.s.visible = true;
    (slot.s.material as THREE.SpriteMaterial).opacity = 0.38 * strength;
  }

  // ---------------------------------------------------------------- body

  private updateBody(dt: number): void {
    const k = this.k;
    const { charge, burst } = overdriveCurves(this.overT);
    const center = this.ground(this.object.position.x, this.object.position.z);
    const feet = (this.legs[0]!.planted.y + this.legs[1]!.planted.y) / 2;
    this.object.position.y = this.flight ? this.flight.y : damp(this.object.position.y, feet * 0.5 + center * 0.5, 5, dt);

    // Everything below is locked to the gait phase. Leg 0 (left) swings on phase [0, SWING),
    // leg 1 on [0.5, 0.5 + SWING); mid-stance of a foot ≈ middle of the other's swing.
    const walking = this.legs.some((l) => l.swinging) ? 1 : 0;
    this.gaitW = damp(this.gaitW, Math.max(clamp(this.speed / (1.2 * k), 0, 1), walking * 0.5), 4, dt);
    const w = this.gaitW;
    const mid = SWING_FRACTION / 2;
    const ph = (this.phase - mid) * Math.PI * 2;
    // Pelvis over the stance foot (right foot = -X at phase `mid`), ~0.3 m at 25 m.
    this.sway = -0.3 * k * Math.cos(ph) * w;
    // Highest when the stance leg passes under the body, sinks on each heel strike.
    this.bob = 0.26 * k * Math.cos(ph * 2) * w;
    // Hips turn with the swinging leg; the torso counter-rotates (applied on the waist).
    this.hipYaw = -0.07 * Math.sin(ph + Math.PI * 0.25) * w;
    const breathe = Math.sin(this.time * 0.8) * 0.08 * k * (1 - w);
    // Upward swat: the colossus rises on its legs and leans back to reach a high drone.
    const sw = swatPose(this.swatT);
    const reachUp = this.swatHigh * (sw.windup * 0.4 + sw.swing * sw.weight * 1.0);
    const crouch = -0.5 * k * w - charge * 1.3 * k + burst * 0.4 * k + reachUp * 0.9 * k;
    const accelLean = clamp(((this.speed - this.prevSpeed) / Math.max(dt, 1e-4)) * 0.02, -0.04, 0.04);
    this.lean = damp(this.lean, accelLean + 0.035 * w - charge * 0.06 - reachUp * 0.12 + (this.flight?.pitch ?? 0), 3, dt);

    this.body.position.set(this.sway, this.bodyHeight + crouch + this.bob + breathe, 0);
    const roll = (-this.sway / k) * 0.035;
    this.body.rotation.set(this.lean, this.hipYaw, roll, 'YXZ');
  }

  // ---------------------------------------------------------------- pose

  private solvePose(dt: number, state: GoliathState): void {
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
    this.head.quaternion.copy(this.headRest);
    this.object.updateMatrixWorld(true);
    _up.set(0, 1, 0);
    const objQ = worldQuat(this.object, _q2);

    // Legs: ankle target above the foot target, knees pointing forward (slightly out), flat feet.
    for (const leg of this.legs) {
      _goal.copy(leg.target);
      _goal.y += this.ankleHeight;
      solveTwoBone(leg.thigh, leg.calf, (out) => leg.foot.getWorldPosition(out), _goal, _up);
      const out = leg.side === 'L' ? 1 : -1;
      const pole = _c.set(out * 0.12, 0, 1).applyQuaternion(objQ);
      applyPole(leg.thigh, leg.calf, _goal, pole.clone());
      setBoneWorldQuat(leg.foot, _q0.copy(objQ).multiply(leg.footRel));
    }

    // Waist twist towards the active target (swat drone > gatling aim > gaze).
    const { charge } = overdriveCurves(this.overT);
    const sw = swatPose(this.swatT);
    let lookAt: THREE.Vector3 | null = null;
    if (this.swatT >= 0) lookAt = this.swatDrone;
    else if (state === 'GATLING' || state === 'FOLLOW_CURSOR') lookAt = this.aim ?? this.target;
    let yawGoal = 0;
    if (lookAt) {
      const bearing = Math.atan2(lookAt.x - this.object.position.x, lookAt.z - this.object.position.z);
      yawGoal = clamp(wrapAngle(bearing - this.heading), -1.0, 1.0);
    }
    // Swat: twist away during the wind-up, whip through on the strike.
    const twistSign = this.swatSide === 'L' ? 1 : -1;
    yawGoal += twistSign * (sw.windup * 0.45 - sw.swing * sw.weight * 0.35);
    this.torsoYaw = damp(this.torsoYaw, yawGoal * (1 - charge), this.swatT >= 0 ? 10 : 3, dt);
    // Torso counter-rotates against the hips while walking (shoulders vs pelvis).
    const counter = -this.hipYaw * 1.6;
    rotateBoneWorld(this.waist, _q0.setFromAxisAngle(_up, this.torsoYaw + counter));
    // Lateral axis of the body (object +X = creature's left), used for bending / pitching.
    const lateral = _v3.set(1, 0, 0).applyQuaternion(objQ).normalize();
    // High swat: arch the back to reach upward.
    const bendBack = this.swatHigh * (sw.windup * 0.12 + sw.swing * sw.weight * 0.22);
    if (bendBack > 1e-4) rotateBoneWorld(this.waist, _q0.setFromAxisAngle(lateral, -bendBack));

    // Head: follows the target (yaw + pitch up to a flying drone), scans when idle.
    this.scanTimer -= dt;
    if (this.scanTimer <= 0) {
      this.scanTimer = 1.5 + this.rand() * 2.5;
      this.scanTarget = (this.rand() - 0.5) * 0.9;
    }
    const headGoal = lookAt ? clamp(yawGoal - this.torsoYaw, -0.5, 0.5) : state === 'IDLE' ? this.scanTarget : 0;
    this.headYaw = damp(this.headYaw, headGoal, 3, dt);
    let pitchGoal = 0;
    if (lookAt) {
      this.head.getWorldPosition(_a);
      pitchGoal = clamp(Math.atan2(lookAt.y - _a.y, Math.hypot(lookAt.x - _a.x, lookAt.z - _a.z)), -0.3, 0.6) - bendBack;
    }
    this.headPitch = damp(this.headPitch, pitchGoal, 4, dt);
    rotateBoneWorld(this.head, _q0.setFromAxisAngle(_up, this.headYaw));
    if (Math.abs(this.headPitch) > 1e-4) rotateBoneWorld(this.head, _q0.setFromAxisAngle(_v3.set(1, 0, 0).applyQuaternion(objQ), -this.headPitch));

    // Arms (aim weight eased in and out).
    this.aimW = damp(this.aimW, state === 'GATLING' ? 1 : 0, 5, dt);
    for (const arm of this.arms) {
      const muzzle = (out: THREE.Vector3) => arm.hand.localToWorld(out.copy(arm.muzzleLocal));
      if (this.swatT >= 0 && arm.side === this.swatSide && sw.weight > 0) {
        this.swatArm(arm, sw, muzzle);
        continue;
      }
      // Overdrive: arms thrown back and out.
      if (charge > 0) {
        const out = arm.side === 'L' ? 1 : -1;
        rotateBoneWorld(arm.upper, _q0.setFromAxisAngle(_v0.set(0, 0, 1).applyQuaternion(objQ), out * -0.45 * charge));
        rotateBoneWorld(arm.upper, _q0.setFromAxisAngle(_v0.set(1, 0, 0).applyQuaternion(objQ), -0.5 * charge));
        continue;
      }
      // Gatling aim (also a lighter guard aim while walking with a target).
      const aimW = this.aimW;
      // Walking arm swing, opposite to the leg on the same side (left arm back when the
      // left leg is forward). Heavy cannons: small amplitude, slight lag behind the legs.
      if (this.gaitW > 0.01) {
        const ph = (this.phase - SWING_FRACTION / 2) * Math.PI * 2 - 0.35;
        const swing = 0.13 * Math.sin(ph + Math.PI * 0.25) * this.gaitW * (1 - aimW * 0.8);
        const a = arm.side === 'L' ? swing : -swing;
        rotateBoneWorld(arm.upper, _q0.setFromAxisAngle(_v3.set(1, 0, 0).applyQuaternion(objQ), a));
      }
      if (aimW > 0 && this.aim) {
        arm.upper.getWorldPosition(_a);
        muzzle(_c);
        _v0.subVectors(_c, _a).normalize();
        _v1.subVectors(this.aim, _a).normalize();
        _q0.setFromUnitVectors(_v0, _v1);
        _q3.copy(_id).slerp(_q0, aimW);
        rotateBoneWorld(arm.upper, _q3);
      }
      // Recoil kick (pitch the forearm up).
      if (arm.recoil > 0.001) {
        arm.fore.getWorldPosition(_a);
        muzzle(_c);
        _v0.subVectors(_c, _a).normalize();
        _axis.crossVectors(_v0, _up).normalize();
        rotateBoneWorld(arm.fore, _q0.setFromAxisAngle(_axis, -arm.recoil * 0.12));
      }
    }
  }

  /** Swat arc: guard → cocked above/behind the shoulder → through the drone → follow-through. */
  private swatArm(arm: ArmRuntime, sw: ReturnType<typeof swatPose>, muzzle: (out: THREE.Vector3) => THREE.Vector3): void {
    const k = this.k;
    const shoulder = arm.upper.getWorldPosition(new THREE.Vector3());
    const rest = muzzle(new THREE.Vector3());
    const out = arm.side === 'L' ? 1 : -1;
    const R = this.armReach;
    const hi = this.swatHigh;
    // Object-space directions.
    const fwd = _v0.set(0, 0, 1).transformDirection(this.object.matrixWorld).clone();
    const left = _v1.set(1, 0, 0).transformDirection(this.object.matrixWorld).clone();
    // Drone level with the shoulder → cocked high and behind, sideways haymaker.
    // Drone overhead (usual case, it flies at 30-40 m) → cocked low by the hip, uppercut.
    const cockLevel = shoulder.clone().addScaledVector(fwd, -0.35 * R).addScaledVector(left, out * 0.55 * R).add(_v2.set(0, 0.55 * R, 0));
    const cockHigh = shoulder.clone().addScaledVector(fwd, -0.25 * R).addScaledVector(left, out * 0.4 * R).add(_v2.set(0, -0.45 * R, 0));
    const cocked = cockLevel.lerp(cockHigh, hi);
    // Clamp the drone point to what the arm can reach.
    const d = this.swatDrone.clone().sub(shoulder);
    if (d.length() > R * 0.98) d.setLength(R * 0.98);
    const hitP = shoulder.clone().add(d);
    // Follow-through: carries on past the drone (down for a haymaker, up and across for an uppercut).
    const follow = hitP.clone().add(hitP.clone().sub(cocked).multiplyScalar(0.4 - hi * 0.15));
    follow.y += THREE.MathUtils.lerp(-3, 1.5, hi) * k;
    follow.addScaledVector(left, -out * hi * 0.25 * R);
    let goal: THREE.Vector3;
    if (sw.swing <= 0) goal = rest.clone().lerp(cocked, sw.windup);
    else {
      // Quadratic Bézier through hitP at s = 0.5.
      const s = sw.swing;
      const ctrl = hitP.clone().multiplyScalar(2).sub(cocked.clone().add(follow).multiplyScalar(0.5));
      goal = cocked
        .clone()
        .multiplyScalar((1 - s) * (1 - s))
        .add(ctrl.multiplyScalar(2 * (1 - s) * s))
        .add(follow.clone().multiplyScalar(s * s));
      goal.lerp(rest, 1 - sw.weight);
    }
    solveTwoBone(arm.upper, arm.fore, muzzle, goal, _up);

    if (!this.driven && sw.lethal && !this.swatHit && this.drone) {
      const fist = muzzle(new THREE.Vector3());
      if (fist.distanceTo(this.drone) < this.params.swatHitRadius * k) {
        this.swatHit = true;
        this.onSwat?.(true, fist);
      }
    }
  }

  // ---------------------------------------------------------------- FX

  private updateFx(dt: number, state: GoliathState): void {
    const k = this.k;
    const { charge, burst } = overdriveCurves(this.overT);
    const combat = state === 'GATLING' ? 0.6 : 0;

    // Reactor + warning lights pulse faster in combat / overdrive.
    const rate = 1.2 + combat * 4 + charge * 9;
    const pulse = 0.5 + 0.5 * Math.sin(this.time * rate);
    this.glow = damp(this.glow, 2.4 + pulse * 0.9 + combat * 0.8 + charge * 5 + burst * 4 + (this.flight?.thrust ?? 0) * 2.5, 8, dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    for (const m of this.materials) m.emissiveIntensity = this.glow + (this.hitFlash > 0 ? 6 : 0);
    this.spine.localToWorld(_v0.copy(this.reactorLocal));
    this.object.worldToLocal(_v0);
    if (this.reactorLight) {
      this.reactorLight.position.set(_v0.x, _v0.y, _v0.z + 2 * k);
      this.reactorLight.intensity = (60 + this.glow * 40 + burst * 400) * k * k;
    }

    // Exhaust flames; in flight, long thruster plumes thrown down and back
    const jet = smooth(this.flight?.thrust ?? 0);
    const flameScale = (1 + charge * 1.2 + burst * 1.5 + (this.speed > 0.5 ? 0.25 : 0)) * (1 + jet * 2.4);
    for (const f of this.flames) {
      this.spine.localToWorld(_v0.copy(this.exhaustLocal[f.side]));
      this.object.worldToLocal(_v0);
      f.sprites.forEach((s, i) => {
        const flick = 0.75 + 0.25 * Math.sin(this.time * (23 + i * 7) + i * 2.1) * Math.sin(this.time * 11.3 + i);
        const h = (1.4 + i * 1.1) * k * flameScale * flick;
        const off = (0.3 + i * 0.9) * k * flameScale;
        s.position.set(_v0.x, _v0.y + off * (1 - 2 * jet), _v0.z - off * 0.5 * jet);
        // (a thruster plume is long and narrow)
        s.scale.set(h * (0.9 - i * 0.14) * (1 - 0.55 * jet), h * 1.5, 1);
        s.material.opacity = (i === 0 ? 0.95 : 0.7 - i * 0.12) * Math.min(1, flick + 0.1);
      });
    }
    // Smoke rising from the stacks.
    for (const sm of this.smoke) {
      sm.t += dt * 0.28;
      if (sm.t > 1) sm.t -= 1;
      this.spine.localToWorld(_v0.copy(this.exhaustLocal[sm.side]));
      const t = sm.t;
      sm.s.position.set(_v0.x + Math.sin(t * 5 + sm.side.length) * 1.2 * k, _v0.y + (3 + t * 14) * k, _v0.z);
      const sz = (2 + t * 7) * k;
      sm.s.scale.set(sz, sz, 1);
      sm.s.material.opacity = 0.42 * Math.sin(t * Math.PI) * (1 + charge * 0.6);
    }

    // Gatling: alternate arms, tracers, muzzle flashes.
    let flashing = 0;
    if (this.spin >= 1 && state === 'GATLING' && this.aim && this.swatT < 0) {
      this.fireTimer -= dt;
      while (this.fireTimer <= 0) {
        this.fireTimer += 0.055;
        this.fireSide = 1 - this.fireSide;
        const arm = this.arms[this.fireSide]!;
        arm.recoil = 1;
        this.spawnTracer(arm);
      }
    }
    for (const arm of this.arms) {
      arm.recoil = damp(arm.recoil, 0, 18, dt);
      const on = arm.recoil > 0.3 && state === 'GATLING';
      arm.flash.visible = on;
      if (on) {
        arm.hand.localToWorld(_v0.copy(arm.muzzleLocal));
        this.object.worldToLocal(_v0);
        arm.flash.position.copy(_v0);
        const s = (2.2 + this.rand() * 1.6) * k;
        arm.flash.scale.set(s, s, 1);
        arm.flash.material.opacity = arm.recoil;
        flashing = Math.max(flashing, arm.recoil);
        this.muzzleLight?.position.copy(_v0);
      }
    }
    if (this.muzzleLight) this.muzzleLight.intensity = flashing * 900 * k * k;
    for (const tr of this.tracers) {
      if (tr.t < 0) continue;
      tr.t += dt;
      const t = tr.t / 0.16;
      if (t >= 1) {
        tr.t = -1;
        tr.m.visible = false;
        continue;
      }
      // A short bright bolt travelling from the muzzle to the impact.
      const head = _v0.lerpVectors(tr.from, tr.to, Math.min(1, t * 1.2));
      const tail = _v1.lerpVectors(tr.from, tr.to, Math.max(0, t * 1.2 - 0.35));
      tr.m.position.copy(tail);
      tr.m.lookAt(head);
      tr.m.scale.set(k, k, Math.max(0.1, tail.distanceTo(head)));
    }

    // Overdrive ring + embers.
    if (this.shockT >= 0) {
      this.shockT += dt;
      const t = this.shockT / 1.4;
      if (t >= 1) {
        this.shockT = -1;
        this.shock.visible = false;
      } else {
        this.shock.scale.setScalar(4 * k + (this.shockMax - 4 * k) * smooth(Math.pow(t, 0.55)));
        this.shock.material.opacity = 1 - t;
      }
    }
    for (const e of this.embers) {
      if (e.t < 0) continue;
      e.t += dt;
      if (e.t > 2.4) {
        e.t = -1;
        e.s.visible = false;
        continue;
      }
      e.vel.y -= 6 * k * dt;
      e.s.position.addScaledVector(e.vel, dt);
      const s = (0.5 + 0.4 * Math.sin(e.t * 20)) * k;
      e.s.scale.set(s, s, 1);
      e.s.material.opacity = 1 - e.t / 2.4;
    }
    for (const d of this.dust) {
      if (d.t < 0) continue;
      d.t += dt;
      const t = d.t / 1.6;
      if (t >= 1) {
        d.t = -1;
        d.s.visible = false;
        continue;
      }
      const sz = (3 + t * 7) * k;
      d.s.scale.set(sz, sz * 0.55, 1);
      d.s.position.y += dt * 0.9 * k;
      const mat = d.s.material as THREE.SpriteMaterial;
      mat.opacity = Math.max(0, mat.opacity - dt * 0.25);
    }
  }

  private spawnTracer(arm: ArmRuntime): void {
    if (!this.aim) return;
    let slot = this.tracers[0]!;
    for (const t of this.tracers) if (t.t < 0) {
      slot = t;
      break;
    }
    arm.hand.localToWorld(slot.from.copy(arm.muzzleLocal));
    const spread = 1.4 * this.k;
    slot.to.copy(this.aim).add(_v2.set((this.rand() - 0.5) * spread, (this.rand() - 0.5) * spread, (this.rand() - 0.5) * spread));
    slot.t = 0;
    slot.m.visible = true;
  }
}

let sharedAsset: Promise<GoliathAsset> | null = null;
/** Shared asset, decoded once per session (a failed load is retried on the next call). */
export function loadTripoGoliathAsset(): Promise<GoliathAsset> {
  sharedAsset ??= GoliathModel.load().catch((err: unknown) => {
    sharedAsset = null;
    throw err;
  });
  return sharedAsset;
}
