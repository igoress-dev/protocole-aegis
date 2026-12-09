import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGltfFile } from './enemyAssets';
import { applyObsidianFinish } from './obsidianFinish';
import { eachVertex, radialTexture, redVertices } from './tripoParts';
import { ABYSS_SERPENT, type SpineTrail, type Vec3 } from '../game/abyssSerpent';
import { FlameJet } from '../render/FlameJet';

/**
 * P1c-3d — Serpent des Abysses (ADDENDUM-NAUTIQUE #17): the Tripo HD serpent (100 k faces,
 * Tripo « serpentine » skeleton, no clip), in full HD first (CEO rule).
 *
 * The source mesh is coiled (studio pose: body in a loose S on the floor, neck raised, head
 * looking ahead). The model does not use the bones' local rotations: every frame it lays each
 * bone of the spine directly in the world, on the body's path swum by the engine's brain
 * (`src/game/abyssSerpent.ts`): the body along the recorded path, the neck on a curve rising
 * from its front end to the head, the skull turned by where it looks, the tail-blade bent onto
 * the dome when it is thrown. Each bone is moved rigidly from its bind pose (frame along the
 * spine, back up), so the mesh around it follows without twisting.
 *
 * The Tripo auto-rig tied part of the snout to the tail-tip bone (in the coiled pose the head
 * hangs over the tail) and mixed head and tail weights: fixed once at load, a vertex keeps only
 * the bones near its main one along the spine, and anything higher than the body in the source
 * pose belongs to the head.
 */
export const SERPENT_GLB = 'serpent_abysses_rigged.glb';
export const SERPENT_BIBLE_LENGTH = 64;
/** Bible head height (m), for the OBSIDIAN weave scale. */
const SERPENT_BIBLE_HEAD = 6;

/** Spine, head → tail (Tripo « serpentine » rig of this asset). */
const CHAIN = [
  'Head_3',
  'Head_2',
  'Head_1',
  'Head_0',
  'bone_32',
  'bone_31',
  'bone_30',
  'Tail_0',
  ...Array.from({ length: 25 }, (_, i) => `Tail_${i + 1}`),
  'bone_27',
  'bone_28',
] as const;
/** The skull bone (first of the chain). */
const SKULL = 0;
/** Body joint where the bind normals start (lying flat on the floor, back up). */
const BODY_START = 'Tail_0';
/** In the source pose the body lies below this height (raw units): above it is the head. */
const HEAD_FLOOR = 0.2;
/** A vertex keeps only the bones within this arc (raw) of its main bone along the spine. */
const WEIGHT_SPAN = 0.3;

const sanitize = (name: string) => name.replace(/[^\w]/g, '');
const plainName = (name: string) => name.replace(/^tripo/, '');

function findSkinnedMesh(root: THREE.Object3D): THREE.SkinnedMesh {
  let mesh: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error('[Serpent] no skinned mesh in asset');
  return mesh;
}

/** Index in the skeleton of a bone of the Tripo rig (GLTFLoader sanitises « tripo::Tail_0 »). */
function boneIndex(skeleton: THREE.Skeleton, name: string): number {
  const plain = sanitize(name);
  const i = skeleton.bones.findIndex((b) => b.name === name || b.name === plain || b.name === `tripo${plain}`);
  if (i < 0) throw new Error(`[Serpent] bone not found: ${name}`);
  return i;
}

export interface SerpentAsset {
  readonly template: THREE.Object3D;
  /** Skeleton index of each chain joint (head → tail). */
  readonly chain: readonly number[];
  /** Raw arc of each chain joint from the skull joint along the spine. */
  readonly arcs: readonly number[];
  /** Raw bind joint positions and bind frames (x = towards the head, y = back) of the chain. */
  readonly joints: readonly THREE.Vector3[];
  readonly restRot: readonly THREE.Matrix4[];
  /** Skull: rest frame (x = snout, y = top), and the neck's direction and back in that frame. */
  readonly skullRest: THREE.Matrix4;
  readonly neckDirInSkull: THREE.Vector3;
  readonly neckBackInSkull: THREE.Vector3;
  /** Raw lengths: whole serpent (snout to tail tip), snout beyond the skull joint. */
  readonly rawLength: number;
  readonly headReach: number;
  /** Raw body radius (armour rings, crest left out). */
  readonly bodyRadius: number;
  /** Raw skull centre, eyes and throat (weak points), mouth (plasma). */
  readonly skullCenter: THREE.Vector3;
  readonly eyes: readonly THREE.Vector3[];
  readonly throat: THREE.Vector3;
}

const UP = new THREE.Vector3(0, 1, 0);

/** Frame matrix: x = t, y = n (made orthogonal to t), z = t × n. */
function frameOf(t: THREE.Vector3, n: THREE.Vector3, out: THREE.Matrix4): THREE.Matrix4 {
  const x = _fx.copy(t).normalize();
  const y = _fy.copy(n).addScaledVector(x, -n.dot(x)).normalize();
  const z = _fz.crossVectors(x, y);
  return out.makeBasis(x, y, z);
}
const _fx = new THREE.Vector3();
const _fy = new THREE.Vector3();
const _fz = new THREE.Vector3();

