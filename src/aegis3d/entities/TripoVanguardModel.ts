import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGltfFile } from './enemyAssets';
import { addInstanceTint } from './tripoHorde';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { HexShield } from './hexShield';
import { addTreads, bakeTrackLoop, eachVertex, fwdOf, meshBox, pivotGroup, radialTexture, splitPart, streakTexture, tipOf } from './tripoParts';
import { CANNON_FIRE_T, CANNON_PERIOD, GATLING, cannonCurves } from './vanguardLogic';

/**
 * VANGUARD family (bible #02 Vanguard, #10 Giant Vanguard — boss N3), built from the
 * Tripo *segmented* meshes (rigid parts, no rig): the parts are re-parented at load time
 * into a turret / cannon / gatling / wheel hierarchy, the siege barrel and the rotary
 * barrels are cut out of their parts so they can recoil and spin.
 *
 *  - Hull: spring-damper suspension (pitch on acceleration / braking, roll in turns, rock
 *    back when the cannon fires) aligned on 4 ground samples, engine vibration.
 *  - Tracks: differential steering, road wheels spin with each side's speed, dust.
 *  - Turret: independent yaw servo + barrel pitch; railgun / siege cannon charges 0.35 s
 *    (crimson rails), fires a plasma round, recoils along its axis, smokes.
 *  - Giant: second independent turret on top (6-barrel gatling: spin-up, tracers, casings).
 *  - Front hexagonal crimson energy shield (impact ripples, break & recharge).
 *  - Weak point: the twin crimson front light bars (existing glowing feature).
 *
 * Object frame: forward +Z, up +Y, pivot at the bottom centre on the ground.
 * The drone is never a target of these guns (bible / Season 1 rules).
 *
 * Ported from `protocole-aegis/src/entities/VanguardModel.ts` (asset lab), unchanged except:
 *  - GLBs come from the shared cache (`enemyAssets.ts`), one restructured asset per variant;
 *  - `length` option (readability scale, decision 15);
 *  - the asset bakes a static horde mesh (all parts merged, -Z forward, ground pivot) and a
 *    shared OBSIDIAN material whose instance colour is an emissive tint;
 *  - an ENGINE-DRIVEN mode (`syncExternalPose` / `triggerFireSalvo`, same signatures as the
 *    procedural `VanguardModel`): the game owns position, heading, speed and the rounds; the
 *    model animates suspension, tracks, turret aim and the shot (flash, recoil, smoke) only.
 */

export type VanguardVariant = 'vanguard' | 'giant';
export type VanguardState = 'IDLE' | 'ADVANCE' | 'FIRE' | 'SHIELD_TEST' | 'SIEGE' | 'FOLLOW_CURSOR';
export type GroundHeightFn = (x: number, z: number) => number;
export type ShotKind = 'cannon' | 'gatling';

interface VariantSpec {
  url: string;
  /** Bible length in metres (the model is scaled uniformly on its long axis). */
  length: number;
  /** Raw forward axis of the Tripo mesh. */
  forward: 'x' | 'z';
  turret: number[];
  /** Barrel part; `cut` splits it out of that part (raw forward coordinate). */
  cannon: { part: number; cut?: number };
  gatling?: { part: number; cut: number };
  wheels: number[];
  /** Track belt parts (the tread scrolls along their loop) and link pitch in metres. */
  tracks: number[];
  linkPitch: number;
  /** Part where the other side's road wheels are fused (cut out by mirroring `wheels`). */
  fusedWheels?: number;
  /** Max drive speed m/s, hull turn rate rad/s, turret yaw rate rad/s. */
  drive: number;
  turn: number;
  turretRate: number;
  /** Barrel kick-back, metres. */
  recoil: number;
  /** Plasma round speed m/s and ballistic arc (fraction of distance). */
  shotSpeed: number;
  shotArc: number;
}

const VARIANTS: Record<VanguardVariant, VariantSpec> = {
  vanguard: {
    url: 'vanguard_seg.glb',
    length: 8.5,
    forward: 'z',
    turret: [1, 20, 21],
    cannon: { part: 5 },
    wheels: [2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19],
    tracks: [14, 15],
    linkPitch: 0.34,
    drive: 6,
    turn: 0.9,
    turretRate: 1.3,
    recoil: 0.55,
    shotSpeed: 230,
    shotArc: 0,
  },
  giant: {
    url: 'giant_vanguard_seg.glb',
    length: 22,
    forward: 'x',
    turret: [2, 9, 11, 13, 20, 21, 23],
    cannon: { part: 2, cut: 0.135 },
    gatling: { part: 6, cut: -0.045 },
    // Part 10 is not a wheel: rear sprocket fused with the track end and mudguard (static).
    wheels: [3, 12, 16, 17, 18, 19],
    fusedWheels: 1,
    tracks: [1, 7],
    linkPitch: 0.8,
    drive: 3.4,
    turn: 0.32,
    turretRate: 0.5,
    recoil: 1.3,
    shotSpeed: 120,
    shotArc: 0.05,
  },
};

const partName = (i: number) => `tripo_part_${i}`;

// ---------------------------------------------------------------------------
// Asset (loaded once per variant, shared by every instance)
// ---------------------------------------------------------------------------

export interface VanguardAsset {
  readonly variant: VanguardVariant;
  readonly template: THREE.Object3D;
  /** Raw-space mount points. */
  readonly muzzle: THREE.Vector3;
  readonly gatlingMuzzle: THREE.Vector3 | null;
  /** Light bar centres (raw), left/right of the glacis — the weak point. */
  readonly lightBars: THREE.Vector3[];
  readonly lightBarWidth: number;
  readonly textures: { soft: THREE.Texture; flame: THREE.Texture; streak: THREE.Texture; glow: THREE.Texture };
  /** Static horde mesh at bible size: all parts merged, metres, -Z forward, ground pivot. */
  readonly hordeGeometry: THREE.BufferGeometry;
  readonly hordeMaterial: THREE.Material;
  /** Light-bar (weak point) height above the ground (m, bible size). */
  readonly weakPointHeight: number;
}

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const clamp = THREE.MathUtils.clamp;
const damp = (c: number, t: number, l: number, dt: number) => THREE.MathUtils.damp(c, t, l, dt);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Crimson light-bar texels sampled at the vertices of the front parts (raw positions). */
function findLightBars(spec: VariantSpec, root: THREE.Object3D, box: THREE.Box3): { bars: THREE.Vector3[]; width: number } {
  const front = spec.forward === 'x' ? box.max.x : box.max.z;
  const len = spec.forward === 'x' ? box.max.x - box.min.x : box.max.z - box.min.z;
  const pts: THREE.Vector3[] = [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !ctx) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const img = mat.map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    const uv = mesh.geometry.getAttribute('uv');
    if (!img || !uv) return;
    mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    if ((spec.forward === 'x' ? bb.max.x : bb.max.z) < front - 0.3 * len) return;
    const size = Math.min(512, img.width || 512);
    canvas.width = canvas.height = size;
    ctx.drawImage(img, 0, 0, size, size);
    const px = ctx.getImageData(0, 0, size, size).data;
    const flipY = mat.map!.flipY;
    eachVertex(mesh, (v, i) => {
      if (fwdOf(spec, v) < front - 0.22 * len) return;
      const u = THREE.MathUtils.euclideanModulo(uv.getX(i), 1);
      const w = THREE.MathUtils.euclideanModulo(uv.getY(i), 1);
      const x = Math.min(size - 1, Math.floor(u * size));
      const y = Math.min(size - 1, Math.floor((flipY ? 1 - w : w) * size));
      const k = (y * size + x) * 4;
      const r = px[k] ?? 0;
      const g = px[k + 1] ?? 0;
      const b = px[k + 2] ?? 0;
      if (r > 140 && r > g * 1.9 && r > b * 1.6) pts.push(v.clone());
    });
  });
  const lat = (v: THREE.Vector3) => (spec.forward === 'x' ? v.z : v.x);
  const bars: THREE.Vector3[] = [];
  let width = 0;
  for (const side of [-1, 1]) {
    const mine = pts.filter((p) => Math.sign(lat(p)) === side);
    if (mine.length < 4) continue;
    const c = new THREE.Vector3();
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of mine) {
      c.add(p);
      lo = Math.min(lo, lat(p));
      hi = Math.max(hi, lat(p));
    }
    bars.push(c.divideScalar(mine.length));
    width = Math.max(width, hi - lo);
  }
  if (bars.length === 1) {
    // Symmetric hull: the twin bar is the mirror of the detected one (dimmer texels missed).
    const m = bars[0]!.clone();
    if (spec.forward === 'x') m.z = -m.z;
    else m.x = -m.x;
    bars.push(m);
  }
  if (bars.length === 0) {
    // Fallback: middle of the glacis.
    const c = box.getCenter(new THREE.Vector3());
    c.y = box.min.y + (box.max.y - box.min.y) * 0.3;
    if (spec.forward === 'x') c.x = front;
    else c.z = front;
    bars.push(c);
    width = len * 0.1;
  }
  return { bars, width };
}

