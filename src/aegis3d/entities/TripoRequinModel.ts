import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadGltfFile } from './enemyAssets';
import { applyObsidianFinish } from './obsidianFinish';
import { eachVertex, redVertices } from './tripoParts';

/**
 * P1c-3c — Requin Dévoreur (ADDENDUM-NAUTIQUE #18): the Tripo HD shark (100 k faces, rigged
 * with Tripo's « aquatic » skeleton, no animation clip), in full HD first (CEO rule).
 *
 * The engine swims it (`src/game/devourerShark.ts`) and calls `syncSwim` every frame; the
 * model only animates: a travelling wave down the spine and tail (yaw of each bone, growing
 * towards the tail, faster with speed), pectoral fins sculling, and the lower jaw (`Head_1`)
 * opening from shut to the wide-open rest pose of the source mesh.
 *
 * Frame: forward = +Z, up = +Y; the group's origin is the centre of the body on the spine
 * line (not the bottom): the engine sinks it so that only the back and the dorsal fin cut
 * the water. Bible length 34 m, in-game length set by the engine (× its scale).
 */
export const REQUIN_GLB = 'requin_devoreur_rigged.glb';
export const REQUIN_BIBLE_LENGTH = 34;
/** Bible height (dorsal fin included), for the OBSIDIAN weave scale. */
const REQUIN_BIBLE_HEIGHT = 8.5;

/** Tripo « aquatic » rig: swim chain (head → tail), jaw, pectoral fins. */
const SWIM_CHAIN = ['Spine_0', 'Spine_1', 'Spine_2', 'Tail_0', 'Tail_1'] as const;
/** Share of the wave's amplitude carried by each joint of the chain. */
const SWIM_WEIGHTS = [0.14, 0.22, 0.3, 0.42, 0.5] as const;
const JAW_BONE = 'Head_1';
const JAW_TIP_BONE = 'Head_2';
const HEAD_BONE = 'Head_0';
const ROOT_BONE = 'Root';
const FIN_LEFT = 'bone_7';
const FIN_RIGHT = 'bone_11';
/** Dorsal fin chain and tail lobe: left out of the back's height. */
const NOT_BACK = new Set(['bone_13', 'bone_14', 'Tail_0', 'Tail_1']);

/** Jaw rotation from the open rest pose to shut (rad, measured on the mesh). */
const JAW_CLOSE_MAX = 0.62;
/**
 * Largest opening, beyond the rest pose (CEO, 2026-12-01: « qu'il ouvre bien la gueule lors de
 * l'attaque de la tour »): a jaw of 1 is the rest pose, `JAW_GAPE_MAX` drops the lower jaw a
 * further (JAW_GAPE_MAX − 1) × JAW_CLOSE_MAX rad.
 */
export const JAW_GAPE_MAX = 1.8;

const sanitize = (name: string) => name.replace(/[^\w]/g, '');

function findBone(root: THREE.Object3D, name: string): THREE.Bone {
  let found: THREE.Bone | null = null;
  const plain = sanitize(name);
  root.traverse((o) => {
    if (found || !(o as THREE.Bone).isBone) return;
    // GLTFLoader sanitises « tripo::Spine_0 » into « tripoSpine_0 »
    if (o.name === name || o.name === plain || o.name === `tripo${plain}`) found = o as THREE.Bone;
  });
  if (!found) throw new Error(`[Requin] bone not found: ${name}`);
  return found;
}

function findSkinnedMesh(root: THREE.Object3D): THREE.SkinnedMesh {
  let mesh: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error('[Requin] no skinned mesh in asset');
  return mesh;
}

export interface RequinAsset {
  readonly template: THREE.Object3D;
  /** Raw-space box of the mesh (nose +Z). */
  readonly box: THREE.Box3;
  /** Raw height of the spine line (the group's origin). */
  readonly spineY: number;
  /** Raw top of the back (dorsal fin and tail lobe left out). */
  readonly backY: number;
  /** Raw tip of the closed jaws (front of the snout). */
  readonly noseZ: number;
  /** Raw red eyes (weak point), throat (weak point, mouth open) and gill bays (left, right). */
  readonly eyes: readonly THREE.Vector3[];
  readonly throat: THREE.Vector3;
  readonly gills: readonly [THREE.Vector3, THREE.Vector3];
}