/** Rotates `n` by the rotation that takes `from` to `to` (parallel transport of a normal). */
function transport(n: THREE.Vector3, from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3 {
  _tq.setFromUnitVectors(_ta.copy(from).normalize(), _tb.copy(to).normalize());
  return n.applyQuaternion(_tq);
}
const _tq = new THREE.Quaternion();
const _ta = new THREE.Vector3();
const _tb = new THREE.Vector3();

function analyse(scene: THREE.Object3D): SerpentAsset {
  scene.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(scene);
  const skeleton = mesh.skeleton;
  const bindWorld = skeleton.boneInverses.map((inv) => inv.clone().invert());
  const chain = CHAIN.map((n) => boneIndex(skeleton, n));
  const joints = chain.map((i) => new THREE.Vector3().setFromMatrixPosition(bindWorld[i]!));
  const arcs: number[] = [0];
  for (let k = 1; k < joints.length; k++) arcs.push(arcs[k - 1]! + joints[k]!.distanceTo(joints[k - 1]!));

  // Arc of every bone along the spine (off-chain bones: that of their nearest chain ancestor)
  const arcOf = new Float64Array(skeleton.bones.length);
  const chainPos = new Map(chain.map((b, k) => [b, k]));
  skeleton.bones.forEach((bone, i) => {
    let o: THREE.Object3D | null = bone;
    while (o && !chainPos.has(skeleton.bones.indexOf(o as THREE.Bone))) o = o.parent;
    const k = o ? chainPos.get(skeleton.bones.indexOf(o as THREE.Bone)) : undefined;
    // The root sits under the body's first joint
    arcOf[i] = k !== undefined ? arcs[k]! : arcs[chain.indexOf(boneIndex(skeleton, BODY_START))]!;
  });
  const skullBone = chain[SKULL]!;

  // ---- weights: the snout tied to the tail tip, head and tail mixed (see the class comment)
  const si = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
  const sw = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute;
  let fixed = 0;
  const dominant = new Int32Array(si.count);
  eachVertex(mesh, (v, i) => {
    let best = 0;
    let bw = -1;
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w > bw) {
        bw = w;
        best = si.getComponent(i, k);
      }
    }
    if (v.y > HEAD_FLOOR && arcOf[best]! > 1) best = skullBone;
    let total = 0;
    const ws = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const b = si.getComponent(i, k);
      const w = sw.getComponent(i, k);
      ws[k] = Math.abs(arcOf[b]! - arcOf[best]!) <= WEIGHT_SPAN ? w : 0;
      total += ws[k]!;
    }
    if (total < 1e-4) {
      si.setComponent(i, 0, best);
      sw.setComponent(i, 0, 1);
      for (let k = 1; k < 4; k++) sw.setComponent(i, k, 0);
      fixed++;
    } else {
      for (let k = 0; k < 4; k++) {
        const w = ws[k]! / total;
        if (Math.abs(w - sw.getComponent(i, k)) > 1e-3) fixed++;
        sw.setComponent(i, k, w);
      }
    }
    dominant[i] = best;
  });
  si.needsUpdate = true;
  sw.needsUpdate = true;

  // ---- bind frames of the spine: x towards the head, y = back (transported from the body,
  // which lies flat with its back up)
  const n = joints.length;
  const tangents = joints.map((_, k) => {
    const a = joints[Math.max(0, k - 1)]!;
    const b = joints[Math.min(n - 1, k + 1)]!;
    return a.clone().sub(b).normalize();
  });
  const normals: THREE.Vector3[] = new Array(n);
  const k0 = CHAIN.indexOf(BODY_START);
  normals[k0] = UP.clone().addScaledVector(tangents[k0]!, -UP.dot(tangents[k0]!)).normalize();
  for (let k = k0 - 1; k >= 0; k--) normals[k] = transport(normals[k + 1]!.clone(), tangents[k + 1]!, tangents[k]!);
  for (let k = k0 + 1; k < n; k++) normals[k] = transport(normals[k - 1]!.clone(), tangents[k - 1]!, tangents[k]!);
  const restRot = joints.map((_, k) => frameOf(tangents[k]!, normals[k]!, new THREE.Matrix4()));

  // ---- skull: its vertices, snout direction (level), reach, centre
  const skullJoint = joints[SKULL]!;
  const skullPts: THREE.Vector3[] = [];
  eachVertex(mesh, (v, i) => {
    if (dominant[i] === skullBone) skullPts.push(v.clone());
  });
  const center = new THREE.Vector3();
  for (const p of skullPts) center.add(p);
  center.divideScalar(Math.max(1, skullPts.length));
  let far = skullJoint.clone().add(new THREE.Vector3(0, 0, -0.3));
  let fd = 0;
  for (const p of skullPts) {
    const d = Math.hypot(p.x - skullJoint.x, p.z - skullJoint.z);
    if (d > fd) {
      fd = d;
      far = p;
    }
  }
  const snout = new THREE.Vector3(far.x - skullJoint.x, 0, far.z - skullJoint.z).normalize();
  const skullRest = frameOf(snout, UP, new THREE.Matrix4());
  const skullInv = skullRest.clone().transpose();
  const neckDirInSkull = tangents[SKULL]!.clone().applyMatrix4(skullInv);
  const neckBackInSkull = normals[SKULL]!.clone().applyMatrix4(skullInv);
  let headReach = 0;
  for (const p of skullPts) headReach = Math.max(headReach, _v.copy(p).sub(skullJoint).dot(snout));

  // ---- tail tip beyond the last joint
  const last = chain[n - 1]!;
  const tailDir = joints[n - 1]!.clone().sub(joints[n - 2]!).normalize();
  let tailReach = 0;
  eachVertex(mesh, (v, i) => {
    if (dominant[i] === last) tailReach = Math.max(tailReach, _v.copy(v).sub(joints[n - 1]!).dot(tailDir));
  });

  // ---- body radius: distance of the body's vertices to their spine segment (60th percentile:
  // the armour rings, not the dorsal crest)
  const dists: number[] = [];
  const bodyFrom = CHAIN.indexOf('Tail_3');
  const bodyTo = CHAIN.indexOf('Tail_20');
  const seg = new THREE.Line3();
  eachVertex(mesh, (v, i) => {
    const k = chain.indexOf(dominant[i]!);
    if (k < bodyFrom || k > bodyTo) return;
    seg.set(joints[k]!, joints[k + 1]!);
    seg.closestPointToPoint(v, true, _v);
    dists.push(_v.distanceTo(v));
  });
  dists.sort((a, b) => a - b);
  const bodyRadius = dists.length ? dists[Math.floor(dists.length * 0.6)]! : 0.06;

  // ---- weak points: red texels of the skull, in its frame (along the snout, height, side)
  const side = new THREE.Vector3().crossVectors(snout, UP).normalize();
  const red = redVertices(mesh, () => true).filter((v) => v.y > HEAD_FLOOR);
  let mid = 0;
  for (const p of skullPts) mid += _v.copy(p).sub(skullJoint).dot(side);
  mid /= Math.max(1, skullPts.length);
  const lateral = (p: THREE.Vector3) => _v.copy(p).sub(skullJoint).dot(side) - mid;
  const mean = (pts: THREE.Vector3[], fallback: THREE.Vector3) => {
    if (pts.length === 0) return fallback;
    const m = new THREE.Vector3();
    for (const p of pts) m.add(p);
    return m.divideScalar(pts.length);
  };
  // Along the snout from the skull joint, and height above it: the red throat glows deep in the
  // open mouth (front half, low, on the midline), the eyes sit high on both sides behind it; the
  // red seams by the joint are the neck fins, not weak points
  const along = (p: THREE.Vector3) => _v.copy(p).sub(skullJoint).dot(snout);
  const height = (p: THREE.Vector3) => p.y - skullJoint.y;
  const front = skullPts.filter((p) => along(p) > headReach * 0.25);
  // Aim point: the centre of the head proper (the back of the skull and its fins left out)
  center.copy(mean(front, center));
  const throat = mean(
    red.filter((p) => along(p) > headReach * 0.55 && Math.abs(lateral(p)) < 0.04 && height(p) < 0.07),
    skullJoint.clone().addScaledVector(snout, headReach * 0.75)
  );
  const eyeZone = (p: THREE.Vector3) => along(p) > headReach * 0.22 && along(p) < headReach * 0.6 && height(p) > 0.07;
  const eyeL = mean(
    red.filter((p) => eyeZone(p) && lateral(p) < -0.03),
    skullJoint.clone().addScaledVector(snout, headReach * 0.4).addScaledVector(side, -0.06).addScaledVector(UP, 0.1)
  );
  const eyeR = mean(
    red.filter((p) => eyeZone(p) && lateral(p) > 0.03),
    skullJoint.clone().addScaledVector(snout, headReach * 0.4).addScaledVector(side, 0.06).addScaledVector(UP, 0.1)
  );
  if (import.meta.env?.DEV) {
    console.info('[AEGIS] Serpent analysis', {
      fixedWeights: fixed,
      skull: skullPts.length,
      red: red.length,
      rawLength: +(arcs[n - 1]! + headReach + tailReach).toFixed(3),
      bodyRadius: +bodyRadius.toFixed(3),
      headReach: +headReach.toFixed(3),
    });
  }
  return {
    template: scene,
    chain,
    arcs,
    joints,
    restRot,
    skullRest,
    neckDirInSkull,
    neckBackInSkull,
    rawLength: arcs[n - 1]! + headReach + tailReach,
    headReach,
    bodyRadius,
    skullCenter: center,
    eyes: [eyeL, eyeR],
    throat,
  };
}
const _v = new THREE.Vector3();

