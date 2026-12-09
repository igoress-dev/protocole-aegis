import * as THREE from 'three';
import { loadGltfFile } from './enemyAssets';
import { applyObsidianFinish, tickObsidianFinish } from './obsidianFinish';
import { type Axis, eachVertex, meshBox, pivotGroup, radialTexture, splitPart } from './tripoParts';
import { BAY, RAM_RADIUS, bayDoors, bayPeriod, launchTime, nacelleTilt, squadronSize } from './carrierLogic';
import { RibbonTrail } from './ribbonTrail';

/**
 * TITAN CARRIER (bible #12, boss N4 — the only Carrier of the game). Airborne mothership,
 * 45 m, built from the Tripo segmented mesh (13 rigid parts):
 *  - the 2 wing nacelles (parts 4, 5) vector between hover 0°, cruise −45°, afterburner
 *    charge −75° and air-brake +20°; multi-layer plasma jets with shock diamonds;
 *  - ventral launch bay: two doors cut out of the belly panel (part 9) open to 48° on a
 *    crimson-lit hangar with steam, Wasps are catapulted one by one (`onLaunch`);
 *  - heavy 6-DoF flight: banking, nose-down charges, downwash mist when low, wingtip vapour;
 *  - FLYBY (levels 1-3: passes over, drops Wasps, leaves), HOVER, LAUNCH, CHARGE (Tower pass
 *    with thermal shockwave + chin cannon at the Tower), HUNT (rams the player drone — event
 *    attack, no bullets on the drone), DAMAGE, FOLLOW_CURSOR.
 *  - Weak points: the two glowing nacelle exhaust cores, and the open crimson bay.
 *
 * Object frame: forward +Z, up +Y, pivot at the centre of mass.
 *
 * Game port (tranche E3a): copy of the lab model (`protocole-aegis`) + an "engine interface"
 * section. In the game the engine flies the pass (`src/game/carrierPass.ts`) and calls
 * `syncExternalPose`; the lab's own flight, bay cycle and weapons stay for the boss (E4).
 */

export type CarrierState = 'HOVER' | 'FLYBY' | 'LAUNCH' | 'CHARGE' | 'HUNT' | 'DAMAGE' | 'FOLLOW_CURSOR';

const SPEC: Axis & { length: number; nacelles: number[]; belly: number } = { forward: 'x', length: 45, nacelles: [4, 5], belly: 9 };
const CRUISE = 26;
const partName = (i: number) => `tripo_part_${i}`;
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const clamp = THREE.MathUtils.clamp;
const damp = (c: number, t: number, l: number, dt: number) => THREE.MathUtils.damp(c, t, l, dt);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export interface CarrierAsset {
  readonly template: THREE.Object3D;
  /** Exhaust centre of each nacelle, in its tilt group's local frame. */
  readonly exhausts: THREE.Vector3[];
  readonly exhaustRadius: number;
  /** Bay centre (raw) and size (raw units: along forward, lateral). */
  readonly bay: { center: THREE.Vector3; len: number; wid: number } | null;
  /** Wingtips (raw) for vapour trails, nose (raw) for the chin cannon. */
  readonly wingtips: THREE.Vector3[];
  readonly nose: THREE.Vector3;
  readonly textures: { soft: THREE.Texture; flame: THREE.Texture; diamond: THREE.Texture; hangar: THREE.Texture; ring: THREE.Texture };
}

function hangarTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#ff8090');
    g.addColorStop(0.15, '#ff1e42');
    g.addColorStop(0.6, '#5a0814');
    g.addColorStop(1, '#14040a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 256);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    for (let y = 30; y < 256; y += 28) ctx.fillRect(0, y, 64, 3);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// The restructuring (nacelle pivots, bay doors cut out of the belly) mutates the cached scene:
// it runs once per session (memoised in `loadTripoTitanCarrierAsset`).
async function loadAsset(): Promise<CarrierAsset> {
  const gltf = await loadGltfFile('titan_carrier_seg.glb');
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const part = (i: number) => {
    const m = root.getObjectByName(partName(i)) as THREE.Mesh | undefined;
    if (!m) throw new Error(`Titan Carrier: missing ${partName(i)}`);
    return m;
  };

  // Nacelles: tilt hinge where the nacelle meets its pylon (inner side, mid height).
  const exhausts: THREE.Vector3[] = [];
  let exhaustRadius = 0;
  SPEC.nacelles.forEach((i, k) => {
    const n = part(i);
    const b = meshBox(n);
    const c = b.getCenter(new THREE.Vector3());
    const hinge = c.clone();
    hinge.z = c.z > 0 ? b.min.z : b.max.z;
    const g = pivotGroup(`tc_nacelle_${k}`, root, hinge, [n]);
    // Exhaust: bottom ring of the nacelle.
    const ex = new THREE.Vector3();
    let cnt = 0;
    eachVertex(n, (v) => {
      if (v.y < b.min.y + (b.max.y - b.min.y) * 0.06) {
        ex.add(v);
        cnt++;
      }
    });
    ex.divideScalar(Math.max(1, cnt));
    ex.y = b.min.y;
    exhaustRadius = Math.max(exhaustRadius, Math.min(b.max.x - b.min.x, b.max.z - b.min.z) * 0.36);
    root.updateMatrixWorld(true);
    exhausts.push(g.worldToLocal(ex.clone()));
  });

  // Ventral bay: two doors cut out of the belly's bottom skin (a gently sloped plate, so the
  // skin is "the lowest vertices of each grid cell", not a fixed height).
  let bay: CarrierAsset['bay'] = null;
  {
    const belly = part(SPEC.belly);
    const b = meshBox(belly);
    const W = b.max.x - b.min.x;
    const D = b.max.z - b.min.z;
    // Sloped plate of the belly panel (rear 60 %, between the side bulges).
    const x0 = b.min.x + W * 0.12;
    const x1 = b.min.x + W * 0.66;
    const z0 = b.min.z + D * 0.05;
    const z1 = b.min.z + D * 0.56;
    const N = 24;
    const cellMin = new Float32Array(N * N).fill(Infinity);
    const cell = (v: THREE.Vector3) => Math.min(N - 1, Math.floor(((v.x - b.min.x) / W) * N)) * N + Math.min(N - 1, Math.floor(((v.z - b.min.z) / D) * N));
    eachVertex(belly, (v) => {
      const c = cell(v);
      cellMin[c] = Math.min(cellMin[c]!, v.y);
    });
    const skin = (v: THREE.Vector3) => v.x > x0 && v.x < x1 && v.z > z0 && v.z < z1 && v.y < cellMin[cell(v)]! + (b.max.y - b.min.y) * 0.06;
    const zc = (z0 + z1) / 2;
    const doorA = splitPart(belly, (v) => skin(v) && v.z < zc, 'tc_door_a');
    const doorB = splitPart(belly, (v) => skin(v) && v.z >= zc, 'tc_door_b');
    if (doorA && doorB) {
      const xc = (x0 + x1) / 2;
      const ya = meshBox(doorA);
      const yb = meshBox(doorB);
      pivotGroup('tc_hinge_a', root, new THREE.Vector3(xc, (ya.min.y + ya.max.y) / 2, ya.min.z), [doorA]);
      pivotGroup('tc_hinge_b', root, new THREE.Vector3(xc, (yb.min.y + yb.max.y) / 2, yb.max.z), [doorB]);
      bay = { center: new THREE.Vector3(xc, Math.min(ya.min.y, yb.min.y), zc), len: x1 - x0, wid: z1 - z0 };
    }
  }

  // Wingtips (outer side of the nacelles) and nose.
  const wingtips = SPEC.nacelles.map((i) => {
    const b = meshBox(part(i));
    const c = b.getCenter(new THREE.Vector3());
    c.z = c.z > 0 ? b.max.z : b.min.z;
    return c;
  });
  const nose = new THREE.Vector3(box.max.x, box.min.y + (box.max.y - box.min.y) * 0.25, 0);

  const ring = document.createElement('canvas');
  ring.width = ring.height = 128;
  const rc = ring.getContext('2d');
  if (rc) {
    const g = rc.createRadialGradient(64, 64, 36, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,80,60,0)');
    g.addColorStop(0.75, 'rgba(255,60,70,0.9)');
    g.addColorStop(1, 'rgba(255,20,50,0)');
    rc.fillStyle = g;
    rc.fillRect(0, 0, 128, 128);
  }
  const ringTex = new THREE.CanvasTexture(ring);
  ringTex.colorSpace = THREE.SRGBColorSpace;
  return {
    template: root,
    exhausts,
    exhaustRadius,
    bay,
    wingtips,
    nose,
    textures: {
      soft: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.45, 'rgba(255,255,255,0.35)'],
        [1, 'rgba(255,255,255,0)'],
      ]),
      flame: radialTexture([
        [0, 'rgba(255,250,235,1)'],
        [0.2, 'rgba(255,170,90,0.95)'],
        [0.5, 'rgba(255,60,40,0.45)'],
        [1, 'rgba(255,0,40,0)'],
      ]),
      diamond: radialTexture([
        [0, 'rgba(255,255,255,1)'],
        [0.3, 'rgba(255,220,180,0.8)'],
        [1, 'rgba(255,120,60,0)'],
      ]),
      hangar: hangarTexture(),
      ring: ringTex,
    },
  };
}

let assetPromise: Promise<CarrierAsset> | null = null;

/** Loads and restructures the Titan Carrier once per session. */
export function loadTripoTitanCarrierAsset(): Promise<CarrierAsset> {
  assetPromise ??= loadAsset().catch((err: unknown) => {
    assetPromise = null; // allow a retry
    throw err;
  });
  return assetPromise;
}

/** Bible length (m, nose to tail) of the Titan Carrier. */
export const TITAN_CARRIER_BIBLE_LENGTH = 45;

export interface CarrierOptions {
  getGroundHeight?: (x: number, z: number) => number;
  castShadow?: boolean;
  /** Length in metres (default: bible 45 m). The game passes bible × readability scale. */
  length?: number;
  /** Crimson bay point light (off in the game: a dynamic light recompiles every material). */
  castLight?: boolean;
  seed?: number;
  /** A Wasp leaves the bay: index, world position, initial velocity. */
  onLaunch?: (index: number, position: THREE.Vector3, velocity: THREE.Vector3) => void;
  /** Thermal shockwave pass over the Tower. */
  onPass?: (position: THREE.Vector3) => void;
  /** Ram on the player drone (event attack). */
  onRam?: (position: THREE.Vector3, direction: THREE.Vector3) => void;
  /** Chin cannon round landed (Tower / ground only). */
  onImpact?: (position: THREE.Vector3) => void;
}