/**
 * The road wheels of one side are fused into that side's track part. Each one is cut out
 * around the mirror of its twin on the other side (centre refined on the actual vertices),
 * then pivoted like the others so it can spin.
 */
function cutMirroredWheels(spec: VariantSpec, host: THREE.Mesh, twins: THREE.Mesh[], root: THREE.Object3D): void {
  const lat = (v: THREE.Vector3) => (spec.forward === 'x' ? v.z : v.x);
  twins.forEach((twin, k) => {
    const b = meshBox(twin);
    const size = b.getSize(new THREE.Vector3());
    const c = b.getCenter(new THREE.Vector3());
    const r = size.y / 2;
    const hw = (spec.forward === 'x' ? size.z : size.x) / 2;
    const side = -lat(c);
    let cf = fwdOf(spec, c);
    let cy = c.y;
    const near = (v: THREE.Vector3, rk: number) => Math.abs(lat(v) - side) < hw * 1.4 && Math.hypot(fwdOf(spec, v) - cf, v.y - cy) < r * rk;
    // Refine the centre on the fused geometry (the two sides are not perfectly symmetric).
    for (let it = 0; it < 2; it++) {
      const sel = new THREE.Box3();
      eachVertex(host, (v) => {
        if (near(v, 1.05)) sel.expandByPoint(v);
      });
      if (sel.isEmpty()) return;
      const sc = sel.getCenter(new THREE.Vector3());
      cf = fwdOf(spec, sc);
      cy = sc.y;
    }
    const wheel = splitPart(host, (v) => near(v, 0.97), `vg_wheel_fused_${k}`);
    if (!wheel) return;
    const at = new THREE.Vector3();
    if (spec.forward === 'x') at.set(cf, cy, side);
    else at.set(side, cy, cf);
    pivotGroup(`vg_wheel_f${k}`, root, at, [wheel]);
  });
}