let sharedAsset: Promise<SerpentAsset> | null = null;

/** Loads and analyses the serpent once per session. */
export function loadTripoSerpentAsset(): Promise<SerpentAsset> {
  sharedAsset ??= loadGltfFile(SERPENT_GLB)
    .then((gltf) => analyse(gltf.scene))
    .catch((err: unknown) => {
      sharedAsset = null; // allow a retry
      throw err;
    });
  return sharedAsset;
}

/** What the engine tells the model every frame (the brain's pose). */
export interface SerpentPose {
  /** Path of the body and its newest point (the base of the neck). */
  trail: SpineTrail;
  x: number;
  y: number;
  z: number;
  /** Heading of the swim (+Z forward). */
  yaw: number;
  /** Head above the base of the neck (m). */
  rear: number;
  /** Point the head looks at (null: straight ahead, level). */
  look: Vec3 | null;
  /** Neck and tail-blade lengths along the body (m). */
  neck: number;
  tail: number;
  /** Tail-blade lifted (0..1) and thrown from cocked (0) to `whipTarget` (1). */
  whipLift: number;
  whipReach: number;
  whipTarget: Vec3;
  /** Red lights under the surface (0..1), height of the surface. */
  glow: number;
  surfaceY: number;
  /** 0 calm … 1 fury (glow of the seams, eyes, throat). */
  frenzy: number;
  /** Flames breathed from the mouth (0..1). */
  flame: number;
  /** Speed along its path (m/s): at rest its body ripples more. */
  speed: number;
}