export interface CarrierParams {
  speedMultiplier: number;
  /** Patrol centre (the city / HQ) and cruise altitude. */
  center: THREE.Vector3;
  altitude: number;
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
interface Tracer {
  m: THREE.Mesh;
  t: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
}

export class TitanCarrierModel {
  readonly object = new THREE.Group();
  readonly params: CarrierParams = { speedMultiplier: 1, center: new THREE.Vector3(), altitude: 78 };
  readonly size = new THREE.Vector3();

  private readonly asset: CarrierAsset;
  private readonly opts: CarrierOptions;
  private readonly inner = new THREE.Group();
  private readonly materials: THREE.MeshPhysicalMaterial[];
  private readonly scale: number;
  private readonly rand: () => number;
  private readonly nacelles: THREE.Object3D[] = [];
  private readonly doors: { g: THREE.Object3D; sign: number }[] = [];
  private readonly hangar: THREE.Mesh | null;
  private readonly bayLight: THREE.PointLight | null;
  private readonly jets: { group: THREE.Group; cones: THREE.Mesh[]; diamonds: THREE.Sprite[] }[] = [];
  private readonly vapour: RibbonTrail[] = [];
  private readonly ring: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly fxRoot = new THREE.Group();
  private readonly disposables: { dispose(): void }[] = [];
  private readonly smoke: Fx[] = [];
  private readonly sparks: Fx[] = [];
  private readonly mist: Fx[] = [];
  private readonly steam: Fx[] = [];
  private readonly booms: Fx[] = [];
  private readonly tracers: Tracer[] = [];

  private target: THREE.Vector3 | null = null;
  private drone: THREE.Vector3 | null = null;
  private tower: THREE.Vector3 | null = null;
  private readonly vel = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private bank = 0;
  private yawRate = 0;
  private tilt = 0;
  private time = 0;
  private bayT = -1;
  private bayCount = 6;
  private bayPause = 0;
  private flybyPhase: 'in' | 'drop' | 'out' = 'in';
  private chargePhase: 'setup' | 'run' | 'away' = 'setup';
  private passed = false;
  private ramCooldown = 0;
  private lunge = 0;
  private fireTimer = 0;
  private smokeTimer = 0;
  private mistTimer = 0;
  private ringT = -1;
  private readonly chargeStart = new THREE.Vector3();
  /** Engine-driven (game): no autonomous flight, bay cycle or weapons. */
  private driven = false;
  private hitFlash = 0;
  private readonly prevVel = new THREE.Vector3();

  static load(): Promise<CarrierAsset> {
    return loadTripoTitanCarrierAsset();
  }