function mean(points: THREE.Vector3[], fallback: THREE.Vector3): THREE.Vector3 {
  if (points.length === 0) return fallback.clone();
  const m = new THREE.Vector3();
  for (const p of points) m.add(p);
  return m.divideScalar(points.length);
}

function analyse(scene: THREE.Object3D): RequinAsset {
  scene.updateMatrixWorld(true);
  const mesh = findSkinnedMesh(scene);
  const box = new THREE.Box3();
  eachVertex(mesh, (v) => box.expandByPoint(v));
  const spineY = findBone(scene, SWIM_CHAIN[0]).getWorldPosition(new THREE.Vector3()).y;
  const head = findBone(scene, HEAD_BONE).getWorldPosition(new THREE.Vector3());
  const hinge = findBone(scene, JAW_BONE).getWorldPosition(new THREE.Vector3());

  // Back: highest vertex not carried by the dorsal fin or the tail lobe
  const bones = mesh.skeleton.bones;
  const si = mesh.geometry.getAttribute('skinIndex');
  const sw = mesh.geometry.getAttribute('skinWeight');
  let backY = spineY;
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
    const name = (bones[best]?.name ?? '').replace(/^tripo/, '');
    if (!NOT_BACK.has(name) && v.y > backY) backY = v.y;
  });

  // Red texels of the mesh: eyes high on the head, throat deep in the mouth, gill bays on the flanks
  const len = box.max.z - box.min.z;
  const red = redVertices(mesh, () => true);
  const headZ = head.z - len * 0.04;
  const eyes = red.filter((v) => v.z >= headZ && v.y > hinge.y + len * 0.03 && Math.abs(v.x) > len * 0.025);
  const throat = red.filter((v) => v.z >= headZ - len * 0.04 && Math.abs(v.x) <= len * 0.06 && v.y <= hinge.y + len * 0.05);
  const gillZone = red.filter((v) => v.z < headZ && v.z > box.min.z + len * 0.45 && Math.abs(v.x) > len * 0.05);
  const left = eyes.filter((v) => v.x < 0);
  const right = eyes.filter((v) => v.x >= 0);
  const eyePts = [
    mean(left, new THREE.Vector3(-len * 0.09, hinge.y + len * 0.1, head.z + len * 0.09)),
    mean(right, new THREE.Vector3(len * 0.09, hinge.y + len * 0.1, head.z + len * 0.09)),
  ];
  const throatPt = mean(throat, new THREE.Vector3(0, hinge.y + len * 0.01, hinge.z + len * 0.02));
  const gills: [THREE.Vector3, THREE.Vector3] = [
    mean(gillZone.filter((v) => v.x < 0), new THREE.Vector3(-len * 0.12, spineY, head.z - len * 0.12)),
    mean(gillZone.filter((v) => v.x >= 0), new THREE.Vector3(len * 0.12, spineY, head.z - len * 0.12)),
  ];
  if (import.meta.env?.DEV) {
    console.info('[AEGIS] Requin analysis', {
      red: red.length,
      eyes: eyes.length,
      throat: throat.length,
      gills: gillZone.length,
      spineY: +spineY.toFixed(3),
      backY: +backY.toFixed(3),
    });
  }
  return {
    template: scene,
    box,
    spineY,
    backY,
    noseZ: box.max.z,
    eyes: eyePts,
    throat: throatPt,
    gills,
  };
}

let sharedAsset: Promise<RequinAsset> | null = null;

/** Loads and analyses the shark once per session. */
export function loadTripoRequinAsset(): Promise<RequinAsset> {
  sharedAsset ??= loadGltfFile(REQUIN_GLB)
    .then((gltf) => analyse(gltf.scene))
    .catch((err: unknown) => {
      sharedAsset = null; // allow a retry
      throw err;
    });
  return sharedAsset;
}

interface Joint {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
  /** Model-space axis expressed in the bone's rest frame. */
  axis: THREE.Vector3;
}

const _q = new THREE.Quaternion();
const _qw = new THREE.Quaternion();

function makeJoint(model: THREE.Object3D, name: string, modelAxis: THREE.Vector3): Joint {
  const bone = findBone(model, name);
  bone.getWorldQuaternion(_qw);
  return { bone, rest: bone.quaternion.clone(), axis: modelAxis.clone().applyQuaternion(_qw.invert()).normalize() };
}

function pose(j: Joint, angle: number): void {
  j.bone.quaternion.copy(j.rest).multiply(_q.setFromAxisAngle(j.axis, angle));
}