const GLOW_SPRITES = 9;

export class TripoSerpentModel {
  readonly object = new THREE.Group();
  /** World-space effects: red lights under the surface. */
  readonly fxRoot = new THREE.Group();
  /** In-game length (snout to tail tip), scale (m per raw unit), body radius (m). */
  readonly length: number;
  readonly scale: number;
  /** Cross-section of the body and size of the head, over `scale` (thinner, same length). */
  readonly thickness: number;
  readonly headScale: number;
  readonly bodyRadius: number;
  /** Radius of the skull around its centre (m): the engine's hit sphere. */
  readonly headRadius: number;
  /** Distance from the skull centre to its eyes (m). */
  readonly eyeDistance: number;

  private readonly asset: SerpentAsset;
  private readonly bones: THREE.Bone[];
  private readonly materials: THREE.MeshPhysicalMaterial[];
  /** Per bone: the chain joint whose motion carries it. */
  private readonly carrier: number[];
  private readonly bindWorld: THREE.Matrix4[];
  /** Game arc of each chain joint from the skull joint. */
  private readonly arcs: number[];
  /** Pose of each chain joint (world), its frame, and its bind → world transform. */
  private readonly pos: THREE.Vector3[];
  private readonly tan: THREE.Vector3[];
  private readonly nrm: THREE.Vector3[];
  private readonly deform: THREE.Matrix4[];
  private readonly lookDir = new THREE.Vector3(0, 0, 1);
  private lookInit = false;
  private readonly sprites: THREE.Sprite[] = [];
  private readonly flames = new FlameJet();
  private readonly glowTex: THREE.Texture;
  private sinkY = 0;
  private clock = 0;
  private last: SerpentPose | null = null;
  private hitFlash = 0;
  private readonly glowBase = 3.0;
  private flir = false;

