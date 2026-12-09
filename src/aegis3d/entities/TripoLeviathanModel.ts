import * as THREE from 'three';
import { loadGltfFile } from './enemyAssets';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { HexShield } from './hexShield';
import { type Axis, addTreads, bakeTrackLoop, eachVertex, fwdOf, latOf, meshBox, pivotGroup, radialTexture, redVertices, splitPart } from './tripoParts';
import { BAY_DEPLOY_T, BAY_PERIOD, bayOpening, landFactor, salvoGlow, salvoPeriod, shellArc, shellFlight, shotTime } from './leviathanLogic';

/**
 * LEVIATHAN family (bible #07 Leviathan — amphibious siege cruiser, #11 Giant Leviathan —
 * boss N3.1), built from Tripo segmented meshes (rigid parts, no rig).
 *
 *  - Floats on the waves (`getWaveHeight`), pitch / roll on the swell; at the shore the 4
 *    crawler tread pods lower and it climbs onto the quay (`getGroundHeight`), automatically,
 *    both ways. Each corner is carried by whichever is higher: water or extended treads.
 *  - Artillery turrets (twin barrels, cut out of their parts): servo yaw + high elevation,
 *    0.8 s overcharge (1.0 s in 2× double power), staggered double barrage of parabolic
 *    plasma shells, individual barrel recoil, hull rock-back.
 *  - Weak point: the crimson reactor core on the front of the superstructure (existing
 *    glowing feature) — it pulses, and flares when the guns overcharge.
 *  - Hexagonal shield (Leviathan: dome around the superstructure on demand; Giant: front
 *    shield), radar mast spinning, bow foam, wake, vent steam, water pouring off on landing.
 *  - Giant: bow bay door lowers like a drawbridge (crimson-lit mouth, steam) and releases a
 *    horde of Leviathans (`onDeploy`).
 *
 * Object frame: forward +Z, up +Y, pivot on the waterline / tread contact plane.
 *
 * Ported from `protocole-aegis/src/entities/LeviathanModel.ts` (asset lab), unchanged except:
 *  - GLBs come from the shared cache (`enemyAssets.ts`), one restructured asset per variant;
 *  - `length` option (readability scale, decision 15);
 *  - an ENGINE-DRIVEN mode (`syncExternalPose` / `fireSiegeSalvo` / `setShieldEnabled`,
 *    same signatures as the procedural `LeviathanModel`): the game sails / lands it, owns
 *    the shell damage and the shield; the model floats on the engine's swell and terrain
 *    (treads on the quays), aims and plays the double salvo visuals.
 * Never targets the player drone (Season 1 rules).
 */

export type LeviathanVariant = 'leviathan' | 'giant';
export type LeviathanState = 'IDLE' | 'CRUISE' | 'SIEGE' | 'LANDING' | 'SHIELD' | 'DEPLOY' | 'ASSAULT' | 'FOLLOW_CURSOR';
export type HeightFn = (x: number, z: number) => number;

interface TurretSpec {
  part: number;
  /** Barrel already a separate part (else cut out of `part`). */
  barrelPart?: number;
  /** +1 = barrels towards the bow, -1 = towards the stern. */
  dir: 1 | -1;
}

interface VariantSpec extends Axis {
  url: string;
  /** Bible length, metres (uniform scale on the long axis). */
  length: number;
  turrets: TurretSpec[];
  pods: number[];
  superstructure: number;
  /** Giant: bow bay door part (lowers as a ramp). */
  door?: number;
  cruise: number;
  crawl: number;
  turn: number;
  /** Waterline height above the keel, fraction of the height. */
  draft: number;
  linkPitch: number;
  /** Front shield always up (Giant) vs dome on demand (Leviathan). */
  frontShield: boolean;
  /** Height band (fraction of the superstructure part) where the reactor core sits. */
  reactorBand: [number, number];
  /** Hull turn rate on treads (rad/s). */
  landTurn: number;
}

const VARIANTS: Record<LeviathanVariant, VariantSpec> = {
  leviathan: {
    url: 'leviathan_seg.glb',
    length: 28,
    forward: 'z',
    turrets: [
      { part: 12, dir: 1 },
      { part: 13, dir: 1 },
      { part: 2, dir: -1 },
    ],
    pods: [3, 5, 6, 7],
    superstructure: 1,
    cruise: 4.5,
    crawl: 2.6,
    turn: 0.2,
    draft: 0.3,
    linkPitch: 0.9,
    frontShield: false,
    reactorBand: [0.2, 0.8],
    landTurn: 0.3,
  },
  giant: {
    url: 'giant_leviathan.glb',
    length: 36,
    forward: 'x',
    turrets: [
      { part: 5, dir: 1 },
      { part: 10, dir: 1 },
      { part: 6, dir: -1 },
      { part: 13, barrelPart: 15, dir: -1 },
    ],
    pods: [7, 8, 9, 11],
    superstructure: 0,
    door: 20,
    cruise: 3.2,
    crawl: 2.0,
    turn: 0.14,
    draft: 0.3,
    linkPitch: 1.1,
    frontShield: true,
    // Part 0 is the whole hull: the core is high on the superstructure (deck lights are lower).
    reactorBand: [0.55, 0.9],
    landTurn: 0.24,
  },
};

const partName = (i: number) => `tripo_part_${i}`;
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const clamp = THREE.MathUtils.clamp;
const damp = (c: number, t: number, l: number, dt: number) => THREE.MathUtils.damp(c, t, l, dt);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------------------
// Asset
// ---------------------------------------------------------------------------

interface TurretAsset {
  dir: 1 | -1;
  /** Muzzles in the recoil group's local frame (1 or 2 barrels). */
  muzzles: THREE.Vector3[];
  /** Barrel axis (raw, unit) and rest elevation (rad). */
  axis: THREE.Vector3;
  restElev: number;
}

export interface LeviathanAsset {
  readonly variant: LeviathanVariant;
  readonly template: THREE.Object3D;
  readonly turrets: TurretAsset[];
  /** Reactor core centre (raw) and radius (raw units). */
  readonly reactor: THREE.Vector3;
  readonly reactorRadius: number;
  /** Superstructure box (raw) for the shield dome / steam. */
  readonly superBox: THREE.Box3;
  /** Pod retraction (raw units). */
  readonly podRetract: number;
  /** Bay door: centre (raw) and height (raw units). */
  readonly door: { center: THREE.Vector3; height: number; width: number } | null;
  readonly textures: { soft: THREE.Texture; flame: THREE.Texture; core: THREE.Texture };
}