async function loadAsset(variant: VanguardVariant): Promise<VanguardAsset> {
  const spec = VARIANTS[variant];
  // The restructuring below mutates the cached scene: it runs once per variant (memoised).
  const gltf = await loadGltfFile(spec.url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const part = (i: number) => {
    const m = root.getObjectByName(partName(i)) as THREE.Mesh | undefined;
    if (!m) throw new Error(`Vanguard: missing ${partName(i)}`);
    return m;
  };
  const { bars, width } = findLightBars(spec, root, box);

  // Barrel (whole part, or the part cut at `cut`).
  let barrel: THREE.Mesh = part(spec.cannon.part);
  const cut = spec.cannon.cut;
  if (cut !== undefined) barrel = splitPart(barrel, (v) => fwdOf(spec, v) > cut, 'vg_barrel') ?? barrel;
  barrel.name = 'vg_barrel';
  const bBox = meshBox(barrel);
  const muzzle = tipOf(spec, barrel, 0.02);
  // Pitch pivot: rear end of the barrel, on its axis.
  const trunnion = muzzle.clone();
  if (spec.forward === 'x') trunnion.x = bBox.min.x;
  else   trunnion.z = bBox.min.z;

  // Turret yaw pivot: centre of the main turret part (barrel cut out), on its base.
  const tPart = part(spec.turret[0]!);
  const tBox = meshBox(tPart);
  const tCenter = tBox.getCenter(new THREE.Vector3());
  tCenter.y = tBox.min.y;

  const turret = pivotGroup(
    'vg_turret',
    root,
    tCenter,
    spec.turret.map((i) => part(i)),
  );
  const cannon = pivotGroup('vg_cannon', turret, trunnion, []);
  pivotGroup('vg_recoil', cannon, trunnion, [barrel]);

  let gatlingMuzzle: THREE.Vector3 | null = null;
  if (spec.gatling) {
    const g = part(spec.gatling.part);
    const gc = spec.gatling.cut;
    const barrels = splitPart(g, (v) => fwdOf(spec, v) > gc, 'vg_gatling_barrels');
    const gBox = meshBox(g);
    const base = gBox.getCenter(new THREE.Vector3());
    base.y = gBox.min.y;
    const yaw = pivotGroup('vg_gatling_yaw', turret, base, [g]);
    if (barrels) {
      // Spin axis: centroid of the rotary barrels.
      const axis = new THREE.Vector3();
      let n = 0;
      eachVertex(barrels, (v) => {
        axis.add(v);
        n++;
      });
      axis.divideScalar(Math.max(1, n));
      gatlingMuzzle = tipOf(spec, barrels, 0.01);
      if (spec.forward === 'x') gatlingMuzzle.set(gatlingMuzzle.x, axis.y, axis.z);
      else gatlingMuzzle.set(axis.x, axis.y, gatlingMuzzle.z);
      const pitchAt = axis.clone();
      if (spec.forward === 'x') pitchAt.x = gc;
      else pitchAt.z = gc;
      const pitch = pivotGroup('vg_gatling_pitch', yaw, pitchAt, [barrels]);
      pivotGroup('vg_gatling_spin', pitch, axis, [barrels]);
    }
  }

  for (const i of spec.wheels) {
    const w = part(i);
    const c = meshBox(w).getCenter(new THREE.Vector3());
    pivotGroup(`vg_wheel_${i}`, root, c, [w]);
  }
  if (spec.fusedWheels !== undefined) cutMirroredWheels(spec, part(spec.fusedWheels), spec.wheels.map((i) => part(i)), root);
  bakeTrackLoop(spec, spec.tracks.map((i) => part(i)));
  const horde = bakeHorde(spec, root, bars);

  return {
    variant,
    template: root,
    ...horde,
    muzzle,
    gatlingMuzzle,
    lightBars: bars,
    lightBarWidth: width,
    textures: {
      soft: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.45, 'rgba(255,255,255,0.35)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
      flame: radialTexture([
        [0, 'rgba(255,250,235,1)'],
        [0.2, 'rgba(255,170,90,0.95)'],
        [0.5, 'rgba(255,40,60,0.45)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
      streak: streakTexture(),
      glow: radialTexture([
        [0, 'rgba(255,40,70,0.9)'],
        [0.5, 'rgba(255,20,50,0.25)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
    },
  };
}

/**
 * Static horde mesh: every part merged (position, normal, uv) in object space at bible size,
 * turned to face -Z (the engine adds yaw + PI to instanced enemies), ground pivot.
 */
function bakeHorde(
  spec: VariantSpec,
  root: THREE.Object3D,
  bars: THREE.Vector3[],
): { hordeGeometry: THREE.BufferGeometry; hordeMaterial: THREE.Material; weakPointHeight: number } {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const rawLen = spec.forward === 'x' ? box.max.x - box.min.x : box.max.z - box.min.z;
  const s = spec.length / rawLen;
  const parts: THREE.BufferGeometry[] = [];
  let firstMat: THREE.Material | null = null;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    firstMat ??= Array.isArray(m.material) ? m.material[0]! : m.material;
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'uv']) {
      const a = m.geometry.getAttribute(k);
      if (a) g.setAttribute(k, a);
    }
    const index = m.geometry.getIndex();
    if (index) g.setIndex(index);
    parts.push(g.toNonIndexed().applyMatrix4(m.matrixWorld));
  });
  const merged = mergeGeometries(parts) ?? new THREE.BufferGeometry();
  for (const p of parts) p.dispose();
  const c = box.getCenter(new THREE.Vector3());
  merged.translate(-c.x, -box.min.y, -c.z);
  merged.rotateY((spec.forward === 'x' ? -Math.PI / 2 : 0) + Math.PI);
  merged.scale(s, s, s);
  merged.computeBoundingSphere();
  // OBSIDIAN material from a finished copy of the first part (the parts share one atlas).
  const holder = new THREE.Mesh(new THREE.BufferGeometry(), firstMat ?? new THREE.MeshStandardMaterial());
  const [mat] = applyObsidianFinish(holder, { accent: 'crimson', worldScale: s, heightMeters: spec.length * 0.55, emissiveIntensity: 3.5 });
  let barY = 0;
  for (const b of bars) barY += b.y;
  barY = bars.length > 0 ? barY / bars.length : box.min.y + (box.max.y - box.min.y) * 0.3;
  return {
    hordeGeometry: merged,
    hordeMaterial: addInstanceTint(mat ?? new THREE.MeshStandardMaterial()),
    weakPointHeight: (barY - box.min.y) * s,
  };
}

const assets = new Map<VanguardVariant, Promise<VanguardAsset>>();

/** Loads and restructures a Vanguard variant once per session (pool and horde share it). */
export function loadTripoVanguardAsset(variant: VanguardVariant): Promise<VanguardAsset> {
  let p = assets.get(variant);
  if (!p) {
    p = loadAsset(variant).catch((err: unknown) => {
      assets.delete(variant); // allow a retry
      throw err;
    });
    assets.set(variant, p);
  }
  return p;
}

/** Bible length (m) of a variant. */
export function vanguardBibleLength(variant: VanguardVariant): number {
  return VARIANTS[variant].length;
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

export interface VanguardOptions {
  /** Hull length in metres (default: the bible's; readability scale, decision 15). */
  length?: number;
  getGroundHeight?: GroundHeightFn;
  castShadow?: boolean;
  /** Dynamic muzzle / light-bar lights (default: giant only — costly in convoys). */
  castLight?: boolean;
  seed?: number;
  /** A round left the muzzle. */
  onFire?: (kind: ShotKind, from: THREE.Vector3, to: THREE.Vector3) => void;
  /** A cannon round / shell landed (explosion). */
  onImpact?: (position: THREE.Vector3, kind: ShotKind) => void;
  onShieldBreak?: () => void;
}

export interface VanguardParams {
  speedMultiplier: number;
  turretSpeed: number;
  /** Shield hits before it collapses (SHIELD_TEST and game hits). */
  shieldHits: number;
  shieldRecharge: number;
}

interface Fx {
  s: THREE.Sprite;
  t: number;
  life: number;
  vel: THREE.Vector3;
  size: number;
  grow: number;
}
interface Shot {
  m: THREE.Mesh;
  glow: THREE.Sprite;
  t: number;
  dur: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  arc: number;
}
interface Tracer {
  m: THREE.Mesh;
  t: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
}
interface Casing {
  m: THREE.Mesh;
  t: number;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
}
interface Wheel {
  g: THREE.Object3D;
  /** Object-frame lateral position (m) and radius (m). */
  x: number;
  r: number;
}

export class TripoVanguardModel {
  readonly object = new THREE.Group();
  readonly variant: VanguardVariant;
  readonly params: VanguardParams = { speedMultiplier: 1, turretSpeed: 1, shieldHits: 12, shieldRecharge: 4 };
  /** Bounding size in metres (x = width, y = height, z = length). */
  readonly size = new THREE.Vector3();
  readonly shield: HexShield;

  private readonly spec: VariantSpec;
  private readonly asset: VanguardAsset;
  private readonly opts: VanguardOptions;
  private readonly ground: GroundHeightFn;
  private readonly susp = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly turret: THREE.Object3D;
  private readonly cannon: THREE.Object3D;
  private readonly recoilNode: THREE.Object3D;
  private readonly barrel: THREE.Mesh;
  private readonly railGlow: THREE.Mesh;
  private readonly gYaw: THREE.Object3D | null;
  private readonly gPitch: THREE.Object3D | null;
  private readonly gSpin: THREE.Object3D | null;
  private readonly gBarrels: THREE.Object3D | null;
  private readonly wheels: Wheel[] = [];
  /** Per track belt: object-frame lateral position and its scroll uniform (raw units). */
  private readonly tracks: { x: number; offset: { value: number } }[] = [];
  private readonly fwdAxis: THREE.Vector3;
  private readonly pitchAxis: THREE.Vector3;
  private readonly latAxis: THREE.Vector3;
  private readonly scale: number;
  private readonly k: number;
  private readonly rand: () => number;
  private readonly disposables: { dispose(): void }[] = [];
  private readonly fxRoot = new THREE.Group();

  private target: THREE.Vector3 | null = null;
  private aim: THREE.Vector3 | null = null;
  private gAim: THREE.Vector3 | null = null;
  private heading = 0;
  private speed = 0;
  private accel = 0;
  private yawRate = 0;
  private time = 0;
  // Suspension (rad, m) + velocities.
  private pitch = 0;
  private pitchV = 0;
  private roll = 0;
  private rollV = 0;
  private heave = 0;
  private heaveV = 0;
  // Weapons.
  private turretYaw = 0;
  private cannonPitch = 0;
  private cannonT = -1;
  private gYawA = 0;
  private gPitchA = 0;
  private spin = 0;
  private spinAngle = 0;
  private fireTimer = 0;
  private shieldCount = 0;
  private shieldDownT = 0;
  private incomingTimer = 0;
  private readonly lightBarsLocal: THREE.Vector3[];
  private readonly flares: THREE.Sprite[] = [];
  private readonly groundGlow: THREE.Mesh;
  private readonly muzzleFlash: THREE.Sprite;
  private readonly gFlash: THREE.Sprite | null;
  private readonly muzzleLight: THREE.PointLight | null;
  private muzzleFlashT = 0;
  private gFlashT = 0;
  private readonly shots: Shot[] = [];
  private readonly incoming: Shot[] = [];
  private readonly tracers: Tracer[] = [];
  private readonly casings: Casing[] = [];
  private readonly smoke: Fx[] = [];
  private readonly sparks: Fx[] = [];
  private readonly booms: Fx[] = [];
  private readonly dust: Fx[] = [];
  private dustTimer = 0;
  private inSiegeRange = false;
  /** Engine-driven: the game owns movement and rounds (no own cannon cycle, no shells). */
  private driven = false;
  private hitFlash = 0;
  private readonly turretPivotObj = new THREE.Vector3();
  private readonly gPivotObj = new THREE.Vector3();

  static load(variant: VanguardVariant): Promise<VanguardAsset> {
    return loadTripoVanguardAsset(variant);
  }

  constructor(asset: VanguardAsset, options: VanguardOptions = {}) {
    this.asset = asset;
    this.variant = asset.variant;
    this.spec = VARIANTS[asset.variant];
    this.opts = options;
    this.ground = options.getGroundHeight ?? (() => 0);
    let seed = (options.seed ?? Math.floor(Math.random() * 1e9)) >>> 0;
    this.rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const giant = this.variant === 'giant';
    const spec = this.spec;
    this.fwdAxis = spec.forward === 'x' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    // Barrel pitch-up axis (raw) = forward × up; wheel roll axis = up × forward.
    this.pitchAxis = new THREE.Vector3().crossVectors(this.fwdAxis, new THREE.Vector3(0, 1, 0)).normalize();
    this.latAxis = this.pitchAxis.clone().negate();

    // --- model
    const model = asset.template.clone(true);
    const rawBox = new THREE.Box3().setFromObject(asset.template);
    const rawLen = spec.forward === 'x' ? rawBox.max.x - rawBox.min.x : rawBox.max.z - rawBox.min.z;
    const length = options.length ?? spec.length;
    this.scale = length / rawLen;
    this.k = length / 8.5;
    const castShadow = options.castShadow ?? true;
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = castShadow;
        m.receiveShadow = false;
      }
    });
    this.materials = applyObsidianFinish(model, { accent: 'crimson', worldScale: this.scale, heightMeters: length * 0.55, emissiveIntensity: giant ? 3.8 : 3.5 });

    const find = (n: string) => {
      const o = model.getObjectByName(n);
      if (!o) throw new Error(`Vanguard: missing ${n}`);
      return o;
    };
    this.turret = find('vg_turret');
    this.cannon = find('vg_cannon');
    this.recoilNode = find('vg_recoil');
    this.barrel = find('vg_barrel') as THREE.Mesh;
    this.gYaw = model.getObjectByName('vg_gatling_yaw') ?? null;
    this.gPitch = model.getObjectByName('vg_gatling_pitch') ?? null;
    this.gSpin = model.getObjectByName('vg_gatling_spin') ?? null;
    this.gBarrels = model.getObjectByName('vg_gatling_barrels') ?? null;

    this.inner.add(model);
    this.inner.rotation.y = spec.forward === 'x' ? -Math.PI / 2 : 0;
    this.inner.scale.setScalar(this.scale);
    this.inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.inner);
    box.getSize(this.size);
    const pivotH = this.size.y * 0.32;
    this.inner.position.set(-(box.min.x + box.max.x) / 2, -box.min.y - pivotH, -(box.min.z + box.max.z) / 2);
    this.susp.position.y = pivotH;
    this.susp.add(this.inner);
    this.object.add(this.susp);
    this.object.name = giant ? 'GiantVanguard' : 'Vanguard';
    this.object.updateMatrixWorld(true);

    // Object-frame pivots (object at the origin, so world = object frame here).
    this.turret.getWorldPosition(this.turretPivotObj);
    const wheelGroups: THREE.Object3D[] = [];
    model.traverse((o) => {
      if (/^vg_wheel_(\d+|f\d+)$/.test(o.name)) wheelGroups.push(o);
    });
    for (const g of wheelGroups) {
      const p = g.getWorldPosition(new THREE.Vector3());
      // Index-aware box: cut-out wheels share the vertex buffer of their whole track part.
      const wm = g.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
      const wb = wm ? meshBox(wm) : new THREE.Box3().setFromObject(g);
      this.wheels.push({ g, x: p.x, r: Math.max(0.1, (wb.max.y - wb.min.y) / 2) });
    }
    for (const i of spec.tracks) {
      const mesh = model.getObjectByName(partName(i)) as THREE.Mesh | undefined;
      const mat = mesh?.material as THREE.MeshPhysicalMaterial | undefined;
      if (!mesh || !mat || !mesh.geometry.getAttribute('trackSM')) continue;
      const offset = { value: 0 };
      addTreads(mat, offset, spec.linkPitch / this.scale);
      const c = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
      this.tracks.push({ x: c.x, offset });
    }

    // --- rail glow overlay (charge) on the barrel
    const railMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xff1e42).multiplyScalar(3),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.railGlow = new THREE.Mesh(this.barrel.geometry, railMat);
    this.railGlow.visible = false;
    this.barrel.add(this.railGlow);
    this.disposables.push(railMat);

    // --- front hex shield (object frame, rides the suspension)
    this.shield = new HexShield({
      radii: new THREE.Vector3(this.size.x * 0.66, this.size.y * 1.05, this.size.z * 0.62),
      color: 0xff1e42,
      thetaMax: Math.PI * 0.5,
      phiLength: Math.PI * 0.95,
      cells: giant ? 11 : 8,
    });
    this.shield.object.position.set(0, -pivotH, this.size.z * 0.02);
    this.susp.add(this.shield.object);

    // --- light bars: flares (weak point) + red glow on the ground ahead
    this.lightBarsLocal = asset.lightBars.map((p) => p.clone());
    const tx = asset.textures;
    for (let i = 0; i < this.lightBarsLocal.length; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: tx.streak, color: 0xff3050, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }),
      );
      this.flares.push(s);
      this.susp.add(s);
      this.disposables.push(s.material);
    }
    const glowMat = new THREE.MeshBasicMaterial({ map: tx.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, opacity: 0.55 });
    this.groundGlow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glowMat);
    this.groundGlow.rotation.x = -Math.PI / 2;
    this.groundGlow.scale.set(this.size.x * 1.3, this.size.z * 0.75, 1);
    this.groundGlow.position.set(0, 0.06, this.size.z * 0.62);
    this.groundGlow.renderOrder = 2;
    this.object.add(this.groundGlow);
    this.disposables.push(glowMat, this.groundGlow.geometry);

    // --- muzzle flashes / lights
    const flashMat = () =>
      new THREE.SpriteMaterial({ map: tx.flame, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, opacity: 0 });
    this.muzzleFlash = new THREE.Sprite(flashMat());
    this.muzzleFlash.visible = false;
    this.fxRoot.add(this.muzzleFlash);
    this.disposables.push(this.muzzleFlash.material);
    this.gFlash = this.gBarrels ? new THREE.Sprite(flashMat()) : null;
    if (this.gFlash) {
      this.gFlash.visible = false;
      this.fxRoot.add(this.gFlash);
      this.disposables.push(this.gFlash.material);
    }
    this.muzzleLight = options.castLight ?? giant ? new THREE.PointLight(0xff5a3c, 0, 30 * this.k, 2) : null;
    if (this.muzzleLight) this.fxRoot.add(this.muzzleLight);

    // --- pools
    // Plasma slug: an elongated ellipsoid spanning z 0..1 (stretched between head and tail).
    const boltGeo = new THREE.SphereGeometry(0.5, 12, 8);
    boltGeo.translate(0, 0, 0.5);
    const boltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff4a3a).multiplyScalar(5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const cyanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x40e8ff).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const tracerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff7a30).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.disposables.push(boltGeo, boltMat, cyanMat, tracerMat);
    const sprite = (map: THREE.Texture, color: number, additive = true) => {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map, color, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false, transparent: true, toneMapped: !additive, opacity: 0 }),
      );
      s.visible = false;
      this.fxRoot.add(s);
      this.disposables.push(s.material);
      return s;
    };
    const mkShot = (mat: THREE.Material, color: number): Shot => {
      const m = new THREE.Mesh(boltGeo, mat);
      m.visible = false;
      m.frustumCulled = false;
      this.fxRoot.add(m);
      return { m, glow: sprite(tx.soft, color), t: -1, dur: 1, from: new THREE.Vector3(), to: new THREE.Vector3(), arc: 0 };
    };
    for (let i = 0; i < 4; i++) this.shots.push(mkShot(boltMat, 0xff3a3a));
    for (let i = 0; i < 6; i++) this.incoming.push(mkShot(cyanMat, 0x40e8ff));
    const fx = (pool: Fx[], n: number, map: THREE.Texture, color: number, additive = true) => {
      for (let i = 0; i < n; i++) pool.push({ s: sprite(map, color, additive), t: -1, life: 1, vel: new THREE.Vector3(), size: 1, grow: 0 });
    };
    fx(this.smoke, 10, tx.soft, 0x3a3e46, false);
    fx(this.dust, giant ? 18 : 10, tx.soft, 0x55524c, false);
    fx(this.sparks, 36, tx.soft, 0xffb070);
    fx(this.booms, 4, tx.flame, 0xffc090);
    if (this.gBarrels) {
      const trGeo = new THREE.BoxGeometry(1, 1, 1);
      trGeo.translate(0, 0, 0.5);
      this.disposables.push(trGeo);
      for (let i = 0; i < 40; i++) {
        const m = new THREE.Mesh(trGeo, tracerMat);
        m.visible = false;
        m.frustumCulled = false;
        this.fxRoot.add(m);
        this.tracers.push({ m, t: -1, from: new THREE.Vector3(), to: new THREE.Vector3() });
      }
      const caseGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.32, 6);
      const caseMat = new THREE.MeshStandardMaterial({ color: 0xc8a050, metalness: 0.9, roughness: 0.3, emissive: 0x3a1e05 });
      this.disposables.push(caseGeo, caseMat);
      for (let i = 0; i < 24; i++) {
        const m = new THREE.Mesh(caseGeo, caseMat);
        m.visible = false;
        this.fxRoot.add(m);
        this.casings.push({ m, t: -1, vel: new THREE.Vector3(), spin: new THREE.Vector3() });
      }
    }
    this.fxRoot.name = `${this.object.name}_fx`;
  }

  // ---------------------------------------------------------------- API

  get position(): THREE.Vector3 {
    return this.object.position;
  }
  get currentHeading(): number {
    return this.heading;
  }
  /** Drive destination (ADVANCE / SIEGE / FOLLOW_CURSOR). */
  setTarget(p: THREE.Vector3 | null): void {
    if (p) (this.target ??= new THREE.Vector3()).copy(p);
    else this.target = null;
  }
  /** Main cannon target (FIRE / SIEGE / FOLLOW_CURSOR). */
  setAimTarget(p: THREE.Vector3 | null): void {
    if (p) (this.aim ??= new THREE.Vector3()).copy(p);
    else this.aim = null;
  }
  /** Giant: gatling target (defaults to the cannon target). */
  setGatlingTarget(p: THREE.Vector3 | null): void {
    if (p) (this.gAim ??= new THREE.Vector3()).copy(p);
    else this.gAim = null;
  }
  /** World position of the weak point: between the twin crimson light bars. */
  getWeakPoint(out = new THREE.Vector3()): THREE.Vector3 {
    out.set(0, 0, 0);
    for (const p of this.lightBarsLocal) out.add(p);
    out.divideScalar(Math.max(1, this.lightBarsLocal.length));
    return this.inner.localToWorld(out);
  }
  get weakPointRadius(): number {
    return Math.max(this.size.x * 0.22, this.asset.lightBarWidth * this.scale * 0.6);
  }
  /** World muzzle of the main cannon. */
  getMuzzle(out = new THREE.Vector3()): THREE.Vector3 {
    return this.barrel.localToWorld(out.copy(this.muzzleLocal));
  }
  /** Registers a hit on the shield (gameplay). Returns false when the shield is down. */
  hitShield(world: THREE.Vector3): boolean {
    if (!this.shield.isUp) return false;
    this.shield.hit(world);
    this.burst(world, 6, 0xff6080);
    this.shieldCount++;
    if (this.shieldCount >= this.params.shieldHits) this.breakShield();
    return true;
  }
  setShieldEnabled(on: boolean): void {
    this.shield.setEnabled(on);
    this.shieldDownT = 0;
    this.shieldCount = 0;
  }
  get isFiring(): boolean {
    return this.cannonT >= 0;
  }
  /** Shows / hides the tank and its world-space effects. */
  setVisible(on: boolean): void {
    this.object.visible = on;
    this.fxRoot.visible = on;
  }

  placeAt(x: number, z: number, heading = this.heading): void {
    this.heading = heading;
    this.speed = 0;
    this.object.position.set(x, this.ground(x, z), z);
    this.object.rotation.set(0, heading, 0);
    this.object.updateMatrixWorld(true);
  }

  update(dt: number, state: VanguardState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    const parent = this.object.parent;
    if (parent && this.fxRoot.parent !== parent) parent.add(this.fxRoot);
    this.fxRoot.visible = this.object.visible;
    this.drive(dt, state);
    this.suspension(dt);
    this.object.updateMatrixWorld(true);
    this.aimTurrets(dt, state);
    this.weapons(dt, state);
    this.shieldLogic(dt, state);
    this.wheelsAndDust(dt);
    this.lights(dt);
    this.updateFx(dt);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    this.shield.dispose();
    this.muzzleLight?.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  // ---------------------------------------------------------------- engine interface
  // (same members the engine uses on the procedural VanguardModel)

  /** Tank root (its scale is the death-shrink factor, 1 = alive). */
  get group(): THREE.Group {
    return this.object;
  }
  get yaw(): number {
    return this.heading;
  }
  set yaw(value: number) {
    this.heading = value;
    this.object.rotation.set(0, value, 0);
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
  /** World-space effects (flashes, tracers, smoke, dust): added next to `group` (boss). */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  /** Clears the weapon cycles (new boss). */
  resetFx(): void {
    this.cannonT = -1;
    this.spin = 0;
    this.hitFlash = 0;
  }
  /** The engine fired a round: muzzle flash, recoil, hull rock and smoke (no shell). */
  triggerFireSalvo(): void {
    if (this.cannonT < 0 || this.cannonT >= CANNON_FIRE_T) this.cannonT = CANNON_FIRE_T - 1e-4;
  }

  /**
   * Engine-driven update: position, heading and ground speed come from the simulation; the
   * turret tracks `target` while `isFiring`. `skip-heavy` / `hidden` only move the root.
   */
  syncExternalPose(
    dt: number,
    worldX: number,
    _worldY: number,
    worldZ: number,
    headingYaw: number,
    linearSpeed: number,
    target?: THREE.Vector3 | null,
    isFiring?: boolean,
    visualMode: 'full' | 'skip-heavy' | 'hidden' = 'full',
    heavyDt?: number,
  ): void {
    this.driven = true;
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const turn = wrap(headingYaw - this.heading);
    this.heading = headingYaw;
    const pos = this.object.position;
    pos.x = worldX;
    pos.z = worldZ;
    this.object.rotation.y = headingYaw;
    const parent = this.object.parent;
    if (parent && this.fxRoot.parent !== parent) parent.add(this.fxRoot);
    this.fxRoot.visible = this.object.visible;
    if (visualMode !== 'full') {
      this.speed = linearSpeed;
      pos.y = this.ground(worldX, worldZ);
      return;
    }
    const hDt = heavyDt !== undefined ? Math.min(0.1, Math.max(0.001, heavyDt)) : safeDt;
    this.time += hDt;
    tickObsidianFinish(performance.now() / 1000);
    const prev = this.speed;
    this.speed = linearSpeed;
    this.accel = damp(this.accel, (this.speed - prev) / hDt, 6, hDt);
    this.yawRate = damp(this.yawRate, turn / safeDt, 5, hDt);
    this.setAimTarget(isFiring && target ? target : null);
    const state: VanguardState = isFiring && target ? 'FIRE' : 'ADVANCE';
    this.suspension(hDt);
    this.object.updateMatrixWorld(true);
    this.aimTurrets(hDt, state);
    this.weapons(hDt, state);
    this.shieldLogic(hDt, state);
    this.wheelsAndDust(hDt);
    this.lights(hDt);
    this.updateFx(hDt);
  }

  // ---------------------------------------------------------------- driving

  private drive(dt: number, state: VanguardState): void {
    const pos = this.object.position;
    let desired = 0;
    let head = this.heading;
    const L = this.size.z;
    const moving = state === 'ADVANCE' || state === 'FOLLOW_CURSOR' || state === 'SIEGE';
    if (this.target && moving) {
      const dx = this.target.x - pos.x;
      const dz = this.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const stop = state === 'SIEGE' ? L * 2.6 : L * 0.6;
      if (dist > stop * 0.5) head = Math.atan2(dx, dz);
      desired = this.spec.drive * clamp((dist - stop) / (L * 0.6), 0, 1);
      this.inSiegeRange = dist < stop * 1.5;
      if (state === 'FOLLOW_CURSOR') desired *= 1.25;
    }
    desired *= this.params.speedMultiplier;
    const err = wrap(head - this.heading);
    const turn = clamp(err * 2, -this.spec.turn, this.spec.turn) * dt;
    this.heading = wrap(this.heading + turn);
    this.yawRate = damp(this.yawRate, turn / Math.max(dt, 1e-4), 5, dt);
    // Tanks pivot on the spot: slow down until roughly aligned.
    desired *= clamp(Math.cos(err) * 1.6 - 0.6, 0, 1);
    const maxAcc = (this.variant === 'giant' ? 0.9 : 2.4) * (desired > this.speed ? 1 : 1.6);
    const prev = this.speed;
    this.speed += clamp(desired - this.speed, -maxAcc * dt, maxAcc * dt);
    this.accel = damp(this.accel, (this.speed - prev) / Math.max(dt, 1e-4), 6, dt);
    pos.x += Math.sin(this.heading) * this.speed * dt;
    pos.z += Math.cos(this.heading) * this.speed * dt;
    this.object.rotation.y = this.heading;
  }

  private suspension(dt: number): void {
    const pos = this.object.position;
    const hx = this.size.x * 0.4;
    const hz = this.size.z * 0.4;
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    const at = (lx: number, lz: number) => this.ground(pos.x + lx * c + lz * s, pos.z - lx * s + lz * c);
    const fl = at(-hx, hz);
    const fr = at(hx, hz);
    const rl = at(-hx, -hz);
    const rr = at(hx, -hz);
    pos.y = (fl + fr + rl + rr) / 4;
    const terrainPitch = Math.atan2((fl + fr - rl - rr) / 2, hz * 2);
    const terrainRoll = Math.atan2((fr + rr - fl - rl) / 2, hx * 2);
    const giant = this.variant === 'giant';
    // Nose up on acceleration, dive on braking; lean out of turns.
    const pitchT = terrainPitch + clamp(this.accel * (giant ? 0.02 : 0.016), -0.05, 0.05);
    const rollT = terrainRoll + clamp(this.yawRate * this.speed * 0.025, -0.05, 0.05);
    const kS = giant ? 22 : 45;
    const cS = 2 * Math.sqrt(kS) * 0.32;
    this.pitchV += (kS * (pitchT - this.pitch) - cS * this.pitchV) * dt;
    this.rollV += (kS * (rollT - this.roll) - cS * this.rollV) * dt;
    this.heaveV += (kS * (0 - this.heave) - cS * this.heaveV) * dt;
    this.pitch += this.pitchV * dt;
    this.roll += this.rollV * dt;
    this.heave += this.heaveV * dt;
    // Engine thrum (stronger while rolling).
    const t = this.time;
    const thrum = (0.004 + 0.01 * Math.min(1, this.speed / this.spec.drive)) * this.k;
    const vib = Math.sin(t * 43) * 0.6 + Math.sin(t * 71 + 1.3) * 0.4;
    this.susp.position.y = this.size.y * 0.32 + this.heave + vib * thrum;
    this.susp.rotation.set(-this.pitch + vib * thrum * 0.02, 0, this.roll);
  }

  // ---------------------------------------------------------------- turrets

  private yawToward(world: THREE.Vector3, pivot: THREE.Vector3): number {
    const o = this.object.worldToLocal(_v1.copy(world));
    return Math.atan2(o.x - pivot.x, o.z - pivot.z);
  }

  private aimTurrets(dt: number, state: VanguardState): void {
    const t = this.time;
    const giant = this.variant === 'giant';
    const combat = state === 'FIRE' || state === 'SIEGE' || state === 'FOLLOW_CURSOR';
    // Main turret.
    let yawT: number;
    let pitchT = 0;
    if (combat && this.aim) {
      yawT = this.yawToward(this.aim, this.turretPivotObj);
      const m = this.cannon.getWorldPosition(_v2);
      const d = Math.hypot(this.aim.x - m.x, this.aim.z - m.z);
      pitchT = Math.atan2(this.aim.y - m.y, Math.max(1, d)) + this.spec.shotArc * 1.6;
    } else if (state === 'ADVANCE') {
      yawT = Math.sin(t * 0.35) * 0.3;
    } else {
      yawT = Math.sin(t * 0.22 + (giant ? 0 : 1.7)) * 1.1; // slow radar-like scan
      pitchT = 0.03 + Math.sin(t * 0.5) * 0.02;
    }
    const rate = this.spec.turretRate * this.params.turretSpeed;
    this.turretYaw = wrap(this.turretYaw + clamp(wrap(yawT - this.turretYaw), -rate * dt, rate * dt));
    this.cannonPitch += clamp(clamp(pitchT, -0.08, 0.35) - this.cannonPitch, -0.5 * dt, 0.5 * dt);
    this.turret.rotation.y = this.turretYaw;
    this.cannon.quaternion.setFromAxisAngle(this.pitchAxis, this.cannonPitch);

    // Giant: independent gatling turret on top.
    if (this.gYaw && this.gPitch) {
      const gTarget = this.gAim ?? this.aim;
      let gy: number;
      let gp = 0;
      if (combat && gTarget) {
        this.object.worldToLocal(this.gYaw.getWorldPosition(this.gPivotObj));
        gy = wrap(this.yawToward(gTarget, this.gPivotObj) - this.turretYaw);
        const m = this.gPitch.getWorldPosition(_v2);
        gp = Math.atan2(gTarget.y - m.y, Math.max(1, Math.hypot(gTarget.x - m.x, gTarget.z - m.z)));
      } else {
        // Scans the opposite sector of the main gun (relative to the hull).
        gy = wrap(Math.PI * 0.6 + Math.sin(t * 0.4) * 0.8 - this.turretYaw);
      }
      const gr = 1.7 * this.params.turretSpeed;
      this.gYawA = wrap(this.gYawA + clamp(wrap(gy - this.gYawA), -gr * dt, gr * dt));
      this.gPitchA += clamp(clamp(gp, -0.15, 0.6) - this.gPitchA, -1.2 * dt, 1.2 * dt);
      this.gYaw.rotation.y = this.gYawA;
      this.gPitch.quaternion.setFromAxisAngle(this.pitchAxis, this.gPitchA);
    }
  }

  private aligned(): boolean {
    if (!this.aim) return false;
    return Math.abs(wrap(this.yawToward(this.aim, this.turretPivotObj) - this.turretYaw)) < 0.06;
  }

  private _muzzleLocal: THREE.Vector3 | null = null;
  private get muzzleLocal(): THREE.Vector3 {
    if (!this._muzzleLocal) {
      // The template barrel mesh sits at its raw transform (pivots were attached without moving it).
      const tb = this.asset.template.getObjectByName('vg_barrel') as THREE.Mesh;
      this.asset.template.updateMatrixWorld(true);
      this._muzzleLocal = tb.worldToLocal(this.asset.muzzle.clone());
    }
    return this._muzzleLocal;
  }
  private _gMuzzleLocal: THREE.Vector3 | null = null;
  private gMuzzle(out: THREE.Vector3): THREE.Vector3 {
    if (!this._gMuzzleLocal && this.asset.gatlingMuzzle) {
      const pitch = this.asset.template.getObjectByName('vg_gatling_pitch')!;
      this.asset.template.updateMatrixWorld(true);
      this._gMuzzleLocal = pitch.worldToLocal(this.asset.gatlingMuzzle.clone());
    }
    return this.gPitch!.localToWorld(out.copy(this._gMuzzleLocal ?? _v0.set(0, 0, 0)));
  }

  // ---------------------------------------------------------------- weapons

  private weapons(dt: number, state: VanguardState): void {
    const combat = state === 'FIRE' || state === 'SIEGE';
    // Tower assault: opens fire once the tower is in range, even while closing in.
    const siegeReady = state !== 'SIEGE' || this.inSiegeRange;
    // Main cannon cycle: charge 0.35 s → shot → recoil → reload.
    const prev = this.cannonT;
    if (this.cannonT >= 0) {
      this.cannonT += dt;
      if (this.cannonT >= CANNON_PERIOD) this.cannonT = -1;
    } else if (!this.driven && combat && siegeReady && this.aligned()) this.cannonT = 0;
    if (prev >= 0 && prev < CANNON_FIRE_T && this.cannonT >= CANNON_FIRE_T) this.fireCannon(state === 'SIEGE');
    const cc = cannonCurves(this.cannonT);
    _v0.copy(this.fwdAxis).multiplyScalar((-cc.recoil * this.spec.recoil) / this.scale);
    this.recoilNode.position.copy(_v0).add(this.recoilRest);
    const rail = this.railGlow.material as THREE.MeshBasicMaterial;
    const railLevel = Math.max(cc.charge, cc.recoil * 0.5) + (combat ? 0.12 + 0.06 * Math.sin(this.time * 9) : 0);
    rail.opacity = railLevel * 0.55;
    this.railGlow.visible = rail.opacity > 0.01;

    // Gatling (giant): spin up, then bursts of tracers + casings.
    if (this.gSpin && this.gBarrels) {
      const wantSpin = combat && (this.gAim ?? this.aim) !== null;
      this.spin = clamp(this.spin + (wantSpin ? dt / GATLING.spinup : -dt / GATLING.spindown), 0, 1);
      this.spinAngle += this.spin * this.spin * 38 * dt;
      this.gSpin.quaternion.setFromAxisAngle(this.fwdAxis, this.spinAngle);
      // Bursts: 1.6 s on, 0.7 s off.
      const burstOn = (this.time % 2.3) < 1.6;
      if (this.spin >= 1 && wantSpin && burstOn && siegeReady) {
        this.fireTimer -= dt;
        while (this.fireTimer <= 0) {
          this.fireTimer += 1 / (GATLING.rps * (state === 'SIEGE' ? 1.3 : 1));
          this.fireTracer();
        }
      }
    }
  }

  private _recoilRest: THREE.Vector3 | null = null;
  private get recoilRest(): THREE.Vector3 {
    return (this._recoilRest ??= this.recoilNode.position.clone());
  }

  private fireCannon(siege: boolean): void {
    if (!this.aim) return;
    const from = this.getMuzzle(new THREE.Vector3());
    const to = this.aim.clone();
    const d = from.distanceTo(to);
    to.x += (this.rand() - 0.5) * d * 0.01;
    to.z += (this.rand() - 0.5) * d * 0.01;
    if (!this.driven) {
      // Lab only: the game's engine flies its own rounds.
      const shot = this.shots.find((s) => s.t < 0) ?? this.shots[0]!;
      shot.t = 0;
      shot.from.copy(from);
      shot.to.copy(to);
      shot.dur = Math.max(0.08, d / this.spec.shotSpeed);
      shot.arc = this.spec.shotArc * d;
      shot.m.visible = true;
      shot.glow.visible = true;
    }
    this.muzzleFlashT = 0.16;
    // Hull rocks back along the gun line.
    const kick = (this.variant === 'giant' ? 0.09 : 0.12) * (siege ? 1.2 : 1);
    this.pitchV += Math.cos(this.turretYaw) * kick * 3;
    this.rollV += Math.sin(this.turretYaw) * kick * 3;
    // Smoke puffs drifting from the muzzle.
    for (let i = 0; i < 4; i++) {
      const p = this.smoke.find((s) => s.t < 0);
      if (!p) break;
      p.t = 0;
      p.life = 1.6 + this.rand();
      p.size = (0.8 + this.rand() * 0.6) * this.k;
      p.grow = 2.2 * this.k;
      p.s.position.copy(from);
      p.vel.set((this.rand() - 0.5) * 2, 0.8 + this.rand() * 1.2, (this.rand() - 0.5) * 2).multiplyScalar(this.k);
      p.s.visible = true;
    }
    this.opts.onFire?.('cannon', from.clone(), to.clone());
  }

  private fireTracer(): void {
    const target = this.gAim ?? this.aim;
    if (!target) return;
    const from = this.gMuzzle(new THREE.Vector3());
    const tr = this.tracers.find((x) => x.t < 0);
    const d = from.distanceTo(target);
    if (tr) {
      tr.t = 0;
      tr.from.copy(from);
      tr.to.set(target.x + (this.rand() - 0.5) * d * 0.03, target.y + (this.rand() - 0.5) * d * 0.02, target.z + (this.rand() - 0.5) * d * 0.03);
      tr.m.visible = true;
    }
    this.gFlashT = 0.05;
    // Casing ejected to the right of the gatling.
    const c = this.casings.find((x) => x.t < 0);
    if (c && this.gPitch) {
      c.t = 0;
      c.m.position.copy(from).lerp(this.gPitch.getWorldPosition(_v2), 0.7);
      const right = _v1.copy(this.latAxis).transformDirection(this.gPitch.matrixWorld).negate();
      c.vel.copy(right).multiplyScalar(5 + this.rand() * 3).add(_v2.set(0, 3 + this.rand() * 2, 0));
      c.spin.set(this.rand() * 20, this.rand() * 20, this.rand() * 20);
      c.m.scale.setScalar(this.k * 0.5);
      c.m.visible = true;
    }
    if (this.rand() < 0.25) this.opts.onFire?.('gatling', from, tr ? tr.to.clone() : target.clone());
  }

  // ---------------------------------------------------------------- shield

  private breakShield(): void {
    this.shield.setEnabled(false);
    this.shieldDownT = this.params.shieldRecharge;
    this.shieldCount = 0;
    this.opts.onShieldBreak?.();
    const c = this.object.localToWorld(_v0.set(0, this.size.y * 0.5, this.size.z * 0.55));
    this.burst(c, 20, 0xff3050);
  }

  private shieldLogic(dt: number, state: VanguardState): void {
    if (this.shieldDownT > 0) {
      this.shieldDownT -= dt;
      if (this.shieldDownT <= 0) this.shield.setEnabled(true);
    }
    this.shield.update(dt);
    // SHIELD_TEST: cyan rounds from the front (mock AEGIS turrets).
    if (state === 'SHIELD_TEST') {
      this.incomingTimer -= dt;
      if (this.incomingTimer <= 0) {
        this.incomingTimer = 0.22 + this.rand() * 0.35;
        const s = this.incoming.find((x) => x.t < 0);
        if (s) {
          const r = this.shield.object;
          // Point on the shield ellipsoid facing the shooter.
          const phi = (this.rand() - 0.5) * 1.6;
          const th = 0.55 + this.rand() * 0.6;
          const radii = _v2.set(this.size.x * 0.66, this.size.y * 1.05, this.size.z * 0.62);
          const p = new THREE.Vector3(Math.sin(phi) * Math.sin(th) * radii.x, Math.cos(th) * radii.y, Math.cos(phi) * Math.sin(th) * radii.z);
          s.to.copy(r.localToWorld(p));
          s.from.copy(this.object.localToWorld(_v0.set((this.rand() - 0.5) * this.size.x * 3, this.size.y * (0.3 + this.rand()), this.size.z * 6)));
          s.t = 0;
          s.dur = s.from.distanceTo(s.to) / 140;
          s.arc = 0;
          s.m.visible = true;
          s.glow.visible = true;
        }
      }
    }
  }

  // ---------------------------------------------------------------- tracks, lights

  private wheelsAndDust(dt: number): void {
    for (const w of this.wheels) {
      const v = this.speed - this.yawRate * w.x;
      w.g.rotateOnAxis(this.latAxis, (v * dt) / (w.r * 1));
    }
    // Treads: each belt scrolls at its side's ground speed (counter-rotate when pivoting).
    for (const t of this.tracks) t.offset.value += ((this.speed - this.yawRate * t.x) * dt) / this.scale;
    const sp = Math.abs(this.speed) + Math.abs(this.yawRate) * this.size.x * 0.5;
    if (sp > 0.6) {
      this.dustTimer -= dt * sp * (this.variant === 'giant' ? 1.4 : 1);
      while (this.dustTimer <= 0) {
        this.dustTimer += 0.9;
        const d = this.dust.find((x) => x.t < 0);
        if (!d) break;
        const side = this.rand() < 0.5 ? -1 : 1;
        d.t = 0;
        d.life = 1.4 + this.rand() * 0.8;
        d.size = this.size.x * 0.18;
        d.grow = this.size.x * 0.35;
        d.s.position.copy(this.object.localToWorld(_v0.set(side * this.size.x * 0.4, this.size.y * 0.06, -this.size.z * 0.45)));
        d.vel.set((this.rand() - 0.5) * 1.5, 0.6 + this.rand(), (this.rand() - 0.5) * 1.5).multiplyScalar(this.k * 0.6);
        d.s.visible = true;
      }
    }
  }

  private lights(dt: number): void {
    const t = this.time;
    const pulse = 0.85 + 0.15 * Math.sin(t * 2.1) + 0.05 * Math.sin(t * 13.7);
    for (let i = 0; i < this.flares.length; i++) {
      const f = this.flares[i]!;
      this.inner.localToWorld(f.position.copy(this.lightBarsLocal[i]!));
      this.susp.worldToLocal(f.position);
      f.position.z += this.size.z * 0.03;
      const w = Math.max(this.size.x * 0.45, this.asset.lightBarWidth * this.scale * 2.2);
      f.scale.set(w * pulse, w * 0.22 * pulse, 1);
      f.material.opacity = 0.75 * pulse;
    }
    (this.groundGlow.material as THREE.MeshBasicMaterial).opacity = 0.28 * pulse;
    // Charge overcharges the whole emissive skin a little.
    const charge = cannonCurves(this.cannonT).charge;
    const base = this.variant === 'giant' ? 3.8 : 3.5;
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    for (const m of this.materials) m.emissiveIntensity = base * (1 + charge * 0.3) + (this.hitFlash > 0 ? 6 : 0);
  }

  // ---------------------------------------------------------------- fx

  private burst(at: THREE.Vector3, n: number, color: number): void {
    for (let i = 0; i < n; i++) {
      const s = this.sparks.find((x) => x.t < 0);
      if (!s) return;
      s.t = 0;
      s.life = 0.35 + this.rand() * 0.35;
      s.size = (0.25 + this.rand() * 0.3) * this.k;
      s.grow = -s.size;
      s.s.position.copy(at);
      s.vel.set(this.rand() - 0.5, this.rand() * 0.8, this.rand() - 0.5).normalize().multiplyScalar((6 + this.rand() * 10) * Math.sqrt(this.k));
      s.s.material.color.set(color);
      s.s.visible = true;
    }
  }

  private boom(at: THREE.Vector3, big: boolean): void {
    const b = this.booms.find((x) => x.t < 0) ?? this.booms[0]!;
    b.t = 0;
    b.life = big ? 0.6 : 0.35;
    b.size = (big ? 7 : 3.5) * Math.sqrt(this.k);
    b.grow = b.size * 1.4;
    b.s.position.copy(at);
    b.vel.set(0, 2, 0);
    b.s.visible = true;
    this.burst(at, big ? 14 : 8, 0xffa060);
  }

  private updateFx(dt: number): void {
    const k = this.k;
    // Muzzle flash + light.
    this.muzzleFlashT = Math.max(0, this.muzzleFlashT - dt);
    const mf = this.muzzleFlashT / 0.16;
    this.muzzleFlash.visible = mf > 0;
    if (mf > 0) {
      this.getMuzzle(this.muzzleFlash.position);
      const s = (this.variant === 'giant' ? 9 : 4.5) * (0.6 + 0.6 * mf) * Math.sqrt(k);
      this.muzzleFlash.scale.set(s, s, 1);
      this.muzzleFlash.material.opacity = mf;
    }
    if (this.gFlash) {
      this.gFlashT = Math.max(0, this.gFlashT - dt);
      this.gFlash.visible = this.gFlashT > 0;
      if (this.gFlash.visible) {
        this.gMuzzle(this.gFlash.position);
        const s = (1.6 + this.rand() * 1.4) * Math.sqrt(k);
        this.gFlash.scale.set(s, s, 1);
        this.gFlash.material.opacity = 1;
      }
    }
    if (this.muzzleLight) {
      const charge = cannonCurves(this.cannonT).charge;
      this.muzzleLight.intensity = (mf * 900 + (this.gFlash?.visible ? 220 : 0) + charge * 60) * k;
      this.muzzleLight.visible = this.muzzleLight.intensity > 0.5;
      this.getMuzzle(this.muzzleLight.position);
    }
    // Plasma rounds (ours) and cyan rounds (incoming).
    const fly = (s: Shot, ours: boolean) => {
      if (s.t < 0) return;
      s.t += dt;
      const u = s.t / s.dur;
      if (u >= 1) {
        s.t = -1;
        s.m.visible = false;
        s.glow.visible = false;
        if (ours) {
          this.boom(s.to, this.variant === 'giant');
          this.opts.onImpact?.(s.to.clone(), 'cannon');
        } else if (this.shield.isUp) this.hitShield(s.to);
        else this.burst(s.to, 6, 0x9ff4ff);
        return;
      }
      const head = _v0.lerpVectors(s.from, s.to, u);
      head.y += Math.sin(u * Math.PI) * s.arc;
      const prevU = Math.max(0, u - Math.min(0.08, (ours ? 4.5 : 2.5) * Math.sqrt(k) / Math.max(1, s.from.distanceTo(s.to))));
      const tail = _v1.lerpVectors(s.from, s.to, prevU);
      tail.y += Math.sin(prevU * Math.PI) * s.arc;
      s.m.position.copy(head);
      s.m.lookAt(tail);
      const w = (ours ? (this.variant === 'giant' ? 0.55 : 0.32) : 0.22) * Math.sqrt(k);
      s.m.scale.set(w, w, Math.max(0.5, head.distanceTo(tail)));
      s.glow.position.copy(head);
      s.glow.scale.setScalar(w * 7);
      s.glow.material.opacity = 1;
    };
    for (const s of this.shots) fly(s, true);
    for (const s of this.incoming) fly(s, false);
    // Tracers.
    for (const tr of this.tracers) {
      if (tr.t < 0) continue;
      tr.t += dt;
      const u = tr.t / 0.2;
      if (u >= 1) {
        tr.t = -1;
        tr.m.visible = false;
        if (this.rand() < 0.3) this.burst(tr.to, 2, 0xffa060);
        continue;
      }
      // Short bright bolts (≈ 5 m), not continuous beams.
      const len = (5 * Math.sqrt(k)) / Math.max(1, tr.from.distanceTo(tr.to));
      const hu = Math.min(1, u * 1.2);
      const head = _v0.lerpVectors(tr.from, tr.to, hu);
      const tail = _v1.lerpVectors(tr.from, tr.to, Math.max(0, hu - len));
      tr.m.position.copy(tail);
      tr.m.lookAt(head);
      tr.m.scale.set(0.16 * k * 0.5, 0.16 * k * 0.5, Math.max(0.1, tail.distanceTo(head)));
    }
    for (const c of this.casings) {
      if (c.t < 0) continue;
      c.t += dt;
      c.vel.y -= 9.8 * dt;
      c.m.position.addScaledVector(c.vel, dt);
      c.m.rotation.x += c.spin.x * dt;
      c.m.rotation.y += c.spin.y * dt;
      const g = this.ground(c.m.position.x, c.m.position.z);
      if (c.m.position.y < g) {
        c.m.position.y = g;
        c.vel.multiplyScalar(0.3);
        c.vel.y = Math.abs(c.vel.y) * 0.4;
      }
      if (c.t > 1.4) {
        c.t = -1;
        c.m.visible = false;
      }
    }
    const age = (pool: Fx[], gravity: number, fade: (u: number) => number) => {
      for (const p of pool) {
        if (p.t < 0) continue;
        p.t += dt;
        const u = p.t / p.life;
        if (u >= 1) {
          p.t = -1;
          p.s.visible = false;
          continue;
        }
        p.vel.y -= gravity * dt;
        p.s.position.addScaledVector(p.vel, dt);
        const sz = Math.max(0.01, p.size + p.grow * u);
        p.s.scale.set(sz, sz, 1);
        p.s.material.opacity = fade(u);
      }
    };
    age(this.smoke, -0.3, (u) => 0.5 * (1 - u) * Math.min(1, u * 8));
    age(this.dust, -0.1, (u) => 0.32 * (1 - u) * Math.min(1, u * 6));
    age(this.sparks, 14, (u) => 1 - u);
    age(this.booms, 0, (u) => (1 - u) * (1 - u));
  }
}