  constructor(asset: SerpentAsset, options: { length: number; thickness?: number; headScale?: number }) {
    this.asset = asset;
    this.length = options.length;
    this.scale = this.length / asset.rawLength;
    this.thickness = options.thickness ?? 1;
    this.headScale = options.headScale ?? 1;
    this.bodyRadius = asset.bodyRadius * this.scale * this.thickness;
    this.arcs = asset.arcs.map((a) => a * this.scale);

    const model = cloneSkinned(asset.template);
    const mesh = findSkinnedMesh(model);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.materials = applyObsidianFinish(model, {
      accent: 'crimson',
      worldScale: this.scale,
      heightMeters: SERPENT_BIBLE_HEAD * (this.length / SERPENT_BIBLE_LENGTH),
      emissiveIntensity: this.glowBase,
    });
    this.bones = mesh.skeleton.bones;
    this.bindWorld = mesh.skeleton.boneInverses.map((inv) => inv.clone().invert());
    for (const b of this.bones) {
      // Written directly in the world every frame (see the class comment)
      b.matrixAutoUpdate = false;
      b.matrixWorldAutoUpdate = false;
    }
    const chainPos = new Map(asset.chain.map((b, k) => [b, k]));
    const bodyStart = CHAIN.indexOf(BODY_START);
    this.carrier = this.bones.map((bone) => {
      let o: THREE.Object3D | null = bone;
      while (o && !chainPos.has(this.bones.indexOf(o as THREE.Bone))) o = o.parent;
      const k = o ? chainPos.get(this.bones.indexOf(o as THREE.Bone)) : undefined;
      return k ?? bodyStart;
    });
    const n = asset.chain.length;
    this.pos = Array.from({ length: n }, () => new THREE.Vector3());
    this.tan = Array.from({ length: n }, () => new THREE.Vector3());
    this.nrm = Array.from({ length: n }, () => new THREE.Vector3());
    this.deform = Array.from({ length: n }, () => new THREE.Matrix4());

    // Skull size and eyes (m)
    const c = asset.skullCenter;
    this.eyeDistance = Math.max(...asset.eyes.map((e) => e.distanceTo(c)), asset.throat.distanceTo(c)) * this.scale * this.headScale;
    this.headRadius = Math.max(6, asset.headReach * 0.5 * this.scale * this.headScale);

    // Red lights under the surface
    this.glowTex = radialTexture([
      [0, 'rgba(255,90,110,1)'],
      [0.25, 'rgba(255,42,75,0.75)'],
      [0.6, 'rgba(160,10,40,0.25)'],
      [1, 'rgba(80,0,20,0)'],
    ]);
    for (let i = 0; i < GLOW_SPRITES; i++) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.glowTex, color: 0xff2a4b, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })
      );
      sprite.visible = false;
      sprite.renderOrder = 5;
      this.sprites.push(sprite);
      this.fxRoot.add(sprite);
    }

    this.fxRoot.add(this.flames.group);

    this.object.add(model);
    this.object.name = 'SerpentAbysses';
    this.fxRoot.name = 'SerpentAbyssesFx';
    this.object.updateMatrixWorld(true);
  }

  // ---------------------------------------------------------------- engine interface

  get group(): THREE.Group {
    return this.object;
  }
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  setFlirMode(enabled: boolean): void {
    this.flir = enabled;
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  resetFx(): void {
    this.hitFlash = 0;
    this.sinkY = 0;
    this.lookInit = false;
    this.last = null;
    for (const s of this.sprites) s.visible = false;
    this.flames.reset();
  }

  /** The dome its flames splash on and spread over (world centre, radius). */
  setFlameObstacle(x: number, y: number, z: number, radius: number): void {
    this.flames.setObstacle(x, y, z, radius);
  }

  /** Where its flames leave and the way they go (world, unit), for the engine's burn test. */
  getFlameRay(origin: THREE.Vector3, dir: THREE.Vector3): void {
    this.getMouthWorldPosition(origin);
    dir.copy(this.lookDir);
  }

  /** Skull centre (world): the engine's aim point. */
  getHeadWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.asset.skullCenter).applyMatrix4(this.deform[SKULL]!);
  }

  /** Mouth (world), where its plasma bolts leave. */
  getMouthWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.asset.throat).applyMatrix4(this.deform[SKULL]!);
  }

  /** Nearest weak point to `near` (else the first eye): the two red eyes and the red throat. */
  getWeakPointWorldPosition(out: THREE.Vector3, near?: { x: number; y: number; z: number }): THREE.Vector3 {
    const d = this.deform[SKULL]!;
    out.copy(this.asset.eyes[0]!).applyMatrix4(d);
    if (!near) return out;
    const dist2 = (v: THREE.Vector3) => (v.x - near.x) ** 2 + (v.y - near.y) ** 2 + (v.z - near.z) ** 2;
    let best = dist2(out);
    for (const p of [this.asset.eyes[1]!, this.asset.throat]) {
      _w.copy(p).applyMatrix4(d);
      const dd = dist2(_w);
      if (dd < best) {
        best = dd;
        out.copy(_w);
      }
    }
    return out;
  }

  /** Horizontal distance from (x, z) to the body (0 on it): splash and strike damage. */
  bodyDistance(x: number, z: number): number {
    let best = Infinity;
    const p = this.pos;
    for (let k = 0; k + 1 < p.length; k++) {
      const a = p[k]!;
      const b = p[k + 1]!;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const l2 = abx * abx + abz * abz;
      const t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((x - a.x) * abx + (z - a.z) * abz) / l2)) : 0;
      best = Math.min(best, Math.hypot(x - a.x - abx * t, z - a.z - abz * t));
    }
    return Math.max(0, best - this.bodyRadius);
  }

  /**
   * Nearest part of it in sight (CEO, 2026-12-01: « tant que son corps est visible ou que le
   * drone peut toucher sa tête, il peut toucher aussi les autres parties de son corps »): the
   * head, or a point of the spine whose back breaks the surface (`surfaceY`). Writes it to
   * `out` and returns its distance to (x, y, z); Infinity when it is all under water.
   */
  nearestVisiblePoint(x: number, y: number, z: number, surfaceY: number, out: THREE.Vector3): number {
    let best = Infinity;
    this.getHeadWorldPosition(_np);
    if (_np.y > surfaceY - 2) {
      best = Math.hypot(_np.x - x, _np.y - y, _np.z - z);
      out.copy(_np);
    }
    const p = this.pos;
    // Its back shows as long as the spine is less than ~a body radius under the surface
    const under = this.bodyRadius * 0.85;
    _q0.set(x, y, z);
    for (let k = 0; k + 1 < p.length; k++) {
      const a = p[k]!;
      const b = p[k + 1]!;
      if (a.y < surfaceY - under && b.y < surfaceY - under) continue;
      _seg.set(a, b);
      _seg.closestPointToPoint(_q0, true, _cp);
      if (_cp.y < surfaceY - under) continue;
      const d = _cp.distanceTo(_q0);
      if (d < best) {
        best = d;
        out.copy(_cp);
      }
    }
    return best;
  }

  /** Distance from (x, y, z) to the surface of its body in sight (<= 0 inside), for hits. */
  visibleBodyDistance(x: number, y: number, z: number, surfaceY: number): number {
    return this.nearestVisiblePoint(x, y, z, surfaceY, _vb) - this.bodyRadius;
  }

  /** Tail tip (world), for splashes. */
  getTailTipWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.pos[this.pos.length - 1]!);
  }

  /** Death: the body slides down into the water (`dt` s more of the fall). */
  sink(dt: number): void {
    this.sinkY += dt * 9;
    if (this.last) this.syncSerpent(this.last, 0);
  }

  /** Lays the serpent on the brain's pose. */
  syncSerpent(pose: SerpentPose, dt: number): void {
    this.last = pose;
    const n = this.pos.length;
    const neckEnd = this.firstBody(pose.neck);

    // ---- where the head looks (turns smoothly)
    const base = _base.set(pose.x, pose.y, pose.z);
    const fwd = _fwd.set(Math.sin(pose.yaw), 0, Math.cos(pose.yaw));
    const want = _want;
    if (pose.look) {
      want.set(pose.look.x - (base.x + fwd.x * 15), pose.look.y - (base.y + pose.rear), pose.look.z - (base.z + fwd.z * 15));
      if (want.lengthSq() < 1) want.copy(fwd);
    } else {
      want.copy(fwd);
    }
    want.normalize();
    // Never straight up or down (keeps the skull upright)
    const pitch = Math.max(-0.9, Math.min(0.6, Math.asin(Math.max(-1, Math.min(1, want.y)))));
    const h = Math.hypot(want.x, want.z) || 1;
    want.set((want.x / h) * Math.cos(pitch), Math.sin(pitch), (want.z / h) * Math.cos(pitch));
    if (!this.lookInit || dt <= 0) {
      if (!this.lookInit) this.lookDir.copy(want);
      this.lookInit = true;
    } else {
      // Eases towards where it looks (no start or stop jerk)
      const angle = this.lookDir.angleTo(want);
      if (angle > 1e-4) {
        const k = 1 - Math.exp(-3.6 * dt);
        _q.setFromUnitVectors(this.lookDir, want);
        _q2.identity().slerp(_q, k);
        this.lookDir.applyQuaternion(_q2).normalize();
      }
    }

    // ---- skull frame: snout along the look, top up
    const skullRot = frameOf(this.lookDir, UP, _skull);
    const tEnd = _tEnd.copy(this.asset.neckDirInSkull).applyMatrix4(skullRot).normalize();
    const nEnd = _nEnd.copy(this.asset.neckBackInSkull).applyMatrix4(skullRot).normalize();

    // ---- neck: a curve from the base of the neck (along the swim path) up to the skull joint
    const t0 = this.baseTangent(pose, _t0);
    const neck = pose.neck;
    let a = Math.sqrt(Math.max(0, neck * neck - pose.rear * pose.rear)) * 0.7;
    let curveLen = neck;
    for (let it = 0; it < 4; it++) {
      this.neckCurve(base, t0, fwd, a, pose.rear, tEnd, neck);
      curveLen = this.curveLength();
      a = Math.max(-neck * 0.2, Math.min(neck, a + (neck - curveLen) * 0.9));
    }
    this.neckCurve(base, t0, fwd, a, pose.rear, tEnd, neck);
    curveLen = this.curveLength();
    for (let k = 0; k < neckEnd; k++) {
      const f = 1 - this.arcs[k]! / neck;
      this.curveAt(f * curveLen, this.pos[k]!);
    }

    // ---- body: along the swim path behind the base of the neck
    const arcsBody = _arcsBody;
    const count = n - neckEnd;
    for (let j = 0; j < count; j++) arcsBody[j] = Math.max(0, this.arcs[neckEnd + j]! - neck);
    pose.trail.sample(base.x, base.y, base.z, arcsBody.subarray(0, count), _bodyOut);
    for (let j = 0; j < count; j++) this.pos[neckEnd + j]!.set(_bodyOut[j * 3]!, _bodyOut[j * 3 + 1]!, _bodyOut[j * 3 + 2]!);

    // ---- tail-blade thrown on the dome
    if (pose.whipLift > 1e-3) this.whip(pose, neckEnd);

    // ---- natural motion (CEO, 2026-12-01: « son corps doit faire des mouvements naturels »): slow
    // ripples run down the body, up and down and side to side (breathing, squeezing), strongest
    // when it lies still (coiled round the Tower), fading in past the neck
    this.clock += dt;
    const idle = 0.35 + 0.65 * Math.max(0, 1 - pose.speed / 10);
    const a0 = this.arcs[neckEnd]!;
    const r = this.bodyRadius;
    for (let k = neckEnd; k < n - 1; k++) {
      const p = this.pos[k]!;
      _rt.subVectors(this.pos[k - 1]!, this.pos[k + 1]!);
      _rt.y = 0;
      if (_rt.lengthSq() < 1e-6) continue;
      _rt.normalize();
      const arc = this.arcs[k]!;
      const w = idle * Math.min(1, (arc - a0) / 30);
      const up = Math.sin(arc * 0.09 - this.clock * 1.9) * 0.35 * r * w;
      const side = Math.sin(arc * 0.055 - this.clock * 1.3 + 1.2) * 0.45 * r * w;
      p.x += -_rt.z * side;
      p.y += up;
      p.z += _rt.x * side;
    }

    // ---- tangents (towards the head) and backs
    for (let k = 0; k < n; k++) {
      const prev = this.pos[Math.max(0, k - 1)]!;
      const next = this.pos[Math.min(n - 1, k + 1)]!;
      this.tan[k]!.subVectors(prev, next);
      if (this.tan[k]!.lengthSq() < 1e-8) this.tan[k]!.copy(k > 0 ? this.tan[k - 1]! : fwd);
      this.tan[k]!.normalize();
    }
    // The skull joint: the neck's own end direction
    this.tan[SKULL]!.copy(tEnd);
    // Body: back up, carried along where the body stands upright
    for (let k = neckEnd; k < n; k++) {
      const t = this.tan[k]!;
      const nr = this.nrm[k]!;
      if (k === neckEnd) nr.copy(UP).addScaledVector(t, -UP.dot(t));
      else transport(nr.copy(this.nrm[k - 1]!), this.tan[k - 1]!, t);
      const flat = Math.hypot(t.x, t.z);
      const w = Math.min(1, Math.max(0, (flat - 0.15) / 0.3));
      _up.copy(UP).addScaledVector(t, -UP.dot(t));
      if (_up.lengthSq() > 1e-6) nr.lerp(_up.normalize(), w);
      nr.addScaledVector(t, -nr.dot(t));
      if (nr.lengthSq() < 1e-8) nr.copy(fwd).cross(t);
      nr.normalize();
    }
    // Neck: carried up from the body, the twist spread so the back meets the skull's
    for (let k = neckEnd - 1; k >= 0; k--) transport(this.nrm[k]!.copy(this.nrm[k + 1]!), this.tan[k + 1]!, this.tan[k]!);
    const twist = signedAngle(this.nrm[SKULL]!, nEnd, this.tan[SKULL]!);
    for (let k = 0; k < neckEnd; k++) {
      const f = 1 - this.arcs[k]! / neck;
      _q.setFromAxisAngle(this.tan[k]!, twist * f);
      this.nrm[k]!.applyQuaternion(_q);
    }

    // ---- bind → world of each chain joint
    const s = this.scale;
    const sink = this.sinkY;
    for (let k = 0; k < n; k++) {
      // Bind frame → pose frame, scaled along the spine by `scale` and across it by `thickness`
      // (the head as a whole by `headScale`)
      const d = this.deform[k]!;
      if (k === SKULL) {
        const h = s * this.headScale;
        d.copy(skullRot).scale(_scale.set(h, h, h)).multiply(_inv.copy(this.asset.skullRest).transpose());
      } else {
        const w = s * this.thickness;
        d.copy(frameOf(this.tan[k]!, this.nrm[k]!, _frame)).scale(_scale.set(s, w, w)).multiply(_inv.copy(this.asset.restRot[k]!).transpose());
      }
      _v.copy(this.asset.joints[k]!).applyMatrix4(d); // (no translation yet)
      const p = this.pos[k]!;
      d.setPosition(p.x - _v.x, p.y - sink - _v.y, p.z - _v.z);
    }
    this.object.updateMatrixWorld(true);
    const world = this.object.matrixWorld;
    for (let i = 0; i < this.bones.length; i++) {
      this.bones[i]!.matrixWorld.multiplyMatrices(world, this.deform[this.carrier[i]!]!).multiply(this.bindWorld[i]!);
    }

    // ---- red lights under the surface, along the body and over the eyes; flames
    this.updateGlow(pose);
    if (dt > 0) {
      if (pose.flame > 0.02) {
        this.getMouthWorldPosition(_g);
        this.flames.emit(_g, this.lookDir, pose.flame, dt, ABYSS_SERPENT.flame.reach);
      }
      this.flames.update(dt);
    }
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    const f = Math.min(1, Math.max(0, pose.frenzy));
    const k = this.glowBase * (0.7 + f * 0.9) * (this.flir ? 0.8 : 1) + (this.hitFlash > 0 ? 6 : 0);
    for (const m of this.materials) m.emissiveIntensity = k;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const s of this.sprites) s.material.dispose();
    this.flames.dispose();
    this.glowTex.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  // ---------------------------------------------------------------- internals

  /** Index of the first chain joint of the body (past the neck). */
  private firstBody(neck: number): number {
    let k = 0;
    while (k < this.arcs.length && this.arcs[k]! < neck) k++;
    return Math.max(1, k);
  }

  /** Direction of the swim path at its newest point (towards the head). */
  private baseTangent(pose: SerpentPose, out: THREE.Vector3): THREE.Vector3 {
    pose.trail.at(pose.x, pose.y, pose.z, 3, _p);
    out.set(pose.x - _p.x, pose.y - _p.y, pose.z - _p.z);
    if (out.lengthSq() < 1e-6) out.set(Math.sin(pose.yaw), 0, Math.cos(pose.yaw));
    return out.normalize();
  }

  private readonly curve: THREE.Vector3[] = Array.from({ length: 25 }, () => new THREE.Vector3());
  private readonly curveCum = new Float64Array(25);

  /** Neck curve (cubic): from the base along the path, to the skull joint along `tEnd`. */
  private neckCurve(base: THREE.Vector3, t0: THREE.Vector3, fwd: THREE.Vector3, a: number, rear: number, tEnd: THREE.Vector3, neck: number): void {
    const p3 = _c3.copy(base).addScaledVector(fwd, a).addScaledVector(UP, rear);
    const p1 = _c1.copy(base).addScaledVector(t0, neck * 0.35);
    const p2 = _c2.copy(p3).addScaledVector(tEnd, -neck * 0.3);
    const m = this.curve.length - 1;
    let acc = 0;
    for (let i = 0; i <= m; i++) {
      const t = i / m;
      const u = 1 - t;
      const out = this.curve[i]!;
      out
        .copy(base)
        .multiplyScalar(u * u * u)
        .addScaledVector(p1, 3 * u * u * t)
        .addScaledVector(p2, 3 * u * t * t)
        .addScaledVector(p3, t * t * t);
      if (i > 0) acc += out.distanceTo(this.curve[i - 1]!);
      this.curveCum[i] = acc;
    }
  }

  private curveLength(): number {
    return this.curveCum[this.curve.length - 1]!;
  }

  /** Point at arc `s` along the last neck or whip curve. */
  private curveAt(s: number, out: THREE.Vector3): THREE.Vector3 {
    const m = this.curve.length - 1;
    if (s <= 0) return out.copy(this.curve[0]!);
    for (let i = 1; i <= m; i++) {
      if (this.curveCum[i]! >= s || i === m) {
        const a = this.curveCum[i - 1]!;
        const len = this.curveCum[i]! - a;
        const f = len > 1e-9 ? Math.min(1, (s - a) / len) : 0;
        return out.copy(this.curve[i - 1]!).lerp(this.curve[i]!, f);
      }
    }
    return out.copy(this.curve[m]!);
  }

  /** Bends the tail-blade out of the water and onto its target. */
  private whip(pose: SerpentPose, neckEnd: number): void {
    const n = this.pos.length;
    const total = this.arcs[n - 1]!;
    const start = Math.max(this.arcs[neckEnd]!, total - pose.tail);
    pose.trail.at(pose.x, pose.y, pose.z, start - pose.neck, _p);
    const q0 = _w0.set(_p.x, _p.y, _p.z);
    pose.trail.at(pose.x, pose.y, pose.z, start - pose.neck + 4, _p);
    const back = _wb.set(_p.x - q0.x, _p.y - q0.y, _p.z - q0.z).normalize();
    const away = _wa.set(q0.x, 0, q0.z);
    if (away.lengthSq() < 1) away.copy(back);
    away.y = 0;
    away.normalize();
    const L = pose.tail;
    const cocked = _wk.copy(q0).addScaledVector(UP, L * 0.6).addScaledVector(away, L * 0.25);
    const end = _we.set(pose.whipTarget.x, pose.whipTarget.y, pose.whipTarget.z);
    end.lerpVectors(cocked, end, pose.whipReach);
    // Cubic from the tail's base (leaving it upwards) to the blade's end
    const c1 = _c1.copy(q0).addScaledVector(back, L * 0.15).addScaledVector(UP, L * 0.35);
    const c2 = _c2.copy(end).addScaledVector(UP, L * 0.35 * (1 - pose.whipReach) + L * 0.15).addScaledVector(away, L * 0.15);
    const m = this.curve.length - 1;
    let acc = 0;
    for (let i = 0; i <= m; i++) {
      const t = i / m;
      const u = 1 - t;
      const out = this.curve[i]!;
      out
        .copy(q0)
        .multiplyScalar(u * u * u)
        .addScaledVector(c1, 3 * u * u * t)
        .addScaledVector(c2, 3 * u * t * t)
        .addScaledVector(end, t * t * t);
      if (i > 0) acc += out.distanceTo(this.curve[i - 1]!);
      this.curveCum[i] = acc;
    }
    const len = this.curveLength();
    for (let k = neckEnd; k < n; k++) {
      const s = this.arcs[k]!;
      if (s < start) continue;
      const u = (s - start) / Math.max(1, total - start);
      const w = pose.whipLift * Math.min(1, u / 0.2);
      this.curveAt(u * len, _w);
      this.pos[k]!.lerp(_w, w * w * (3 - 2 * w));
    }
  }

  private updateGlow(pose: SerpentPose): void {
    const g = pose.glow;
    const surface = pose.surfaceY;
    const n = this.pos.length;
    for (let i = 0; i < this.sprites.length; i++) {
      const sprite = this.sprites[i]!;
      // The first light rides over the eyes, the others along the body
      const p = i === 0 ? this.getHeadWorldPosition(_g) : _g.copy(this.pos[Math.min(n - 1, 4 + i * 4)]!);
      const depth = surface - p.y;
      const a = g * (depth > 1 ? Math.max(0, 1 - depth / 110) : 0) * (i === 0 ? 1 : 0.7);
      sprite.visible = a > 0.02;
      if (!sprite.visible) continue;
      sprite.position.set(p.x, surface + 0.6, p.z);
      const size = (i === 0 ? 30 : 22) * (this.length / 224) * (0.5 + 0.5 * g) * (1 - Math.min(0.6, depth / 160));
      sprite.scale.set(size, size, size);
      sprite.material.opacity = Math.min(1, a);
    }
  }
}