/** Reactor core: red texels on the bow-facing half of the superstructure, near the midline. */
function findReactor(spec: VariantSpec, sup: THREE.Mesh): { c: THREE.Vector3; r: number } {
  const b = meshBox(sup);
  const c = b.getCenter(new THREE.Vector3());
  const size = b.getSize(new THREE.Vector3());
  const width = spec.forward === 'x' ? size.z : size.x;
  const len = spec.forward === 'x' ? size.x : size.z;
  const [y0, y1] = spec.reactorBand;
  const pts = redVertices(
    sup,
    (v) => fwdOf(spec, v) > fwdOf(spec, c) - len * 0.05 && Math.abs(latOf(spec, v) - latOf(spec, c)) < width * 0.22 && v.y > b.min.y + size.y * y0 && v.y < b.min.y + size.y * y1,
  );
  if (pts.length >= 6) {
    // Densest cluster: keep the points near the median, then centroid + spread.
    const med = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
    const my = med(pts.map((p) => p.y));
    const ml = med(pts.map((p) => latOf(spec, p)));
    const near = pts.filter((p) => Math.hypot(p.y - my, latOf(spec, p) - ml) < size.y * 0.18);
    const cc = new THREE.Vector3();
    for (const p of near) cc.add(p);
    cc.divideScalar(Math.max(1, near.length));
    let r = 0;
    for (const p of near) r = Math.max(r, Math.hypot(p.y - cc.y, latOf(spec, p) - latOf(spec, cc)));
    return { c: cc, r: clamp(r, size.y * 0.05, size.y * 0.2) };
  }
  const f = c.clone();
  f.y = b.min.y + size.y * 0.55;
  if (spec.forward === 'x') f.x = b.max.x;
  else f.z = b.max.z;
  return { c: f, r: size.y * 0.1 };
}

/**
 * Cuts the barrels out of a turret part: slices along the firing direction, the barrels are
 * the thin slices at the far end (cross-section area < 35 % of the turret body).
 */
function cutBarrels(spec: VariantSpec, mesh: THREE.Mesh, dir: number, name: string): THREE.Mesh | null {
  const f: number[] = [];
  const ys: number[] = [];
  const ls: number[] = [];
  eachVertex(mesh, (v) => {
    f.push(fwdOf(spec, v) * dir);
    ys.push(v.y);
    ls.push(latOf(spec, v));
  });
  const fMin = Math.min(...f);
  const fMax = Math.max(...f);
  const N = 24;
  const d = (fMax - fMin) / N;
  const area: number[] = [];
  for (let k = 0; k < N; k++) {
    const hi = fMax - k * d;
    const lo = hi - d;
    let y0 = Infinity;
    let y1 = -Infinity;
    let l0 = Infinity;
    let l1 = -Infinity;
    for (let i = 0; i < f.length; i++) {
      const fi = f[i]!;
      if (fi < lo || fi > hi) continue;
      y0 = Math.min(y0, ys[i]!);
      y1 = Math.max(y1, ys[i]!);
      l0 = Math.min(l0, ls[i]!);
      l1 = Math.max(l1, ls[i]!);
    }
    area.push(Number.isFinite(y0) ? (y1 - y0) * (l1 - l0) : 0);
  }
  const maxA = Math.max(...area);
  let k = 0;
  while (k < N && area[k]! < maxA * 0.35) k++;
  let cut = fMax - k * d;
  if (cut < fMin + (fMax - fMin) * 0.3) cut = fMin + (fMax - fMin) * 0.55;
  return splitPart(mesh, (v) => fwdOf(spec, v) * dir > cut, name);
}