  constructor(asset: CarrierAsset, options: CarrierOptions = {}) {
    this.asset = asset;
    this.opts = options;
    let seed = (options.seed ?? 4242) >>> 0;
    this.rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const model = asset.template.clone(true);
    const rawBox = new THREE.Box3().setFromObject(asset.template);
    this.scale = (options.length ?? SPEC.length) / (rawBox.max.x - rawBox.min.x);
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.castShadow = options.castShadow ?? true;
    });
    this.materials = applyObsidianFinish(model, { accent: 'crimson', worldScale: this.scale, heightMeters: 18, emissiveIntensity: 3.5 });
    this.inner.add(model);
    this.inner.rotation.y = -Math.PI / 2; // raw +X → +Z
    this.inner.scale.setScalar(this.scale);
    this.inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.inner);
    box.getSize(this.size);
    const c = box.getCenter(new THREE.Vector3());
    this.inner.position.copy(c).negate();
    this.object.add(this.inner);
    this.object.name = 'TitanCarrier';

    const tx = asset.textures;
    for (let k = 0; k < SPEC.nacelles.length; k++) {
      const g = model.getObjectByName(`tc_nacelle_${k}`);
      if (g) this.nacelles.push(g);
    }
    for (const [name, sign] of [
      ['tc_hinge_a', 1],
      ['tc_hinge_b', -1],
    ] as const) {
      const g = model.getObjectByName(name);
      if (g) this.doors.push({ g, sign });
    }
    // Crimson hangar inside the belly (seen through the open doors).
    if (asset.bay) {
      const b = asset.bay;
      const depth = b.wid * 0.6;
      const geo = new THREE.BoxGeometry(b.len * 0.98, depth, b.wid * 0.98);
      const mat = new THREE.MeshBasicMaterial({ map: tx.hangar, side: THREE.BackSide, color: new THREE.Color(1.6, 1.6, 1.6), toneMapped: false });
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(b.center).add(_v0.set(0, depth / 2 + 0.002, 0));
      m.visible = false;
      model.add(m);
      this.hangar = m;
      this.disposables.push(geo, mat);
    } else this.hangar = null;
    this.bayLight = options.castLight === false ? null : new THREE.PointLight(0xff1e42, 0, 60, 2);
    if (this.bayLight) this.object.add(this.bayLight);

    // Jets: 3 nested cones + 3 shock diamonds per nacelle, pointing down in the nacelle frame.
    const cone = new THREE.ConeGeometry(1, 1, 16, 1, true);
    cone.translate(0, -0.5, 0);
    cone.rotateX(Math.PI); // tip downwards (−Y)
    cone.translate(0, -1, 0);
    const mats = [
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff4a20).multiplyScalar(2.5), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff9a40).multiplyScalar(3), transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0d8).multiplyScalar(4), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
    ];
    this.disposables.push(cone, ...mats);
    this.nacelles.forEach((n, k) => {
      const group = new THREE.Group();
      group.position.copy(asset.exhausts[k]!);
      n.add(group);
      const cones = mats.map((m) => {
        const c2 = new THREE.Mesh(cone, m);
        group.add(c2);
        return c2;
      });
      const diamonds: THREE.Sprite[] = [];
      for (let i = 0; i < 3; i++) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx.diamond, color: 0xffe8d0, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
        group.add(s);
        diamonds.push(s);
        this.disposables.push(s.material);
      }
      this.jets.push({ group, cones, diamonds });
    });
    // Wingtip vapour trails (world space).
    for (let i = 0; i < asset.wingtips.length; i++) {
      const r = new RibbonTrail(40, 0xcfe0ff, 0.04, 0.6);
      this.vapour.push(r);
      this.fxRoot.add(r.mesh);
    }
    // Thermal shockwave ring.
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tx.ring, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.visible = false;
    this.fxRoot.add(this.ring);
    this.disposables.push(this.ring.geometry, this.ring.material);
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
    fx(this.smoke, 26, tx.soft, 0x1c1d20, false);
    fx(this.sparks, 30, tx.soft, 0xffb070, true);
    fx(this.mist, 22, tx.soft, 0x9aa4ae, false);
    fx(this.steam, 14, tx.soft, 0xd08088, false);
    fx(this.booms, 6, tx.flame, 0xffc090, true);
    const trGeo = new THREE.BoxGeometry(1, 1, 1);
    trGeo.translate(0, 0, 0.5);
    const trMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff2a40).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.disposables.push(trGeo, trMat);
    for (let i = 0; i < 24; i++) {
      const m = new THREE.Mesh(trGeo, trMat);
      m.visible = false;
      m.frustumCulled = false;
      this.fxRoot.add(m);
      this.tracers.push({ m, t: -1, from: new THREE.Vector3(), to: new THREE.Vector3() });
    }
    this.fxRoot.name = 'TitanCarrier_fx';
  }

  // ---------------------------------------------------------------- API

  get position(): THREE.Vector3 {
    return this.object.position;
  }
  get currentHeading(): number {
    return this.yaw;
  }
  setTarget(p: THREE.Vector3 | null): void {
    if (p) (this.target ??= new THREE.Vector3()).copy(p);
    else this.target = null;
  }
  setDroneTarget(p: THREE.Vector3 | null): void {
    if (p) (this.drone ??= new THREE.Vector3()).copy(p);
    else this.drone = null;
  }
  setTowerTarget(p: THREE.Vector3 | null): void {
    if (p) (this.tower ??= new THREE.Vector3()).copy(p);
    else this.tower = null;
  }
  /** Weak points: both nacelle exhaust cores, plus the open bay. */
  getWeakPoints(out: THREE.Vector3[] = []): THREE.Vector3[] {
    out.length = 0;
    this.jets.forEach((j) => out.push(j.group.getWorldPosition(new THREE.Vector3())));
    if (this.asset.bay && bayDoors(this.bayT, this.bayCount) > 0.5) out.push(this.inner.localToWorld(this.asset.bay.center.clone()));
    return out;
  }
  get weakPointRadius(): number {
    return this.asset.exhaustRadius * this.scale;
  }
  get bayOpen(): number {
    return bayDoors(this.bayT, this.bayCount);
  }
  placeAt(p: THREE.Vector3, yaw: number): void {
    this.object.position.copy(p);
    this.yaw = yaw;
    this.vel.set(0, 0, 0);
    this.flybyPhase = 'in';
    this.chargePhase = 'setup';
    for (const v of this.vapour) v.reset();
  }
  setVisible(on: boolean): void {
    this.object.visible = on;
    this.fxRoot.visible = on;
  }

  update(dt: number, state: CarrierState): void {
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    const parent = this.object.parent;
    if (parent && this.fxRoot.parent !== parent) parent.add(this.fxRoot);
    this.ramCooldown = Math.max(0, this.ramCooldown - dt);
    const goal = this.plan(dt, state, _v2);
    this.fly(dt, state, goal);
    this.object.updateMatrixWorld(true);
    this.bay(dt, state);
    this.combat(dt, state);
    this.updateFx(dt, state);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const d of this.disposables) d.dispose();
    for (const v of this.vapour) v.dispose();
    this.bayLight?.dispose();
    this.fxRoot.removeFromParent();
    this.object.removeFromParent();
  }

  // ---------------------------------------------------------------- engine interface

  get group(): THREE.Group {
    return this.object;
  }
  /** World-space effects (jets mist, steam, vapour trails): added to the scene next to `group`. */
  get fxWorldGroup(): THREE.Group {
    return this.fxRoot;
  }
  setFlirMode(enabled: boolean): void {
    for (const m of this.materials) m.color.setHex(enabled ? 0xffd9a0 : 0xffffff);
  }
  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }
  /** Weak point nearest to `near` (hit position): the two nacelle cores, plus the bay while open. */
  getWeakPointWorldPosition(out: THREE.Vector3, near?: { x: number; y: number; z: number }): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    let best = Infinity;
    const consider = (p: THREE.Vector3) => {
      const d = near ? (p.x - near.x) ** 2 + (p.y - near.y) ** 2 + (p.z - near.z) ** 2 : 0;
      if (d < best) {
        best = d;
        out.copy(p);
      }
    };
    const bay = this.asset.bay;
    if (bay && bayDoors(this.bayT, this.bayCount) > 0.5) {
      // The open bay is a 35 × 20 m opening (at ×3.5): its point nearest to the hit
      const p = _v0.copy(bay.center);
      if (near) {
        const h = this.inner.worldToLocal(_v1.set(near.x, near.y, near.z));
        p.x = clamp(h.x, bay.center.x - bay.len / 2, bay.center.x + bay.len / 2);
        p.z = clamp(h.z, bay.center.z - bay.wid / 2, bay.center.z + bay.wid / 2);
      }
      consider(this.inner.localToWorld(p));
    }
    for (const j of this.jets) consider(j.group.getWorldPosition(_v0));
    return out;
  }
  /** Launch point of the Wasps, under the bay (world). */
  getBayWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.object.updateMatrixWorld(true);
    if (!this.asset.bay) return out.copy(this.object.position);
    this.inner.localToWorld(out.copy(this.asset.bay.center));
    out.y -= 2.5 * (this.size.z / SPEC.length);
    return out;
  }
  /** Height (m) of the bay under the centre of mass (aim point of the gameplay). */
  get bayDrop(): number {
    if (!this.asset.bay) return 0;
    this.object.updateMatrixWorld(true);
    return this.object.position.y - this.inner.localToWorld(_v0.copy(this.asset.bay.center)).y;
  }
  /** Clears every transient effect (respawn). */
  resetFx(): void {
    this.bayT = -1;
    this.ringT = -1;
    this.ring.visible = false;
    this.hitFlash = 0;
    for (const v of this.vapour) v.reset();
    for (const tr of this.tracers) {
      tr.t = -1;
      tr.m.visible = false;
    }
    for (const pool of [this.smoke, this.sparks, this.mist, this.steam, this.booms])
      for (const p of pool) {
        p.t = -1;
        p.s.visible = false;
      }
  }

  /**
   * Engine-driven update (pass of levels 1-3): position, velocity, heading and bank come from
   * the simulation; `bayT` / `bayCount` is the engine's bay cycle (−1 = closed). The model
   * only animates: attitude, nacelle vectoring, doors, hangar, jets, mist, vapour, damage smoke.
   */
  syncExternalPose(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    yaw: number,
    bank: number,
    dt: number,
    options: {
      bayT: number;
      bayCount: number;
      damaged?: boolean;
      /** Boss (B4): afterburner run (dive, nacelles forward, jets x2). */
      charging?: boolean;
      /** Boss: chin cannon tracers at the Tower target (`setTowerTarget`), or at `chinAt`. */
      chin?: boolean;
      /** Boss (§10 point 14 a): the chin cannon's target instead of the Tower (the drone). */
      chinAt?: { x: number; y: number; z: number } | null;
      /** Boss: it crosses the Tower now (thermal shockwave ring). */
      passHit?: boolean;
    },
  ): void {
    this.driven = true;
    dt = Math.min(Math.max(dt, 1e-4), 1 / 20);
    this.time += dt;
    tickObsidianFinish(performance.now() / 1000);
    const parent = this.object.parent;
    if (parent && this.fxRoot.parent !== parent) parent.add(this.fxRoot);
    const state: CarrierState = options.damaged ? 'DAMAGE' : 'FLYBY';
    this.object.position.set(x, y, z);
    this.prevVel.copy(this.vel);
    this.vel.set(vx, vy, vz);
    const speed = Math.hypot(vx, vz);
    const yr = wrap(yaw - this.yaw) / dt;
    this.yaw = yaw;
    this.yawRate = damp(this.yawRate, yr, 3, dt);
    const fwdAcc = (this.vel.length() - this.prevVel.length()) / dt;
    const charging = options.charging === true;
    const pitchT = clamp(-fwdAcc * 0.02 - (charging ? 0.32 : 0) + Math.atan2(vy, Math.max(8, speed)) * 0.6, -0.5, 0.25);
    this.pitch = damp(this.pitch, pitchT, 1.5, dt);
    this.bank = damp(this.bank, bank + (options.damaged ? 0.14 : 0), 1.4, dt);
    _e.set(-this.pitch, this.yaw, -this.bank);
    this.object.quaternion.setFromEuler(_e);
    const braking = clamp(-fwdAcc / 4, 0, 1) * (speed > 6 ? 1 : 0);
    this.tilt = damp(this.tilt, nacelleTilt(speed / CRUISE, braking, charging), 2.2, dt);
    for (const n of this.nacelles) n.quaternion.setFromAxisAngle(_v1.set(0, 0, 1), this.tilt);
    this.lunge = charging ? 1 : 0;
    this.bayT = options.bayT;
    this.bayCount = options.bayCount;
    this.object.updateMatrixWorld(true);
    this.bay(dt, state);
    if (options.chin) this.fireChin(dt, options.chinAt ?? this.tower);
    if (options.passHit && this.tower) this.shockwave(_v1.copy(this.tower));
    this.updateFx(dt, state);
  }

  /** Chin cannon salvo at `at`, the Tower target by default (crimson tracers, visual only). */
  private fireChin(dt: number, at: { x: number; y: number; z: number } | null): void {
    if (!at) return;
    this.fireTimer -= dt;
    while (this.fireTimer <= 0) {
      this.fireTimer += 0.09;
      const tr = this.tracers.find((x) => x.t < 0);
      if (!tr) break;
      tr.t = 0;
      this.inner.localToWorld(tr.from.copy(this.asset.nose));
      tr.to.set(at.x + (this.rand() - 0.5) * 6, at.y + 3 + this.rand() * 12, at.z + (this.rand() - 0.5) * 6);
      tr.m.visible = true;
    }
  }

  // ---------------------------------------------------------------- behaviour

  /** Where to fly this frame (and desired speed via `this.lunge`). */
  private plan(_dt: number, state: CarrierState, out: THREE.Vector3): THREE.Vector3 {
    const p = this.object.position;
    const c = this.params.center;
    const alt = this.params.altitude;
    this.lunge = 0;
    switch (state) {
      case 'FLYBY': {
        // Levels 1-3: comes in, drops a squadron over the city, leaves (then loops back in).
        const dir = _v0.set(1, 0, 0.35).normalize();
        if (this.flybyPhase === 'in') {
          out.set(c.x, alt, c.z);
          if (Math.hypot(p.x - c.x, p.z - c.z) < 20) this.flybyPhase = 'drop';
        } else if (this.flybyPhase === 'drop') {
          out.set(c.x + dir.x * 30, alt, c.z + dir.z * 30);
          if (this.bayT < 0 && this.bayPause <= 0) this.startBay(squadronSize(this.rand()) - 2);
          if (this.bayT >= 0 && this.bayT > bayPeriod(this.bayCount) - 0.1) this.flybyPhase = 'out';
        } else {
          out.set(c.x + dir.x * 420, alt + 10, c.z + dir.z * 420);
          if (Math.hypot(p.x - out.x, p.z - out.z) < 40) {
            // Re-enter from the other side.
            this.placeAt(_v1.set(c.x - dir.x * 420, alt + 10, c.z - dir.z * 420), Math.atan2(dir.x, dir.z));
          }
        }
        return out;
      }
      case 'CHARGE': {
        const tw = this.tower ?? c;
        const away = _v0.set(p.x - tw.x, 0, p.z - tw.z);
        if (away.lengthSq() < 1) away.set(0, 0, -1);
        away.normalize();
        if (this.chargePhase === 'setup') {
          // Climb out to a run-in point 260 m from the Tower.
          out.copy(tw).addScaledVector(away, 260).setY(alt + 6);
          if (Math.hypot(p.x - out.x, p.z - out.z) < 40) {
            this.chargePhase = 'run';
            this.passed = false;
            this.chargeStart.copy(p);
          }
        } else if (this.chargePhase === 'run') {
          // Afterburner dive straight over the Tower top.
          this.lunge = 1;
          out.set(tw.x, tw.y + 30, tw.z);
          const d = Math.hypot(p.x - tw.x, p.z - tw.z);
          if (!this.passed && d < 26) {
            this.passed = true;
            this.shockwave(_v1.set(tw.x, tw.y, tw.z));
          }
          if (this.passed) {
            // Keep the heading and pull up beyond the Tower.
            out.set(p.x + Math.sin(this.yaw) * 200, alt, p.z + Math.cos(this.yaw) * 200);
            if (d > 160) this.chargePhase = 'setup';
          }
        }
        return out;
      }
      case 'HUNT': {
        const d = this.drone;
        if (!d) return out.copy(c).setY(alt);
        const dist = p.distanceTo(d);
        if (this.ramCooldown > 0) {
          // Break off: climb away from the drone before the next pass.
          out.copy(p).add(_v0.set(Math.sin(this.yaw), 0.35, Math.cos(this.yaw)).multiplyScalar(80));
          return out;
        }
        this.lunge = dist < 110 ? 1 : 0.3;
        out.copy(d);
        if (dist < RAM_RADIUS) {
          const dir = _v1.copy(d).sub(p).normalize();
          this.ramCooldown = 4;
          this.opts.onRam?.(d.clone(), dir.clone());
        }
        return out;
      }
      case 'FOLLOW_CURSOR':
        if (this.target) return out.set(this.target.x, Math.max(alt - 8, this.target.y + 45), this.target.z);
        return out.copy(c).setY(alt);
      case 'LAUNCH':
      case 'HOVER':
      case 'DAMAGE':
      default:
        if (this.target) return out.copy(this.target);
        return out.copy(c).setY(alt);
    }
  }

  private fly(dt: number, state: CarrierState, goal: THREE.Vector3): void {
    const p = this.object.position;
    const to = _v0.copy(goal).sub(p);
    const dist = to.length();
    const hovering = state === 'HOVER' || state === 'LAUNCH' || state === 'DAMAGE' || (state === 'FLYBY' && this.flybyPhase === 'drop');
    const vmax = CRUISE * this.params.speedMultiplier * (1 + this.lunge * 1.6) * (hovering ? 0.35 : 1);
    // Arrive: slow down within ~2 hull lengths.
    const want = to.multiplyScalar(dist > 0.01 ? Math.min(vmax, dist * 0.35) / dist : 0);
    const acc = (this.lunge > 0.5 ? 16 : 6) * dt;
    const dv = _v1.copy(want).sub(this.vel);
    if (dv.length() > acc) dv.setLength(acc);
    const before = this.vel.length();
    this.vel.add(dv);
    // Bob while hovering; damage makes it wobble and sink a little.
    if (hovering) this.vel.y += Math.sin(this.time * 0.9) * 0.15 * dt * 10;
    if (state === 'DAMAGE') this.vel.y += (Math.sin(this.time * 2.3) * 0.6 - 0.2) * dt * 4;
    p.addScaledVector(this.vel, dt);
    const ground = this.opts.getGroundHeight?.(p.x, p.z) ?? 0;
    p.y = Math.max(p.y, ground + this.size.y * 0.8);
    const speed = Math.hypot(this.vel.x, this.vel.z);
    // Heading: along the motion when moving, towards the goal when hovering.
    const yawWant = speed > 4 ? Math.atan2(this.vel.x, this.vel.z) : dist > 5 ? Math.atan2(goal.x - p.x, goal.z - p.z) : this.yaw;
    const yr = clamp(wrap(yawWant - this.yaw) * 0.8, -0.45, 0.45);
    this.yaw = wrap(this.yaw + yr * dt);
    this.yawRate = damp(this.yawRate, yr, 3, dt);
    const fwdAcc = (this.vel.length() - before) / Math.max(dt, 1e-4);
    const charging = this.lunge > 0.5;
    const pitchT = clamp(-fwdAcc * 0.02 - (charging ? 0.32 : 0) + Math.atan2(this.vel.y, Math.max(8, speed)) * 0.6, -0.5, 0.25);
    this.pitch = damp(this.pitch, pitchT, 1.5, dt);
    const bankT = clamp(this.yawRate * speed * 0.06, -0.38, 0.38) + (state === 'DAMAGE' ? 0.14 : 0);
    this.bank = damp(this.bank, bankT, 1.4, dt);
    _e.set(-this.pitch, this.yaw, -this.bank);
    this.object.quaternion.setFromEuler(_e);
    // Nacelle vectoring.
    const braking = clamp(-fwdAcc / 4, 0, 1) * (speed > 6 ? 1 : 0);
    const tiltT = nacelleTilt(speed / CRUISE, braking, charging);
    this.tilt = damp(this.tilt, tiltT, 2.2, dt);
    // Raw tilt axis = forward × up = raw +Z for a +X-forward mesh.
    for (const n of this.nacelles) n.quaternion.setFromAxisAngle(_v1.set(0, 0, 1), this.tilt);
  }

  private startBay(count: number): void {
    this.bayT = 0;
    this.bayCount = count;
  }

  private bay(dt: number, state: CarrierState): void {
    this.bayPause = Math.max(0, this.bayPause - dt);
    const prev = this.bayT;
    if (this.driven) {
      // Engine-driven: `bayT` / `bayCount` come from the simulation, the engine spawns the Wasps.
    } else if (this.bayT >= 0) {
      this.bayT += dt;
      if (this.bayT >= bayPeriod(this.bayCount)) {
        this.bayT = -1;
        this.bayPause = state === 'LAUNCH' ? 3 : 6;
      }
    } else if (state === 'LAUNCH' && this.bayPause <= 0) this.startBay(squadronSize(this.rand()));
    if (!this.driven && (prev >= 0 || this.bayT >= 0)) {
      const now = this.bayT < 0 ? Infinity : this.bayT;
      for (let i = 0; i < this.bayCount; i++) {
        const lt = launchTime(i);
        if (prev < lt && now >= lt) this.launchWasp(i);
      }
    }
    const open = bayDoors(this.bayT, this.bayCount);
    for (const d of this.doors) d.g.quaternion.setFromAxisAngle(_v1.set(1, 0, 0), d.sign * open * BAY.doorAngle);
    if (this.hangar) this.hangar.visible = open > 0.01;
    if (this.bayLight) {
      if (this.asset.bay) {
        this.inner.localToWorld(this.bayLight.position.copy(this.asset.bay.center));
        this.object.worldToLocal(this.bayLight.position);
        this.bayLight.position.y -= 3;
      }
      this.bayLight.intensity = open * (2200 + 400 * Math.sin(this.time * 9));
      this.bayLight.visible = open > 0.01;
    }
    if (open > 0.3 && this.asset.bay && this.rand() < dt * 10) {
      const p = this.inner.localToWorld(_v1.copy(this.asset.bay.center));
      p.x += (this.rand() - 0.5) * 6;
      p.z += (this.rand() - 0.5) * 6;
      this.spawn(this.steam, p, 2.2, 4, 10, _v0.set((this.rand() - 0.5) * 3, -2.5, (this.rand() - 0.5) * 3), 0.45);
    }
  }

  private launchWasp(i: number): void {
    if (!this.asset.bay) return;
    const p = this.inner.localToWorld(this.asset.bay.center.clone());
    p.y -= 2.5;
    // Staggered fan: alternate left / right of the track, catapulted forward and down.
    const side = i % 2 === 0 ? 1 : -1;
    const spread = side * (0.25 + Math.floor(i / 2) * 0.22);
    const yaw = this.yaw + spread;
    const v = new THREE.Vector3(Math.sin(yaw), -0.45, Math.cos(yaw)).normalize().multiplyScalar(34).add(this.vel);
    this.opts.onLaunch?.(i, p, v);
  }

  private shockwave(at: THREE.Vector3): void {
    this.ringT = 0;
    this.ring.position.copy(at);
    this.ring.position.y += 1;
    this.ring.visible = true;
    this.opts.onPass?.(at.clone());
  }

  private combat(dt: number, state: CarrierState): void {
    // Chin cannon: crimson tracer salvos at the Tower during the charge run (never at the drone).
    if (state === 'CHARGE' && this.chargePhase === 'run' && !this.passed && this.tower && this.object.position.distanceTo(this.tower) < 230) {
      this.fireTimer -= dt;
      while (this.fireTimer <= 0) {
        this.fireTimer += 0.09;
        const tr = this.tracers.find((x) => x.t < 0);
        if (!tr) break;
        tr.t = 0;
        this.inner.localToWorld(tr.from.copy(this.asset.nose));
        tr.to.set(this.tower.x + (this.rand() - 0.5) * 6, this.tower.y + 3 + this.rand() * 12, this.tower.z + (this.rand() - 0.5) * 6);
        tr.m.visible = true;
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

  private updateFx(dt: number, state: CarrierState): void {
    const t = this.time;
    const charging = this.lunge > 0.5;
    const r = this.asset.exhaustRadius;
    // Jets: 3 layers, flicker, ×2 on afterburner; damaged nacelle sputters.
    this.jets.forEach((j, k) => {
      const dead = state === 'DAMAGE' && k === 0 && Math.sin(t * 13) + Math.sin(t * 7.3) > 0.6;
      const burn = (charging ? 2 : 1) * (state === 'DAMAGE' && k === 0 ? 0.45 : 1) * (dead ? 0.1 : 1);
      j.cones.forEach((c, i) => {
        const w = r * [1.0, 0.75, 0.45][i]!;
        const flick = 0.85 + 0.15 * Math.sin(t * (41 + i * 17) + k) + 0.08 * Math.sin(t * 97 + i);
        c.scale.set(w, r * [3.2, 2.6, 1.6][i]! * burn * flick, w);
      });
      j.diamonds.forEach((d, i) => {
        d.position.set(0, -r * (0.9 + i * 0.9) * burn, 0);
        const s = r * (0.9 - i * 0.2) * (0.8 + 0.2 * Math.sin(t * 60 + i));
        d.scale.set(s, s, 1);
        d.visible = burn > 0.5;
      });
    });
    // Damage: black smoke + sparks from nacelle 0, flickering strips.
    if (state === 'DAMAGE') {
      this.smokeTimer -= dt * 12;
      while (this.smokeTimer <= 0) {
        this.smokeTimer += 1;
        const p = this.jets[0]?.group.getWorldPosition(_v1);
        if (!p) break;
        this.spawn(this.smoke, p, 3 + this.rand() * 2, 3, 14, _v0.set((this.rand() - 0.5) * 3, 2 + this.rand() * 2, (this.rand() - 0.5) * 3).addScaledVector(this.vel, -0.3), 0.75);
        if (this.rand() < 0.5) this.spawn(this.sparks, p, 0.6, 0.8, -0.6, _v0.set((this.rand() - 0.5) * 20, this.rand() * 10, (this.rand() - 0.5) * 20), 1);
      }
      const flick = Math.random() < 0.12 ? 0.2 : 1;
      for (const m of this.materials) m.emissiveIntensity = 3.5 * flick + (this.hitFlash > 0 ? 6 : 0);
    } else for (const m of this.materials) m.emissiveIntensity = 3.5 + (this.hitFlash > 0 ? 6 : 0);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    // Downwash mist when flying low.
    const g = this.opts.getGroundHeight?.(this.object.position.x, this.object.position.z) ?? 0;
    const low = this.object.position.y - g < 45;
    if (low) {
      this.mistTimer -= dt * 10;
      while (this.mistTimer <= 0) {
        this.mistTimer += 1;
        const a = this.rand() * Math.PI * 2;
        const p = _v1.set(this.object.position.x + Math.cos(a) * 10, g + 1, this.object.position.z + Math.sin(a) * 10);
        this.spawn(this.mist, p, 2.4, 6, 18, _v0.set(Math.cos(a) * 9, 0.6, Math.sin(a) * 9), 0.3);
      }
    }
    // Wingtip vapour on afterburner / hard turns.
    const vapour = charging || Math.abs(this.bank) > 0.25;
    const right = _v0.set(1, 0, 0).applyQuaternion(this.object.getWorldQuaternion(_q)).multiplyScalar(0.6);
    this.vapour.forEach((v, i) => {
      const tip = this.inner.localToWorld(_v1.copy(this.asset.wingtips[i]!));
      v.update(dt, tip, right, vapour);
    });
    // Shockwave ring.
    if (this.ringT >= 0) {
      this.ringT += dt;
      const u = this.ringT / 1.3;
      if (u >= 1) {
        this.ringT = -1;
        this.ring.visible = false;
      } else {
        const s = 10 + 110 * Math.sqrt(u);
        this.ring.scale.set(s, s, 1);
        this.ring.material.opacity = 1 - u;
      }
    }
    // Tracers.
    for (const tr of this.tracers) {
      if (tr.t < 0) continue;
      tr.t += dt;
      const u = tr.t / 0.35;
      if (u >= 1) {
        tr.t = -1;
        tr.m.visible = false;
        if (this.rand() < 0.35) {
          this.spawn(this.booms, tr.to, 0.4, 3, 5, _v0.set(0, 1, 0), 1);
          this.opts.onImpact?.(tr.to.clone());
        }
        continue;
      }
      const head = _v0.lerpVectors(tr.from, tr.to, Math.min(1, u * 1.15));
      const tail = _v1.lerpVectors(tr.from, tr.to, Math.max(0, u * 1.15 - 6 / Math.max(1, tr.from.distanceTo(tr.to))));
      tr.m.position.copy(tail);
      tr.m.lookAt(head);
      tr.m.scale.set(0.35, 0.35, Math.max(0.1, tail.distanceTo(head)));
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
        p.s.material.opacity = p.alpha * fade(u);
      }
    };
    age(this.smoke, -0.4, (u) => (1 - u) * Math.min(1, u * 6));
    age(this.sparks, 12, (u) => 1 - u);
    age(this.mist, 0, (u) => (1 - u) * Math.min(1, u * 4));
    age(this.steam, -0.5, (u) => (1 - u) * Math.min(1, u * 5));
    age(this.booms, 0, (u) => (1 - u) * (1 - u));
  }
}