function signedAngle(from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3): number {
  const a = _sa.copy(from).addScaledVector(axis, -from.dot(axis));
  const b = _sb.copy(to).addScaledVector(axis, -to.dot(axis));
  if (a.lengthSq() < 1e-9 || b.lengthSq() < 1e-9) return 0;
  a.normalize();
  b.normalize();
  return Math.atan2(_sc.crossVectors(a, b).dot(axis), a.dot(b));
}

const _w = new THREE.Vector3();
const _rt = new THREE.Vector3();
const _np = new THREE.Vector3();
const _q0 = new THREE.Vector3();
const _cp = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _seg = new THREE.Line3();
const _w0 = new THREE.Vector3();
const _wb = new THREE.Vector3();
const _wa = new THREE.Vector3();
const _wk = new THREE.Vector3();
const _we = new THREE.Vector3();
const _g = new THREE.Vector3();
const _p: Vec3 = { x: 0, y: 0, z: 0 };
const _base = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _want = new THREE.Vector3();
const _up = new THREE.Vector3();
const _t0 = new THREE.Vector3();
const _tEnd = new THREE.Vector3();
const _nEnd = new THREE.Vector3();
const _c1 = new THREE.Vector3();
const _c2 = new THREE.Vector3();
const _c3 = new THREE.Vector3();
const _sa = new THREE.Vector3();
const _sb = new THREE.Vector3();
const _sc = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _skull = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _frame = new THREE.Matrix4();
const _arcsBody = new Float64Array(64);
const _bodyOut = new Float64Array(64 * 3);