export interface RequinOptions {
  /** In-game length (m), nose to tail. */
  length: number;
  seed?: number;
}

/** What the engine tells the model every frame. */
export interface RequinDrive {
  /** Swimming speed (m/s): pace and amplitude of the tail beat. */
  speed: number;
  /** Mouth 0 shut … 1 open (rest pose) … JAW_GAPE_MAX gaping. */
  jaw: number;
  /** Turn rate (rad/s, + = left): the body bends into the turn. */
  turn: number;
  /** 0 calm … 1 frenzy (charge, maul): faster, wider beat, eyes and throat flaring. */
  frenzy: number;
}

export class TripoRequinModel {
  readonly object = new THREE.Group();
  /** World-space effects (none yet: splashes come from the engine). */
  readonly fxRoot = new THREE.Group();
  /** In-game length and scale (m per raw unit). */
  readonly length: number;
  readonly scale: number;
  /** Heights above the origin (m): top of the back, tip of the dorsal fin, bottom of the belly. */
  readonly backHeight: number;
  readonly finHeight: number;
  readonly bellyDepth: number;
  /** Distance from the origin to the front of the snout (m). */
  readonly reach: number;

  private readonly body = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly swim: Joint[];
  private readonly jaw: Joint;
  private readonly jawSign: number;
  private readonly fins: [Joint, Joint];
  private readonly head: THREE.Bone;
  private readonly root: THREE.Bone;
  /** Weak points and gill bays in the local frame of the bone that carries them. */
  private readonly eyesLocal: THREE.Vector3[];
  private readonly throatLocal: THREE.Vector3;
  private readonly gillsLocal: [THREE.Vector3, THREE.Vector3];
  private phase: number;
  private jawOpen = 1;
  private hitFlash = 0;
  private glow = 3.2;
  private flir = false;

  constructor(asset: RequinAsset, options: RequinOptions) {
    this.length = options.length;
    const rawLen = asset.box.max.z - asset.box.min.z;
    this.scale = this.length / rawLen;
    this.phase = ((options.seed ?? 0x5ea) % 628) / 100;
    const cz = (asset.box.min.z + asset.box.max.z) / 2;
    const cx = (asset.box.min.x + asset.box.max.x) / 2;

    const model = cloneSkinned(asset.template);
    const mesh = findSkinnedMesh(model);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.materials = applyObsidianFinish(model, {
      accent: 'crimson',
      worldScale: this.scale,
      heightMeters: REQUIN_BIBLE_HEIGHT * (this.length / REQUIN_BIBLE_LENGTH),
      emissiveIntensity: this.glow,
    });

    // Joints, measured in model space (identity root) before the model is scaled and parented
    model.updateMatrixWorld(true);
    const up = new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3(1, 0, 0);
    const fwd = new THREE.Vector3(0, 0, 1);
    this.swim = SWIM_CHAIN.map((n) => makeJoint(model, n, up));
    this.jaw = makeJoint(model, JAW_BONE, side);
    // Shutting lifts the jaw tip: pick the sense of the lateral axis that raises it
    const hinge = this.jaw.bone.getWorldPosition(new THREE.Vector3());
    const tip = findBone(model, JAW_TIP_BONE).getWorldPosition(new THREE.Vector3()).sub(hinge);
    this.jawSign = tip.clone().applyAxisAngle(side, 0.3).y > tip.y ? 1 : -1;
    this.fins = [makeJoint(model, FIN_LEFT, fwd), makeJoint(model, FIN_RIGHT, fwd)];
    this.head = findBone(model, HEAD_BONE);
    this.root = findBone(model, ROOT_BONE);
    const toLocal = (bone: THREE.Bone, p: THREE.Vector3) => bone.worldToLocal(p.clone());
    this.eyesLocal = asset.eyes.map((p) => toLocal(this.head, p));
    this.throatLocal = toLocal(this.head, asset.throat);
    this.gillsLocal = [toLocal(this.root, asset.gills[0]), toLocal(this.root, asset.gills[1])];

    // object (position, heading) → body (pitch, roll, sway) → inner (scale, origin on the spine) → model
    this.inner.scale.setScalar(this.scale);
    this.inner.position.set(-cx * this.scale, -asset.spineY * this.scale, -cz * this.scale);
    this.inner.add(model);
    this.body.add(this.inner);
    this.object.add(this.body);
    this.object.name = 'RequinDevoreur';
    this.fxRoot.name = 'RequinDevoreurFx';
    this.backHeight = (asset.backY - asset.spineY) * this.scale;
    this.finHeight = (asset.box.max.y - asset.spineY) * this.scale;
    this.bellyDepth = (asset.spineY - asset.box.min.y) * this.scale;
    this.reach = (asset.noseZ - cz) * this.scale;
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
    this.jawOpen = 1;
    this.object.scale.setScalar(1);
    this.body.rotation.set(0, 0, 0);
  }
  /** Mouth opening of the last pose (0 shut … 1 wide). */
  get jawOpening(): number {
    return this.jawOpen;
  }