async function loadAsset(variant: LeviathanVariant): Promise<LeviathanAsset> {
  const spec = VARIANTS[variant];
  // The restructuring mutates the cached scene: it runs once per variant (memoised).
  const gltf = await loadGltfFile(spec.url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const rawH = box.max.y - box.min.y;
  const part = (i: number) => {
    const m = root.getObjectByName(partName(i)) as THREE.Mesh | undefined;
    if (!m) throw new Error(`Leviathan: missing ${partName(i)}`);
    return m;
  };
  const sup = part(spec.superstructure);
  const superBox = meshBox(sup);
  const reactor = findReactor(spec, sup);

  // Radar mast: the thin top of the superstructure spins.
  {
    const top = superBox.max.y - rawH * 0.1;
    const sel = new THREE.Box3();
    eachVertex(sup, (v) => {
      if (v.y > top) sel.expandByPoint(v);
    });
    const s = sel.getSize(new THREE.Vector3());
    if (!sel.isEmpty() && Math.max(s.x, s.z) < (spec.forward === 'x' ? box.max.x - box.min.x : box.max.z - box.min.z) * 0.14) {
      const c = sel.getCenter(new THREE.Vector3());
      const mast = splitPart(sup, (v) => v.y > top, 'lv_mast');
      if (mast) pivotGroup('lv_radar', root, new THREE.Vector3(c.x, sel.min.y, c.z), [mast]);
    }
  }

  // Turrets: yaw group → pitch group → recoil group → barrels.
  const turrets: TurretAsset[] = [];
  spec.turrets.forEach((ts, k) => {
    const body = part(ts.part);
    const barrel = ts.barrelPart !== undefined ? part(ts.barrelPart) : cutBarrels(spec, body, ts.dir, `lv_barrels_${k}`);
    const bb = meshBox(body);
    const pivot = bb.getCenter(new THREE.Vector3());
    pivot.y = bb.min.y;
    const yaw = pivotGroup(`lv_turret_${k}`, root, pivot, ts.barrelPart !== undefined ? [body, barrel!] : [body]);
    if (!barrel) {
      turrets.push({ dir: ts.dir, muzzles: [], axis: new THREE.Vector3(), restElev: 0 });
      return;
    }
    // Barrel root / tip centroids → axis; muzzles = tip clusters (twin barrels).
    let fMin = Infinity;
    let fMax = -Infinity;
    eachVertex(barrel, (v) => {
      const f = fwdOf(spec, v) * ts.dir;
      fMin = Math.min(fMin, f);
      fMax = Math.max(fMax, f);
    });
    const len = fMax - fMin;
    const rootC = new THREE.Vector3();
    const tipC = new THREE.Vector3();
    let nr = 0;
    let nt = 0;
    const tips: THREE.Vector3[] = [];
    eachVertex(barrel, (v) => {
      const f = fwdOf(spec, v) * ts.dir;
      if (f < fMin + len * 0.15) {
        rootC.add(v);
        nr++;
      }
      if (f > fMax - len * 0.06) {
        tipC.add(v);
        nt++;
        tips.push(v.clone());
      }
    });
    rootC.divideScalar(Math.max(1, nr));
    tipC.divideScalar(Math.max(1, nt));
    const axis = tipC.clone().sub(rootC).normalize();
    const horiz = Math.hypot(axis.x, axis.z);
    const restElev = Math.atan2(axis.y, horiz);
    const lats = tips.map((p) => latOf(spec, p)).sort((a, b) => a - b);
    const ml = lats[Math.floor(lats.length / 2)] ?? 0;
    const left = tips.filter((p) => latOf(spec, p) < ml);
    const right = tips.filter((p) => latOf(spec, p) >= ml);
    const mean = (a: THREE.Vector3[]) => a.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(Math.max(1, a.length));
    const ma = mean(left);
    const mb = mean(right);
    const muzzlesRaw = left.length > 3 && right.length > 3 && Math.abs(latOf(spec, mb) - latOf(spec, ma)) > len * 0.08 ? [ma, mb] : [tipC];
    const pitch = pivotGroup(`lv_pitch_${k}`, yaw, rootC, []);
    const recoil = pivotGroup(`lv_recoil_${k}`, pitch, rootC, [barrel]);
    root.updateMatrixWorld(true);
    turrets.push({ dir: ts.dir, muzzles: muzzlesRaw.map((m) => recoil.worldToLocal(m.clone())), axis, restElev });
  });

  // Tread pods: own belt loop each, own group (lowered / raised).
  let podRetract = 0;
  spec.pods.forEach((i, k) => {
    const pod = part(i);
    bakeTrackLoop(spec, [pod]);
    const b = meshBox(pod);
    podRetract = Math.max(podRetract, (b.max.y - b.min.y) * 0.55);
    pivotGroup(`lv_pod_${k}`, root, b.getCenter(new THREE.Vector3()), [pod]);
  });

  // Giant: bow bay door hinged on its bottom edge.
  let door: LeviathanAsset['door'] = null;
  if (spec.door !== undefined) {
    const d = part(spec.door);
    const b = meshBox(d);
    const hinge = b.getCenter(new THREE.Vector3());
    hinge.y = b.min.y;
    if (spec.forward === 'x') hinge.x = b.max.x;
    else hinge.z = b.max.z;
    pivotGroup('lv_door', root, hinge, [d]);
    const s = b.getSize(new THREE.Vector3());
    door = { center: b.getCenter(new THREE.Vector3()), height: s.y, width: spec.forward === 'x' ? s.z : s.x };
  }

  return {
    variant,
    template: root,
    turrets,
    reactor: reactor.c,
    reactorRadius: reactor.r,
    superBox,
    podRetract,
    door,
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
      core: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.18, 'rgba(255,120,140,0.95)'],
        [0.45, 'rgba(255,30,66,0.45)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
    },
  };
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

const assets = new Map<LeviathanVariant, Promise<LeviathanAsset>>();

/** Loads and restructures a Leviathan variant once per session (shared by the pool). */
export function loadTripoLeviathanAsset(variant: LeviathanVariant): Promise<LeviathanAsset> {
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
export function leviathanBibleLength(variant: LeviathanVariant): number {
  return VARIANTS[variant].length;
}

export interface LeviathanOptions {
  /** Hull length in metres (default: the bible's; readability scale, decision 15). */
  length?: number;
  /** Terrain / seabed height. */
  getGroundHeight?: HeightFn;
  /** Water surface height (waves included). Omit on dry land. */
  getWaveHeight?: HeightFn;
  castShadow?: boolean;
  /** Dynamic reactor / muzzle lights (default: giant only). */
  castLight?: boolean;
  seed?: number;
  onFire?: (from: THREE.Vector3, to: THREE.Vector3, power: boolean) => void;
  onImpact?: (position: THREE.Vector3, power: boolean) => void;
  /** Giant: bay ramp is down — release `count` units at `position`, heading `heading`. */
  onDeploy?: (count: number, position: THREE.Vector3, heading: number) => void;
}

export interface LeviathanParams {
  speedMultiplier: number;
  deployCount: number;
  shieldHits: number;
  shieldRecharge: number;
}

interface TurretRt {
  yaw: THREE.Object3D;
  pitch: THREE.Object3D;
  recoil: THREE.Object3D;
  recoilRest: THREE.Vector3;
  asset: TurretAsset;
  restYaw: number;
  pitchAxis: THREE.Vector3;
  angle: number;
  elev: number;
  kick: number;
}
interface Fx {
  s: THREE.Sprite;
  t: number;
  life: number;
  vel: THREE.Vector3;
  size: number;
  grow: number;
  alpha: number;
}
interface Shell {
  m: THREE.Mesh;
  glow: THREE.Sprite;
  t: number;
  dur: number;
  apex: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  power: boolean;
}
interface Pod {
  g: THREE.Object3D;
  rest: THREE.Vector3;
  x: number;
  offset: { value: number };
}

export class TripoLeviathanModel {
  readonly object = new THREE.Group();
  readonly variant: LeviathanVariant;
  readonly params: LeviathanParams = { speedMultiplier: 1, deployCount: 6, shieldHits: 14, shieldRecharge: 5 };
  /** Bounding size in metres (x = width, y = height, z = length). */
  readonly size = new THREE.Vector3();
  readonly shield: HexShield;

  private readonly spec: VariantSpec;
  private readonly asset: LeviathanAsset;
  private readonly opts: LeviathanOptions;
  private ground: HeightFn;
  private wave: HeightFn;
  private readonly susp = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly turrets: TurretRt[] = [];
  private readonly pods: Pod[] = [];
  private readonly radar: THREE.Object3D | null;
  private readonly door: THREE.Object3D | null;
  private readonly scale: number;
  private readonly k: number;
  private readonly draftH: number;
  private readonly rand: () => number;
  private readonly disposables: { dispose(): void }[] = [];
  private readonly fxRoot = new THREE.Group();
  private readonly fwdAxis: THREE.Vector3;

  private target: THREE.Vector3 | null = null;
  private aim: THREE.Vector3 | null = null;
  private heading = 0;
  private speed = 0;
  private accel = 0;
  private yawRate = 0;
  private time = 0;
  private pitch = 0;
  private pitchV = 0;
  private roll = 0;
  private rollV = 0;
  private land = 0;
  private podExt = 0;
  private salvoT = -1;
  private salvoPower = false;
  private aimWait = 0;
  private bayT = -1;
  private arrived = false;
  private surfacing = 0;
  /** Engine: keep the drawbridge down (the cycle waits at the start of its hold). */
  private bayHold = false;
  private shieldCount = 0;
  private shieldDownT = 0;
  private incomingTimer = 0;
  /** Engine-driven: the game owns movement, salvo timing and the shield. */
  private driven = false;
  private hitFlash = 0;
  private readonly reactorFlare: THREE.Sprite;
  private readonly reactorLight: THREE.PointLight | null;
  private readonly bayGlow: THREE.Mesh | null;
  private readonly bayLight: THREE.PointLight | null;
  private readonly shells: Shell[] = [];
  private readonly incoming: Shell[] = [];
  private readonly flashes: Fx[] = [];
  private readonly smoke: Fx[] = [];
  private readonly foam: Fx[] = [];
  private readonly steam: Fx[] = [];
  private readonly spray: Fx[] = [];
  private readonly sparks: Fx[] = [];
  private readonly booms: Fx[] = [];
  private foamTimer = 0;
  private steamTimer = 0;
  private sprayTimer = 0;

  static load(variant: LeviathanVariant): Promise<LeviathanAsset> {
    return loadTripoLeviathanAsset(variant);
  }

  constructor(asset: LeviathanAsset, options: LeviathanOptions = {}) {
    this.asset = asset;
    this.variant = asset.variant;
    this.spec = VARIANTS[asset.variant];
    this.opts = options;
    this.ground = options.getGroundHeight ?? (() => 0);
    this.wave = options.getWaveHeight ?? (() => -Infinity);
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

    const model = asset.template.clone(true);
    const rawBox = new THREE.Box3().setFromObject(asset.template);
    const rawLen = spec.forward === 'x' ? rawBox.max.x - rawBox.min.x : rawBox.max.z - rawBox.min.z;
    const length = options.length ?? spec.length;
    this.scale = length / rawLen;
    this.k = length / 28;
    const castShadow = options.castShadow ?? true;
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.castShadow = castShadow;
    });
    this.materials = applyObsidianFinish(model, { accent: 'crimson', worldScale: this.scale, heightMeters: length * 0.42, emissiveIntensity: giant ? 4.5 : 4.2 });

    this.inner.add(model);
    this.inner.rotation.y = spec.forward === 'x' ? -Math.PI / 2 : 0;
    this.inner.scale.setScalar(this.scale);
    this.inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.inner);
    box.getSize(this.size);
    this.draftH = this.size.y * spec.draft;
    this.inner.position.set(-(box.min.x + box.max.x) / 2, -box.min.y - this.draftH, -(box.min.z + box.max.z) / 2);
    this.susp.add(this.inner);
    this.object.add(this.susp);
    this.object.name = giant ? 'GiantLeviathan' : 'Leviathan';
    this.object.updateMatrixWorld(true);

    // Turrets.
    asset.turrets.forEach((ta, k) => {
      const yaw = model.getObjectByName(`lv_turret_${k}`);
      const pitch = model.getObjectByName(`lv_pitch_${k}`);
      const recoil = model.getObjectByName(`lv_recoil_${k}`);
      if (!yaw || !pitch || !recoil || ta.muzzles.length === 0) return;
      const dirVec = this.fwdAxis.clone().multiplyScalar(ta.dir);
      this.turrets.push({
        yaw,
        pitch,
        recoil,
        recoilRest: recoil.position.clone(),
        asset: ta,
        restYaw: ta.dir > 0 ? 0 : Math.PI,
        // Barrel elevation-up axis (raw) = firing direction × up.
        pitchAxis: new THREE.Vector3().crossVectors(dirVec, _up).normalize(),
        angle: 0,
        elev: ta.restElev,
        kick: 0,
      });
    });
    // Pods.
    for (let k = 0; k < spec.pods.length; k++) {
      const g = model.getObjectByName(`lv_pod_${k}`);
      if (!g) continue;
      const mesh = g.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
      const offset = { value: 0 };
      if (mesh) addTreads(mesh.material as THREE.MeshPhysicalMaterial, offset, spec.linkPitch / this.scale);
      const p = g.getWorldPosition(new THREE.Vector3());
      this.pods.push({ g, rest: g.position.clone(), x: p.x, offset });
    }
    this.radar = model.getObjectByName('lv_radar') ?? null;
    this.door = model.getObjectByName('lv_door') ?? null;

    // Reactor core flare (weak point) + light.
    const tx = asset.textures;
    this.reactorFlare = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tx.core, color: 0xff3050, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }),
    );
    this.reactorFlare.renderOrder = 3;
    this.susp.add(this.reactorFlare);
    this.disposables.push(this.reactorFlare.material);
    const lights = options.castLight ?? giant;
    this.reactorLight = lights ? new THREE.PointLight(0xff1e42, 0, 40 * this.k, 2) : null;
    if (this.reactorLight) this.susp.add(this.reactorLight);

    // Shield: front dome (Giant) or dome around the superstructure (Leviathan, on demand).
    if (spec.frontShield) {
      this.shield = new HexShield({ radii: new THREE.Vector3(this.size.x * 0.62, this.size.y * 0.95, this.size.z * 0.6), thetaMax: Math.PI * 0.5, phiLength: Math.PI * 0.95, cells: 13 });
      this.shield.object.position.set(0, -this.draftH, this.size.z * 0.02);
    } else {
      const sb = asset.superBox.clone();
      const s = sb.getSize(new THREE.Vector3()).multiplyScalar(this.scale);
      const r = Math.max(spec.forward === 'x' ? s.z : s.x, spec.forward === 'x' ? s.x : s.z) * 0.72;
      this.shield = new HexShield({ radii: new THREE.Vector3(r, s.y * 1.25, r), thetaMax: Math.PI * 0.55, phiLength: Math.PI * 2, cells: 12 });
      const c = this.inner.localToWorld(sb.getCenter(new THREE.Vector3()));
      this.shield.object.position.set(c.x, -this.draftH + this.size.y * 0.15, c.z);
      this.shield.setEnabled(false);
    }
    this.susp.add(this.shield.object);

    // Giant: crimson-lit bay mouth behind the door.
    if (asset.door) {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ map: tx.core, color: 0xff2a40, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      );
      const c = this.inner.localToWorld(asset.door.center.clone());
      m.position.copy(this.susp.worldToLocal(c)).add(_v0.set(0, 0, -0.2));
      m.scale.set(asset.door.width * this.scale * 1.6, asset.door.height * this.scale * 1.8, 1);
      this.susp.add(m);
      this.bayGlow = m;
      this.disposables.push(m.geometry, m.material as THREE.Material);
      this.bayLight = lights ? new THREE.PointLight(0xff2040, 0, 30 * this.k, 2) : null;
      if (this.bayLight) {
        this.bayLight.position.copy(m.position).add(_v0.set(0, 0, 3));
        this.susp.add(this.bayLight);
      }
    } else {
      this.bayGlow = null;
      this.bayLight = null;
    }

    // Pools.
    const sprite = (map: THREE.Texture, color: number, additive: boolean) => {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map, color, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false, transparent: true, toneMapped: !additive, opacity: 0 }),
      );
      s.visible = false;
      this.fxRoot.add(s);
      this.disposables.push(s.material);
      return s;
    };
    const fx = (pool: Fx[], n: number, map: THREE.Texture, color: number, additive: boolean) => {
      for (let i = 0; i < n; i++) pool.push({ s: sprite(map, color, additive), t: -1, life: 1, vel: new THREE.Vector3(), size: 1, grow: 0, alpha: 1 });
    };
    fx(this.flashes, 6, tx.flame, 0xffc0a0, true);
    fx(this.smoke, 14, tx.soft, 0x3a3e46, false);
    fx(this.foam, giant ? 46 : 36, tx.soft, 0xdfe8ee, false);
    fx(this.steam, 14, tx.soft, 0x8a9098, false);
    fx(this.spray, 36, tx.soft, 0xcfe6ff, false);
    fx(this.sparks, 40, tx.soft, 0xffb070, true);
    fx(this.booms, 8, tx.flame, 0xffc090, true);
    const shellGeo = new THREE.SphereGeometry(0.5, 12, 8);
    shellGeo.translate(0, 0, 0.5);
    const shellMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3a3a).multiplyScalar(5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const cyanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x40e8ff).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.disposables.push(shellGeo, shellMat, cyanMat);
    const mkShell = (mat: THREE.Material, color: number): Shell => {
      const m = new THREE.Mesh(shellGeo, mat);
      m.visible = false;
      m.frustumCulled = false;
      this.fxRoot.add(m);
      return { m, glow: sprite(tx.soft, color, true), t: -1, dur: 1, apex: 0, from: new THREE.Vector3(), to: new THREE.Vector3(), power: false };
    };
    for (let i = 0; i < 10; i++) this.shells.push(mkShell(shellMat, 0xff3a3a));
    for (let i = 0; i < 6; i++) this.incoming.push(mkShell(cyanMat, 0x40e8ff));
    this.fxRoot.name = `${this.object.name}_fx`;
  }

  // ---------------------------------------------------------------- API

  get position(): THREE.Vector3 {
    return this.object.position;
  }
  get currentHeading(): number {
    return this.heading;
  }
  /** 0 = floating, 1 = crawling on land. */
  get landAmount(): number {
    return this.land;
  }
  setTarget(p: THREE.Vector3 | null): void {
    if (p) (this.target ??= new THREE.Vector3()).copy(p);
    else this.target = null;
  }
  /** Artillery target (SIEGE / ASSAULT / FOLLOW_CURSOR). */
  setAimTarget(p: THREE.Vector3 | null): void {
    if (p) (this.aim ??= new THREE.Vector3()).copy(p);
    else this.aim = null;
  }
  /** World position of the weak point: the crimson reactor core. */
  getWeakPoint(out = new THREE.Vector3()): THREE.Vector3 {
    return this.inner.localToWorld(out.copy(this.asset.reactor));
  }
  get weakPointRadius(): number {
    return this.asset.reactorRadius * this.scale * 1.2;
  }
  hitShield(world: THREE.Vector3): boolean {
    if (!this.shield.isUp) return false;
    this.shield.hit(world);
    this.burst(world, 6, 0xff6080);
    this.shieldCount++;
    if (this.shieldCount >= this.params.shieldHits) {
      this.shield.setEnabled(false);
      this.shieldDownT = this.params.shieldRecharge;
      this.shieldCount = 0;
    }
    return true;
  }
  setVisible(on: boolean): void {
    this.object.visible = on;
    this.fxRoot.visible = on;
  }
  /** Starts below the surface and rises (units released by the Giant's submerged bay). */
  surface(depth: number): void {
    this.surfacing = depth;
  }

  placeAt(x: number, z: number, heading = this.heading): void {
    this.heading = heading;
    this.speed = 0;
    const y = Math.max(this.wave(x, z), this.ground(x, z) + this.draftH);
    this.object.position.set(x, y, z);
    this.object.rotation.set(0, heading, 0);
    this.object.updateMatrixWorld(true);
  }

  update(dt: number, state: LeviathanState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    const parent = this.object.parent;
    if (parent && this.fxRoot.parent !== parent) parent.add(this.fxRoot);
    this.drive(dt, state);
    this.float(dt);
    this.object.updateMatrixWorld(true);
    this.aimTurrets(dt, state);
    this.weapons(dt, state);
    this.bay(dt, state);
    this.shieldLogic(dt, state);
    this.parts(dt);
    this.water(dt);
    this.updateFx(dt);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    this.shield.dispose();
    this.reactorLight?.dispose();
    this.bayLight?.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  // ---------------------------------------------------------------- engine interface
  // (same members the engine uses on the procedural LeviathanModel)

  get group(): THREE.Group {
    return this.object;
  }
  /** World-space effects (shells, wake, spray, steam): added to the scene next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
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
  setShieldEnabled(on: boolean): void {
    this.shield.setEnabled(on);
  }
  /**
   * The engine fired a siege salvo at `target`: turrets overcharge and fire (visual only).
   * `power`: the Giant's 2× double-power assault barrage (synchronised, longer charge).
   */
  fireSiegeSalvo(target: THREE.Vector3, power = false): void {
    this.setAimTarget(target);
    if (this.salvoT < 0) {
      this.salvoT = 0;
      this.salvoPower = power;
    }
  }
  /** Giant boss: the engine opens the bow drawbridge now (doors, ramp, hold, close). */
  startBayDeploy(): void {
    if (this.door && this.bayT < 0) this.bayT = 0;
  }
  /** Giant boss: keeps the drawbridge down while the hold empties (engine-timed). */
  setBayHold(on: boolean): void {
    this.bayHold = on;
  }
  /** Giant boss: world point just ahead of the lowered drawbridge (units come out here). */
  getBayDeployPoint(out: THREE.Vector3): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    return this.object.localToWorld(out.set(0, 0, this.size.z * 0.5 + this.size.x * 0.6));
  }
  /** Clears every transient effect (respawn from the pool). */
  resetFx(): void {
    this.salvoT = -1;
    this.bayT = -1;
    for (const s of [...this.shells, ...this.incoming]) {
      s.t = -1;
      s.m.visible = false;
      s.glow.visible = false;
    }
    for (const pool of [this.flashes, this.smoke, this.foam, this.steam, this.spray, this.sparks, this.booms])
      for (const p of pool) {
        p.t = -1;
        p.s.visible = false;
      }
  }

  /**
   * Engine-driven update: position and velocity from the simulation; `wave(x, z, t)` is the
   * water surface, `terrain(x, z)` the ground (quays) or seabed under the hull.
   */
  syncExternalPose(
    dt: number,
    x: number,
    z: number,
    vx: number,
    vz: number,
    time: number,
    wave: (x: number, z: number, t: number) => number,
    terrain?: HeightFn,
  ): void {
    this.driven = true;
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.wave = (wx, wz) => wave(wx, wz, time);
    if (terrain) this.ground = terrain;
    const pos = this.object.position;
    pos.x = x;
    pos.z = z;
    const sp = Math.hypot(vx, vz);
    const head = sp > 0.3 ? Math.atan2(vx, vz) : this.heading;
    const turn = wrap(head - this.heading);
    this.heading = head;
    this.object.rotation.y = head;
    this.yawRate = damp(this.yawRate, turn / safeDt, 3, safeDt);
    const prev = this.speed;
    this.speed = sp;
    this.accel = damp(this.accel, (sp - prev) / safeDt, 4, safeDt);
    this.time += safeDt;
    tickObsidianFinish(performance.now() / 1000);
    const state: LeviathanState = this.salvoT >= 0 ? 'SIEGE' : 'CRUISE';
    this.float(safeDt);
    this.object.updateMatrixWorld(true);
    this.aimTurrets(safeDt, state);
    this.weapons(safeDt, state);
    // Drawbridge cycle started by the engine (Giant boss); no-op without a bow door
    this.bay(safeDt, state);
    this.shieldLogic(safeDt, state);
    this.parts(safeDt);
    this.water(safeDt);
    this.updateFx(safeDt);
  }

  // ---------------------------------------------------------------- movement

  private drive(dt: number, state: LeviathanState): void {
    const pos = this.object.position;
    const L = this.size.z;
    let desired = 0;
    let head = this.heading;
    const moving = state === 'CRUISE' || state === 'LANDING' || state === 'FOLLOW_CURSOR' || state === 'DEPLOY' || state === 'ASSAULT';
    this.arrived = false;
    if (this.target && moving) {
      const dx = this.target.x - pos.x;
      const dz = this.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const stop = state === 'ASSAULT' ? L * 2.2 : state === 'DEPLOY' ? L * 0.62 : L * 0.5;
      if (dist > stop * 0.4) head = Math.atan2(dx, dz);
      desired = clamp((dist - stop) / (L * 0.7), 0, 1);
      this.arrived = dist < stop * 1.15;
    }
    if (this.bayT >= 0) desired = 0;
    const vmax = THREE.MathUtils.lerp(this.spec.cruise, this.spec.crawl, this.land) * this.params.speedMultiplier;
    desired *= vmax * (state === 'FOLLOW_CURSOR' ? 1.2 : 1);
    const err = wrap(head - this.heading);
    const tr = THREE.MathUtils.lerp(this.spec.turn, this.spec.landTurn, this.land);
    const turn = clamp(err * 1.5, -tr, tr) * dt;
    this.heading = wrap(this.heading + turn);
    this.yawRate = damp(this.yawRate, turn / Math.max(dt, 1e-4), 3, dt);
    // Ships turn while moving; on treads it can pivot.
    desired *= clamp(Math.cos(err) * 1.4 - 0.4 * (1 - this.land), 0.15 * (1 - this.land), 1);
    const acc = THREE.MathUtils.lerp(0.5, 0.8, this.land) * (desired > this.speed ? 1 : 1.5);
    const prev = this.speed;
    this.speed += clamp(desired - this.speed, -acc * dt, acc * dt);
    this.accel = damp(this.accel, (this.speed - prev) / Math.max(dt, 1e-4), 4, dt);
    pos.x += Math.sin(this.heading) * this.speed * dt;
    pos.z += Math.cos(this.heading) * this.speed * dt;
    this.object.rotation.y = this.heading;
  }

  /** Each corner is carried by the water or by the extended treads, whichever is higher. */
  private float(dt: number): void {
    const pos = this.object.position;
    const hx = this.size.x * 0.4;
    const hz = this.size.z * 0.42;
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    let landSum = 0;
    const corner = (lx: number, lz: number) => {
      const x = pos.x + lx * c + lz * s;
      const z = pos.z - lx * s + lz * c;
      const w = this.wave(x, z);
      const g = this.ground(x, z) + this.draftH;
      landSum += landFactor(w, g, this.draftH * 0.25);
      return Math.max(w, g);
    };
    const fl = corner(-hx, hz);
    const fr = corner(hx, hz);
    const rl = corner(-hx, -hz);
    const rr = corner(hx, -hz);
    this.land = damp(this.land, landSum / 4, 3, dt);
    const targetY = (fl + fr + rl + rr) / 4;
    pos.y = damp(pos.y, targetY, this.land > 0.5 ? 5 : 1.6, dt);
    if (this.surfacing > 0) this.surfacing = Math.max(0, this.surfacing - dt * this.size.y * 0.32);
    const giant = this.variant === 'giant';
    const pitchT = Math.atan2((fl + fr - rl - rr) / 2, hz * 2) + clamp(this.accel * 0.03, -0.03, 0.03);
    const rollT = Math.atan2((fr + rr - fl - rl) / 2, hx * 2) + clamp(this.yawRate * this.speed * 0.05, -0.04, 0.04) * (1 - this.land);
    const kS = THREE.MathUtils.lerp(giant ? 3 : 4.5, giant ? 14 : 20, this.land);
    const cS = 2 * Math.sqrt(kS) * THREE.MathUtils.lerp(0.35, 0.6, this.land);
    this.pitchV += (kS * (pitchT - this.pitch) - cS * this.pitchV) * dt;
    this.rollV += (kS * (rollT - this.roll) - cS * this.rollV) * dt;
    this.pitch += this.pitchV * dt;
    this.roll += this.rollV * dt;
    // Treads rumble on land.
    const rumble = this.land * Math.min(1, this.speed / this.spec.crawl) * 0.02 * this.k * (Math.sin(this.time * 37) * 0.6 + Math.sin(this.time * 59) * 0.4);
    this.susp.position.y = rumble - this.surfacing;
    this.susp.rotation.set(-this.pitch, 0, this.roll);
  }

  // ---------------------------------------------------------------- weapons

  private yawToward(world: THREE.Vector3, from: THREE.Object3D): number {
    const p = this.object.worldToLocal(from.getWorldPosition(_v2));
    const o = this.object.worldToLocal(_v1.copy(world));
    return Math.atan2(o.x - p.x, o.z - p.z);
  }

  private combat(state: LeviathanState): boolean {
    return (state === 'SIEGE' || state === 'ASSAULT' || state === 'FOLLOW_CURSOR') && this.aim !== null;
  }

  private aimTurrets(dt: number, state: LeviathanState): void {
    const combat = this.combat(state);
    const rate = this.variant === 'giant' ? 0.4 : 0.55;
    let aligned = true;
    this.turrets.forEach((t, k) => {
      let want = Math.sin(this.time * 0.18 + k * 1.7) * 0.45;
      let elev = t.asset.restElev;
      if (combat && this.aim) {
        want = wrap(this.yawToward(this.aim, t.yaw) - t.restYaw);
        const d = Math.hypot(this.aim.x - this.object.position.x, this.aim.z - this.object.position.z);
        elev = THREE.MathUtils.degToRad(state === 'ASSAULT' ? 22 + 14 * Math.min(1, d / 220) : 30 + 14 * Math.min(1, d / 260));
      }
      const e = wrap(want - t.angle);
      t.angle = wrap(t.angle + clamp(e, -rate * dt, rate * dt));
      t.elev += clamp(elev - t.elev, -0.4 * dt, 0.4 * dt);
      if (Math.abs(e) > 0.08 || Math.abs(elev - t.elev) > 0.05) aligned = false;
      t.yaw.rotation.y = t.angle;
      t.pitch.quaternion.setFromAxisAngle(t.pitchAxis, t.elev - t.asset.restElev);
    });
    this.aimWait = aligned ? 0 : this.aimWait + dt;
  }

  private weapons(dt: number, state: LeviathanState): void {
    const n = this.turrets.length;
    const power = state === 'ASSAULT';
    const ready = this.combat(state) && (state !== 'ASSAULT' || this.arrived) && this.bayT < 0;
    const prev = this.salvoT;
    if (this.salvoT >= 0) {
      this.salvoT += dt;
      if (this.salvoT >= salvoPeriod(n, this.salvoPower)) this.salvoT = -1;
    } else if (!this.driven && ready && (this.aimWait === 0 || this.aimWait > 3)) {
      this.salvoT = 0;
      this.salvoPower = power;
    }
    if (prev >= 0 || this.salvoT >= 0) {
      const now = this.salvoT < 0 ? Infinity : this.salvoT;
      this.turrets.forEach((t, k) => {
        for (let b = 0; b < 2; b++) {
          const at = shotTime(k, b, this.salvoPower);
          if (prev < at && now >= at) this.fire(t, b % t.asset.muzzles.length, this.salvoPower);
        }
      });
    }
    for (const t of this.turrets) {
      t.kick = damp(t.kick, 0, 3.2, dt);
      _v0.copy(t.asset.axis).multiplyScalar((-t.kick * (this.variant === 'giant' ? 1.4 : 1.1)) / this.scale);
      // Axis is raw; the recoil group's parent (pitch) is aligned with raw at rest yaw.
      t.recoil.position.copy(t.recoilRest).add(_v0);
    }
  }

  private fire(t: TurretRt, barrel: number, power: boolean): void {
    if (!this.aim) return;
    const from = t.recoil.localToWorld(_v0.copy(t.asset.muzzles[barrel]!)).clone();
    const d = Math.hypot(this.aim.x - from.x, this.aim.z - from.z);
    const to = this.aim.clone();
    to.x += (this.rand() - 0.5) * d * 0.04;
    to.z += (this.rand() - 0.5) * d * 0.04;
    const sh = this.shells.find((s) => s.t < 0) ?? this.shells[0]!;
    const fl = shellFlight(d, power);
    sh.t = 0;
    sh.dur = fl.duration;
    sh.apex = fl.apex;
    sh.from.copy(from);
    sh.to.copy(to);
    sh.power = power;
    sh.m.visible = true;
    sh.glow.visible = true;
    t.kick = 1;
    // Hull rocks back along the gun line.
    const yaw = t.restYaw + t.angle;
    const kick = (power ? 0.05 : 0.03) / Math.sqrt(this.k);
    this.pitchV += Math.cos(yaw) * kick;
    this.rollV += Math.sin(yaw) * kick;
    this.spawn(this.flashes, from, 0.18, (power ? 9 : 6) * Math.sqrt(this.k), 4, _v1.set(0, 0, 0), 1);
    for (let i = 0; i < 3; i++)
      this.spawn(this.smoke, from, 2 + this.rand(), (1.5 + this.rand()) * this.k, 3 * this.k, _v1.set((this.rand() - 0.5) * 2, 1 + this.rand(), (this.rand() - 0.5) * 2), 0.5);
    this.opts.onFire?.(from, to, power);
  }

  // ---------------------------------------------------------------- bay (Giant)

  private bay(dt: number, state: LeviathanState): void {
    if (!this.door) return;
    const prev = this.bayT;
    if (this.bayT >= 0) {
      this.bayT += dt;
      if (this.bayHold) this.bayT = Math.min(this.bayT, BAY_DEPLOY_T + 0.5);
      if (this.bayT >= BAY_PERIOD) this.bayT = -1;
    } else if (state === 'DEPLOY' && this.arrived && this.speed < 0.4) this.bayT = 0;
    if (prev >= 0 && prev < BAY_DEPLOY_T && this.bayT >= BAY_DEPLOY_T) {
      const at = this.object.localToWorld(new THREE.Vector3(0, 0, this.size.z * 0.5 + this.size.x * 0.6));
      this.opts.onDeploy?.(Math.round(this.params.deployCount), at, this.heading);
    }
    const o = bayOpening(this.bayT);
    // Drawbridge: the door swings forward and down to ~20° below the horizon.
    const axis = _v0.crossVectors(this.fwdAxis, _up).normalize();
    this.door.quaternion.setFromAxisAngle(axis, -o.ramp * THREE.MathUtils.degToRad(110));
    if (this.bayGlow) {
      const mat = this.bayGlow.material as THREE.MeshBasicMaterial;
      mat.opacity = o.doors * (0.75 + 0.25 * Math.sin(this.time * 7));
      this.bayGlow.visible = mat.opacity > 0.01;
    }
    if (this.bayLight) {
      this.bayLight.intensity = o.doors * 900 * this.k;
      this.bayLight.visible = this.bayLight.intensity > 0.5;
    }
    if (o.doors > 0.2) {
      this.steamTimer -= dt * 6;
      while (this.steamTimer <= 0) {
        this.steamTimer += 1;
        const p = this.object.localToWorld(_v1.set((this.rand() - 0.5) * this.size.x * 0.25, this.size.y * 0.05, this.size.z * 0.5));
        this.spawn(this.steam, p, 2.5 + this.rand(), 3 * this.k, 9 * this.k, _v2.set((this.rand() - 0.5) * 2, 2.5 + this.rand() * 2, 0).applyAxisAngle(_up, this.heading), 0.4);
      }
    }
  }

  // ---------------------------------------------------------------- shield

  private shieldLogic(dt: number, state: LeviathanState): void {
    if (!this.driven && !this.spec.frontShield && this.shieldDownT <= 0) this.shield.setEnabled(state === 'SHIELD');
    if (this.shieldDownT > 0) {
      this.shieldDownT -= dt;
      if (this.shieldDownT <= 0 && this.spec.frontShield) this.shield.setEnabled(true);
    }
    this.shield.update(dt);
    if (state !== 'SHIELD') return;
    this.incomingTimer -= dt;
    if (this.incomingTimer > 0) return;
    this.incomingTimer = 0.25 + this.rand() * 0.35;
    const s = this.incoming.find((x) => x.t < 0);
    if (!s) return;
    const o = this.shield.object;
    const g = o.geometry as THREE.SphereGeometry;
    g.computeBoundingBox();
    const bb = g.boundingBox!;
    // A point on the dome facing the shooter (front / upper half).
    const phi = (this.rand() - 0.5) * 1.6;
    const th = 0.45 + this.rand() * 0.6;
    const rx = bb.max.x;
    const ry = bb.max.y;
    const rz = bb.max.z;
    s.to.copy(o.localToWorld(new THREE.Vector3(Math.sin(phi) * Math.sin(th) * rx, Math.cos(th) * ry, Math.cos(phi) * Math.sin(th) * rz)));
    s.from.copy(this.object.localToWorld(_v1.set((this.rand() - 0.5) * this.size.x * 3, this.size.y * (0.5 + this.rand()), this.size.z * 4)));
    s.t = 0;
    s.dur = s.from.distanceTo(s.to) / 150;
    s.apex = 0;
    s.m.visible = true;
    s.glow.visible = true;
  }

  // ---------------------------------------------------------------- moving parts

  private parts(dt: number): void {
    // Pods lower on land, tuck in at sea.
    const want = clamp(this.land * 1.3 - 0.1, 0, 1);
    this.podExt = damp(this.podExt, want, 1.6, dt);
    for (const p of this.pods) {
      p.g.position.copy(p.rest);
      p.g.position.y += (1 - this.podExt) * this.asset.podRetract;
      p.offset.value += ((this.speed - this.yawRate * p.x) * dt) / this.scale;
    }
    if (this.radar) this.radar.rotation.y += dt * 0.9;
    // Reactor core: pulse, overcharge flare.
    const glow = salvoGlow(this.salvoT, this.turrets.length, this.salvoPower);
    const pulse = 0.85 + 0.15 * Math.sin(this.time * 2.4) + 0.06 * Math.sin(this.time * 17);
    const f = this.reactorFlare;
    this.inner.localToWorld(f.position.copy(this.asset.reactor));
    this.susp.worldToLocal(f.position);
    f.position.z += this.size.z * 0.006;
    const r = this.asset.reactorRadius * this.scale;
    const s = r * (3.2 + glow * (this.salvoPower ? 5 : 3)) * pulse;
    f.scale.set(s, s, 1);
    f.material.opacity = 0.65 + 0.35 * glow;
    if (this.reactorLight) {
      this.reactorLight.position.copy(f.position).add(_v0.set(0, 0, r * 2));
      this.reactorLight.intensity = (120 + glow * (this.salvoPower ? 1600 : 900)) * pulse * this.k;
    }
    const base = this.variant === 'giant' ? 4.5 : 4.2;
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    for (const m of this.materials) m.emissiveIntensity = base * (1 + glow * (this.salvoPower ? 0.6 : 0.35)) + (this.hitFlash > 0 ? 6 : 0);
    // Overcharge sparks around the core.
    if (glow > 0.3 && this.rand() < dt * 18 * glow) {
      const w = this.inner.localToWorld(_v1.copy(this.asset.reactor));
      this.burst(w, 2, 0xffd0e0);
    }
  }

  // ---------------------------------------------------------------- water fx

  private water(dt: number): void {
    const sea = 1 - this.land;
    const L = this.size.z;
    const W = this.size.x;
    // Bow foam + wake while moving at sea.
    if (sea > 0.2 && this.speed > 0.4) {
      this.foamTimer -= dt * this.speed * (this.variant === 'giant' ? 3 : 2.4);
      while (this.foamTimer <= 0) {
        this.foamTimer += 1;
        const bow = this.rand() < 0.6;
        const side = this.rand() < 0.5 ? -1 : 1;
        const p = this.object.localToWorld(_v1.set(side * W * (bow ? 0.3 : 0.45), 0, bow ? L * 0.48 : -L * (0.2 + this.rand() * 0.3)));
        p.y = this.wave(p.x, p.z) + 0.3;
        const v = _v2.set(side * (2 + this.rand() * 2), bow ? 1.5 + this.rand() * 1.5 : 0.3, 0).applyAxisAngle(_up, this.heading);
        this.spawn(this.foam, p, bow ? 1.4 : 2.5 + this.rand() * 1.5, (bow ? 2.2 : 3) * this.k, (bow ? 3 : 5.5) * this.k, v, 0.5 * sea);
      }
    }
    // Vent steam.
    this.steamTimer -= dt * 1.6;
    if (this.steamTimer <= 0 && this.bayT < 0) {
      this.steamTimer += 1;
      const sb = this.asset.superBox;
      const c = sb.getCenter(new THREE.Vector3());
      c.y = sb.max.y - (sb.max.y - sb.min.y) * 0.35;
      const p = this.inner.localToWorld(c);
      p.x += (this.rand() - 0.5) * 2;
      this.spawn(this.steam, p, 3 + this.rand() * 2, 2 * this.k, 7 * this.k, _v2.set(0.6, 1.8, 0.3), 0.28);
    }
    // Water pouring off the hull while it climbs out (or wades in).
    if (this.land > 0.05 && this.land < 0.95 && this.speed > 0.2) {
      this.sprayTimer -= dt * 14;
      while (this.sprayTimer <= 0) {
        this.sprayTimer += 1;
        const side = this.rand() < 0.5 ? -1 : 1;
        const p = this.object.localToWorld(_v1.set(side * W * 0.5, this.size.y * 0.1 * this.rand(), (this.rand() - 0.5) * L * 0.9));
        const v = _v2.set(side * (1 + this.rand() * 2), -1, 0).applyAxisAngle(_up, this.heading);
        this.spawn(this.spray, p, 1.2 + this.rand() * 0.6, 1.6 * this.k, 2.5 * this.k, v, 0.6);
      }
    }
  }

  // ---------------------------------------------------------------- fx

  private spawn(pool: Fx[], at: THREE.Vector3, life: number, size: number, grow: number, vel: THREE.Vector3, alpha: number): void {
    const p = pool.find((x) => x.t < 0);
    if (!p) return;
    p.t = 0;
    p.life = life;
    p.size = size;
    p.grow = grow;
    p.alpha = alpha;
    p.vel.copy(vel);
    p.s.position.copy(at);
    p.s.visible = true;
  }

  private burst(at: THREE.Vector3, n: number, color: number): void {
    for (let i = 0; i < n; i++) {
      const s = this.sparks.find((x) => x.t < 0);
      if (!s) return;
      s.t = 0;
      s.life = 0.35 + this.rand() * 0.4;
      s.size = (0.35 + this.rand() * 0.4) * this.k;
      s.grow = -s.size;
      s.alpha = 1;
      s.s.position.copy(at);
      s.vel.set(this.rand() - 0.5, this.rand() * 0.8, this.rand() - 0.5).normalize().multiplyScalar((6 + this.rand() * 10) * Math.sqrt(this.k));
      s.s.material.color.set(color);
      s.s.visible = true;
    }
  }

  private updateFx(dt: number): void {
    const k = this.k;
    const fly = (s: Shell, ours: boolean) => {
      if (s.t < 0) return;
      s.t += dt;
      const u = s.t / s.dur;
      if (u >= 1) {
        s.t = -1;
        s.m.visible = false;
        s.glow.visible = false;
        if (ours) {
          const big = s.power || this.variant === 'giant';
          this.spawn(this.booms, s.to, big ? 0.8 : 0.55, (big ? 10 : 7) * Math.sqrt(k), (big ? 16 : 10) * Math.sqrt(k), _v1.set(0, 3, 0), 1);
          this.burst(s.to, big ? 16 : 10, 0xffa060);
          this.opts.onImpact?.(s.to.clone(), s.power);
        } else if (this.shield.isUp) this.hitShield(s.to);
        else this.burst(s.to, 6, 0x9ff4ff);
        return;
      }
      const a = [s.from.x, s.from.y, s.from.z];
      const b = [s.to.x, s.to.y, s.to.z];
      const head = shellArc(a, b, s.apex, u);
      const tail = shellArc(a, b, s.apex, Math.max(0, u - 0.03));
      s.m.position.set(head[0], head[1], head[2]);
      s.m.lookAt(tail[0], tail[1], tail[2]);
      const w = (ours ? (s.power ? 1.1 : 0.8) : 0.3) * Math.sqrt(k);
      s.m.scale.set(w, w, Math.max(w * 3, Math.hypot(head[0] - tail[0], head[1] - tail[1], head[2] - tail[2])));
      s.glow.position.copy(s.m.position);
      s.glow.scale.setScalar(w * 8);
      s.glow.material.opacity = 1;
    };
    for (const s of this.shells) fly(s, true);
    for (const s of this.incoming) fly(s, false);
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
        p.s.material.opacity = p.alpha * fade(u);
      }
    };
    age(this.flashes, 0, (u) => 1 - u);
    age(this.booms, 0, (u) => (1 - u) * (1 - u));
    age(this.smoke, -0.3, (u) => (1 - u) * Math.min(1, u * 8));
    age(this.foam, 2.5, (u) => (1 - u) * Math.min(1, u * 6));
    age(this.steam, -0.4, (u) => (1 - u) * Math.min(1, u * 5));
    age(this.spray, 9.8, (u) => 1 - u);
    age(this.sparks, 14, (u) => 1 - u);
  }
}