  /**
   * Nearest weak point to `near` (else the first eye): the two red eyes always, and the red
   * throat while the mouth is open (bible: visible only mouth open).
   */
  getWeakPointWorldPosition(out: THREE.Vector3, near?: { x: number; y: number; z: number }): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    this.head.localToWorld(out.copy(this.eyesLocal[0]!));
    if (!near) return out;
    const dist2 = (v: THREE.Vector3) => (v.x - near.x) ** 2 + (v.y - near.y) ** 2 + (v.z - near.z) ** 2;
    let best = dist2(out);
    const cand = new THREE.Vector3();
    const pts = this.jawOpen >= 0.5 ? [...this.eyesLocal.slice(1), this.throatLocal] : this.eyesLocal.slice(1);
    for (const p of pts) {
      this.head.localToWorld(cand.copy(p));
      const d = dist2(cand);
      if (d < best) {
        best = d;
        out.copy(cand);
      }
    }
    return out;
  }

  /** World position of a gill bay (side +1 right, −1 left), where its Espadons leave. */
  getGillWorldPosition(side: number, out: THREE.Vector3): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    return this.root.localToWorld(out.copy(this.gillsLocal[side < 0 ? 0 : 1]));
  }

  /** Eye position relative to the origin at rest, facing +Z (engine hit volumes). */
  measureEye(): THREE.Vector3 {
    this.object.position.set(0, 0, 0);
    this.object.rotation.set(0, 0, 0);
    this.body.rotation.set(0, 0, 0);
    this.object.updateMatrixWorld(true);
    return this.head.localToWorld(this.eyesLocal[0]!.clone());
  }

  /**
   * Places the shark (origin at (x, y, z), heading `yaw` with +Z forward, nose-up `pitch`,
   * `roll` into turns) and animates the swim and the jaw from `drive`.
   */
  syncSwim(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, dt: number, drive: RequinDrive): void {
    const f = THREE.MathUtils.clamp(drive.frenzy, 0, 1);
    const pace = 1.1 + Math.min(40, drive.speed) * 0.045 + f * 1.6;
    this.phase += dt * pace * Math.PI * 2 * 0.35;
    const amp = 0.1 + Math.min(1, drive.speed / 30) * 0.08 + f * 0.1;
    // Bends into the turn on top of the beat
    const bend = THREE.MathUtils.clamp(drive.turn, -0.5, 0.5) * 0.35;
    for (let i = 0; i < this.swim.length; i++) {
      const w = SWIM_WEIGHTS[i]!;
      pose(this.swim[i]!, amp * w * Math.sin(this.phase - i * 0.75) + bend * w);
    }
    // Pectoral fins scull gently, out of phase
    const scull = 0.06 + f * 0.05;
    pose(this.fins[0], scull * Math.sin(this.phase * 0.5));
    pose(this.fins[1], -scull * Math.sin(this.phase * 0.5));
    // Jaw: rest pose = open (1); beyond 1 it gapes wider
    this.jawOpen = THREE.MathUtils.clamp(drive.jaw, 0, JAW_GAPE_MAX);
    pose(this.jaw, this.jawSign * JAW_CLOSE_MAX * (1 - this.jawOpen));

    this.object.position.set(x, y, z);
    this.object.rotation.set(0, yaw, 0);
    // The head swings against the tail beat (the whole body pivots a little)
    this.body.rotation.set(-pitch, -amp * 0.18 * Math.sin(this.phase + 0.6), roll, 'YXZ');

    this.hitFlash = Math.max(0, this.hitFlash - dt);
    const flare = 1 + f * 0.8 + this.jawOpen * 0.4;
    const k = this.glow * flare * (this.flir ? 0.8 : 1) + (this.hitFlash > 0 ? 6 : 0);
    for (const m of this.materials) m.emissiveIntensity = k;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }
}
